/*
 * car-card — a summary of a BYD (or similar) car from the BYD Vehicle integration.
 *   type: custom:car-card
 *   prefix: byd_sealion_6          # entity ids are <domain>.<prefix>_<thing>
 *   name: BYD Sealion 6
 *   charger_switch: switch.garage_byd_charger
 *   charger_power: sensor.garage_byd_charger_power
 * Battery & electric range, fuel & fuel range, tyre pressures on a top-down car,
 * locks / doors / windows / sentry, charging and odometer.
 */
(function () {
  var VERSION = "1.2.0";

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }
  function ago(iso) {
    var t = Date.parse(iso);
    if (isNaN(t)) return "";
    var m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return "just now";
    if (m < 60) return m + " min ago";
    var h = Math.round(m / 60);
    if (h < 24) return h + " h ago";
    return Math.round(h / 24) + " d ago";
  }

  function dur(hours) {
    var m = Math.max(1, Math.round(hours * 60));
    if (m < 60) return m + " min";
    var hh = Math.floor(m / 60), mm = m % 60;
    return hh + " h" + (mm ? " " + mm + " min" : "");
  }
  function hm(t) { return new Date(t).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }); }

  class CarCard extends HTMLElement {
    setConfig(config) {
      this._config = Object.assign({
        prefix: "byd_sealion_6",
        name: "BYD Sealion 6",
        charger_switch: "switch.garage_byd_charger",
        charger_power: "sensor.garage_byd_charger_power",
        charger_energy: "sensor.garage_byd_charger_energy",  // kWh meter on the charger plug
        offpeak_start: "00:00",
        offpeak_end: "06:00",
        kwh_per_percent: 0.28,  // used until there's enough charging history to learn it
        tyre_low: 220,       // kPa – warn below this
        tyre_spread: 20      // kPa – warn when one tyre differs from the others by this much
      }, config || {});
      this._built = false;
      if (this._hass) this._render();
    }
    set hass(h) {
      this._hass = h;
      if (!this._learnAt || Date.now() - this._learnAt > 6 * 3600e3) { this._learnAt = Date.now(); this._learn(); }
      this._render();
    }

    /* Learn kWh-per-% and the usual charging speed from the last two weeks of charging:
       energy from the charger plug's kWh meter against the car's battery %. */
    async _learn() {
      var c = this._config, h = this._hass, socId = this._e("sensor", "battery_level");
      if (!c.charger_energy || !h.states[c.charger_energy]) return;
      try {
        var r = await h.callWS({ type: "history/history_during_period", start_time: new Date(Date.now() - 14 * 86400e3).toISOString(),
          entity_ids: [socId, c.charger_energy], minimal_response: true, no_attributes: true, significant_changes_only: false });
        var pts = function (id) {
          return (r[id] || []).map(function (x) { return [(x.lu || x.lc) * 1000, parseFloat(x.s)]; }).filter(function (p) { return !isNaN(p[1]); });
        };
        var soc = pts(socId), en = pts(c.charger_energy);
        var at = function (arr, t) { var v = null; for (var i = 0; i < arr.length && arr[i][0] <= t; i++) v = arr[i][1]; return v; };
        // charging spans: energy rising at more than 0.3 kW, joined across gaps under 15 minutes
        var spans = [], cur = null;
        for (var i = 1; i < en.length; i++) {
          var dt = (en[i][0] - en[i - 1][0]) / 3600e3, de = en[i][1] - en[i - 1][1];
          var charging = dt > 0 && de > 0 && de / dt > 0.3;
          if (charging) {
            if (cur && en[i - 1][0] - cur.t1 < 15 * 60000) { cur.t1 = en[i][0]; cur.e1 = en[i][1]; }
            else { cur = { t0: en[i - 1][0], e0: en[i - 1][1], t1: en[i][0], e1: en[i][1] }; spans.push(cur); }
          }
        }
        var sumE = 0, sumP = 0, sumT = 0;
        spans.forEach(function (s) {
          var s0 = at(soc, s.t0), s1 = at(soc, s.t1);
          if (s0 === null || s1 === null || s1 - s0 < 4) return;
          sumE += s.e1 - s.e0; sumP += s1 - s0; sumT += (s.t1 - s.t0) / 3600e3;
        });
        if (sumP >= 8) this._learned = { kpp: sumE / sumP, kw: sumT ? sumE / sumT : null, pct: Math.round(sumP) };
        this._render();
      } catch (e) { /* keep the defaults */ }
    }

    _eta(soc, kw) {
      // returns {txt} describing time to full, or null
      if (soc === null || soc >= 99 || !kw || kw < 0.2) return null;
      var kpp = (this._learned && this._learned.kpp) || Number(this._config.kwh_per_percent) || 0.28;
      var hours = (100 - soc) * kpp / kw;
      var now = new Date(), end = now.getTime() + hours * 3600e3;
      var parse = function (s) { var p = String(s).split(":"); return Number(p[0]) * 60 + Number(p[1] || 0); };
      var mins = now.getHours() * 60 + now.getMinutes();
      var a = parse(this._config.offpeak_start), b = parse(this._config.offpeak_end);
      var inOffpeak = a <= b ? mins >= a && mins < b : mins >= a || mins < b;
      if (inOffpeak) {
        var left = ((b - mins + 1440) % 1440) / 60;
        if (hours > left) {
          var reach = Math.min(99, Math.floor(soc + left * kw / kpp));
          return { txt: "About " + reach + "% by " + hm(now.getTime() + left * 3600e3) + " when off-peak ends (full needs " + dur(hours) + ")" };
        }
      }
      return { txt: "Full in about " + dur(hours) + " · around " + hm(end) + (inOffpeak ? "" : " if this rate holds") };
    }
    set unpluggedHint(v) { this._hint = v; this._render(); }
    getCardSize() { return 7; }
    getGridOptions() { return { columns: 12, min_columns: 6 }; }

    _e(domain, thing) { return domain + "." + this._config.prefix + "_" + thing; }
    _s(domain, thing) { var s = this._hass.states[this._e(domain, thing)]; return s ? s.state : null; }
    _n(domain, thing) {
      var v = parseFloat(this._s(domain, thing));
      return isNaN(v) ? null : v;
    }

    _build() {
      if (!this.shadowRoot) this.attachShadow({ mode: "open" });
      this.shadowRoot.innerHTML =
        "<style>" +
        ":host{display:block;}" +
        "ha-card{padding:14px 16px 12px;box-sizing:border-box;}" +
        ".hd{display:flex;align-items:flex-start;gap:10px;}" +
        ".hd .nm{font-size:18px;font-weight:500;line-height:24px;}" +
        ".hd .st{font-size:13px;color:var(--secondary-text-color);line-height:18px;}" +
        ".hd .grow{flex:1;min-width:0;}" +
        ".btn{font:inherit;font-size:12px;height:28px;padding:0 10px;border-radius:14px;border:none;cursor:pointer;" +
        "color:var(--primary-text-color);background:var(--ha-color-fill-neutral-quiet-resting, rgba(127,127,127,0.14));display:inline-flex;align-items:center;gap:4px;white-space:nowrap;}" +
        ".btn ha-icon{--mdc-icon-size:16px;}" +
        ".grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:14px;margin-top:12px;align-items:start;}" +
        "@container (max-width:460px){.grid{grid-template-columns:minmax(0,1fr);}}" +
        ".wrap{container-type:inline-size;}" +
        ".sec{font-size:12px;color:var(--secondary-text-color);text-transform:uppercase;letter-spacing:.04em;margin:0 0 6px;}" +
        ".bar{margin-bottom:12px;cursor:pointer;}" +
        ".bar .row{display:flex;align-items:baseline;gap:6px;}" +
        ".bar .row ha-icon{--mdc-icon-size:18px;align-self:center;color:var(--c);}" +
        ".bar .big{font-size:22px;font-weight:500;}" +
        ".bar .lbl{font-size:13px;color:var(--secondary-text-color);flex:1;}" +
        ".bar .km{font-size:14px;}" +
        ".track{height:8px;border-radius:4px;background:var(--ha-color-fill-neutral-quiet-resting, rgba(127,127,127,0.18));overflow:hidden;margin-top:5px;}" +
        ".track i{display:block;height:100%;border-radius:4px;background:var(--c);}" +
        ".total{font-size:13px;color:var(--secondary-text-color);margin:-4px 0 10px;}" +
        ".chg{display:flex;align-items:center;gap:8px;font-size:13px;padding:8px 10px;border-radius:10px;" +
        "background:var(--ha-color-fill-neutral-quiet-resting, rgba(127,127,127,0.1));line-height:17px;}" +
        ".chg ha-icon{--mdc-icon-size:20px;flex:none;}" +
        ".chg.warn{background:rgba(255,152,0,0.16);}" +
        ".chg.warn ha-icon{color:var(--warning-color,#ff9800);}" +
        ".chg.on ha-icon{color:var(--energy-battery-in-color,#f06292);}" +
        ".chg small{display:block;color:var(--secondary-text-color);font-size:12px;}" +
        ".swbtn{flex:none;}" +
        ".swbtn.on{background:var(--energy-battery-in-color,#f06292);color:#fff;}" +
        ".swbtn[disabled]{opacity:.6;cursor:default;}" +
        ".car{position:relative;}" +
        ".car svg{display:block;width:100%;max-width:300px;margin:0 auto;}" +
        ".chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;}" +
        ".chip{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 10px;border-radius:14px;font-size:12px;cursor:pointer;" +
        "background:var(--ha-color-fill-neutral-quiet-resting, rgba(127,127,127,0.12));}" +
        ".chip ha-icon{--mdc-icon-size:16px;color:var(--secondary-text-color);}" +
        ".chip.warn{background:rgba(255,152,0,0.16);}.chip.warn ha-icon{color:var(--warning-color,#ff9800);}" +
        ".foot{display:flex;flex-wrap:wrap;gap:4px 14px;margin-top:12px;font-size:12px;color:var(--secondary-text-color);}" +
        ".foot span{cursor:pointer;}" +
        "</style>" +
        "<ha-card><div class='wrap'>" +
        "<div class='hd'" + (this._config.dialog ? " style='padding-right:40px'" : "") + "><ha-icon icon='mdi:car-electric' style='--mdc-icon-size:28px;color:var(--energy-battery-in-color,#f06292);margin-top:2px'></ha-icon>" +
        "<div class='grow'><div class='nm'></div><div class='st'></div></div>" +
        "<button class='btn' data-act='poll' title='Ask the car for fresh data'><ha-icon icon='mdi:refresh'></ha-icon>Update</button></div>" +
        "<div class='grid'>" +
        "<div class='left'>" +
        "<div class='bar' data-more='battery_level' style='--c:var(--energy-battery-in-color,#f06292)'><div class='row'><ha-icon icon='mdi:battery-high'></ha-icon><span class='big' data-v='soc'>–</span><span class='lbl'>battery</span><span class='km' data-v='erange'></span></div><div class='track'><i data-w='soc'></i></div></div>" +
        "<div class='bar' data-more='fuel_level' style='--c:var(--warning-color,#ff9800)'><div class='row'><ha-icon icon='mdi:gas-station'></ha-icon><span class='big' data-v='fuel'>–</span><span class='lbl'>fuel</span><span class='km' data-v='frange'></span></div><div class='track'><i data-w='fuel'></i></div></div>" +
        "<div class='total' data-v='total'></div>" +
        "<div class='chg'><ha-icon icon='mdi:ev-station'></ha-icon><div data-v='chg' style='flex:1;min-width:0'></div>" +
        "<button class='btn swbtn' data-act='sw' title='Turn the garage charger plug on or off'><ha-icon icon='mdi:power'></ha-icon><span></span></button></div>" +
        "</div>" +
        "<div class='right'><div class='car'></div><div class='chips'></div></div>" +
        "</div>" +
        "<div class='foot'></div>" +
        "</div></ha-card>";
      var self = this, r = this.shadowRoot;
      r.querySelector("[data-act='poll']").addEventListener("click", function (ev) {
        ev.stopPropagation();
        self._hass.callService("button", "press", { entity_id: self._e("button", "force_poll") });
        this.querySelector("ha-icon").setAttribute("icon", "mdi:timer-sand");
        var b = this; setTimeout(function () { b.querySelector("ha-icon").setAttribute("icon", "mdi:refresh"); }, 8000);
      });
      r.querySelector("[data-act='sw']").addEventListener("click", function (ev) {
        ev.stopPropagation();
        var c = self._config, st = self._hass.states[c.charger_switch];
        if (!st || st.state === "unavailable") return;
        var b = this, on = st.state === "on";
        b.disabled = true; b.querySelector("span").textContent = on ? "Turning off…" : "Turning on…";
        self._hass.callService("switch", on ? "turn_off" : "turn_on", { entity_id: c.charger_switch })
          .catch(function (e) { alert("Charger: " + (e && e.message ? e.message : e)); })
          .then(function () { setTimeout(function () { b.disabled = false; self._render(); }, 1500); });
      });
      r.addEventListener("click", function (ev) {
        var t = ev.target.closest("[data-more]");
        if (!t) return;
        var id = t.getAttribute("data-more");
        if (id.indexOf(".") < 0) id = (id === "location" ? "device_tracker." : id.indexOf("tire") >= 0 || /level|range|odometer|temperature/.test(id) ? "sensor." : "binary_sensor.") + self._config.prefix + "_" + id;
        self.dispatchEvent(new CustomEvent("hass-more-info", { detail: { entityId: id }, bubbles: true, composed: true }));
      });
      this._built = true;
    }

    _tyres() {
      var c = this._config, self = this;
      var keys = ["front_left", "front_right", "rear_left", "rear_right"];
      var v = keys.map(function (k) { return self._n("sensor", k + "_tire_pressure"); });
      var ok = v.filter(function (x) { return x !== null; });
      var avg = ok.length ? ok.reduce(function (a, b) { return a + b; }, 0) / ok.length : 0;
      return keys.map(function (k, i) {
        var kpa = v[i];
        var warn = kpa !== null && (kpa < c.tyre_low || Math.abs(kpa - avg) >= c.tyre_spread);
        return { key: k, kpa: kpa, psi: kpa === null ? null : kpa / 6.89476, warn: warn };
      });
    }

    _carSvg(t, open) {
      var W = 300, H = 250;
      var body = open ? "var(--warning-color,#ff9800)" : "var(--secondary-text-color)";
      var tyre = function (x, y, d) {
        var col = d.warn ? "var(--warning-color,#ff9800)" : "var(--primary-text-color)";
        var anchor = x < W / 2 ? "end" : "start";
        var tx = x < W / 2 ? x - 14 : x + 14;
        return "<rect x='" + (x - 7) + "' y='" + (y - 17) + "' width='14' height='34' rx='5' fill='" + (d.warn ? "var(--warning-color,#ff9800)" : "var(--secondary-text-color)") + "' opacity='" + (d.warn ? 0.9 : 0.55) + "'/>" +
          "<g data-more='" + d.key + "_tire_pressure' style='cursor:pointer'>" +
          "<text x='" + tx + "' y='" + (y - 1) + "' text-anchor='" + anchor + "' font-size='19' font-weight='500' fill='" + col + "'>" + (d.psi === null ? "–" : Math.round(d.psi)) + "<tspan font-size='12' font-weight='400' fill='var(--secondary-text-color)'> psi</tspan></text>" +
          "<text x='" + tx + "' y='" + (y + 15) + "' text-anchor='" + anchor + "' font-size='11.5' fill='var(--secondary-text-color)'>" + (d.kpa === null ? "" : Math.round(d.kpa) + " kPa") + "</text></g>";
      };
      // simple top-down SUV, nose at the top
      var cx = W / 2, bw = 92, top = 22, bot = 228;
      var x0 = cx - bw / 2, x1 = cx + bw / 2;
      var path = "M" + (x0 + 14) + "," + top + " Q" + cx + "," + (top - 8) + " " + (x1 - 14) + "," + top +
        " Q" + x1 + "," + (top + 4) + " " + x1 + "," + (top + 28) + " L" + x1 + "," + (bot - 22) +
        " Q" + x1 + "," + bot + " " + (x1 - 16) + "," + bot + " L" + (x0 + 16) + "," + bot +
        " Q" + x0 + "," + bot + " " + x0 + "," + (bot - 22) + " L" + x0 + "," + (top + 28) +
        " Q" + x0 + "," + (top + 4) + " " + (x0 + 14) + "," + top + "Z";
      return "<svg viewBox='0 0 " + W + " " + H + "' role='img' aria-label='Tyre pressures'>" +
        tyre(x0 - 4, 70, t[0]) + tyre(x1 + 4, 70, t[1]) + tyre(x0 - 4, 182, t[2]) + tyre(x1 + 4, 182, t[3]) +
        "<path d='" + path + "' fill='var(--card-background-color,#1c1c1c)' stroke='" + body + "' stroke-width='2.5'/>" +
        // windscreen, roof, rear window
        "<path d='M" + (x0 + 10) + ",78 Q" + cx + ",62 " + (x1 - 10) + ",78 L" + (x1 - 14) + ",98 Q" + cx + ",90 " + (x0 + 14) + ",98Z' fill='var(--secondary-text-color)' opacity='0.35'/>" +
        "<rect x='" + (x0 + 15) + "' y='104' width='" + (bw - 30) + "' height='76' rx='10' fill='var(--secondary-text-color)' opacity='0.12'/>" +
        "<path d='M" + (x0 + 14) + ",188 Q" + cx + ",184 " + (x1 - 14) + ",188 L" + (x1 - 10) + ",204 Q" + cx + ",212 " + (x0 + 10) + ",204Z' fill='var(--secondary-text-color)' opacity='0.35'/>" +
        // headlights
        "<path d='M" + (x0 + 8) + ",30 l18,-5' stroke='var(--secondary-text-color)' stroke-width='3' stroke-linecap='round' opacity='0.6'/>" +
        "<path d='M" + (x1 - 8) + ",30 l-18,-5' stroke='var(--secondary-text-color)' stroke-width='3' stroke-linecap='round' opacity='0.6'/>" +
        "</svg>";
    }

    _render() {
      if (!this._hass || !this._config) return;
      if (!this._built) this._build();
      var c = this._config, h = this._hass, r = this.shadowRoot, self = this;
      var set = function (k, v) { var el = r.querySelector("[data-v='" + k + "']"); if (el && el.innerHTML !== v) el.innerHTML = v; };
      var width = function (k, p) { var el = r.querySelector("[data-w='" + k + "']"); if (el) el.style.width = Math.max(0, Math.min(100, p || 0)) + "%"; };

      var soc = this._n("sensor", "battery_level"), fuel = this._n("sensor", "fuel_level");
      var range = this._n("sensor", "range"), frange = this._n("sensor", "fuel_range");
      var erange = range !== null && frange !== null && range >= frange ? range - frange : null;
      set("soc", soc === null ? "–" : Math.round(soc) + "%");
      set("fuel", fuel === null ? "–" : Math.round(fuel) + "%");
      set("erange", erange === null ? "" : "≈ " + Math.round(erange) + " km");
      set("frange", frange === null ? "" : Math.round(frange) + " km");
      set("total", range === null ? "" : "Total range " + Math.round(range) + " km");
      width("soc", soc); width("fuel", fuel);

      // status line
      var loc = this._s("device_tracker", "location");
      var locked = this._s("binary_sensor", "locked");  // lock device class: on = unlocked
      var lockedTxt = locked === "on" ? "Unlocked" : locked === "off" ? "Locked" : "";
      var lockSt = h.states[this._e("binary_sensor", "locked")];
      if (lockSt && lockSt.attributes.device_class !== "lock") lockedTxt = locked === "on" ? "Locked" : locked === "off" ? "Unlocked" : "";
      var upd = this._s("sensor", "telemetry_last_updated");
      var name = c.name;
      r.querySelector(".nm").textContent = name;
      var where = loc === "home" ? "At home" : loc === "not_home" ? "Away" : loc ? loc.charAt(0).toUpperCase() + loc.slice(1) : "";
      r.querySelector(".st").textContent = [where, lockedTxt, upd ? "updated " + ago(upd) : ""].filter(Boolean).join(" · ");

      // charging
      var pw = parseFloat(h.states[c.charger_power] && h.states[c.charger_power].state) || 0;
      var sw = h.states[c.charger_switch] ? h.states[c.charger_switch].state : null;
      var carChg = this._s("binary_sensor", "charging") === "on";
      var chg = r.querySelector(".chg"), txt, cls = "";
      if (pw > 10 || carChg) {
        cls = "on";
        var eta = this._eta(soc, pw > 200 ? pw / 1000 : (this._learned && this._learned.kw));
        txt = "Charging" + (pw > 10 ? " at " + (pw >= 1000 ? (pw / 1000).toFixed(1) + " kW" : Math.round(pw) + " W") : "") +
          "<small>" + (eta ? esc(eta.txt) : "Charger in the garage") + "</small>";
      } else if (loc && loc !== "home") {
        txt = "Not charging<small>The car is away</small>";
      } else if (this._hint) {
        cls = "warn";
        txt = "Probably unplugged<small>There's enough solar to charge but the car isn't drawing power</small>";
      } else if (soc !== null && soc >= 99) {
        txt = "Fully charged";
      } else {
        var full = this._learned && this._learned.kw ? (100 - (soc || 0)) * this._learned.kpp / this._learned.kw : null;
        txt = "Not charging<small>" + (sw === "on" ? "Charger is on but nothing is drawing" : "Waiting for solar or off-peak") +
          (full && soc !== null ? " · a full charge takes about " + dur(full) : "") + "</small>";
        if (sw === "on") cls = "warn";
      }
      chg.className = "chg " + cls;
      chg.querySelector("ha-icon").setAttribute("icon", cls === "warn" ? "mdi:power-plug-off" : cls === "on" ? "mdi:ev-station" : "mdi:ev-plug-type2");
      set("chg", txt);
      var swb = r.querySelector("[data-act='sw']");
      if (!c.charger_switch || !h.states[c.charger_switch]) swb.style.display = "none";
      else if (!swb.disabled) {
        var son = sw === "on";
        swb.classList.toggle("on", son);
        swb.querySelector("span").textContent = sw === "unavailable" ? "Charger offline" : son ? "Charger on" : "Charger off";
        swb.title = son ? "Tap to turn the garage charger off" : "Tap to turn the garage charger on";
      }

      // tyres + body
      var doors = this._s("binary_sensor", "doors") === "on";
      var windows = this._s("binary_sensor", "windows") === "on";
      var t = this._tyres();
      var key = t.map(function (x) { return x.kpa === null ? "-" : x.kpa.toFixed(0) + (x.warn ? "!" : ""); }).join(",") + "|" + doors;
      if (key !== this._carKey) { this._carKey = key; r.querySelector(".car").innerHTML = this._carSvg(t, doors); }

      var chips = [];
      var chip = function (icon, text, warn, more) { chips.push("<span class='chip" + (warn ? " warn" : "") + "' data-more='" + more + "'><ha-icon icon='" + icon + "'></ha-icon>" + esc(text) + "</span>"); };
      if (lockedTxt) chip(lockedTxt === "Locked" ? "mdi:lock" : "mdi:lock-open-variant", lockedTxt, lockedTxt === "Unlocked", "locked");
      chip(doors ? "mdi:car-door" : "mdi:car-door-lock", doors ? "Door open" : "Doors shut", doors, "doors");
      chip(windows ? "mdi:car-windshield-outline" : "mdi:car-windshield", windows ? "Window open" : "Windows up", windows, "windows");
      if (this._s("binary_sensor", "sentry_mode") === "on") chip("mdi:cctv", "Sentry on", false, "sentry_mode");
      if (this._s("binary_sensor", "a_c") === "on") chip("mdi:air-conditioner", "A/C on", false, "a_c");
      var cab = this._n("sensor", "cabin_temperature");
      if (cab !== null) chip("mdi:thermometer", "Cabin " + Math.round(cab) + "°", false, "cabin_temperature");
      if (t.some(function (x) { return x.warn; })) chip("mdi:car-tire-alert", "Check tyres", true, "front_left_tire_pressure");
      var ch = chips.join("");
      var chipsEl = r.querySelector(".chips");
      if (chipsEl.innerHTML !== ch) chipsEl.innerHTML = ch;

      // footer
      var odo = this._n("sensor", "odometer");
      var svc = this._s("sensor", "last_service_date");
      var foot = [];
      if (odo !== null) foot.push("<span data-more='odometer'>Odometer " + Math.round(odo).toLocaleString() + " km</span>");
      if (svc && svc !== "unknown" && svc !== "unavailable") foot.push("<span>Last service " + esc(svc) + "</span>");
      if (loc) foot.push("<span data-more='location'>Location: " + esc(where) + "</span>");
      foot.push("<span data-more='battery_level'>Battery history</span>");
      var fh = foot.join("");
      var footEl = r.querySelector(".foot");
      if (footEl.innerHTML !== fh) footEl.innerHTML = fh;
    }
  }

  if (!customElements.get("car-card")) customElements.define("car-card", CarCard);
  window.customCards = window.customCards || [];
  window.customCards.push({ type: "car-card", name: "Car Card", description: "Battery, fuel, tyres, locks and charging for your car." });
  console.info("%c CAR-CARD %c v" + VERSION + " ", "color:white;background:#f06292;font-weight:700;", "color:#f06292;background:white;font-weight:700;");
})();
