/*
 * Timer Tile – more-info add-on
 * Adds a row of timer presets to Home Assistant's standard "more info"
 * pop-up for lights, switches, fans and input_booleans.
 * Uses the same server script (script.timer_tile) as the Timer Tile card.
 *
 * Unofficial: it inserts itself into HA's own dialog. If a future HA update
 * changes that dialog, the row just stops appearing; nothing else breaks.
 *
 * Enabled per dashboard by a timer-tile-card with  more_info_timers: true
 * (or set window.timerTileMoreInfo = { everywhere: true } to enable it on all).
 */
(function () {
  if (window.__timerTileMoreInfoLoaded) return;
  window.__timerTileMoreInfoLoaded = true;

  var VERSION = "0.2.0";
  var STORE_KEY = "timer-tile-card-timers";
  var DOMAINS = ["light", "switch", "fan", "input_boolean", "climate"];
  function isOn(st) { return !!st && ["off", "unavailable", "unknown"].indexOf(st.state) === -1; }
  var SCRIPT = "script.timer_tile";
  var PRESETS = (window.timerTileMoreInfo && window.timerTileMoreInfo.presets) || [10, 20, 30, 60];

  window.timerTileMoreInfo = window.timerTileMoreInfo || {};
  var cfg = window.timerTileMoreInfo;
  cfg.paths = cfg.paths || new Set();
  ["timer-test"].forEach(function (p) { cfg.paths.add(p); });

  function loadTimers() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch (e) { return {}; }
  }
  function saveTimers(t) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(t)); } catch (e) {}
  }
  function label(m) {
    if (m < 1) return Math.round(m * 60) + "s";
    if (m < 60) return m + "m";
    var h = Math.floor(m / 60), r = m % 60;
    return r ? h + "h " + r + "m" : h + "h";
  }
  function remaining(ms) {
    var t = Math.max(0, Math.ceil(ms / 1000));
    var h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    var p = function (n) { return String(n).padStart(2, "0"); };
    return h ? h + ":" + p(m) + ":" + p(s) : m + ":" + p(s);
  }
  function haRoot() { return document.querySelector("home-assistant"); }
  function getHass() { var h = haRoot(); return h && h.hass; }

  function enabledHere() {
    if (cfg.everywhere) return true;
    var dash = location.pathname.split("/")[1] || "";
    return cfg.paths.has(dash);
  }

  /* ------------------------------------------------------------------ */

  class TimerTileMoreInfo extends HTMLElement {
    connectedCallback() {
      if (!this.shadowRoot) this._build();
      this._tick = setInterval(this._update.bind(this), 1000);
      this._subscribe();
      this._update();
    }
    disconnectedCallback() {
      clearInterval(this._tick);
      (this._unsubs || []).forEach(function (u) { try { u(); } catch (e) {} });
      this._unsubs = null;
    }
    _subscribe() {
      var hass = getHass(), self = this;
      if (!hass || !hass.connection) return;
      this._unsubs = [];
      ["timer_tile_started", "timer_tile_cancel", "timer_tile_finished"].forEach(function (type) {
        hass.connection.subscribeEvents(function (ev) {
          var d = ev.data || {};
          if (d.device !== self.entityId) return;
          var t = loadTimers();
          if (ev.event_type === "timer_tile_started") t[d.device] = { ends: d.ends, minutes: Number(d.minutes) };
          else delete t[d.device];
          saveTimers(t);
          self._update();
        }, type).then(function (u) {
          if (self._unsubs) self._unsubs.push(u); else u();
        }).catch(function () {});
      });
    }
    _build() {
      var root = this.attachShadow({ mode: "open" });
      root.innerHTML =
        "<style>" +
        ":host{display:block;width:100%;max-width:344px;margin:8px auto 0;}" +
        ".title{display:flex;align-items:center;justify-content:center;gap:6px;font-size:14px;font-weight:500;" +
        "color:var(--secondary-text-color);margin-bottom:10px;min-height:20px;}" +
        ".title ha-icon{--mdc-icon-size:18px;}" +
        ".title .left{color:var(--primary-text-color);font-variant-numeric:tabular-nums;}" +
        ".row{display:flex;gap:12px;justify-content:center;}" +
        "button{flex:1;max-width:76px;height:48px;border:none;border-radius:24px;font:inherit;font-size:15px;font-weight:500;" +
        "cursor:pointer;color:var(--primary-text-color);" +
        "background:var(--ha-color-fill-neutral-normal-resting, rgba(127,127,127,0.18));" +
        "transition:background-color 150ms ease-in-out,color 150ms ease-in-out;-webkit-tap-highlight-color:transparent;}" +
        "button:hover{background:var(--ha-color-fill-neutral-normal-hover, rgba(127,127,127,0.28));}" +
        "button.active{background:var(--tt-color);color:var(--text-primary-color,#fff);}" +
        "button:disabled{opacity:0.4;cursor:default;}" +
        "</style>" +
        "<div class='title'><ha-icon icon='mdi:timer-outline'></ha-icon><span class='text'>Turn on for</span></div>" +
        "<div class='row'></div>";
      this._text = root.querySelector(".text");
      var row = root.querySelector(".row"), self = this;
      this._buttons = PRESETS.map(function (m) {
        var b = document.createElement("button");
        b.textContent = label(m);
        b.addEventListener("click", function () { self._press(m); });
        row.appendChild(b);
        return { m: m, el: b };
      });
    }
    _active() {
      var hass = getHass();
      var st = hass && hass.states[this.entityId];
      var t = loadTimers(), cur = t[this.entityId];
      if (!cur) return null;
      var ends = Date.parse(cur.ends);
      if (!isOn(st) || isNaN(ends) || ends <= Date.now()) {
        delete t[this.entityId]; saveTimers(t); return null;
      }
      return { ends: ends, minutes: Number(cur.minutes) };
    }
    _press(m) {
      var hass = getHass(); if (!hass) return;
      var t = loadTimers(), cur = this._active(), minutes = m;
      if (cur && cur.minutes === m) { delete t[this.entityId]; minutes = 0; }
      else t[this.entityId] = { ends: new Date(Date.now() + m * 60000).toISOString(), minutes: m };
      saveTimers(t);
      hass.callService("script", "turn_on", {
        entity_id: SCRIPT, variables: { device: this.entityId, minutes: minutes }
      });
      this._update();
    }
    _update() {
      if (!this._buttons) return;
      var hass = getHass(); if (!hass) return;
      var st = hass.states[this.entityId];
      var unavailable = !st || st.state === "unavailable" || st.state === "unknown";
      var noScript = !hass.states[SCRIPT];
      var act = this._active();
      var color = "var(--primary-color)";
      if (st && st.attributes && Array.isArray(st.attributes.rgb_color)) color = "rgb(" + st.attributes.rgb_color.join(",") + ")";
      else if (st && this.entityId.split(".")[0] === "climate") {
        color = "var(--state-climate-" + st.state + "-color, var(--state-climate-heat_cool-color, var(--amber-color, #ffc107)))";
      }
      else if (st) {
        var d = this.entityId.split(".")[0];
        color = "var(--state-" + d + "-active-color, " + (d === "fan" ? "var(--cyan-color, #00bcd4)" : "var(--amber-color, #ffc107)") + ")";
      }
      this.style.setProperty("--tt-color", color);
      if (noScript) {
        this._text.textContent = "Timer script (" + SCRIPT + ") not found";
      } else if (act) {
        this._text.innerHTML = "";
        this._text.append("Turns off in ");
        var s = document.createElement("span");
        s.className = "left";
        s.textContent = remaining(act.ends - Date.now());
        this._text.append(s);
      } else {
        this._text.textContent = "Turn on for";
      }
      this._buttons.forEach(function (b) {
        var on = !!act && act.minutes === b.m;
        b.el.disabled = unavailable || noScript;
        b.el.classList.toggle("active", on);
        b.el.title = on ? "Cancel timer (leaves it on)" : "Turn on for " + label(b.m);
      });
    }
  }
  if (!customElements.get("timer-tile-more-info")) {
    customElements.define("timer-tile-more-info", TimerTileMoreInfo);
  }

  /* ---------------- find the open dialog and add the row ---------------- */

  function inject() {
    try {
      var ha = haRoot();
      var dlg = ha && ha.shadowRoot && ha.shadowRoot.querySelector("ha-more-info-dialog");
      var info = dlg && dlg.shadowRoot && dlg.shadowRoot.querySelector("ha-more-info-info");
      var content = info && info.shadowRoot && info.shadowRoot.querySelector("more-info-content");
      if (!content) return;
      var croot = content.shadowRoot || content;
      var inner = croot.firstElementChild;
      if (!inner || !inner.shadowRoot) return;
      var entityId = dlg.entityId || (dlg._entityId) ||
        new URLSearchParams(location.search).get("more-info-entity-id");
      if (!entityId) return;
      var existing = inner.shadowRoot.querySelector("timer-tile-more-info");
      var wanted = enabledHere() && DOMAINS.indexOf(entityId.split(".")[0]) !== -1;
      if (!wanted) { if (existing) existing.remove(); return; }
      if (existing) {
        if (existing.entityId !== entityId) { existing.entityId = entityId; existing._update(); }
        return;
      }
      var controls = null;
      if (entityId.split(".")[0] === "climate") {
        controls = Array.prototype.find.call(inner.shadowRoot.children, function (c) { return c.tagName === "HA-MORE-INFO-CONTROL-SELECT-CONTAINER"; }) || null;
      }
      controls = controls || inner.shadowRoot.querySelector("div.controls");
      if (!controls) return;
      var el = document.createElement("timer-tile-more-info");
      el.entityId = entityId;
      controls.after(el);
    } catch (e) {
      /* dialog layout changed – do nothing */
    }
  }

  setInterval(inject, 400);
  console.info("%c TIMER-TILE-MORE-INFO %c v" + VERSION + " ",
    "color:white;background:#ff9800;font-weight:700;",
    "color:#ff9800;background:white;font-weight:700;");
})();
