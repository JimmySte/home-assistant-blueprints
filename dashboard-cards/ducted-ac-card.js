/*
 * Ducted AC Card for Home Assistant
 * One card for a ducted system: power, mode, temperature, fan speed,
 * every zone (closed / open / auto + zone temperature) and run timers.
 *
 *   type: custom:ducted-ac-card
 *   entity: climate.izone_controller_000110201
 *   name: Ducted AC
 *   zones:                        # optional, defaults below
 *     - entity: climate.livingbath
 *       name: Living / Kitchen
 *     - climate.bed_1
 *   timers: [30, 60, 120, 180]    # minutes, [] to hide
 *   compact: true                 # smaller layout
 */
(function () {
  var VERSION = "1.2.5";
  var STORE_KEY = "timer-tile-card-timers";

  var DEFAULTS = {
    entity: "climate.izone_controller_000110201",
    name: "Ducted AC",
    zones: [
      { entity: "climate.livingbath", name: "Living / Kitchen" },
      { entity: "climate.bed_1", name: "Master" },
      { entity: "climate.bed_2", name: "Guest" },
      { entity: "climate.bed_3", name: "Study" }
    ],
    timers: [30, 60, 120, 180],
    script: "script.timer_tile"
  };

  var MODES = {
    cool: { label: "Cool", icon: "mdi:snowflake", color: "var(--state-climate-cool-color, #2b9af9)" },
    heat: { label: "Heat", icon: "mdi:fire", color: "var(--state-climate-heat-color, #ff8100)" },
    heat_cool: { label: "Auto", icon: "mdi:sun-snowflake-variant", color: "var(--state-climate-heat_cool-color, #008000)" },
    fan_only: { label: "Fan", icon: "mdi:fan", color: "var(--state-climate-fan_only-color, #8a8a8a)" },
    dry: { label: "Dry", icon: "mdi:water-percent", color: "var(--state-climate-dry-color, #efbd07)" },
    off: { label: "Off", icon: "mdi:power", color: "var(--state-inactive-color, #8a8a8a)" }
  };
  var FAN_LABELS = { low: "Low", medium: "Med", high: "High", auto: "Auto", quiet: "Quiet", top: "Top" };
  var ZONE_MODES = [
    { mode: "off", label: "Closed" },
    { mode: "fan_only", label: "Open" },
    { mode: "heat_cool", label: "Auto" }
  ];

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function fmtT(v) {
    if (v === null || v === undefined || isNaN(Number(v))) return "–";
    return Number(v).toFixed(1);
  }
  function timerLabel(m) {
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
  function loadTimers() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch (e) { return {}; }
  }
  function saveTimers(t) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(t)); } catch (e) {}
  }

  class DuctedAcCard extends HTMLElement {
    static getStubConfig() {
      return {};
    }

    setConfig(config) {
      var c = Object.assign({}, DEFAULTS, config || {});
      c.zones = (c.zones || []).map(function (z) {
        return typeof z === "string" ? { entity: z } : z;
      });
      c.timers = (c.timers || []).map(Number).filter(function (n) { return n > 0; });
      this._config = c;
      this._built = false;
      this._pending = {};
      if (this._hass) { this._build(); this._update(); }
    }

    set hass(hass) {
      this._hass = hass;
      if (!this._built) this._build();
      if (!this._unsubs && this.isConnected) this._subscribe();
      this._update();
    }

    connectedCallback() {
      var self = this;
      if (!this._tick) this._tick = setInterval(function () { self._update(); }, 1000);
      if (this._hass && !this._unsubs) this._subscribe();
    }

    disconnectedCallback() {
      clearInterval(this._tick);
      this._tick = null;
      (this._unsubs || []).forEach(function (u) { try { u(); } catch (e) {} });
      this._unsubs = null;
    }

    getCardSize() { return 8; }
    getGridOptions() { return { columns: 12, min_columns: 6, rows: "auto" }; }

    /* ---------------- timer events ---------------- */

    _subscribe() {
      var self = this, conn = this._hass && this._hass.connection;
      if (!conn) return;
      this._unsubs = [];
      ["timer_tile_started", "timer_tile_cancel", "timer_tile_finished"].forEach(function (type) {
        conn.subscribeEvents(function (ev) {
          var d = ev.data || {};
          if (d.device !== self._config.entity) return;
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

    _activeTimer(st) {
      var t = loadTimers(), cur = t[this._config.entity];
      if (!cur) return null;
      var ends = Date.parse(cur.ends);
      if (!st || st.state === "off" || isNaN(ends) || ends <= Date.now()) {
        delete t[this._config.entity]; saveTimers(t); return null;
      }
      return { ends: ends, minutes: Number(cur.minutes) };
    }

    /* ---------------- actions ---------------- */

    _call(domain, service, data) {
      return this._hass.callService(domain, service, data);
    }

    _setTemp(entity, current, delta, attrs) {
      var self = this;
      var step = Number(attrs.target_temp_step) || 0.5;
      var min = Number(attrs.min_temp), max = Number(attrs.max_temp);
      var base = this._pending[entity] !== undefined ? this._pending[entity].value : Number(current);
      if (isNaN(base)) return;
      var v = Math.round((base + delta * step) / step) * step;
      if (!isNaN(min)) v = Math.max(min, v);
      if (!isNaN(max)) v = Math.min(max, v);
      clearTimeout((this._pending[entity] || {}).timer);
      this._pending[entity] = {
        value: v,
        timer: setTimeout(function () {
          self._call("climate", "set_temperature", { entity_id: entity, temperature: v });
          setTimeout(function () { delete self._pending[entity]; self._update(); }, 4000);
        }, 700)
      };
      this._update();
    }

    _onTimer(minutes) {
      var entity = this._config.entity;
      var t = loadTimers();
      var st = this._hass.states[entity];
      var cur = this._activeTimer(st);
      var send = minutes;
      if (cur && cur.minutes === minutes) { delete t[entity]; send = 0; }
      else t[entity] = { ends: new Date(Date.now() + minutes * 60000).toISOString(), minutes: minutes };
      saveTimers(t);
      this._call("script", "turn_on", {
        entity_id: this._config.script,
        variables: { device: entity, minutes: send }
      });
      this._update();
    }

    _moreInfo(entityId) {
      this.dispatchEvent(new CustomEvent("hass-more-info", {
        detail: { entityId: entityId }, bubbles: true, composed: true
      }));
    }

    /* ---------------- build ---------------- */

    _build() {
      if (!this.shadowRoot) this.attachShadow({ mode: "open" });
      var c = this._config, self = this, h = this._hass;
      var main = h && h.states[c.entity];
      var attrs = main ? main.attributes : {};
      var modes = (attrs.hvac_modes || ["off", "cool", "heat", "heat_cool", "fan_only", "dry"]).filter(function (m) { return m !== "off" && MODES[m]; });
      var fans = attrs.fan_modes || [];

      var modeHtml = modes.map(function (m) {
        return "<button class='chip mode' data-mode='" + m + "' style='--mc:" + MODES[m].color + "'>" +
          "<ha-icon icon='" + MODES[m].icon + "'></ha-icon>" + MODES[m].label + "</button>";
      }).join("");
      var fanHtml = fans.map(function (f) {
        return "<button class='chip fan' data-fan='" + esc(f) + "'>" + esc(FAN_LABELS[f] || f) + "</button>";
      }).join("");
      var zoneHtml = c.zones.map(function (z, i) {
        return "<div class='zone' data-i='" + i + "'>" +
          "<div class='zinfo' role='button' tabindex='0'><div class='zname'></div><div class='ztemp'></div></div>" +
          "<div class='zctl'>" +
          "<div class='seg'></div>" +
          "<div class='zset'><button class='mini minus' aria-label='Lower'>&minus;</button>" +
          "<span class='zval'></span><button class='mini plus' aria-label='Raise'>+</button></div>" +
          "</div></div>";
      }).join("");
      var timerHtml = c.timers.map(function (m) {
        return "<button class='chip timer' data-min='" + m + "'>" + timerLabel(m) + "</button>";
      }).join("");

      if (c.compact) { this._buildCompact(modes, fans); return; }
      this._compact = false;

      this.shadowRoot.innerHTML =
        "<style>" +
        ":host{display:block;--mc:var(--state-inactive-color,#8a8a8a);}" +
        "ha-card{padding:16px;box-sizing:border-box;}" +
        "button{font:inherit;color:inherit;border:none;cursor:pointer;-webkit-tap-highlight-color:transparent;}" +
        ".top{display:flex;align-items:center;gap:12px;}" +
        ".ticon{position:relative;width:42px;height:42px;border-radius:50%;display:flex;align-items:center;justify-content:center;color:var(--mc);flex:none;cursor:pointer;}" +
        ".ticon::before{content:'';position:absolute;inset:0;border-radius:50%;background:var(--mc);opacity:0.2;}" +
        ".ticon ha-icon{position:relative;}" +
        ".titles{flex:1;min-width:0;cursor:pointer;}" +
        ".name{font-size:16px;font-weight:500;}" +
        ".status{font-size:12px;color:var(--secondary-text-color);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}" +
        ".status .left{color:var(--primary-text-color);font-variant-numeric:tabular-nums;}" +
        ".power{width:44px;height:44px;border-radius:50%;display:flex;align-items:center;justify-content:center;" +
        "background:var(--ha-color-fill-neutral-normal-resting, rgba(127,127,127,0.18));flex:none;}" +
        ".power.on{background:var(--mc);color:var(--text-primary-color,#fff);}" +
        ".setpoint{display:flex;align-items:center;justify-content:center;gap:22px;margin:14px 0 4px;}" +
        ".round{width:44px;height:44px;border-radius:50%;font-size:24px;line-height:1;background:transparent;" +
        "border:1px solid var(--divider-color, rgba(127,127,127,0.4));}" +
        ".round:active,.mini:active,.chip:active{transform:scale(0.96);}" +
        ".big{font-size:40px;font-weight:400;font-variant-numeric:tabular-nums;min-width:120px;text-align:center;}" +
        ".big small{font-size:18px;color:var(--secondary-text-color);margin-left:2px;}" +
        ".sub{text-align:center;font-size:12px;color:var(--secondary-text-color);margin-bottom:12px;}" +
        ".off .big,.off .round{opacity:0.45;}" +
        ".label{font-size:11px;font-weight:500;letter-spacing:0.6px;text-transform:uppercase;color:var(--secondary-text-color);margin:14px 2px 6px;}" +
        ".chips{display:flex;flex-wrap:wrap;gap:8px;}" +
        ".chip{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:36px;padding:0 14px;border-radius:18px;font-size:13px;font-weight:500;" +
        "background:var(--ha-color-fill-neutral-normal-resting, rgba(127,127,127,0.18));transition:background-color 150ms,color 150ms;}" +
        ".chip ha-icon{--mdc-icon-size:18px;}" +
        ".chips.modes .chip{flex:1;min-width:64px;}" +
        ".chips.fans .chip,.chips.timers .chip{flex:1;}" +
        ".chip.mode.active{background:var(--mc);color:var(--text-primary-color,#fff);}" +
        ".chip.fan.active,.chip.timer.active{background:var(--mc);color:var(--text-primary-color,#fff);}" +
        ".off .chip.fan.active{background:var(--ha-color-fill-neutral-loud-resting, rgba(127,127,127,0.45));}" +
        ".zones{display:flex;flex-direction:column;gap:6px;}" +
        ".zone{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 10px;border-radius:12px;" +
        "background:var(--ha-color-fill-neutral-quiet-resting, rgba(127,127,127,0.08));}" +
        ".zinfo{flex:1;min-width:100px;cursor:pointer;}" +
        ".zname{font-size:14px;font-weight:500;}" +
        ".ztemp{font-size:12px;color:var(--secondary-text-color);}" +
        ".zctl{display:flex;align-items:center;gap:10px;margin-left:auto;}" +
        ".seg{display:flex;border-radius:16px;overflow:hidden;background:var(--ha-color-fill-neutral-normal-resting, rgba(127,127,127,0.18));}" +
        ".seg button{height:32px;padding:0 12px;font-size:12px;font-weight:500;background:transparent;}" +
        ".seg button.active{background:var(--zc, var(--mc));color:var(--text-primary-color,#fff);border-radius:16px;}" +
        ".seg button.active[data-mode=off]{background:var(--ha-color-fill-neutral-loud-resting, rgba(127,127,127,0.55));}" +
        ".zset{display:flex;align-items:center;gap:6px;}" +
        ".zset[hidden]{display:none;}" +
        ".mini{width:30px;height:30px;border-radius:50%;font-size:18px;line-height:1;background:transparent;" +
        "border:1px solid var(--divider-color, rgba(127,127,127,0.4));}" +
        ".zval{min-width:40px;text-align:center;font-size:14px;font-weight:500;font-variant-numeric:tabular-nums;}" +
        ".warn{font-size:12px;color:var(--warning-color,#ffa600);margin-top:8px;}" +
        ".warn[hidden]{display:none;}" +
        "</style>" +
        "<ha-card>" +
        "<div class='top'>" +
        "<div class='ticon'><ha-icon icon='mdi:hvac'></ha-icon></div>" +
        "<div class='titles'><div class='name'>" + esc(c.name) + "</div><div class='status'></div></div>" +
        "<button class='power' aria-label='Power'><ha-icon icon='mdi:power'></ha-icon></button>" +
        "</div>" +
        "<div class='setpoint'><button class='round tminus' aria-label='Lower'>&minus;</button>" +
        "<div class='big'></div><button class='round tplus' aria-label='Raise'>+</button></div>" +
        "<div class='sub'></div>" +
        (modeHtml ? "<div class='label'>Mode</div><div class='chips modes'>" + modeHtml + "</div>" : "") +
        (fanHtml ? "<div class='label'>Fan</div><div class='chips fans'>" + fanHtml + "</div>" : "") +
        (zoneHtml ? "<div class='label'>Zones</div><div class='zones'>" + zoneHtml + "</div>" +
          "<div class='warn' hidden>All zones are closed – open at least one zone for air to flow.</div>" : "") +
        (timerHtml ? "<div class='label timerlabel'>Run for</div><div class='chips timers'>" + timerHtml + "</div>" : "") +
        "</ha-card>";

      var r = this.shadowRoot;
      this._els = {
        card: r.querySelector("ha-card"),
        status: r.querySelector(".status"),
        power: r.querySelector(".power"),
        big: r.querySelector(".big"),
        sub: r.querySelector(".sub"),
        warn: r.querySelector(".warn"),
        timerLabel: r.querySelector(".timerlabel")
      };

      r.querySelector(".ticon").addEventListener("click", function () { self._moreInfo(c.entity); });
      r.querySelector(".titles").addEventListener("click", function () { self._moreInfo(c.entity); });
      this._els.power.addEventListener("click", function () {
        var st = self._hass.states[c.entity];
        self._call("climate", st && st.state !== "off" ? "turn_off" : "turn_on", { entity_id: c.entity });
      });
      r.querySelector(".tminus").addEventListener("click", function () {
        var st = self._hass.states[c.entity]; if (st) self._setTemp(c.entity, st.attributes.temperature, -1, st.attributes);
      });
      r.querySelector(".tplus").addEventListener("click", function () {
        var st = self._hass.states[c.entity]; if (st) self._setTemp(c.entity, st.attributes.temperature, 1, st.attributes);
      });
      r.querySelectorAll(".chip.mode").forEach(function (b) {
        b.addEventListener("click", function () {
          self._call("climate", "set_hvac_mode", { entity_id: c.entity, hvac_mode: b.getAttribute("data-mode") });
        });
      });
      r.querySelectorAll(".chip.fan").forEach(function (b) {
        b.addEventListener("click", function () {
          self._call("climate", "set_fan_mode", { entity_id: c.entity, fan_mode: b.getAttribute("data-fan") });
        });
      });
      r.querySelectorAll(".chip.timer").forEach(function (b) {
        b.addEventListener("click", function () { self._onTimer(Number(b.getAttribute("data-min"))); });
      });

      this._zones = [];
      r.querySelectorAll(".zone").forEach(function (row) {
        var z = c.zones[Number(row.getAttribute("data-i"))];
        var zst = h && h.states[z.entity];
        var zmodes = zst ? zst.attributes.hvac_modes || [] : [];
        var canTemp = zmodes.indexOf("heat_cool") !== -1;
        var seg = row.querySelector(".seg");
        var segBtns = ZONE_MODES.filter(function (m) {
          if (m.mode === "heat_cool") return canTemp && zmodes.indexOf("heat_cool") !== -1;
          return zmodes.indexOf(m.mode) !== -1;
        }).map(function (m) {
          var b = document.createElement("button");
          b.textContent = m.label;
          b.setAttribute("data-mode", m.mode);
          b.addEventListener("click", function () {
            self._call("climate", "set_hvac_mode", { entity_id: z.entity, hvac_mode: m.mode });
          });
          seg.appendChild(b);
          return b;
        });
        row.querySelector(".zinfo").addEventListener("click", function () { self._moreInfo(z.entity); });
        row.querySelector(".minus").addEventListener("click", function () {
          var s = self._hass.states[z.entity]; if (s) self._setTemp(z.entity, s.attributes.temperature, -1, s.attributes);
        });
        row.querySelector(".plus").addEventListener("click", function () {
          var s = self._hass.states[z.entity]; if (s) self._setTemp(z.entity, s.attributes.temperature, 1, s.attributes);
        });
        self._zones.push({
          cfg: z, row: row, segBtns: segBtns, canTemp: canTemp,
          name: row.querySelector(".zname"), temp: row.querySelector(".ztemp"),
          set: row.querySelector(".zset"), val: row.querySelector(".zval")
        });
      });

      this._built = !!main;
    }

    _buildCompact(modes, fans) {
      var c = this._config, self = this, h = this._hass, r = this.shadowRoot;
      var modeHtml = modes.map(function (m) {
        return "<button class='chip mode' data-mode='" + m + "' style='--mc:" + MODES[m].color + "'>" +
          "<ha-icon icon='" + MODES[m].icon + "'></ha-icon>" + MODES[m].label + "</button>";
      }).join("");
      var zoneHtml = c.zones.map(function (z, i) {
        return "<div class='zone' data-i='" + i + "'>" +
          "<div class='zinfo' role='button' tabindex='0'><div class='zname'></div><div class='ztemp'></div></div>" +
          "<div class='zctl'><div class='seg'></div>" +
          "<div class='zset'><button class='mini minus' aria-label='Lower'>&minus;</button>" +
          "<span class='zval'></span><button class='mini plus' aria-label='Raise'>+</button></div>" +
          "</div></div>";
      }).join("");
      var timerHtml = c.timers.map(function (m) {
        return "<button class='chip timer' data-min='" + m + "'>" + timerLabel(m) + "</button>";
      }).join("");
      r.innerHTML =
        "<style>" +
        ":host{display:block;--mc:var(--state-inactive-color,#8a8a8a);}" +
        "ha-card{padding:12px;box-sizing:border-box;}" +
        "button{font:inherit;color:inherit;border:none;cursor:pointer;-webkit-tap-highlight-color:transparent;}" +
        ".crow{display:flex;align-items:center;gap:10px;}" +
        ".ticon{position:relative;width:38px;height:38px;border-radius:50%;display:flex;align-items:center;justify-content:center;color:var(--mc);flex:none;cursor:pointer;}" +
        ".ticon::before{content:'';position:absolute;inset:0;border-radius:50%;background:var(--mc);opacity:0.2;}" +
        ".ticon ha-icon{position:relative;--mdc-icon-size:22px;}" +
        ".titles{flex:1;min-width:0;cursor:pointer;}" +
        ".name{font-size:14px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}" +
        ".status{font-size:12px;color:var(--secondary-text-color);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}" +
        ".status .left{color:var(--primary-text-color);font-variant-numeric:tabular-nums;}" +
        ".cset{display:flex;align-items:center;gap:4px;flex:none;}" +
        ".mini{width:30px;height:30px;border-radius:50%;font-size:18px;line-height:1;background:transparent;flex:none;" +
        "border:1px solid var(--divider-color, rgba(127,127,127,0.4));}" +
        ".big{font-size:20px;font-weight:500;min-width:58px;text-align:center;font-variant-numeric:tabular-nums;}" +
        ".big small{font-size:11px;color:var(--secondary-text-color);margin-left:1px;}" +
        ".off .big,.off .mini.t{opacity:0.45;}" +
        ".power{width:38px;height:38px;border-radius:50%;display:flex;align-items:center;justify-content:center;flex:none;" +
        "background:var(--ha-color-fill-neutral-normal-resting, rgba(127,127,127,0.18));}" +
        ".power ha-icon{--mdc-icon-size:20px;}" +
        ".power.on{background:var(--mc);color:var(--text-primary-color,#fff);}" +
        ".chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;}" +
        ".chip{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:32px;padding:0 10px;border-radius:16px;font-size:12px;font-weight:500;" +
        "background:var(--ha-color-fill-neutral-normal-resting, rgba(127,127,127,0.18));transition:background-color 150ms,color 150ms;}" +
        ".chip ha-icon{--mdc-icon-size:17px;}" +
        ".chips.modes .chip{flex:1;min-width:66px;}" +
        ".chip.mode.active,.chip.timer.active{background:var(--mc);color:var(--text-primary-color,#fff);}" +
        ".zones{display:flex;flex-direction:column;gap:4px;margin-top:10px;}" +
        ".zone{display:flex;align-items:center;gap:6px;flex-wrap:nowrap;padding:5px 6px 5px 10px;border-radius:12px;" +
        "background:var(--ha-color-fill-neutral-quiet-resting, rgba(127,127,127,0.08));}" +
        ".zinfo{flex:1;min-width:0;cursor:pointer;display:flex;flex-direction:column;}" +
        ".zname{font-size:13px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}" +
        ".ztemp{font-size:11px;color:var(--secondary-text-color);white-space:nowrap;}" +
        ".zctl{display:flex;align-items:center;gap:4px;margin-left:auto;flex:none;}" +
        ".seg{display:flex;border-radius:15px;overflow:hidden;background:var(--ha-color-fill-neutral-normal-resting, rgba(127,127,127,0.18));}" +
        ".seg button{height:30px;padding:0 9px;font-size:12px;font-weight:500;background:transparent;}" +
        ".seg button.active{background:var(--zc, var(--mc));color:var(--text-primary-color,#fff);border-radius:15px;}" +
        ".seg button.active[data-mode=off]{background:var(--ha-color-fill-neutral-loud-resting, rgba(127,127,127,0.55));}" +
        ".zset{display:flex;align-items:center;gap:4px;}" +
        ".zset[hidden]{display:none;}" +
        ".zset .mini{width:28px;height:28px;font-size:16px;}" +
        ".zval{min-width:36px;text-align:center;font-size:13px;font-weight:500;font-variant-numeric:tabular-nums;}" +
        ".brow{display:flex;align-items:center;gap:6px;margin-top:10px;flex-wrap:wrap;}" +
        ".brow .lbl{font-size:11px;font-weight:500;letter-spacing:0.5px;text-transform:uppercase;color:var(--secondary-text-color);margin:0 2px 0 6px;}" +
        ".brow .timer{flex:1;min-width:44px;}" +
        ".fancycle{min-width:78px;}" +
        ".mini:active,.chip:active,.seg button:active{transform:scale(0.96);}" +
        ".warn{font-size:11px;color:var(--warning-color,#ffa600);margin-top:6px;}" +
        ".warn[hidden]{display:none;}" +
        ":host{container-type:inline-size;}" +
        "@container (max-width: 400px){" +
        ".chips{gap:4px;}.chips.modes .chip{min-width:0;padding:0 5px;gap:3px;font-size:11px;}.chips.modes .chip ha-icon{--mdc-icon-size:15px;}" +
        ".seg button{padding:0 7px;font-size:11px;}.zset .mini{width:26px;height:26px;font-size:15px;}.zval{min-width:32px;font-size:12px;}" +
        ".zone{gap:4px;padding:4px 4px 4px 8px;}.brow{gap:4px;}.brow .lbl{margin:0 0 0 2px;font-size:10px;}.fancycle{min-width:64px;}.brow .timer{min-width:36px;padding:0 6px;}" +
        ".big{font-size:18px;min-width:50px;}.crow{gap:8px;}" +
        ".zones{gap:3px;margin-top:8px;}.zone{padding:2px 4px 2px 8px;}.seg button{height:28px;}.zname{font-size:12px;}.ztemp{font-size:10px;}" +
        ".chips{margin-top:8px;}.brow{margin-top:8px;}" +
        "}" +
        "</style>" +
        "<ha-card>" +
        "<div class='crow'>" +
        "<div class='ticon'><ha-icon icon='mdi:hvac'></ha-icon></div>" +
        "<div class='titles'><div class='name'>" + esc(c.name) + "</div><div class='status'></div></div>" +
        "<div class='cset'><button class='mini t tminus' aria-label='Lower'>&minus;</button><div class='big'></div>" +
        "<button class='mini t tplus' aria-label='Raise'>+</button></div>" +
        "<button class='power' aria-label='Power'><ha-icon icon='mdi:power'></ha-icon></button>" +
        "</div>" +
        (modeHtml ? "<div class='chips modes'>" + modeHtml + "</div>" : "") +
        (zoneHtml ? "<div class='zones'>" + zoneHtml + "</div><div class='warn' hidden>All zones are closed – open at least one for air to flow.</div>" : "") +
        "<div class='brow'>" +
        (fans.length ? "<button class='chip fancycle' title='Fan speed – tap to change'><ha-icon icon='mdi:fan'></ha-icon><span></span></button>" : "") +
        (timerHtml ? "<span class='lbl'>Run for</span>" + timerHtml : "") +
        "</div>" +
        "</ha-card>";

      this._els = {
        card: r.querySelector("ha-card"),
        status: r.querySelector(".status"),
        power: r.querySelector(".power"),
        big: r.querySelector(".big"),
        sub: null,
        warn: r.querySelector(".warn"),
        fan: r.querySelector(".fancycle")
      };
      r.querySelector(".ticon").addEventListener("click", function () { self._moreInfo(c.entity); });
      r.querySelector(".titles").addEventListener("click", function () { self._moreInfo(c.entity); });
      this._els.power.addEventListener("click", function () {
        var st = self._hass.states[c.entity];
        self._call("climate", st && st.state !== "off" ? "turn_off" : "turn_on", { entity_id: c.entity });
      });
      r.querySelector(".tminus").addEventListener("click", function () {
        var st = self._hass.states[c.entity]; if (st) self._setTemp(c.entity, st.attributes.temperature, -1, st.attributes);
      });
      r.querySelector(".tplus").addEventListener("click", function () {
        var st = self._hass.states[c.entity]; if (st) self._setTemp(c.entity, st.attributes.temperature, 1, st.attributes);
      });
      r.querySelectorAll(".chip.mode").forEach(function (b) {
        b.addEventListener("click", function () {
          self._call("climate", "set_hvac_mode", { entity_id: c.entity, hvac_mode: b.getAttribute("data-mode") });
        });
      });
      r.querySelectorAll(".chip.timer").forEach(function (b) {
        b.addEventListener("click", function () { self._onTimer(Number(b.getAttribute("data-min"))); });
      });
      if (this._els.fan) {
        this._els.fan.addEventListener("click", function () {
          var st = self._hass.states[c.entity]; if (!st) return;
          var list = st.attributes.fan_modes || [];
          var i = list.indexOf(st.attributes.fan_mode);
          var next = list[(i + 1) % list.length];
          if (next) self._call("climate", "set_fan_mode", { entity_id: c.entity, fan_mode: next });
        });
      }
      this._wireZones(r, h);
      this._compact = true;
      this._built = !!(h && h.states[c.entity]);
    }

    _wireZones(r, h) {
      var c = this._config, self = this;
      this._zones = [];
      r.querySelectorAll(".zone").forEach(function (row) {
        var z = c.zones[Number(row.getAttribute("data-i"))];
        var zst = h && h.states[z.entity];
        var zmodes = zst ? zst.attributes.hvac_modes || [] : [];
        var canTemp = zmodes.indexOf("heat_cool") !== -1;
        var seg = row.querySelector(".seg");
        var segBtns = ZONE_MODES.filter(function (m) {
          if (m.mode === "heat_cool") return canTemp && zmodes.indexOf("heat_cool") !== -1;
          return zmodes.indexOf(m.mode) !== -1;
        }).map(function (m) {
          var b = document.createElement("button");
          b.textContent = m.label;
          b.setAttribute("data-mode", m.mode);
          b.addEventListener("click", function () {
            self._call("climate", "set_hvac_mode", { entity_id: z.entity, hvac_mode: m.mode });
          });
          seg.appendChild(b);
          return b;
        });
        row.querySelector(".zinfo").addEventListener("click", function () { self._moreInfo(z.entity); });
        row.querySelector(".minus").addEventListener("click", function () {
          var s = self._hass.states[z.entity]; if (s) self._setTemp(z.entity, s.attributes.temperature, -1, s.attributes);
        });
        row.querySelector(".plus").addEventListener("click", function () {
          var s = self._hass.states[z.entity]; if (s) self._setTemp(z.entity, s.attributes.temperature, 1, s.attributes);
        });
        self._zones.push({
          cfg: z, row: row, segBtns: segBtns, canTemp: canTemp,
          name: row.querySelector(".zname"), temp: row.querySelector(".ztemp"),
          set: row.querySelector(".zset"), val: row.querySelector(".zval")
        });
      });
    }

    _compactExtras(a) {
      var e = this._els;
      if (a.current_temperature !== undefined && a.current_temperature !== null) {
        e.status.append(" · " + fmtT(a.current_temperature) + "°");
      }
      if (e.fan) {
        e.fan.querySelector("span").textContent = a.fan_mode ? (FAN_LABELS[a.fan_mode] || a.fan_mode) : "–";
      }
    }

    /* ---------------- update ---------------- */

    _update() {
      if (!this._hass || !this._config) return;
      if (!this._built) { this._build(); if (!this._built) return; }
      var c = this._config, h = this._hass, e = this._els, self = this;
      var st = h.states[c.entity];
      if (!st) { e.status.textContent = "Entity not found: " + c.entity; return; }
      var a = st.attributes, mode = st.state;
      var on = mode !== "off" && mode !== "unavailable" && mode !== "unknown";
      var m = MODES[mode] || MODES.off;
      e.card.style.setProperty("--mc", on ? m.color : MODES.off.color);
      e.card.classList.toggle("off", !on);
      e.power.classList.toggle("on", on);
      var ticon = this.shadowRoot.querySelector(".ticon ha-icon");
      ticon.setAttribute("icon", on ? m.icon : "mdi:hvac-off");

      var timer = this._activeTimer(st);
      var statusText = (on ? m.label : (mode === "unavailable" ? "Unavailable" : "Off")) +
        (a.fan_mode && on ? " · fan " + (FAN_LABELS[a.fan_mode] || a.fan_mode).toLowerCase() : "");
      e.status.innerHTML = "";
      e.status.append(statusText);
      if (timer) {
        e.status.append(" · off in ");
        var sp = document.createElement("span");
        sp.className = "left";
        sp.textContent = remaining(timer.ends - Date.now());
        e.status.append(sp);
      }

      var target = this._pending[c.entity] ? this._pending[c.entity].value : a.temperature;
      e.big.innerHTML = esc(fmtT(target)) + "<small>°C</small>";
      var parts = [];
      if (a.current_temperature !== undefined && a.current_temperature !== null) parts.push("Inside " + fmtT(a.current_temperature) + "°");
      if (a.supply_temperature !== undefined && a.supply_temperature !== null) parts.push("Supply " + fmtT(a.supply_temperature) + "°");
      if (e.sub) e.sub.textContent = parts.join("  ·  ");

      this.shadowRoot.querySelectorAll(".chip.mode").forEach(function (b) {
        b.classList.toggle("active", on && b.getAttribute("data-mode") === mode);
      });
      this.shadowRoot.querySelectorAll(".chip.fan").forEach(function (b) {
        b.classList.toggle("active", b.getAttribute("data-fan") === a.fan_mode);
      });
      this.shadowRoot.querySelectorAll(".chip.timer").forEach(function (b) {
        var mins = Number(b.getAttribute("data-min"));
        var act = !!timer && timer.minutes === mins;
        b.classList.toggle("active", act);
        b.title = act ? "Cancel timer (leaves the AC on)" : "Turn on for " + timerLabel(mins);
      });

      if (this._compact) this._compactExtras(a);
      var anyOpen = false, anyZone = false;
      this._zones.forEach(function (z) {
        var zs = h.states[z.cfg.entity];
        if (!zs) { z.name.textContent = z.cfg.name || z.cfg.entity; z.temp.textContent = "not found"; return; }
        anyZone = true;
        var za = zs.attributes;
        z.name.textContent = z.cfg.name || za.friendly_name || z.cfg.entity;
        var zmode = zs.state;
        if (zmode !== "off" && zmode !== "unavailable") anyOpen = true;
        var tparts = [];
        if (z.canTemp && za.current_temperature !== undefined && za.current_temperature !== null) tparts.push(fmtT(za.current_temperature) + "°");
        tparts.push(zmode === "heat_cool" ? "auto" : zmode === "fan_only" ? "open" : zmode === "off" ? "closed" : zmode);
        z.temp.textContent = tparts.join(" · ");
        z.row.style.setProperty("--zc", on ? m.color : "var(--ha-color-fill-neutral-loud-resting, rgba(127,127,127,0.55))");
        z.segBtns.forEach(function (b) { b.classList.toggle("active", b.getAttribute("data-mode") === zmode); });
        var showSet = z.canTemp && zmode === "heat_cool";
        z.set.hidden = !z.canTemp;
        z.set.style.visibility = showSet ? "" : "hidden";
        if (showSet) {
          var zt = self._pending[z.cfg.entity] ? self._pending[z.cfg.entity].value : za.temperature;
          z.val.textContent = fmtT(zt) + "°";
        }
      });
      if (e.warn) e.warn.hidden = !(on && anyZone && !anyOpen);
    }
  }

  if (!customElements.get("ducted-ac-card")) customElements.define("ducted-ac-card", DuctedAcCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "ducted-ac-card",
    name: "Ducted AC Card",
    description: "Power, mode, temperature, fan, zones and run timers for a ducted AC in one card.",
    preview: true
  });
  console.info("%c DUCTED-AC-CARD %c v" + VERSION + " ",
    "color:white;background:#2b9af9;font-weight:700;",
    "color:#2b9af9;background:white;font-weight:700;");
})();
