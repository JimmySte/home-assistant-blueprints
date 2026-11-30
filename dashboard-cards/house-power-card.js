/*
 * house-power-card — what each metered device in the house is using right now and today.
 *   type: custom:house-power-card
 *   home_power: sensor.current_load                       # whole-house power (W)
 *   home_today: sensor.sungrow_sg80rs_daily_load_energy   # whole-house energy today (kWh)
 *   exclude: [sungrow, forecast]                          # extra words/entity ids to leave out
 * Every power sensor (W/kW) is found automatically and grouped by device; sensors on the same
 * device are added together (e.g. the network switch's PoE ports). "Everything else" is the
 * house total minus the metered devices.
 */
(function () {
  var VERSION = "1.0.3";
  var DEFAULT_EXCLUDE = ["sungrow", "forecast", "production", "battery_power", "current_load", "current_power", "solar", "grid"];
  var ICONS = [
    [/wash/i, "mdi:washing-machine"], [/dry/i, "mdi:tumble-dryer"], [/dish/i, "mdi:dishwasher"],
    [/tv|television/i, "mdi:television"], [/study|desk|computer|pc/i, "mdi:desk"], [/charger|ev|byd|car/i, "mdi:ev-station"],
    [/hood|stove|oven|cook/i, "mdi:stove"], [/fridge|freezer/i, "mdi:fridge"], [/usw|switch|poe|network|router/i, "mdi:lan"],
    [/kettle/i, "mdi:kettle"], [/heater|heat/i, "mdi:radiator"], [/light|lamp/i, "mdi:lightbulb"]
  ];

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }
  function fmtW(w) {
    if (w == null || isNaN(w)) return "–";
    return Math.abs(w) >= 1000 ? (w / 1000).toFixed(w >= 10000 ? 1 : 2) + " kW" : Math.round(w) + " W";
  }
  function fmtKwh(k) {
    if (k == null || isNaN(k)) return "";
    return (k >= 10 ? k.toFixed(1) : k.toFixed(2)) + " kWh";
  }
  function watts(st) {
    if (!st) return null;
    var v = parseFloat(st.state);
    if (isNaN(v)) return null;
    return (st.attributes.unit_of_measurement || "").toLowerCase() === "kw" ? v * 1000 : v;
  }

  class HousePowerCard extends HTMLElement {
    setConfig(config) {
      this._config = Object.assign({
        home_power: "sensor.current_load",
        home_today: "sensor.sungrow_sg80rs_daily_load_energy",
        exclude: [],
        title: "Home"
      }, config || {});
      this._built = false;
      if (this._hass) this._render();
    }
    set hass(h) {
      this._hass = h;
      if (!this._devAt || Date.now() - this._devAt > 10 * 60000) { this._devAt = Date.now(); this._discover(); }
      if (!this._todayAt || Date.now() - this._todayAt > 5 * 60000) { this._todayAt = Date.now(); this._loadToday(); }
      this._render();
    }
    getCardSize() { return 6; }

    _excluded(id) {
      var c = this._config, words = DEFAULT_EXCLUDE.concat(c.exclude || []);
      if (id === c.home_power) return true;
      return words.some(function (w) { return id === w || id.toLowerCase().indexOf(String(w).toLowerCase()) !== -1; });
    }

    _discover() {
      var h = this._hass, self = this, ents = h.entities || {}, groups = {};
      Object.keys(h.states).forEach(function (id) {
        if (id.indexOf("sensor.") !== 0) return;
        var st = h.states[id], unit = (st.attributes.unit_of_measurement || "").toLowerCase();
        if (st.attributes.device_class !== "power" && unit !== "w" && unit !== "kw") return;
        if (unit !== "w" && unit !== "kw") return;
        if (self._excluded(id)) return;
        var e = ents[id] || {}, dev = (h.devices || {})[e.device_id] || null;
        if (dev && self._excluded(String(dev.name_by_user || dev.name || "").toLowerCase().replace(/\s+/g, "_"))) return;
        var key = e.device_id || id;
        if (!groups[key]) {
          var area = (h.areas || {})[e.area_id || (dev && dev.area_id)];
          groups[key] = { key: key, name: String((dev && (dev.name_by_user || dev.name)) || st.attributes.friendly_name || id).replace(/\s+power$/i, ""),
            area: area ? area.name : "", power: [], energy: null };
        }
        groups[key].power.push(id);
      });
      // an energy meter on the same device, for "today"
      Object.keys(groups).forEach(function (k) {
        if (!ents) return;
        var best = null;
        Object.keys(ents).forEach(function (id) {
          var e = ents[id];
          if (e.device_id !== k || id.indexOf("sensor.") !== 0) return;
          var st = h.states[id];
          if (!st || st.attributes.device_class !== "energy") return;
          if (/saved|difference|running|program|cost/i.test(id)) return;
          if (!best || id.length < best.length) best = id;
        });
        groups[k].energy = best;
      });
      this._groups = Object.keys(groups).map(function (k) { return groups[k]; });
      this._loadToday();
    }

    async _loadToday() {
      var h = this._hass, c = this._config;
      if (!h || !this._groups) return;
      var ids = this._groups.map(function (g) { return g.energy; }).filter(Boolean);
      if (!ids.length) return;
      var mid = new Date(); mid.setHours(0, 0, 0, 0);
      try {
        var r = await h.callWS({ type: "recorder/statistics_during_period", start_time: mid.toISOString(),
          statistic_ids: ids, period: "hour", types: ["change"] });
        var today = {};
        ids.forEach(function (id) {
          var rows = r[id] || [], sum = 0;
          rows.forEach(function (x) { if (x.change != null) sum += x.change; });
          // the current hour isn't in the statistics yet; it'll appear on the next refresh
          today[id] = sum;
        });
        this._today = today;
        this._render();
      } catch (e) { /* statistics not available */ }
    }

    _icon(name) {
      for (var i = 0; i < ICONS.length; i++) if (ICONS[i][0].test(name)) return ICONS[i][1];
      return "mdi:power-plug";
    }

    _build() {
      if (!this.shadowRoot) this.attachShadow({ mode: "open" });
      this.shadowRoot.innerHTML =
        "<style>" +
        ":host{display:block;}" +
        "ha-card{padding:16px;box-sizing:border-box;}" +
        ".hd{display:flex;align-items:center;gap:10px;margin-bottom:12px;}" +
        ".hd ha-icon{--mdc-icon-size:28px;color:var(--primary-text-color);}" +
        ".hd .nm{font-size:18px;font-weight:500;}" +
        ".hd .st{font-size:13px;color:var(--secondary-text-color);}" +
        ".row{display:grid;grid-template-columns:28px minmax(0,1fr) auto;align-items:center;gap:4px 10px;padding:7px 4px;border-radius:10px;cursor:pointer;}" +
        ".row:hover{background:rgba(127,127,127,0.08);}" +
        ".row ha-icon{--mdc-icon-size:22px;color:var(--secondary-text-color);}" +
        ".row.on ha-icon{color:var(--energy-non-fossil-color, #0f9d58);}" +
        ".row.big ha-icon{color:var(--warning-color,#ff9800);}" +
        ".row.off{opacity:0.5;}" +
        ".n{font-size:14px;line-height:18px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}" +
        ".n small{color:var(--secondary-text-color);font-size:12px;margin-left:6px;}" +
        ".v{font-size:14px;font-weight:500;text-align:right;font-variant-numeric:tabular-nums;line-height:18px;}" +
        ".v small{display:block;font-size:11px;font-weight:400;color:var(--secondary-text-color);}" +
        ".bar{grid-column:2 / 4;height:5px;border-radius:3px;background:rgba(127,127,127,0.15);overflow:hidden;margin-top:-2px;}" +
        ".bar i{display:block;height:100%;border-radius:3px;background:var(--energy-non-fossil-color, #0f9d58);}" +
        ".row.big .bar i{background:var(--warning-color,#ff9800);}" +
        ".row.rest .bar i{background:var(--secondary-text-color);opacity:0.5;}" +
        ".sep{height:1px;background:var(--divider-color,rgba(127,127,127,0.25));margin:6px 4px;}" +
        ".foot{font-size:12px;color:var(--secondary-text-color);margin:8px 4px 0;}" +
        "</style>" +
        "<ha-card><div class='hd'><ha-icon icon='mdi:home-lightning-bolt'></ha-icon><div><div class='nm'></div><div class='st'></div></div></div>" +
        "<div class='list'></div><div class='foot'></div></ha-card>";
      var self = this;
      this.shadowRoot.querySelector(".list").addEventListener("click", function (ev) {
        var r = ev.target.closest("[data-id]");
        if (r) self.dispatchEvent(new CustomEvent("hass-more-info", { detail: { entityId: r.getAttribute("data-id") }, bubbles: true, composed: true }));
      });
      this._built = true;
    }

    _render() {
      if (!this._hass || !this._config) return;
      if (!this._built) this._build();
      var h = this._hass, c = this._config, r = this.shadowRoot, today = this._today || {};
      var home = watts(h.states[c.home_power]);
      var homeToday = h.states[c.home_today] ? parseFloat(h.states[c.home_today].state) : null;
      r.querySelector(".nm").textContent = c.title;
      r.querySelector(".st").textContent = (home == null ? "" : fmtW(home) + " now") + (homeToday != null && !isNaN(homeToday) ? " · " + fmtKwh(homeToday) + " today" : "");

      var rows = (this._groups || []).map(function (g) {
        var sum = 0, any = false;
        g.power.forEach(function (id) { var w = watts(h.states[id]); if (w != null) { sum += Math.max(0, w); any = true; } });
        return { g: g, w: any ? sum : null, kwh: g.energy ? today[g.energy] : null };
      });
      rows.sort(function (a, b) { return (b.w == null ? -1 : b.w) - (a.w == null ? -1 : a.w); });
      var metered = rows.reduce(function (s, x) { return s + (x.w || 0); }, 0);
      var meteredToday = rows.reduce(function (s, x) { return s + (x.kwh || 0); }, 0);
      var rest = home == null ? null : Math.max(0, home - metered);
      var restToday = homeToday == null || isNaN(homeToday) ? null : Math.max(0, homeToday - meteredToday);
      var scale = Math.max(home || 0, metered, 1);
      var self = this;
      // "Everything else" sits in the list by size, like any other device
      if (rest != null) rows.push({ rest: true, w: rest, kwh: restToday, g: { name: "Everything else", power: [c.home_power] } });
      rows.sort(function (a, b) { return (b.w == null ? -1 : b.w) - (a.w == null ? -1 : a.w); });
      var acList = c.ac_entities || Object.keys(h.states).filter(function (id) { return id.indexOf("climate.") === 0; });
      var acOn = acList.some(function (id) {
        if (!h.states[id]) return false;
        var s = h.states[id];
        return s.state !== "off" && s.state !== "unavailable" && s.state !== "unknown" &&
          (!s.attributes.hvac_action || ["off", "idle"].indexOf(s.attributes.hvac_action) === -1);
      });
      // hide devices that aren't using anything; they're listed by name underneath instead
      var idle = rows.filter(function (x) { return !x.rest && x.w != null && x.w < 1; }).map(function (x) { return x.g.name; });
      var offline = rows.filter(function (x) { return !x.rest && x.w == null; }).map(function (x) { return x.g.name; });
      rows = rows.filter(function (x) { return x.rest || (x.w != null && x.w >= 1); });
      var html = rows.map(function (x) {
        var g = x.g, w = x.w, cls = w == null ? "off" : w >= 1000 ? "on big" : w >= 5 ? "on" : "";
        if (x.rest) {
          return "<div class='row rest' data-id='" + esc(c.home_power) + "'><ha-icon icon='mdi:home-outline'></ha-icon>" +
            "<div class='n'>Everything else<small>" + (acOn ? "AC is on · " : "") + "not separately metered</small></div>" +
            "<div class='v'>" + fmtW(w) + (x.kwh != null ? "<small>" + fmtKwh(x.kwh) + " today</small>" : "") + "</div>" +
            "<div class='bar'><i style='width:" + Math.min(100, w / scale * 100) + "%'></i></div></div>";
        }
        return "<div class='row " + cls + "' data-id='" + esc(g.power[0]) + "'><ha-icon icon='" + self._icon(g.name) + "'></ha-icon>" +
          "<div class='n'>" + esc(g.name) + (g.area ? "<small>" + esc(g.area) + "</small>" : "") + "</div>" +
          "<div class='v'>" + (w == null ? "offline" : fmtW(w)) + (x.kwh != null ? "<small>" + fmtKwh(x.kwh) + " today</small>" : "") + "</div>" +
          "<div class='bar'><i style='width:" + (w ? Math.min(100, w / scale * 100) : 0) + "%'></i></div></div>";
      }).join("");
      var list = r.querySelector(".list");
      if (list.innerHTML !== html) list.innerHTML = html;
      var foot = [];
      if (idle.length) foot.push("Not using anything: " + idle.join(", ") + ".");
      if (offline.length) foot.push("Offline: " + offline.join(", ") + ".");
      foot.push("Metered devices: " + fmtW(metered) + " of " + fmtW(home) + ". Tap a row for its history.");
      r.querySelector(".foot").textContent = (this._groups || []).length ? foot.join(" ") : "No power-metered devices found.";
    }
  }

  if (!customElements.get("house-power-card")) customElements.define("house-power-card", HousePowerCard);
  window.customCards = window.customCards || [];
  window.customCards.push({ type: "house-power-card", name: "House Power Card", description: "What each metered device in the house is using now and today." });
  console.info("%c HOUSE-POWER-CARD %c v" + VERSION + " ", "color:white;background:#0f9d58;font-weight:700;", "color:#0f9d58;background:white;font-weight:700;");
})();
