"""Gate Watch binary sensor.

Crops the gate area out of a camera snapshot and decides whether the gate is open:
- a small neural network (MobileNetV2 + a classifier trained on the saved open/closed
  pictures) when it's ready, and
- a comparison of small greyscale pictures with the saved references as a fallback.
Nothing leaves Home Assistant (the network weights are downloaded once).
"""
from __future__ import annotations

import asyncio
import hashlib
import io
import json
import logging
import os
import re
import time
from collections import deque
from datetime import timedelta

import voluptuous as vol
from PIL import Image, ImageFilter, ImageOps, ImageStat

from homeassistant.components.binary_sensor import (
    PLATFORM_SCHEMA,
    BinarySensorDeviceClass,
    BinarySensorEntity,
)
import aiohttp
from aiohttp import web

from homeassistant.components.camera import async_get_image
from homeassistant.components.http import HomeAssistantView
from homeassistant.const import CONF_NAME, CONF_UNIQUE_ID
from homeassistant.core import callback
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers import entity_platform
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.event import (
    async_call_later,
    async_track_state_change_event,
    async_track_time_interval,
)
from homeassistant.util import slugify

from . import mobilenet

_LOGGER = logging.getLogger(__name__)

CONF_CAMERA = "camera"
CONF_REGION = "region"
CONF_DAY_NIGHT = "day_night_entity"
CONF_SCAN = "scan_seconds"
CONF_TRIGGERS = "trigger_entities"
CONF_CONFIRM = "confirm_count"
CONF_REVIEW_BELOW = "review_below"
CONF_MOTION_WINDOW = "motion_window"
CONF_OVERRIDE_AFTER = "change_without_motion_after"
REVIEW_GAP = 15 * 60  # seconds between kept "not sure" snapshots
REVIEW_MAX = 30
REVIEW_RE = re.compile(r"^[a-z0-9_]+__review__(day|night)__[0-9]+__(open|closed)__[0-9]+q?\.jpg$")

SIZE = (48, 48)
STATES = ("open", "closed")
FILE_RE = re.compile(r"^[a-z0-9_]+__(open|closed)__(day|night)__[0-9]+a?(_full\.jpg|\.png)$")

# Quiet-time snapshots: when nothing has moved for a while the gate must still be where it was,
# so a snapshot it's unsure about is kept for review with that position as the suggested answer.
AUTO_QUIET = 30 * 60      # no motion and no change for this long (seconds)
AUTO_BELOW = 40           # learn when less than this % sure, or when the picture disagrees
AUTO_GAP = 2 * 3600       # at most one learned picture every 2 hours

POSITIONS = ("ajar", "half", "full")  # optional tag for "open" pictures
RECENT_MAX = 24           # recent checks kept in memory for the Gate tab
RECENT_GAP = 10 * 60      # keep at least one check every 10 minutes...
RECENT_UNSURE_GAP = 120   # ...and unsure ones (under 50% sure) every 2 minutes


def _read_json(path):
    try:
        with open(path) as f:
            return json.load(f)
    except Exception:  # noqa: BLE001
        return {}


def _write_json(path, data):
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(data, f)
    os.replace(tmp, path)


class GateWatchListView(HomeAssistantView):
    """List the saved reference pictures (login required)."""

    url = "/api/gate_watch/references"
    name = "api:gate_watch:references"
    requires_auth = True

    def __init__(self, folder):
        self._dir = folder

    async def get(self, request):
        hass = request.app["hass"]

        def scan():
            out = []
            if not os.path.isdir(self._dir):
                return out
            extra = {}
            for fn in sorted(os.listdir(self._dir)):
                if not FILE_RE.match(fn) or not fn.endswith(".png"):
                    continue
                gate, state, mode, ts = fn[:-4].split("__")
                if gate not in extra:
                    extra[gate] = (_read_json(os.path.join(self._dir, gate + "__tags.json")),
                                   _read_json(os.path.join(self._dir, gate + "__fit.json")))
                tags, fit = extra[gate]
                out.append({
                    "position": tags.get(fn[:-4]), "fit": fit.get(fn[:-4] + "_full.jpg"),
                    "file": fn, "gate": gate, "state": state, "mode": mode, "time": int(ts.rstrip("a")), "auto": ts.endswith("a"),
                    "full": fn[:-4] + "_full.jpg" if os.path.exists(os.path.join(self._dir, fn[:-4] + "_full.jpg")) else None,
                })
            return out

        return self.json(await hass.async_add_executor_job(scan))


class GateWatchReviewListView(HomeAssistantView):
    """List the snapshots it wasn't sure about (login required)."""

    url = "/api/gate_watch/reviews"
    name = "api:gate_watch:reviews"
    requires_auth = True

    def __init__(self, folder):
        self._dir = os.path.join(folder, "review")

    async def get(self, request):
        hass = request.app["hass"]

        def scan():
            out = []
            if not os.path.isdir(self._dir):
                return out
            for fn in sorted(os.listdir(self._dir), reverse=True):
                if not REVIEW_RE.match(fn):
                    continue
                gate, _, mode, ts, guess, conf = fn[:-4].split("__")
                out.append({"file": fn, "gate": gate, "mode": mode, "time": int(ts), "guess": guess,
                            "confidence": int(conf.rstrip("q")), "quiet": conf.endswith("q")})
            return out

        return self.json(await hass.async_add_executor_job(scan))


class GateWatchRecentListView(HomeAssistantView):
    """The last few checks (kept in memory), newest first (login required)."""

    url = "/api/gate_watch/recent"
    name = "api:gate_watch:recent"
    requires_auth = True

    async def get(self, request):
        hass = request.app["hass"]
        out = []
        for slug, items in hass.data.get("gate_watch_recent", {}).items():
            for x in reversed(items):
                out.append({k: v for k, v in x.items() if k != "content"} | {"gate": slug})
        return self.json(out)


class GateWatchRecentImageView(HomeAssistantView):
    """One recent check's snapshot (login required)."""

    url = "/api/gate_watch/recent/{slug}/{rid}"
    name = "api:gate_watch:recent_image"
    requires_auth = True

    async def get(self, request, slug, rid):
        hass = request.app["hass"]
        for x in hass.data.get("gate_watch_recent", {}).get(slug, []):
            if str(x["id"]) == rid:
                return web.Response(body=x["content"], content_type="image/jpeg",
                                    headers={"Cache-Control": "private, max-age=86400"})
        return web.Response(status=404)


class GateWatchImageView(HomeAssistantView):
    """Serve one reference picture (login required)."""

    url = "/api/gate_watch/image/{filename}"
    name = "api:gate_watch:image"
    requires_auth = True

    def __init__(self, folder):
        self._dir = folder

    async def get(self, request, filename):
        if FILE_RE.match(filename):
            path = os.path.join(self._dir, filename)
        elif REVIEW_RE.match(filename):
            path = os.path.join(self._dir, "review", filename)
        else:
            return web.Response(status=404)
        if not os.path.isfile(path):
            return web.Response(status=404)
        hass = request.app["hass"]
        data = await hass.async_add_executor_job(lambda: open(path, "rb").read())
        ctype = "image/png" if filename.endswith(".png") else "image/jpeg"
        return web.Response(body=data, content_type=ctype, headers={"Cache-Control": "private, max-age=86400"})

PLATFORM_SCHEMA = PLATFORM_SCHEMA.extend(
    {
        vol.Required(CONF_CAMERA): cv.entity_id,
        vol.Required(CONF_REGION): vol.All(
            cv.ensure_list, [vol.All(vol.Coerce(float), vol.Range(min=0, max=1))], vol.Length(min=4, max=4)
        ),
        vol.Optional(CONF_NAME, default="Gate"): cv.string,
        vol.Optional(CONF_UNIQUE_ID): cv.string,
        vol.Optional(CONF_DAY_NIGHT): cv.entity_id,
        vol.Optional(CONF_SCAN, default=60): vol.All(vol.Coerce(int), vol.Range(min=10)),
        vol.Optional(CONF_TRIGGERS, default=[]): cv.entity_ids,
        vol.Optional(CONF_CONFIRM, default=2): vol.All(vol.Coerce(int), vol.Range(min=1, max=5)),
        vol.Optional(CONF_REVIEW_BELOW, default=50): vol.All(vol.Coerce(float), vol.Range(min=0, max=100)),
        # a gate can't move by itself: only accept a change soon after motion (minutes)...
        vol.Optional(CONF_MOTION_WINDOW, default=5): vol.All(vol.Coerce(float), vol.Range(min=0, max=120)),
        # ...unless the picture keeps disagreeing for this long anyway (minutes), in case motion was missed
        vol.Optional(CONF_OVERRIDE_AFTER, default=90): vol.All(vol.Coerce(float), vol.Range(min=1, max=1440)),
    }
)


async def async_setup_platform(hass, config, async_add_entities, discovery_info=None):
    entity = GateWatchSensor(hass, config)
    view = GateWatchViewSensor(entity.name, entity.unique_id)
    entity.view_sensor = view
    async_add_entities([entity, view])
    if not hass.data.get("gate_watch_views"):
        folder = hass.config.path("gate_watch")
        hass.http.register_view(GateWatchListView(folder))
        hass.http.register_view(GateWatchImageView(folder))
        hass.http.register_view(GateWatchReviewListView(folder))
        hass.http.register_view(GateWatchRecentListView())
        hass.http.register_view(GateWatchRecentImageView())
        hass.data["gate_watch_views"] = True
    platform = entity_platform.async_get_current_platform()
    platform.async_register_entity_service(
        "capture_reference",
        {vol.Required("state"): vol.In(STATES), vol.Optional("position"): vol.In(POSITIONS)},
        "async_capture_reference",
    )
    platform.async_register_entity_service(
        "label_recent",
        {vol.Required("id"): vol.Coerce(int), vol.Required("state"): vol.In(STATES),
         vol.Optional("position"): vol.In(POSITIONS)},
        "async_label_recent",
    )
    platform.async_register_entity_service(
        "set_position",
        {vol.Required("file"): cv.string, vol.Required("position"): vol.In(POSITIONS + ("none",))},
        "async_set_position",
    )
    platform.async_register_entity_service("check_now", {}, "async_check")
    platform.async_register_entity_service(
        "clear_references", {vol.Optional("state"): vol.In(STATES)}, "async_clear_references"
    )
    platform.async_register_entity_service(
        "delete_reference", {vol.Required("file"): cv.string}, "async_delete_reference"
    )
    platform.async_register_entity_service(
        "label_review",
        {vol.Required("file"): cv.string, vol.Required("state"): vol.In(STATES), vol.Optional("position"): vol.In(POSITIONS)},
        "async_label_review",
    )
    platform.async_register_entity_service(
        "dismiss_review", {vol.Required("file"): cv.string}, "async_dismiss_review"
    )


def _features(content: bytes, region) -> Image.Image:
    img = Image.open(io.BytesIO(content)).convert("L")
    w, h = img.size
    x1, y1, x2, y2 = region
    box = (int(x1 * w), int(y1 * h), int(x2 * w), int(y2 * h))
    crop = img.crop(box).resize(SIZE, Image.BILINEAR)
    crop = crop.filter(ImageFilter.GaussianBlur(1))
    return ImageOps.autocontrast(crop, cutoff=2)


def _sharpness(content: bytes) -> float:
    """How much fine detail the whole picture has. Dirt, raindrops or a spider
    web on the lens blur the picture and lower this."""
    img = Image.open(io.BytesIO(content)).convert("L")
    w, h = img.size
    img = img.resize((320, max(1, int(320 * h / w))), Image.BILINEAR)
    return ImageStat.Stat(img.filter(ImageFilter.FIND_EDGES)).mean[0]


VIEW_BAD = 60    # % of normal sharpness below which a check counts as unclear
VIEW_OK = 70     # % at which the view counts as clear again
VIEW_CHECKS = 3  # unclear checks in a row before flagging a problem


class GateWatchViewSensor(BinarySensorEntity):
    """On when the camera's view looks obscured (web, dirt, water on the lens)."""

    _attr_device_class = BinarySensorDeviceClass.PROBLEM
    _attr_should_poll = False
    _attr_icon = "mdi:cctv"

    def __init__(self, name, unique_id):
        self._attr_name = name + " camera view"
        self._attr_unique_id = unique_id + "_view"
        self._attr_is_on = None
        self._attrs = {}

    @property
    def extra_state_attributes(self):
        return self._attrs

    def update_view(self, problem, attrs):
        self._attr_is_on = problem
        self._attrs = attrs
        if self.hass:
            self.async_write_ha_state()


def _distance(a: Image.Image, b: Image.Image) -> float:
    pa, pb = a.getdata(), b.getdata()
    return sum(abs(x - y) for x, y in zip(pa, pb)) / float(len(pa))


class GateWatchSensor(BinarySensorEntity):
    _attr_device_class = BinarySensorDeviceClass.OPENING
    _attr_should_poll = False

    def __init__(self, hass, config):
        self.hass = hass
        self._camera = config[CONF_CAMERA]
        self._region = config[CONF_REGION]
        self._day_night = config.get(CONF_DAY_NIGHT)
        self._scan = config[CONF_SCAN]
        self._triggers = config[CONF_TRIGGERS]
        self._confirm = config[CONF_CONFIRM]
        self._review_below = config[CONF_REVIEW_BELOW]
        self._last_review = 0.0
        self._last_review_feat = None
        self._attr_name = config[CONF_NAME]
        self._attr_unique_id = config.get(CONF_UNIQUE_ID) or "gate_watch_" + slugify(config[CONF_NAME])
        self._slug = slugify(config[CONF_NAME])
        self._dir = hass.config.path("gate_watch")
        self._refs: dict[str, list[tuple[str, Image.Image]]] = {}
        self._attr_is_on = None
        self._pending = None
        self._pending_count = 0
        self._pending_since = None
        self._state_since = time.time()
        self._state_trusted = False
        self._last_auto = 0.0
        self._last_motion = 0.0
        self._motion_window = config[CONF_MOTION_WINDOW] * 60
        self._override_after = config[CONF_OVERRIDE_AFTER] * 60
        self._attrs: dict = {}
        self.view_sensor = None
        self._sharp_base: dict[str, float] = {}
        self._view_bad = 0
        self._view_problem = False
        self._view_quality = None
        self._busy = False
        self._unsubs = []
        self._nn = mobilenet.GateModel(self._dir, self._slug)
        self._nn_status = "starting"
        self._nn_lock = asyncio.Lock()
        self._nn_again = False
        self._recent = deque(maxlen=RECENT_MAX)
        self._tags_ver = 0
        self._nn_ver = 0
        hass.data.setdefault("gate_watch_recent", {})[self._slug] = self._recent

    @property
    def extra_state_attributes(self):
        return self._attrs

    async def async_added_to_hass(self):
        await self.hass.async_add_executor_job(self._load_refs)
        self._unsubs.append(
            async_track_time_interval(self.hass, self._interval, timedelta(seconds=self._scan))
        )
        if self._triggers:
            self._unsubs.append(
                async_track_state_change_event(self.hass, self._triggers, self._on_trigger)
            )
        self._unsubs.append(async_call_later(self.hass, 15, self._interval))
        self.hass.async_create_background_task(self._nn_prepare(), "gate_watch_nn_prepare")

    # ------------------------------------------------------------ neural network

    async def _nn_prepare(self):
        """Download the network once, then train the classifier on the saved pictures."""
        try:
            if not await self.hass.async_add_executor_job(self._nn.ready_to_load):
                self._nn_status = "downloading"
                session = async_get_clientsession(self.hass)
                async with session.get(mobilenet.MODEL_URL, timeout=aiohttp.ClientTimeout(total=300)) as resp:
                    resp.raise_for_status()
                    data = await resp.read()
                if len(data) != mobilenet.MODEL_SIZE or hashlib.sha256(data).hexdigest() != mobilenet.MODEL_SHA256:
                    raise ValueError("downloaded network file didn't match")

                def write():
                    os.makedirs(self._dir, exist_ok=True)
                    tmp = self._nn.model_path + ".part"
                    with open(tmp, "wb") as f:
                        f.write(data)
                    os.replace(tmp, self._nn.model_path)

                await self.hass.async_add_executor_job(write)
            await self.hass.async_add_executor_job(self._nn.load)
            await self._nn_retrain()
        except Exception as err:  # noqa: BLE001
            self._nn_status = "failed: %s" % err
            _LOGGER.warning("Gate Watch: neural network unavailable, using picture matching (%s)", err)

    def _nn_pictures(self):
        pics = []
        for fn in sorted(os.listdir(self._dir)):
            if fn.startswith(self._slug + "__") and fn.endswith("_full.jpg") and FILE_RE.match(fn):
                state = fn.split("__")[1]
                pics.append((fn, os.path.join(self._dir, fn), state == "open"))
        return pics

    async def _nn_retrain(self):
        if self._nn.net is None:
            return
        if self._nn_lock.locked():
            self._nn_again = True
            return
        async with self._nn_lock:
            while True:
                self._nn_again = False
                self._nn_status = "training"
                started = time.time()
                pics = await self.hass.async_add_executor_job(self._nn_pictures)
                n = await self.hass.async_add_executor_job(self._nn.train, pics, list(self._region))
                self._nn_status = "ready" if n else "needs open and closed pictures"
                self._nn_ver += 1
                _LOGGER.info("Gate Watch: neural network trained on %d pictures in %.0f s", n, time.time() - started)
                if not self._nn_again:
                    break
        await self.async_check(force=self._attr_is_on is None)

    def _schedule_retrain(self):
        self.hass.async_create_background_task(self._nn_retrain(), "gate_watch_nn_retrain")

    async def async_will_remove_from_hass(self):
        for u in self._unsubs:
            u()
        self._unsubs = []

    # ------------------------------------------------------------------ refs

    def _mode(self) -> str:
        if self._day_night:
            st = self.hass.states.get(self._day_night)
            if st and str(st.state).lower() == "night":
                return "night"
        return "day"

    def _load_refs(self):
        os.makedirs(self._dir, exist_ok=True)
        refs: dict[str, list] = {}
        for fn in sorted(os.listdir(self._dir)):
            if not fn.startswith(self._slug + "__") or not fn.endswith(".png"):
                continue
            parts = fn[:-4].split("__")
            if len(parts) < 4:
                continue
            key = parts[1] + "_" + parts[2]
            try:
                img = Image.open(os.path.join(self._dir, fn)).convert("L")
                img.load()
                refs.setdefault(key, []).append((fn, img))
            except Exception:  # noqa: BLE001
                _LOGGER.warning("Gate Watch: could not read reference %s", fn)
        self._refs = refs
        # normal sharpness for day and night, from the full reference photos
        base: dict[str, list] = {}
        for fn in os.listdir(self._dir):
            if fn.startswith(self._slug + "__") and fn.endswith("_full.jpg"):
                mode = fn.split("__")[2]
                try:
                    with open(os.path.join(self._dir, fn), "rb") as f:
                        base.setdefault(mode, []).append(_sharpness(f.read()))
                except Exception:  # noqa: BLE001
                    pass
        self._sharp_base = {m: sorted(v)[len(v) // 2] for m, v in base.items() if v}

    def _ref_counts(self):
        return {k: len(v) for k, v in sorted(self._refs.items())}

    async def _snapshot(self) -> bytes | None:
        try:
            image = await async_get_image(self.hass, self._camera, timeout=10)
            return image.content
        except Exception as err:  # noqa: BLE001
            _LOGGER.debug("Gate Watch: snapshot failed: %s", err)
            return None

    def _tags_path(self):
        return os.path.join(self._dir, self._slug + "__tags.json")

    def _set_tag(self, base, position):
        tags = _read_json(self._tags_path())
        if position and position != "none":
            tags[base] = position
        else:
            tags.pop(base, None)
        _write_json(self._tags_path(), tags)

    def _save_reference(self, content, state, mode, ts, position=None):
        feat = _features(content, self._region)
        os.makedirs(self._dir, exist_ok=True)
        base = "%s__%s__%s__%d" % (self._slug, state, mode, int(ts))
        while os.path.exists(os.path.join(self._dir, base + ".png")):
            ts += 1
            base = "%s__%s__%s__%d" % (self._slug, state, mode, int(ts))
        feat.save(os.path.join(self._dir, base + ".png"))
        with open(os.path.join(self._dir, base + "_full.jpg"), "wb") as f:
            f.write(content)
        if state == "open" and position:
            self._set_tag(base, position)
        return base

    async def async_set_position(self, file, position):
        if not FILE_RE.match(file) or not file.startswith(self._slug + "__open__"):
            raise ValueError("Only open pictures of this gate can have a position: " + file)
        base = file[:-4] if file.endswith(".png") else file[: -len("_full.jpg")]
        await self.hass.async_add_executor_job(self._set_tag, base, position)
        self._tags_ver += 1
        self._attrs = dict(self._attrs, tags_version=self._tags_ver)
        self.async_write_ha_state()

    async def async_label_recent(self, id, state, position=None):  # noqa: A002
        item = next((x for x in self._recent if x["id"] == id), None)
        if item is None:
            raise ValueError("That check is no longer in the recent list")
        await self.hass.async_add_executor_job(
            self._save_reference, item["content"], state, item["mode"], item["time"], position)
        item["labelled"] = state
        await self.hass.async_add_executor_job(self._load_refs)
        self._schedule_retrain()
        await self.async_check(force=True)

    async def async_capture_reference(self, state, position=None):
        content = await self._snapshot()
        if content is None:
            raise ValueError("Could not get a snapshot from " + self._camera)
        mode = self._mode()

        def save():
            self._save_reference(content, state, mode, time.time(), position)

        await self.hass.async_add_executor_job(save)
        await self.hass.async_add_executor_job(self._load_refs)
        self._schedule_retrain()
        self._pending = None
        self._pending_count = 0
        await self.async_check(force=True)

    async def async_delete_reference(self, file):
        if not FILE_RE.match(file) or not file.startswith(self._slug + "__"):
            raise ValueError("Not a reference picture of this gate: " + file)
        base = file[:-4] if file.endswith(".png") else file[: -len("_full.jpg")]

        def remove():
            for fn in (base + ".png", base + "_full.jpg"):
                path = os.path.join(self._dir, fn)
                if os.path.isfile(path):
                    os.remove(path)

        await self.hass.async_add_executor_job(remove)
        await self.hass.async_add_executor_job(self._load_refs)
        self._schedule_retrain()
        await self.async_check(force=True)

    def _auto_learn(self, content, mode, is_open, confidence):
        """Keep a quiet-time snapshot for review, suggesting the position the gate must still be in."""
        state = "open" if is_open else "closed"
        d = self._review_dir()
        os.makedirs(d, exist_ok=True)
        fn = "%s__review__%s__%d__%s__%dq.jpg" % (self._slug, mode, int(time.time()), state, int(round(confidence)))
        with open(os.path.join(d, fn), "wb") as f:
            f.write(content)
        mine = sorted(f for f in os.listdir(d) if REVIEW_RE.match(f) and f.startswith(self._slug + "__"))
        for old in mine[:-REVIEW_MAX]:
            os.remove(os.path.join(d, old))
        _LOGGER.info("Gate Watch: kept a quiet-time snapshot for review (%s)", fn)
        return fn

    # ------------------------------------------------------------- view check

    async def _update_view(self, content, mode):
        if self.view_sensor is None:
            return
        base = self._sharp_base.get(mode)
        if not base:
            self.view_sensor.update_view(None, {"note": "Needs a saved " + mode + " reference picture first"})
            return
        sharp = await self.hass.async_add_executor_job(_sharpness, content)
        quality = round(min(150.0, 100.0 * sharp / base), 1)
        if quality < VIEW_BAD:
            self._view_bad += 1
            if self._view_bad >= VIEW_CHECKS:
                self._view_problem = True
        else:
            self._view_bad = 0
            if quality >= VIEW_OK:
                self._view_problem = False
        self.view_sensor.update_view(self._view_problem, {
            "view_quality": quality,
            "sharpness": round(sharp, 2),
            "normal_sharpness": round(base, 2),
            "mode": mode,
            "unclear_checks_in_a_row": self._view_bad,
            "last_check": time.strftime("%H:%M:%S"),
        })
        self._view_quality = quality

    # ---------------------------------------------------------------- reviews

    def _review_dir(self):
        return os.path.join(self._dir, "review")

    def _review_count(self):
        d = self._review_dir()
        if not os.path.isdir(d):
            return 0
        return len([f for f in os.listdir(d) if REVIEW_RE.match(f) and f.startswith(self._slug + "__")])

    def _maybe_save_review(self, content, mode, decision, confidence):
        """Keep a snapshot it wasn't sure about, so a person can label it later."""
        now = time.time()
        if now - self._last_review < REVIEW_GAP:
            return False
        feat = _features(content, self._region)
        if self._last_review_feat is not None and _distance(feat, self._last_review_feat) < 4:
            return False  # nearly the same picture as the last one kept
        d = self._review_dir()
        os.makedirs(d, exist_ok=True)
        fn = "%s__review__%s__%d__%s__%d.jpg" % (self._slug, mode, int(now), "open" if decision else "closed", int(round(confidence)))
        with open(os.path.join(d, fn), "wb") as f:
            f.write(content)
        self._last_review, self._last_review_feat = now, feat
        mine = sorted(f for f in os.listdir(d) if REVIEW_RE.match(f) and f.startswith(self._slug + "__"))
        for old in mine[:-REVIEW_MAX]:
            os.remove(os.path.join(d, old))
        return True

    def _check_review_name(self, file):
        if not REVIEW_RE.match(file) or not file.startswith(self._slug + "__"):
            raise ValueError("Not a review snapshot of this gate: " + file)
        return os.path.join(self._review_dir(), file)

    async def async_label_review(self, file, state, position=None):
        path = self._check_review_name(file)
        mode = file.split("__")[2]
        ts = file.split("__")[3]

        def label():
            with open(path, "rb") as f:
                content = f.read()
            feat = _features(content, self._region)
            base = "%s__%s__%s__%s" % (self._slug, state, mode, ts)
            feat.save(os.path.join(self._dir, base + ".png"))
            with open(os.path.join(self._dir, base + "_full.jpg"), "wb") as f:
                f.write(content)
            if state == "open" and position:
                self._set_tag(base, position)
            os.remove(path)

        await self.hass.async_add_executor_job(label)
        await self.hass.async_add_executor_job(self._load_refs)
        self._schedule_retrain()
        await self.async_check(force=True)

    async def async_dismiss_review(self, file):
        path = self._check_review_name(file)

        def remove():
            if os.path.isfile(path):
                os.remove(path)

        await self.hass.async_add_executor_job(remove)
        await self.async_check(force=True)

    async def async_clear_references(self, state=None):
        def clear():
            for fn in os.listdir(self._dir):
                if fn.startswith(self._slug + "__") and (state is None or fn.startswith(self._slug + "__" + state + "__")):
                    os.remove(os.path.join(self._dir, fn))

        await self.hass.async_add_executor_job(clear)
        await self.hass.async_add_executor_job(self._load_refs)
        self._schedule_retrain()
        await self.async_check(force=True)

    # ----------------------------------------------------------------- checks

    async def _interval(self, _now=None):
        await self.async_check()

    @callback
    def _on_trigger(self, event):
        new = event.data.get("new_state")
        if new is None:
            return
        if new.state in ("on", "detected", "home"):
            self._last_motion = time.time()
        # Check a few seconds after activity, then again once things settle.
        async_call_later(self.hass, 4, self._interval)
        async_call_later(self.hass, 20, self._interval)

    async def async_check(self, force=False):
        if self._busy:
            return
        self._busy = True
        try:
            content = await self._snapshot()
            if content is None:
                return
            mode = self._mode()
            result = await self.hass.async_add_executor_job(self._compare, content, mode)
            await self._update_view(content, mode)
            if result is None:
                self._attrs = {
                    "mode": mode,
                    "references": self._ref_counts(),
                    "note": "Capture an 'open' and a 'closed' reference first",
                }
                self.async_write_ha_state()
                return
            decision, d_open, d_closed, used, best_open, best_closed = result
            margin = abs(d_open - d_closed)
            confidence = round(100 * margin / max(d_open, d_closed, 1), 1)
            match_decision, match_confidence = decision, confidence
            p_open = None
            if self._nn_status == "ready" and not self._nn_lock.locked():
                try:
                    p_open = await self.hass.async_add_executor_job(self._nn_predict, content)
                except Exception as err:  # noqa: BLE001
                    _LOGGER.warning("Gate Watch: neural network check failed (%s)", err)
            if p_open is not None:
                decision = p_open >= 0.5
                confidence = round(abs(p_open - 0.5) * 200, 1)
            now = time.time()
            quiet = (bool(self._triggers) and self._state_trusted and self._attr_is_on is not None
                     and now - self._last_motion >= AUTO_QUIET and now - self._state_since >= AUTO_QUIET)
            if not force and not quiet and confidence < self._review_below:
                await self.hass.async_add_executor_job(self._maybe_save_review, content, mode, decision, confidence)
            motion_recent = not self._triggers or (now - self._last_motion) <= self._motion_window
            waiting = False
            if force or self._attr_is_on is None:
                if self._attr_is_on != decision:
                    self._state_since = now
                self._attr_is_on = decision
                self._state_trusted = force or confidence >= 60
                self._pending, self._pending_count, self._pending_since = None, 0, None
            elif decision != self._attr_is_on:
                if self._pending == decision:
                    self._pending_count += 1
                else:
                    self._pending, self._pending_count, self._pending_since = decision, 1, now
                if self._pending_count >= self._confirm:
                    if motion_recent or (now - self._pending_since) >= self._override_after:
                        self._attr_is_on = decision
                        self._state_since = now
                        self._state_trusted = motion_recent and confidence >= 60
                        self._pending, self._pending_count, self._pending_since = None, 0, None
                    else:
                        waiting = True  # picture disagrees, but nothing has moved: probably lighting
            else:
                self._pending, self._pending_count, self._pending_since = None, 0, None
                if confidence >= 60:
                    self._state_trusted = True
            learned = None
            if (not force and quiet and not self._view_problem
                    and (confidence < AUTO_BELOW or decision != self._attr_is_on)
                    and now - self._last_auto >= AUTO_GAP):
                learned = await self.hass.async_add_executor_job(self._auto_learn, content, mode, self._attr_is_on, confidence)
                if learned:
                    self._last_auto = now
            to_review = await self.hass.async_add_executor_job(self._review_count)
            last = self._recent[-1] if self._recent else None
            if (last is None or force or last["open"] != decision
                    or now - last["time"] >= RECENT_GAP
                    or (confidence < 50 and now - last["time"] >= RECENT_UNSURE_GAP)):
                self._recent.append({
                    "id": int(now * 1000), "time": int(now), "open": bool(decision),
                    "chance": None if p_open is None else round(p_open * 100, 1),
                    "confidence": confidence, "method": "neural network" if p_open is not None else "picture match",
                    "mode": mode, "content": content,
                })
            motion_now = any(
                (st := self.hass.states.get(e)) is not None and st.state in ("on", "detected", "home")
                for e in self._triggers
            )
            self._attrs = {
                "mode": mode,
                "references_used": used,
                "distance_open": round(d_open, 2),
                "distance_closed": round(d_closed, 2),
                "confidence": confidence,
                "method": "neural network" if p_open is not None else "picture match",
                "network": self._nn_status,
                "network_trained_on": self._nn.trained_on,
                "probability_open": None if p_open is None else round(p_open * 100, 1),
                "match_says": "open" if match_decision else "closed",
                "match_confidence": match_confidence,
                "pending": None if self._pending is None else ("open" if self._pending else "closed"),
                "held_no_motion": waiting,
                "motion_now": motion_now,
                "recent_count": len(self._recent),
                "tags_version": self._tags_ver,
                "network_version": self._nn_ver,
                "quiet_snapshot": learned,
                "last_motion": time.strftime("%H:%M:%S", time.localtime(self._last_motion)) if self._last_motion else None,
                "references": self._ref_counts(),
                "to_review": to_review,
                "view_quality": self._view_quality,
                "best_open": best_open,
                "best_closed": best_closed,
                "region": list(self._region),
                "last_check": time.strftime("%H:%M:%S"),
            }
            self.async_write_ha_state()
        finally:
            self._busy = False

    def _nn_predict(self, content):
        img = Image.open(io.BytesIO(content))
        return self._nn.predict(img, list(self._region))

    def _compare(self, content, mode):
        feat = _features(content, self._region)

        def best(state, m):
            refs = self._refs.get(state + "_" + m, [])
            scored = [(_distance(feat, r), fn) for fn, r in refs]
            return min(scored) if scored else (None, None)

        (d_open, f_open), (d_closed, f_closed) = best("open", mode), best("closed", mode)
        used = mode
        if d_open is None or d_closed is None:
            other = "night" if mode == "day" else "day"
            (o2, fo2), (c2, fc2) = best("open", other), best("closed", other)
            if d_open is None:
                d_open, f_open = o2, fo2
            if d_closed is None:
                d_closed, f_closed = c2, fc2
            used = "mixed"
        if d_open is None or d_closed is None:
            return None
        return (d_open < d_closed, d_open, d_closed, used, f_open, f_closed)
