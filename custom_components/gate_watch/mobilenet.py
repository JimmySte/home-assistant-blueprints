"""A tiny, dependency-free (NumPy + Pillow only) runner for MobileNetV2 (ONNX) and a small
open/closed classifier trained on top of it.

Why not onnxruntime: Home Assistant OS uses musl Python, where onnxruntime wheels aren't
available. MobileNetV2 only needs a handful of operations (Conv, Clip, Add, GlobalAveragePool),
so they're implemented here directly. The network weights come from the ONNX model zoo and are
downloaded once, then cached next to the reference pictures.

The network turns the gate area into 1280 numbers describing what's in it; an edge-direction grid
(which way the lines run in each part of the box) adds 576 more. A logistic-regression layer is
trained on those numbers from the saved open/closed pictures (plus lighting-altered copies of each),
so retraining after a new picture takes seconds. After each training every saved picture is also
checked against a model trained without it ("fit"), which flags pictures that don't match the rest.
"""
from __future__ import annotations

import hashlib
import json
import os
import random
import struct

import numpy as np
from PIL import Image, ImageEnhance

MODEL_URL = ("https://media.githubusercontent.com/media/onnx/models/main/validated/vision/"
             "classification/mobilenet/model/mobilenetv2-12.onnx")
MODEL_SHA256 = "c0c3f76d93fa3fd6580652a45618618a220fced18babf65774ed169de0432ad5"
MODEL_SIZE = 13964571
FEATURE_NODE = "464"  # output of GlobalAveragePool: 1280 features
MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)
AUG_PER_PICTURE = 8
CACHE_VERSION = 2
EDGE_WEIGHT = 0.7


# ------------------------------------------------------------------ minimal protobuf reader
def _varint(b, i):
    r = s = 0
    while True:
        c = b[i]; i += 1
        r |= (c & 0x7F) << s
        if c < 0x80:
            return r, i
        s += 7


def _fields(b):
    i, n = 0, len(b)
    while i < n:
        key, i = _varint(b, i)
        f, wt = key >> 3, key & 7
        if wt == 0:
            v, i = _varint(b, i)
        elif wt == 1:
            v = b[i:i + 8]; i += 8
        elif wt == 2:
            ln, i = _varint(b, i)
            v = b[i:i + ln]; i += ln
        elif wt == 5:
            v = b[i:i + 4]; i += 4
        else:
            raise ValueError("unsupported protobuf wire type %d" % wt)
        yield f, wt, v


def _ints(wt, v):
    if wt == 0:
        return [v - (1 << 64) if v >= 1 << 63 else v]
    out, i = [], 0
    while i < len(v):
        x, i = _varint(v, i)
        out.append(x - (1 << 64) if x >= 1 << 63 else x)
    return out


def _tensor(b):
    dims, dtype, name, raw, floats = [], 1, "", None, []
    for f, wt, v in _fields(b):
        if f == 1: dims += _ints(wt, v)
        elif f == 2: dtype = v
        elif f == 4:
            floats += list(struct.unpack("<%df" % (len(v) // 4), v)) if wt == 2 else [struct.unpack("<f", v)[0]]
        elif f == 8: name = v.decode()
        elif f == 9: raw = v
    if dtype != 1:
        return name, None  # only float weights are needed; skip shape constants
    arr = np.frombuffer(raw, "<f4").copy() if raw is not None else np.array(floats, np.float32)
    return name, arr.reshape(dims) if dims else arr


def _attr(b):
    name, val = "", None
    ints = []
    for f, wt, v in _fields(b):
        if f == 1: name = v.decode()
        elif f == 2: val = struct.unpack("<f", v)[0]
        elif f == 3: val = v - (1 << 64) if v >= 1 << 63 else v
        elif f == 4: val = v
        elif f == 8: ints += _ints(wt, v)
    return name, ints if ints else val


def _node(b):
    n = {"in": [], "out": [], "op": "", "attr": {}}
    for f, wt, v in _fields(b):
        if f == 1: n["in"].append(v.decode())
        elif f == 2: n["out"].append(v.decode())
        elif f == 4: n["op"] = v.decode()
        elif f == 5:
            k, a = _attr(v); n["attr"][k] = a
    return n


def load_onnx(path):
    data = open(path, "rb").read()
    graph = next(v for f, wt, v in _fields(data) if f == 7)
    nodes, weights = [], {}
    for f, wt, v in _fields(graph):
        if f == 1: nodes.append(_node(v))
        elif f == 5:
            k, t = _tensor(v)
            if t is not None:
                weights[k] = t
    return nodes, weights


# ------------------------------------------------------------------ network
class MobileNet:
    def __init__(self, path):
        nodes, w = load_onnx(path)
        self.w = w
        self.nodes = []
        for n in nodes:
            self.nodes.append(n)
            if FEATURE_NODE in n["out"]:
                break
        ops = {n["op"] for n in self.nodes}
        if not ops <= {"Conv", "Clip", "Add", "GlobalAveragePool"}:
            raise ValueError("unexpected operations in model: %s" % sorted(ops))

    @staticmethod
    def _conv(x, W, B, a):
        C, H, Wd = x.shape
        O, Cg, kh, kw = W.shape
        s = (a.get("strides") or [1, 1])[0]
        p = (a.get("pads") or [0, 0, 0, 0])
        g = a.get("group") or 1
        if any(p):
            x = np.pad(x, ((0, 0), (p[0], p[2]), (p[1], p[3])))
        Ho = (x.shape[1] - kh) // s + 1
        Wo = (x.shape[2] - kw) // s + 1
        if kh == 1 and kw == 1 and g == 1:
            xs = x[:, ::s, ::s][:, :Ho, :Wo].reshape(C, -1)
            out = (W.reshape(O, C) @ xs).reshape(O, Ho, Wo)
        elif g == 1:
            out = np.zeros((O, Ho * Wo), np.float32)
            for ky in range(kh):
                for kx in range(kw):
                    patch = x[:, ky:ky + Ho * s:s, kx:kx + Wo * s:s].reshape(C, -1)
                    out += W[:, :, ky, kx] @ patch
            out = out.reshape(O, Ho, Wo)
        elif g == C == O and Cg == 1:
            out = np.zeros((O, Ho, Wo), np.float32)
            for ky in range(kh):
                for kx in range(kw):
                    out += W[:, 0, ky, kx][:, None, None] * x[:, ky:ky + Ho * s:s, kx:kx + Wo * s:s]
        else:
            raise ValueError("unsupported grouped convolution")
        if B is not None:
            out += B[:, None, None]
        return out

    def features(self, img: Image.Image) -> np.ndarray:
        a = np.asarray(img.convert("RGB").resize((224, 224), Image.BILINEAR), np.float32) / 255.0
        x = ((a - MEAN) / STD).transpose(2, 0, 1).astype(np.float32)
        vals = {}
        cur = None
        w = self.w
        for n in self.nodes:
            ins = [vals.get(k, w.get(k)) if k != "input" else x for k in n["in"]]
            op = n["op"]
            if op == "Conv":
                y = self._conv(ins[0], ins[1], ins[2] if len(ins) > 2 else None, n["attr"])
            elif op == "Clip":
                lo = float(np.ravel(ins[1])[0]) if len(ins) > 1 and ins[1] is not None else n["attr"].get("min", 0.0)
                hi = float(np.ravel(ins[2])[0]) if len(ins) > 2 and ins[2] is not None else n["attr"].get("max", 6.0)
                y = np.clip(ins[0], lo, hi)
            elif op == "Add":
                y = ins[0] + ins[1]
            else:  # GlobalAveragePool
                y = ins[0].mean(axis=(1, 2))
            vals[n["out"][0]] = y
            cur = y
        f = cur.astype(np.float32).ravel()
        return f / (np.linalg.norm(f) + 1e-9)


def edge_grid(img: Image.Image) -> np.ndarray:
    """8x8 grid of edge-direction histograms (9 directions each), unit length."""
    g = np.asarray(img.convert("L").resize((96, 96), Image.BILINEAR), np.float32)
    gx = np.zeros_like(g); gy = np.zeros_like(g)
    gx[:, 1:-1] = g[:, 2:] - g[:, :-2]; gy[1:-1] = g[2:] - g[:-2]
    mag = np.hypot(gx, gy); ang = np.mod(np.arctan2(gy, gx), np.pi)
    b = np.minimum(8, (ang / np.pi * 9).astype(int))
    cell = (np.arange(96) * 8 // 96)
    idx = (cell[:, None] * 8 + cell[None, :]) * 9 + b
    h = np.bincount(idx.ravel(), mag.ravel(), minlength=576).reshape(64, 9)
    h /= np.linalg.norm(h, axis=1, keepdims=True) + 1e-6
    f = h.ravel()
    return (f / (np.linalg.norm(f) + 1e-9)).astype(np.float32)


# ------------------------------------------------------------------ pictures
def crop(img, region, jitter=None):
    w, h = img.size
    x1, y1, x2, y2 = region
    if jitter:
        dx, dy, ds = jitter
        cw, ch = x2 - x1, y2 - y1
        x1 += dx * cw; x2 += dx * cw; y1 += dy * ch; y2 += dy * ch
        x1 -= ds * cw; x2 += ds * cw; y1 -= ds * ch; y2 += ds * ch
    return img.crop((int(max(0, x1) * w), int(max(0, y1) * h), int(min(1, x2) * w), int(min(1, y2) * h)))


def _blobs(img, rnd):
    a = np.asarray(img, np.float32); h, w = a.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w]
    m = np.ones((h, w), np.float32)
    for _ in range(rnd.randint(1, 4)):
        cx, cy, r = rnd.uniform(0, w), rnd.uniform(0, h), rnd.uniform(0.1, 0.4) * w
        k = rnd.uniform(-0.45, 0.6)
        m *= 1 + k * np.exp(-((xx - cx) ** 2 + (yy - cy) ** 2) / (2 * r * r))
    return Image.fromarray(np.clip(a * m[..., None], 0, 255).astype(np.uint8))


def augmented_crops(img, region, seed):
    """Lighting/shadow/position-altered copies used only for training."""
    rnd = random.Random(seed)
    img = img.convert("RGB")
    out = []
    for _ in range(AUG_PER_PICTURE):
        a = img
        if rnd.random() < 0.5:
            a = _blobs(a, rnd)
        a = ImageEnhance.Brightness(a).enhance(rnd.uniform(0.6, 1.4))
        a = ImageEnhance.Contrast(a).enhance(rnd.uniform(0.7, 1.3))
        out.append(crop(a, region, (rnd.uniform(-0.04, 0.04), rnd.uniform(-0.04, 0.04), rnd.uniform(-0.03, 0.05))))
    return out


# ------------------------------------------------------------------ classifier
def train_logreg(X, y, l2=1.0, iters=60):
    """Class-balanced L2 logistic regression (Newton's method). Returns (weights, bias).

    Each Newton step is solved in sample space (Woodbury identity), which is much quicker than
    the feature-space solve when there are fewer samples than features, as here."""
    n, d = X.shape
    Xb = np.hstack([X, np.ones((n, 1), np.float32)]).astype(np.float64)
    pos = max(1, int(y.sum())); neg = max(1, n - pos)
    sw = np.where(y == 1, n / (2 * pos), n / (2 * neg))
    w = np.zeros(d + 1)
    reg = np.full(d + 1, float(l2)); reg[-1] = 1e-4  # bias is (almost) unregularised
    Dinv = 1.0 / reg
    XD = Xb * Dinv[None, :]          # X D^-1
    K = XD @ Xb.T                    # X D^-1 X^T  (n x n)
    for _ in range(iters):
        z = Xb @ w
        p = 1 / (1 + np.exp(-np.clip(z, -30, 30)))
        g = Xb.T @ (sw * (p - y)) + reg * w
        s = np.sqrt(sw * p * (1 - p) + 1e-12)
        a = XD @ g                   # X D^-1 g
        M = np.eye(n) + s[:, None] * K * s[None, :]
        c = np.linalg.solve(M, s * a)
        step = Dinv * g - XD.T @ (s * c)
        w -= step
        if np.abs(step).max() < 1e-6:
            break
    return w[:-1].astype(np.float32), float(w[-1])


class GateModel:
    """Owns the network, the per-picture feature cache and the trained classifier."""

    def __init__(self, folder, slug):
        self.folder = folder
        self.slug = slug
        self.model_path = os.path.join(folder, "mobilenetv2-12.onnx")
        self.cache_path = os.path.join(folder, slug + "__features.npz")
        self.net = None
        self.w = None
        self.b = 0.0
        self.trained_on = 0
        self.region = None
        self.fit: dict[str, float] = {}
        self.fit_path = os.path.join(folder, slug + "__fit.json")

    def ready_to_load(self):
        return os.path.exists(self.model_path) and os.path.getsize(self.model_path) == MODEL_SIZE

    def load(self):
        if self.net is None:
            self.net = MobileNet(self.model_path)

    def describe(self, crop_img: Image.Image) -> np.ndarray:
        """What the classifier sees: network features plus the edge-direction grid."""
        return np.concatenate([self.net.features(crop_img), edge_grid(crop_img) * EDGE_WEIGHT])

    def _load_cache(self, region):
        try:
            z = np.load(self.cache_path, allow_pickle=False)
            meta = json.loads(str(z["meta"]))
            if meta.get("v") != CACHE_VERSION or meta.get("region") != list(region):
                return {}
            return {k: z[k] for k in meta["keys"]}
        except Exception:
            return {}

    def _save_cache(self, cache, region):
        keys = sorted(cache)
        meta = json.dumps({"v": CACHE_VERSION, "region": list(region), "keys": keys})
        tmp = self.cache_path + ".tmp.npz"
        np.savez(tmp, meta=np.array(meta), **{k: cache[k] for k in keys})
        os.replace(tmp, self.cache_path)

    def train(self, pictures, region):
        """pictures: list of (key, full-frame path, is_open). Returns number of pictures used."""
        self.load()
        cache = self._load_cache(region)
        fresh = {}
        X, y = [], []
        for key, path, is_open in pictures:
            if key not in cache:
                img = Image.open(path).convert("RGB")
                feats = [self.describe(crop(img, region))]
                seed = int(hashlib.md5(key.encode()).hexdigest()[:8], 16)
                feats += [self.describe(c) for c in augmented_crops(img, region, seed)]
                cache[key] = np.stack(feats).astype(np.float32)
            fresh[key] = cache[key]
            X.append(cache[key]); y += [1 if is_open else 0] * len(cache[key])
        self._save_cache(fresh, region)
        labels = [p[2] for p in pictures]
        if not X or all(labels) or not any(labels):
            self.w = None
            self.trained_on = 0
            return 0
        self.w, self.b = train_logreg(np.concatenate(X), np.array(y, np.float64))
        self.region = list(region)
        self.trained_on = len(pictures)
        self._fit_check(pictures, X)
        return len(pictures)

    def _fit_check(self, pictures, X):
        """For each saved picture: how sure a model trained WITHOUT it is of its label (0-100)."""
        fit = {}
        labels = np.array([1.0 if p[2] else 0.0 for p in pictures])
        for i, (key, _path, is_open) in enumerate(pictures):
            rest = [j for j in range(len(pictures)) if j != i]
            if labels[rest].min() == labels[rest].max():
                continue
            Xr = np.concatenate([X[j] for j in rest])
            yr = np.concatenate([np.full(len(X[j]), labels[j]) for j in rest])
            w, b = train_logreg(Xr, yr, iters=25)
            p = 1 / (1 + np.exp(-max(-30.0, min(30.0, float(X[i][0] @ w + b)))))
            fit[key] = round(100 * (p if is_open else 1 - p), 1)
        self.fit = fit
        tmp = self.fit_path + ".tmp"
        with open(tmp, "w") as f:
            json.dump(fit, f)
        os.replace(tmp, self.fit_path)

    def predict(self, img: Image.Image, region):
        """Probability (0..1) that the gate is open, or None if not trained."""
        if self.w is None or self.net is None:
            return None
        f = self.describe(crop(img.convert("RGB"), region))
        z = float(f @ self.w + self.b)
        return 1 / (1 + np.exp(-max(-30.0, min(30.0, z))))
