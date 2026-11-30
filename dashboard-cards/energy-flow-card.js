/*
 * Energy Flow Card for Home Assistant
 * Animated live power flow between Solar, Grid, Home and an EV,
 * plus today's totals. Styled with Home Assistant's own energy colours.
 *
 *   type: custom:energy-flow-card
 *   # every entity below is optional and has a default
 *   solar_power: sensor.sungrow_sg80rs_active_generation
 *   grid_import_power: sensor.sungrow_sg80rs_active_import_from_grid
 *   grid_export_power: sensor.sungrow_sg80rs_active_export_to_grid
 *   home_power: sensor.current_load
 *   ev_power: sensor.garage_byd_charger_power
 *   ev_soc: sensor.byd_sealion_6_battery_level
 *   ev_name: BYD
 */
(function () {
  var VERSION = "1.5.0";

  var DEFAULTS = {
    title: "Energy",
    solar_power: "sensor.sungrow_sg80rs_active_generation",
    grid_import_power: "sensor.sungrow_sg80rs_active_import_from_grid",
    grid_export_power: "sensor.sungrow_sg80rs_active_export_to_grid",
    home_power: "sensor.current_load",
    ev_power: "sensor.garage_byd_charger_power",
    ev_soc: "sensor.byd_sealion_6_battery_level",
    ev_name: "BYD",
    solar_today: "sensor.sungrow_sg80rs_daily_generation",
    import_today: "sensor.sungrow_sg80rs_daily_import_from_grid",
    export_today: "sensor.sungrow_sg80rs_daily_export_to_grid",
    home_today: "sensor.sungrow_sg80rs_daily_load_energy",
    forecast_remaining: "sensor.energy_production_today_remaining",
    ev_location: "device_tracker.byd_sealion_6_location",
    ev_automation: "automation.smart_ev_charger_controller_2",
    ev_switch: "switch.garage_byd_charger",
    ev_charging: "binary_sensor.byd_sealion_6_charging",
    car_card: { type: "custom:car-card" },
    solar_start_export: 2000,
    offpeak_start: "00:00",
    offpeak_end: "06:00",
    offpeak_limit: 90
  };

  function mins(hhmm) {
    var p = String(hhmm).split(":");
    return parseInt(p[0], 10) * 60 + parseInt(p[1] || "0", 10);
  }
  function inWindow(start, end) {
    var d = new Date(), n = d.getHours() * 60 + d.getMinutes();
    var s = mins(start), e = mins(end);
    return s <= e ? (n >= s && n < e) : (n >= s || n < e);
  }
  function clock(hhmm) {
    var m = mins(hhmm), h = Math.floor(m / 60), mm = m % 60;
    var ap = h >= 12 ? "pm" : "am", h12 = h % 12 === 0 ? 12 : h % 12;
    return h12 + (mm ? ":" + String(mm).padStart(2, "0") : "") + " " + ap;
  }

  var COLORS = {
    solar: "var(--energy-solar-color, #ff9800)",
    grid_in: "var(--energy-grid-consumption-color, #488fc2)",
    grid_out: "var(--energy-grid-return-color, #8353d1)",
    ev: "var(--energy-battery-in-color, #f06292)",
    home: "var(--primary-text-color)"
  };

  // Node centres in the 360 x 300 drawing
  var NODES = {
    solar: { x: 180, y: 50 },
    grid: { x: 60, y: 150 },
    home: { x: 300, y: 150 },
    ev: { x: 180, y: 250 }
  };
  var R = 34;
  var NODES_C = {
    solar: { x: 180, y: 38 },
    grid: { x: 60, y: 122 },
    home: { x: 300, y: 122 },
    ev: { x: 180, y: 206 }
  };
  var PATHS_C = {
    solar_home: "M180,70 Q180,122 268,122",
    solar_grid: "M180,70 Q180,122 92,122",
    grid_home: "M92,122 L268,122",
    home_ev: "M300,154 Q300,206 212,206"
  };

  var PATHS = {
    solar_home: "M180,84 Q180,150 266,150",
    solar_grid: "M180,84 Q180,150 94,150",
    grid_home: "M94,150 L266,150",
    home_ev: "M300,184 Q300,250 214,250"
  };

  function num(hass, id) {
    if (!id || !hass.states[id]) return null;
    var st = hass.states[id];
    var v = parseFloat(st.state);
    if (isNaN(v)) return null;
    var u = (st.attributes.unit_of_measurement || "").toLowerCase();
    if (u === "kw") v = v * 1000;
    return v;
  }

  function fmtW(w) {
    if (w === null) return "–";
    w = Math.abs(w);
    if (w >= 1000) return (w / 1000).toFixed(w >= 10000 ? 1 : 2) + " kW";
    return Math.round(w) + " W";
  }

  function fmtKwh(v) {
    if (v === null) return "–";
    return (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)) + " kWh";
  }

  function duration(w) {
    // faster dots for more power: 3.5s at a trickle down to 0.9s at 6 kW+
    var f = Math.min(1, Math.max(0, w) / 6000);
    return (3.5 - 2.6 * f).toFixed(1);
  }

  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }

  class EnergyFlowCard extends HTMLElement {
    static getStubConfig() {
      return {};
    }

    setConfig(config) {
      this._config = Object.assign({}, DEFAULTS, config || {});
      this._flowKey = null;
      if (this.shadowRoot) this._build();
    }

    set hass(hass) {
      this._hass = hass;
      if (!this._built) this._build();
      this._update();
      if (this._popEl) this._popEl.hass = hass;
    }

    disconnectedCallback() { this._closeCar(); }

    getCardSize() {
      return 6;
    }

    getGridOptions() {
      return { columns: 12, min_columns: 6, rows: "auto" };
    }

    _hasEv() {
      return !!(this._hass && (this._hass.states[this._config.ev_power] || this._hass.states[this._config.ev_soc]));
    }

    _build() {
      if (!this.shadowRoot) this.attachShadow({ mode: "open" });
      var c = this._config;
      var self = this;
      var VH = c.compact ? 244 : 300;
      var NN = c.compact ? NODES_C : NODES;
      this._paths = c.compact ? PATHS_C : PATHS;
      var nodeHtml = function (key, icon, label) {
        var n = NN[key];
        return "<div class='node " + key + "' data-key='" + key + "' role='button' tabindex='0' " +
          "style='left:" + (n.x / 360 * 100) + "%;top:" + (n.y / VH * 100) + "%'>" +
          "<div class='circle'><div class='ring'></div><ha-icon icon='" + icon + "'></ha-icon>" +
          "<div class='value'>–</div><div class='sub'></div></div>" +
          "<div class='label'>" + esc(label) + "</div></div>";
      };

      this.shadowRoot.innerHTML =
        "<style>" +
        ":host{display:block;}" +
        "ha-card{padding:16px;box-sizing:border-box;}" +
        ".header{display:flex;align-items:baseline;justify-content:space-between;margin:0 4px 4px;}" +
        ".title{font-size:16px;font-weight:500;color:var(--primary-text-color);}" +
        ".selfpct{font-size:12px;color:var(--secondary-text-color);}" +
        ".stage{position:relative;width:100%;max-width:420px;margin:0 auto;aspect-ratio:360/" + VH + ";}" +
        (c.compact ? ".circle{width:min(66px,17vw) !important;height:min(66px,17vw) !important;}.value{font-size:12px !important;}.sub{font-size:9px !important;}.ev .sub{font-size:10px !important;line-height:12px;font-weight:500;color:var(--primary-text-color);opacity:0.85;}" +

          ".today{display:flex;flex-wrap:wrap;justify-content:center;gap:4px;margin-top:6px;font-size:12px;color:var(--secondary-text-color);}" +
          ".today .stat{padding:3px 6px;border-radius:10px;white-space:nowrap;}" +
          ".today .u{align-self:center;font-size:10px;}" +
          "ha-card{position:relative;padding-top:12px;}.header{position:absolute;top:10px;left:14px;margin:0;z-index:1;max-width:30%;}.title{display:none;}.selfpct{white-space:normal;line-height:14px;}" +
          ".node.solar .label{top:50% !important;left:calc(100% + 6px);transform:translateY(-50%);margin:0;}" +
          ".node.ev .label{position:absolute;top:50%;right:calc(100% + 8px);transform:translateY(-50%);margin:0;" +
          "display:flex;flex-direction:column;align-items:flex-end;text-align:right;white-space:nowrap;font-size:11px;line-height:14px;}" +
          ".node.ev .label b{font-size:12px;font-weight:500;color:var(--secondary-text-color);}" +
          ".node.ev .label .l1{color:var(--primary-text-color);font-weight:500;}" +
          ".node.ev.unplug .label .l1{color:var(--warning-color,#ff9800);}" +
          ".today span b{color:var(--primary-text-color);font-weight:500;font-variant-numeric:tabular-nums;}" +
          ".today ha-icon{--mdc-icon-size:14px;vertical-align:-2px;margin-right:2px;}" : "") +
        "svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible;}" +
        ".line{fill:none;stroke-width:2;stroke-linecap:round;opacity:0.18;transition:opacity 300ms;}" +
        ".line.on{opacity:0.75;}" +
        ".node{position:absolute;transform:translate(-50%,-50%);display:flex;flex-direction:column;align-items:center;" +
        "cursor:pointer;outline:none;-webkit-tap-highlight-color:transparent;}" +
        ".circle{box-sizing:border-box;width:min(80px,19vw);height:min(80px,19vw);border-radius:50%;border:2px solid var(--c);" +
        "display:flex;flex-direction:column;align-items:center;justify-content:center;background:var(--card-background-color,#1c1c1c);" +
        "color:var(--primary-text-color);transition:border-color 300ms,box-shadow 300ms;}" +
        ".circle{position:relative;}" +
        ".ring{display:none;position:absolute;inset:-7px;border-radius:50%;pointer-events:none;" +
        "background:conic-gradient(" + COLORS.solar + " calc(var(--p, 0) * 1%), rgba(127,127,127,0.22) 0);" +
        "-webkit-mask:radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 3px));" +
        "mask:radial-gradient(farthest-side, transparent calc(100% - 4px), #000 calc(100% - 3px));transition:background 500ms;}" +
        ".node.hasring .ring{display:block;}" +
        ".node.active .circle{box-shadow:0 0 14px -2px var(--c);}" +
        ".node:focus-visible .circle{box-shadow:0 0 0 3px var(--c);}" +
        ".circle ha-icon{--mdc-icon-size:22px;color:var(--c);}" +
        ".value{font-size:13px;font-weight:600;line-height:16px;margin-top:2px;white-space:nowrap;font-variant-numeric:tabular-nums;}" +
        ".sub{font-size:10px;line-height:12px;color:var(--secondary-text-color);white-space:nowrap;}" +
        ".label{font-size:12px;color:var(--secondary-text-color);margin-top:4px;}" +
        /* keep Grid/Home labels out of the layout so the circle itself is centred on the line */
        ".node.grid .label,.node.home .label{position:absolute;top:calc(100% + 4px);left:50%;transform:translateX(-50%);margin:0;white-space:nowrap;}" +
        /* Home's label sits above its circle, clear of the line to the car; house-only use goes under it */
        ".node.home .label{top:auto;bottom:calc(100% + 4px);display:flex;flex-direction:column;align-items:center;line-height:14px;}" +
        ".node.home .label .hs{font-size:11px;color:var(--primary-text-color);opacity:0.85;}" +
        ".node.solar{--c:" + COLORS.solar + ";}" +
        ".node.grid{--c:" + COLORS.grid_in + ";}" +
        ".node.grid.exporting{--c:" + COLORS.grid_out + ";}" +
        ".node.home{--c:" + COLORS.home + ";}" +
        ".node.ev{--c:" + COLORS.ev + ";}" +
        ".node.solar .label{position:absolute;top:-26px;}" +
        ".evstatus{display:flex;align-items:center;gap:10px;margin:10px 4px 0;padding:10px 12px;border-radius:12px;" +
        "background:var(--ha-color-fill-neutral-quiet-resting, rgba(127,127,127,0.08));cursor:pointer;}" +
        ".evstatus[hidden]{display:none;}" +
        ".evstatus ha-icon{--mdc-icon-size:20px;color:var(--c, " + COLORS.ev + ");flex:none;}" +
        ".evstatus .txt{flex:1;min-width:0;}" +
        ".evstatus .t1{font-size:13px;font-weight:500;color:var(--primary-text-color);}" +
        ".evstatus .t2{font-size:11px;color:var(--secondary-text-color);margin-top:1px;}" +
        ".evstatus .bar{height:4px;border-radius:2px;margin-top:6px;background:rgba(127,127,127,0.25);overflow:hidden;}" +
        ".evstatus .bar[hidden]{display:none;}" +
        ".evstatus .fill{height:100%;width:0;background:" + COLORS.solar + ";transition:width 500ms;}" +
        ".stats{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:12px;}" +
        ".stat{background:var(--ha-color-fill-neutral-quiet-resting, rgba(127,127,127,0.08));border-radius:12px;padding:8px 6px;text-align:center;cursor:pointer;}" +
        ".stat .k{font-size:11px;color:var(--secondary-text-color);display:flex;align-items:center;justify-content:center;gap:4px;}" +
        ".stat .k ha-icon{--mdc-icon-size:14px;color:var(--c);}" +
        ".stat .v{font-size:14px;font-weight:500;margin-top:2px;font-variant-numeric:tabular-nums;color:var(--primary-text-color);}" +
        ".stat.solar{--c:" + COLORS.solar + ";}" +
        ".stat.home{--c:var(--secondary-text-color);}" +
        ".stat.imp{--c:" + COLORS.grid_in + ";}" +
        ".stat.exp{--c:" + COLORS.grid_out + ";}" +
        "</style>" +
        "<ha-card>" +
        "<div class='header'><div class='title'>" + esc(c.title) + "</div><div class='selfpct'></div></div>" +
        "<div class='stage'>" +
        "<svg viewBox='0 0 360 " + VH + "' preserveAspectRatio='xMidYMid meet'></svg>" +
        nodeHtml("solar", "mdi:solar-power-variant", "Solar") +
        nodeHtml("grid", "mdi:transmission-tower", "Grid") +
        nodeHtml("home", "mdi:home-variant", "Home") +
        nodeHtml("ev", "mdi:car-electric", c.ev_name) +
        "</div>" +
        "<div class='evstatus' hidden><ha-icon icon='mdi:ev-station'></ha-icon><div class='txt'>" +
        "<div class='t1'></div><div class='t2'></div><div class='bar' hidden><div class='fill'></div></div></div></div>" +
        (c.compact ?
        "<div class='today'>" +
        "<span class='stat solar' data-entity='" + esc(c.solar_today) + "'><ha-icon icon='mdi:solar-power-variant' style='color:" + COLORS.solar + "'></ha-icon><b data-s='solar'>–</b></span>" +
        "<span class='stat home' data-entity='" + esc(c.home_today) + "'><ha-icon icon='mdi:home-variant'></ha-icon><b data-s='home'>–</b></span>" +
        "<span class='stat imp' data-entity='" + esc(c.import_today) + "'><ha-icon icon='mdi:arrow-left' style='color:" + COLORS.grid_in + "'></ha-icon><b data-s='imp'>–</b></span>" +
        "<span class='stat exp' data-entity='" + esc(c.export_today) + "'><ha-icon icon='mdi:arrow-right' style='color:" + COLORS.grid_out + "'></ha-icon><b data-s='exp'>–</b></span>" +
        "<span class='u'>kWh today</span>" +
        "</div>" : "") +
        (c.compact ? "" : "<div class='stats'>" +
        "<div class='stat solar' data-entity='" + esc(c.solar_today) + "'><div class='k'><ha-icon icon='mdi:solar-power-variant'></ha-icon>Solar</div><div class='v' data-s='solar'>–</div></div>" +
        "<div class='stat home' data-entity='" + esc(c.home_today) + "'><div class='k'><ha-icon icon='mdi:home-variant'></ha-icon>Used</div><div class='v' data-s='home'>–</div></div>" +
        "<div class='stat imp' data-entity='" + esc(c.import_today) + "'><div class='k'><ha-icon icon='mdi:arrow-left'></ha-icon>Imported</div><div class='v' data-s='imp'>–</div></div>" +
        "<div class='stat exp' data-entity='" + esc(c.export_today) + "'><div class='k'><ha-icon icon='mdi:arrow-right'></ha-icon>Exported</div><div class='v' data-s='exp'>–</div></div>" +
        "</div>") +
        "</ha-card>";

      var root = this.shadowRoot;
      this._svg = root.querySelector("svg");
      this._nodes = {};
      ["solar", "grid", "home", "ev"].forEach(function (k) {
        var el = root.querySelector(".node." + k);
        self._nodes[k] = el;
        var open = function () {
          if (k === "ev" && self._openCar()) return;
          if (k === "home" && self._openHouse()) return;
          self._moreInfo(self._entityFor(k));
        };
        el.addEventListener("click", open);
        el.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
      });
      root.querySelectorAll(".stat").forEach(function (el) {
        el.addEventListener("click", function () { self._moreInfo(el.getAttribute("data-entity")); });
      });
      this._self = root.querySelector(".selfpct");
      this._ev = root.querySelector(".evstatus");
      this._ev.addEventListener("click", function () { self._moreInfo(self._config.ev_automation || self._config.ev_power); });
      this._flowKey = null;
      this._built = true;
    }

    _openCar() {
      var c = this._config;
      if (!c.car_card || !customElements.get("car-card")) return false;
      return this._openPopup("car-card", Object.assign({ dialog: true }, c.car_card), 760, true);
    }

    _openHouse() {
      var c = this._config;
      if (c.house_card === false || !customElements.get("house-power-card")) return false;
      return this._openPopup("house-power-card", Object.assign({ home_power: c.home_power, home_today: c.home_today }, c.house_card || {}), 520, false);
    }

    _openPopup(tag, cardConfig, width, isCar) {
      if (this._carHost) return true;
      var self = this;
      var host = document.createElement("div");
      host.attachShadow({ mode: "open" });
      host.shadowRoot.innerHTML =
        "<style>.ov{position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;" +
        "font-family:var(--paper-font-body1_-_font-family, Roboto, sans-serif);color:var(--primary-text-color);}" +
        ".box{position:relative;width:min(" + width + "px,95vw);max-height:94vh;overflow:auto;border-radius:18px;box-shadow:0 10px 40px rgba(0,0,0,0.5);background:var(--card-background-color,#1c1c1c);}" +
        ".x{position:absolute;top:10px;right:10px;z-index:2;width:34px;height:34px;border-radius:50%;border:none;cursor:pointer;font-size:20px;line-height:34px;padding:0;" +
        "color:var(--primary-text-color);background:var(--ha-color-fill-neutral-quiet-resting, rgba(127,127,127,0.14));}" +
        ".box ::slotted(*){}</style>" +
        "<div class='ov'><div class='box' role='dialog' aria-label='Car'><button class='x' aria-label='Close'>×</button></div></div>";
      var cs = getComputedStyle(this);
      ["--primary-text-color", "--secondary-text-color", "--card-background-color", "--primary-color", "--divider-color", "--text-primary-color",
       "--warning-color", "--energy-battery-in-color", "--ha-card-background", "--ha-card-border-radius"].forEach(function (v) {
        var val = cs.getPropertyValue(v); if (val) host.style.setProperty(v, val);
      });
      var card = document.createElement(tag);
      card.setConfig(cardConfig);
      card.style.cssText = "display:block;--ha-card-box-shadow:none;--ha-card-border-width:0;";
      var r = host.shadowRoot, box = r.querySelector(".box");
      box.appendChild(card);
      document.body.appendChild(host);
      card.hass = this._hass;
      if (isCar) card.unpluggedHint = !!this._unplug;
      // more-info events from inside the popup: close it and pass them on to the dashboard
      card.addEventListener("hass-more-info", function (e) {
        e.stopPropagation();
        var id = e.detail && e.detail.entityId;
        self._closeCar();
        self._moreInfo(id);
      });
      var close = function () { self._closeCar(); };
      r.querySelector(".x").addEventListener("click", close);
      r.querySelector(".ov").addEventListener("click", function (e) { if (e.target.classList.contains("ov")) close(); });
      this._carEsc = function (e) { if (e.key === "Escape") close(); };
      document.addEventListener("keydown", this._carEsc);
      this._carHost = host; this._popEl = card; this._carEl = isCar ? card : null;
      return true;
    }

    _closeCar() {
      if (!this._carHost) return;
      this._carHost.remove();
      this._carHost = null; this._carEl = null; this._popEl = null;
      document.removeEventListener("keydown", this._carEsc);
    }

    _entityFor(k) {
      var c = this._config;
      if (k === "solar") return c.solar_power;
      if (k === "grid") return this._exporting ? c.grid_export_power : c.grid_import_power;
      if (k === "home") return c.home_power;
      if (k === "ev") return c.ev_soc || c.ev_power;
      return null;
    }

    _moreInfo(entityId) {
      if (!entityId) return;
      this.dispatchEvent(new CustomEvent("hass-more-info", {
        detail: { entityId: entityId }, bubbles: true, composed: true
      }));
    }

    _setNode(k, value, sub, active) {
      var el = this._nodes[k];
      el.querySelector(".value").textContent = value;
      el.querySelector(".sub").textContent = sub || "";
      el.classList.toggle("active", !!active);
    }

    _drawFlows(flows, hasEv, evColor) {
      // Only rebuild the SVG when the shape of the flows changes,
      // so the animation doesn't restart on every sensor update.
      var key = Object.keys(flows).map(function (k) {
        var w = flows[k];
        return k + ":" + (w > 10 ? duration(w) : "0");
      }).join("|") + "|ev:" + hasEv + ":" + evColor;
      if (key === this._flowKey) return;
      this._flowKey = key;

      var colorFor = {
        solar_home: COLORS.solar,
        solar_grid: COLORS.grid_out,
        grid_home: COLORS.grid_in,
        home_ev: evColor || COLORS.ev
      };
      var svg = "";
      var P = this._paths || PATHS;
      Object.keys(P).forEach(function (k) {
        if (k === "home_ev" && !hasEv) return;
        var w = flows[k] || 0;
        var on = w > 10;
        svg += "<path id='p_" + k + "' class='line" + (on ? " on" : "") + "' d='" + P[k] +
          "' style='stroke:" + colorFor[k] + "'></path>";
        if (on) {
          var dur = duration(w);
          for (var i = 0; i < 3; i++) {
            svg += "<circle r='3.5' style='fill:" + colorFor[k] + "'>" +
              "<animateMotion dur='" + dur + "s' begin='" + (i * dur / 3).toFixed(2) + "s' repeatCount='indefinite' rotate='auto'>" +
              "<mpath href='#p_" + k + "'></mpath></animateMotion></circle>";
          }
        }
      });
      this._svg.innerHTML = svg;
    }

    _updateEvStatus(hasEv, ev, soc, solar, exp, imp) {
      var c = this._config, h = this._hass, node = this._nodes.ev;
      this._ev.hidden = true;
      if (!hasEv) return;
      var name = c.ev_name;
      var loc = c.ev_location && h.states[c.ev_location] ? h.states[c.ev_location].state : "home";
      var auto = c.ev_automation && h.states[c.ev_automation] ? h.states[c.ev_automation].state : "on";
      var night = inWindow(c.offpeak_start, c.offpeak_end);
      var socTxt = soc !== null ? Math.round(soc) + "%" : "";
      var need = Number(c.solar_start_export) || 0;
      var value = socTxt || "–", sub = "", full = "", ring = null;
      // Probably unplugged: home, daytime, enough solar to charge (or the charger switched on) but no draw
      var now = Date.now();
      if (need > 0 && exp >= need) { if (!this._readySince) this._readySince = now; }
      else if (exp < need * 0.8 || ev > 10) this._readySince = null;
      var swSt = c.ev_switch && h.states[c.ev_switch];
      var swOnFor = swSt && swSt.state === "on" ? now - Date.parse(swSt.last_changed) : 0;
      var carChg = c.ev_charging && h.states[c.ev_charging] && h.states[c.ev_charging].state === "on";
      var unplug = !night && ev <= 10 && !carChg && loc === "home" && auto !== "off" && (soc === null || soc < 99) &&
        (swOnFor >= 3 * 60000 || (this._readySince && now - this._readySince >= 10 * 60000));
      this._unplug = !!unplug;
      if (this._carEl) this._carEl.unpluggedHint = this._unplug;
      if (ev > 10) {
        value = fmtW(ev);
        if (night) {
          sub = socTxt + " · night";
          full = "Charging off-peak until " + clock(c.offpeak_end) + " or full";
        } else if (imp > 50) {
          sub = socTxt + " · solar+grid";
          full = "Charging, topping up from grid (solar " + fmtW(solar) + ", grid " + fmtW(imp) + ")";
        } else {
          sub = socTxt + " · solar";
          full = "Charging from solar";
        }
      } else if (loc !== "home") {
        sub = "away";
        full = name + " is away";
      } else if (auto === "off") {
        sub = "auto off";
        full = "The smart charging automation is turned off";
      } else if (unplug) {
        sub = "unplugged?";
        full = "There's enough solar to charge but the car isn't drawing power. It's probably unplugged.";
      } else if (night) {
        if (soc !== null && soc >= c.offpeak_limit) {
          sub = "charged";
          full = "Over " + c.offpeak_limit + "% when off-peak started, so not charging tonight";
        } else {
          sub = "idle";
          full = "Off-peak window until " + clock(c.offpeak_end) + " but not charging. Check the charger is plugged in.";
        }
      } else if (solar > 10 && need > 0) {
        ring = Math.max(0, Math.min(1, exp / need));
        sub = "solar " + Math.round(ring * 100) + "%";
        full = "Waiting for solar: charging starts at " + fmtW(need) + " export, now " + fmtW(exp);
      } else {
        sub = "from " + clock(c.offpeak_start).replace(" ", "");
        full = "Off-peak charging starts at " + clock(c.offpeak_start) + " if the battery is " + c.offpeak_limit + "% or less, then charges until full or " + clock(c.offpeak_end);
      }
      if (c.compact) {
        // battery % in the circle (plus power while charging); the status goes beside it
        var short = function (t) { return clock(t).replace(" ", ""); };
        var l1 = "", l2 = "";
        if (ev > 10) {
          l1 = "Charging";
          l2 = night ? "off-peak until " + short(c.offpeak_end) : (imp > 50 ? "solar + grid" : "from solar");
        } else if (loc !== "home") { l1 = "Away"; }
        else if (auto === "off") { l1 = "Smart charge off"; }
        else if (unplug) { l1 = "Probably unplugged"; l2 = "solar ready, no draw"; }
        else if (night) {
          if (soc !== null && soc >= 99) { l1 = "Charged"; l2 = "full"; }
          else if (soc !== null && soc > c.offpeak_limit) { l1 = "Not charging"; l2 = "over " + c.offpeak_limit + "%"; }
          else { l1 = "Not charging"; l2 = "check it's plugged in"; }
        } else if (ring !== null) { l1 = "Waiting for solar"; l2 = fmtW(exp) + " of " + fmtW(need); }
        else { l1 = "Off-peak " + short(c.offpeak_start); l2 = soc !== null && soc > c.offpeak_limit ? "skips, over " + c.offpeak_limit + "%" : "if " + c.offpeak_limit + "% or less"; }
        var lab = node.querySelector(".label");
        lab.innerHTML = "<b>" + esc(name) + "</b><span class='l1'>" + esc(l1) + "</span>" + (l2 ? "<span>" + esc(l2) + "</span>" : "");
        value = socTxt || "–";
        sub = ev > 10 ? fmtW(ev) : "";
      }
      this._setNode("ev", value, sub, ev > 10);
      node.title = name + (socTxt ? " " + socTxt : "") + ": " + full;
      node.classList.toggle("hasring", ring !== null);
      node.classList.toggle("unplug", !!unplug);
      node.style.setProperty("--p", ring !== null ? Math.round(ring * 100) : 0);
    }

    _update() {
      if (!this._built || !this._hass) return;
      var h = this._hass, c = this._config;

      var solar = Math.max(0, num(h, c.solar_power) || 0);
      var imp = Math.max(0, num(h, c.grid_import_power) || 0);
      var exp = Math.max(0, num(h, c.grid_export_power) || 0);
      var home = num(h, c.home_power);
      if (home === null) home = Math.max(0, solar + imp - exp);
      var hasEv = this._hasEv();
      var ev = hasEv ? Math.max(0, num(h, c.ev_power) || 0) : 0;
      var soc = hasEv ? num(h, c.ev_soc) : null;

      this._exporting = exp > imp;
      var solarToHome = Math.max(0, Math.min(solar, home) - 0);
      // If export is reported, solar into the house is generation minus export
      if (exp > 0) solarToHome = Math.max(0, solar - exp);

      var evFromGrid = ev > 10 && imp > 50;
      this._drawFlows({
        solar_home: solarToHome,
        solar_grid: exp,
        grid_home: imp,
        home_ev: ev
      }, hasEv, ev > 10 ? (evFromGrid ? COLORS.grid_in : COLORS.solar) : null);
      this._updateEvStatus(hasEv, ev, soc, solar, exp, imp);

      var fr = num(h, c.forecast_remaining);
      this._setNode("solar", fmtW(solar), fr !== null && fr > 0.05 ? (c.compact ? fr.toFixed(1) + " kWh" : fmtKwh(fr) + " left") : "", solar > 10);

      var gridEl = this._nodes.grid;
      gridEl.classList.toggle("exporting", this._exporting);
      if (this._exporting) this._setNode("grid", fmtW(exp), "exporting", exp > 10);
      else this._setNode("grid", fmtW(imp), imp > 10 ? "importing" : "", imp > 10);

      var houseOnly = Math.max(0, home - ev);
      this._setNode("home", fmtW(home), "", home > 10);
      var homeLab = this._nodes.home.querySelector(".label");
      var homeTxt = "Home" + (ev > 10 ? "<span class='hs'>house " + fmtW(houseOnly) + "</span>" : "");
      if (homeLab.innerHTML !== homeTxt) homeLab.innerHTML = homeTxt;

      this._nodes.ev.style.display = hasEv ? "" : "none";

      var st = function (key, id) {
        var el = this.shadowRoot.querySelector("[data-s='" + key + "']");
        var kv = fmtKwh(num(h, id));
        el.textContent = c.compact ? kv.replace(" kWh", "") : kv;
      }.bind(this);
      st("solar", c.solar_today);
      st("home", c.home_today);
      st("imp", c.import_today);
      st("exp", c.export_today);

      var used = num(h, c.home_today), impT = num(h, c.import_today);
      if (used && impT !== null && used > 0) {
        var pct = Math.max(0, Math.min(100, Math.round((1 - impT / used) * 100)));
        this._self.textContent = pct + "% self-powered today";
      } else {
        this._self.textContent = "";
      }
    }
  }

  if (!customElements.get("energy-flow-card")) {
    customElements.define("energy-flow-card", EnergyFlowCard);
  }
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "energy-flow-card",
    name: "Energy Flow Card",
    description: "Animated live power flow between solar, grid, home and EV, with today's totals.",
    preview: true
  });
  console.info("%c ENERGY-FLOW-CARD %c v" + VERSION + " ",
    "color:white;background:#ff9800;font-weight:700;",
    "color:#ff9800;background:white;font-weight:700;");
})();
