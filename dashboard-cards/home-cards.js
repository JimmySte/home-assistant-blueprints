/*
 * Home Cards for Home Assistant
 *  - custom:room-card       a room tile: temperature, humidity, AC zone, light
 *  - custom:tabs-card       shows one of several cards, with tabs to switch
 *  - custom:attention-card  a strip of things that need attention; hidden when all is well
 */
(function () {
  var VERSION = "1.8.8";

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function num(h, id) {
    var st = id && h.states[id];
    if (!st) return null;
    var v = parseFloat(st.state);
    return isNaN(v) ? null : v;
  }
  function fire(el, type, detail) {
    el.dispatchEvent(new CustomEvent(type, { detail: detail, bubbles: true, composed: true }));
  }
  function moreInfo(el, id) { if (id) fire(el, "hass-more-info", { entityId: id }); }
  function tempOf(h, id) {
    if (id && id.indexOf("climate.") === 0) {
      var st = h.states[id];
      var v = st ? parseFloat(st.attributes.current_temperature) : NaN;
      return isNaN(v) ? null : v;
    }
    return num(h, id);
  }
  function listOf(x) { return !x ? [] : Array.isArray(x) ? x : [x]; }
  function unit(h, id) {
    var st = id && h.states[id];
    return st && st.attributes.unit_of_measurement ? st.attributes.unit_of_measurement : "";
  }
  function fmt(h, id, digits) {
    var v = num(h, id);
    if (v === null) return "–";
    return v.toFixed(digits === undefined ? 1 : digits);
  }
  var ZONE_COLORS = {
    cool: "var(--state-climate-cool-color, #2b9af9)",
    heat: "var(--state-climate-heat-color, #ff8100)",
    heat_cool: "var(--state-climate-heat_cool-color, #008000)",
    fan_only: "var(--state-climate-fan_only-color, #8a8a8a)",
    dry: "var(--state-climate-dry-color, #efbd07)"
  };

  /* ===================================================================== */
  /* room-card                                                              */
  /* ===================================================================== */
  class RoomCard extends HTMLElement {
    static getStubConfig() { return { name: "Room" }; }

    setConfig(config) {
      if (!config || (!config.temperature && !config.name)) throw new Error("Set at least name and temperature");
      this._config = config;
      this._built = false;
      if (this._hass) this.hass = this._hass;
    }

    set hass(h) {
      this._hass = h;
      if (!this._built) this._build();
      this._update();
    }

    getCardSize() { return 2; }
    getGridOptions() { return { columns: 6, min_columns: 4, rows: this._config && this._config.show_temp === false ? "auto" : 2 }; }

    _build() {
      var c = this._config, self = this;
      if (!this.shadowRoot) this.attachShadow({ mode: "open" });
      var extras = (c.extras || []).map(function (x, i) {
        return "<div class='x' data-i='" + i + "'><ha-icon></ha-icon><span></span></div>";
      }).join("");
      this.shadowRoot.innerHTML =
        "<style>" +
        ":host{display:block;height:100%;}" +
        "ha-card{height:100%;box-sizing:border-box;padding:10px 10px 10px 12px;display:flex;flex-direction:column;gap:6px;cursor:pointer;}" +
        ".top{display:flex;align-items:center;justify-content:space-between;gap:6px;}" +
        ".name{font-size:13px;font-weight:500;color:var(--secondary-text-color);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}" +
        ".light{width:30px;height:30px;border-radius:50%;display:flex;align-items:center;justify-content:center;flex:none;" +
        "background:var(--ha-color-fill-neutral-normal-resting, rgba(127,127,127,0.18));color:var(--secondary-text-color);border:none;cursor:pointer;" +
        "user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;touch-action:manipulation;}" +
        ".light[hidden]{display:none;}" +
        ".light.on{background:var(--state-light-active-color, #ff9800);color:#fff;}" +
        ".light.na{opacity:0.35;}" +
        ".light ha-icon{--mdc-icon-size:18px;}" +
        ".btns{display:flex;gap:4px;flex:none;}" +
        ".light,.blind{width:28px !important;height:28px !important;}" +
        ".blind{width:30px;height:30px;border-radius:50%;display:flex;align-items:center;justify-content:center;flex:none;border:none;cursor:pointer;" +
        "background:var(--ha-color-fill-neutral-normal-resting, rgba(127,127,127,0.18));color:var(--secondary-text-color);user-select:none;-webkit-user-select:none;}" +
        ".blind[hidden]{display:none;}" +
        ".blind.on{background:var(--state-cover-active-color, #b14adc);color:#fff;}" +
        ".blind ha-icon{--mdc-icon-size:18px;}" +
        ".mid{display:flex;align-items:baseline;gap:10px;}" +
        ".mid[hidden]{display:none;}" +
        ".temp{font-size:26px;font-weight:400;font-variant-numeric:tabular-nums;color:var(--primary-text-color);}" +
        ".temp small{font-size:13px;color:var(--secondary-text-color);margin-left:1px;}" +
        ".hum{font-size:13px;color:var(--secondary-text-color);display:flex;align-items:center;gap:2px;}" +
        ".hum ha-icon{--mdc-icon-size:15px;color:var(--state-sensor-humidity-color, #2196f3);}" +
        ".zone{display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:500;padding:2px 8px;border-radius:10px;align-self:flex-start;" +
        "background:var(--ha-color-fill-neutral-quiet-resting, rgba(127,127,127,0.10));color:var(--secondary-text-color);}" +
        ".zone[hidden]{display:none;}" +
        ".zone.on{background:var(--zc);color:#fff;}" +
        ".zone ha-icon{--mdc-icon-size:13px;}" +
        ".extras{display:flex;flex-wrap:wrap;gap:4px 12px;}" +
        ".x{display:flex;align-items:center;gap:3px;font-size:12px;color:var(--secondary-text-color);white-space:nowrap;}" +
        ".x ha-icon{--mdc-icon-size:14px;}" +
        ".apps{display:flex;flex-wrap:wrap;gap:6px;}" +
        ".app{display:inline-flex;align-items:center;gap:6px;padding:4px 10px 4px 6px;border-radius:14px;font-size:12px;max-width:100%;box-sizing:border-box;" +
        "background:var(--ha-color-fill-neutral-quiet-resting, rgba(127,127,127,0.10));color:var(--secondary-text-color);white-space:normal;line-height:15px;}" +
        ".app ha-icon{flex:none;}" +
        ".app ha-icon{--mdc-icon-size:18px;}" +
        ".app b{font-weight:500;color:var(--primary-text-color);}" +
        ".app.run{background:color-mix(in srgb, var(--primary-color) 22%, transparent);}" +
        ".app.run ha-icon{color:var(--primary-color);}" +
        ".app .warn{color:var(--warning-color, #ffa600);}" +
        ".brk{display:none;}" +
        ".acc{display:flex;align-items:center;gap:6px;flex-wrap:wrap;width:100%;}" +
        ".acc{container-type:inline-size;}" +
        ".acc .md{display:flex;gap:4px;flex:1;min-width:0;}" +
        ".acc .md button{flex:0 1 34px;min-width:24px;}" +
        "@container (max-width:330px){.acc .cur{display:none;}}" +
        ".acc button{border:none;cursor:pointer;font:inherit;color:var(--secondary-text-color);background:var(--ha-color-fill-neutral-quiet-resting, rgba(127,127,127,0.12));}" +
        ".acc .md button{width:34px;height:30px;border-radius:15px;display:flex;align-items:center;justify-content:center;padding:0;}" +
        ".acc .md button ha-icon{--mdc-icon-size:17px;}" +
        ".acc .md button.on{background:var(--mc);color:#fff;}" +
        ".acc .sp{display:flex;align-items:center;gap:2px;flex:none;}" +
        ".acc .sp button{width:30px;height:30px;border-radius:50%;font-size:18px;line-height:1;padding:0;}" +
        ".acc .sp span{min-width:48px;text-align:center;font-size:15px;font-variant-numeric:tabular-nums;color:var(--primary-text-color);}" +
        ".acc.off .sp span{color:var(--secondary-text-color);}" +
        ".acc .cur{font-size:12px;color:var(--secondary-text-color);white-space:nowrap;}" +
        (c.row ? ":host{height:auto;}" +
          "ha-card{background:none;border:none;box-shadow:none;border-radius:0;padding:8px 2px;flex-direction:row;flex-wrap:wrap;align-items:center;gap:0 8px;height:auto;cursor:default;}" +
          ".top{display:contents;}" +
          ".name{order:1;flex:1;min-width:0;font-size:14px;color:var(--primary-text-color);cursor:pointer;}" +
          ".btns{order:2;gap:6px;}" +
          ".light,.blind{width:32px !important;height:32px !important;}" +
          ".brk{display:block;order:3;flex-basis:100%;height:0;}" +
          ".zone,.apps,.extras,.acc{order:4;margin-top:6px;}" +
          ".app{padding:3px 9px 3px 5px;}" : "") +
        "</style>" +
        "<ha-card>" +
        "<div class='top'><div class='name'></div><div class='btns'>" +
        "<button class='blind' hidden aria-label='Blinds'><ha-icon icon='mdi:blinds-horizontal'></ha-icon></button>" +
        "<button class='light' hidden aria-label='Light'><ha-icon icon='mdi:lightbulb'></ha-icon></button></div></div>" +
        "<div class='brk'></div>" +
        "<div class='mid'" + (c.show_temp === false ? " hidden" : "") + "><div class='temp'></div><div class='hum'><ha-icon icon='mdi:water-percent'></ha-icon><span></span></div></div>" +
        "<div class='zone' hidden><ha-icon icon='mdi:air-conditioner'></ha-icon><span></span></div>" +
        (c.ac_controls && c.climate ? "<div class='acc'><div class='md'></div><span class='cur'></span><div class='sp'><button class='dn' aria-label='Lower'>&minus;</button><span></span><button class='up' aria-label='Raise'>+</button></div></div>" : "") +
        (extras ? "<div class='extras'>" + extras + "</div>" : "") +
        ((c.appliances || []).length ? "<div class='apps'>" + c.appliances.map(function (a, i) {
          return "<div class='app' data-i='" + i + "'><ha-icon icon='" + esc(a.icon || "mdi:power-plug") + "'></ha-icon><span></span></div>";
        }).join("") + "</div>" : "") +
        "</ha-card>";
      var r = this.shadowRoot;
      this._els = {
        card: r.querySelector("ha-card"), name: r.querySelector(".name"), light: r.querySelector(".light"), blind: r.querySelector(".blind"),
        temp: r.querySelector(".temp"), hum: r.querySelector(".hum"), humv: r.querySelector(".hum span"),
        zone: r.querySelector(".zone"), zonev: r.querySelector(".zone span")
      };
      var tgt = c.row ? this._els.name : this._els.card;
      tgt.addEventListener("click", function () { moreInfo(self, c.temperature || c.climate || listOf(c.light)[0] || listOf(c.blinds)[0]); });
      // light button: tap toggles, hold (half a second) opens the light's controls
      var lb = this._els.light, lHold = null, lLong = false;
      var lCancel = function () { clearTimeout(lHold); lHold = null; };
      lb.addEventListener("pointerdown", function () {
        lLong = false; lCancel();
        lHold = setTimeout(function () { lLong = true; moreInfo(self, listOf(c.light)[0]); }, 500);
      });
      ["pointerup", "pointerleave", "pointercancel"].forEach(function (ev) { lb.addEventListener(ev, lCancel); });
      lb.addEventListener("contextmenu", function (e) { e.preventDefault(); });
      lb.addEventListener("click", function (e) {
        e.stopPropagation();
        if (lLong) { lLong = false; return; }
        var ls = listOf(c.light).filter(function (id) { return self._hass.states[id]; });
        if (!ls.length) return;
        var anyOn = ls.some(function (id) { return self._hass.states[id].state === "on"; });
        self._hass.callService("homeassistant", anyOn ? "turn_off" : "turn_on", { entity_id: ls });
      });
      this._els.zone.addEventListener("click", function (e) { e.stopPropagation(); moreInfo(self, c.climate); });
      var acc = r.querySelector(".acc");
      if (acc) {
        var cs = this._hass && this._hass.states[c.climate];
        var MI = { off: "mdi:power", cool: "mdi:snowflake", heat: "mdi:fire", heat_cool: "mdi:sun-snowflake-variant", fan_only: "mdi:fan", dry: "mdi:water-percent" };
        var ML2 = { off: "Off", cool: "Cool", heat: "Heat", heat_cool: "Auto", fan_only: "Fan", dry: "Dry" };
        var have = cs ? cs.attributes.hvac_modes || [] : Object.keys(MI);
        var md = acc.querySelector(".md");
        ["off", "cool", "heat", "heat_cool", "fan_only", "dry"].filter(function (m) { return have.indexOf(m) !== -1; }).forEach(function (m) {
          var b = document.createElement("button");
          b.setAttribute("data-m", m); b.title = ML2[m];
          b.style.setProperty("--mc", m === "off" ? "var(--secondary-text-color)" : ZONE_COLORS[m]);
          b.innerHTML = "<ha-icon icon='" + MI[m] + "'></ha-icon>";
          b.addEventListener("click", function (e) { e.stopPropagation(); self._hass.callService("climate", "set_hvac_mode", { entity_id: c.climate, hvac_mode: m }); });
          md.appendChild(b);
        });
        var step = function (d) {
          var st = self._hass.states[c.climate]; if (!st) return;
          var a = st.attributes, stp = a.target_temp_step || 0.5;
          var cur = self._pendingT !== undefined ? self._pendingT : parseFloat(a.temperature);
          if (isNaN(cur)) return;
          cur = Math.min(a.max_temp || 32, Math.max(a.min_temp || 16, Math.round((cur + d * stp) / stp) * stp));
          self._pendingT = cur;
          acc.querySelector(".sp span").textContent = cur.toFixed(1) + "°";
          clearTimeout(self._tT);
          self._tT = setTimeout(function () {
            self._hass.callService("climate", "set_temperature", { entity_id: c.climate, temperature: cur });
            setTimeout(function () { self._pendingT = undefined; }, 3000);
          }, 900);
        };
        acc.querySelector(".dn").addEventListener("click", function (e) { e.stopPropagation(); step(-1); });
        acc.querySelector(".up").addEventListener("click", function (e) { e.stopPropagation(); step(1); });
        acc.querySelector(".cur").addEventListener("click", function (e) { e.stopPropagation(); moreInfo(self, c.climate); });
      }
      var bl = this._els.blind, hold = null, long = false;
      bl.addEventListener("pointerdown", function () {
        long = false;
        hold = setTimeout(function () { long = true; moreInfo(self, listOf(c.blinds)[0]); }, 550);
      });
      ["pointerup", "pointerleave", "pointercancel"].forEach(function (ev) { bl.addEventListener(ev, function () { clearTimeout(hold); }); });
      bl.addEventListener("contextmenu", function (e) { e.preventDefault(); });
      bl.addEventListener("click", function (e) {
        e.stopPropagation();
        if (long) { long = false; return; }
        var ids = listOf(c.blinds).filter(function (id) { return self._hass.states[id]; });
        if (!ids.length) return;
        var anyOpen = ids.some(function (id) { return self._hass.states[id].state !== "closed"; });
        self._hass.callService("cover", anyOpen ? "close_cover" : "open_cover", { entity_id: ids });
      });
      r.querySelectorAll(".x").forEach(function (el) {
        var x = c.extras[Number(el.getAttribute("data-i"))];
        el.addEventListener("click", function (e) { e.stopPropagation(); moreInfo(self, x.entity); });
      });
      r.querySelectorAll(".app").forEach(function (el) {
        var a = c.appliances[Number(el.getAttribute("data-i"))];
        el.addEventListener("click", function (e) { e.stopPropagation(); moreInfo(self, a.more || a.status || a.running || a.power); });
      });
      this._built = true;
    }

    _update() {
      var c = this._config, h = this._hass, e = this._els;
      e.name.textContent = c.name || "";
      var t = tempOf(h, c.temperature);
      e.temp.innerHTML = t === null ? "–" : esc(t.toFixed(1)) + "<small>°</small>";
      var hu = num(h, c.humidity);
      e.hum.style.display = hu === null ? "none" : "";
      e.humv.textContent = hu === null ? "" : Math.round(hu) + "%";

      if (c.light) {
        var lights = listOf(c.light).map(function (id) { return h.states[id]; }).filter(Boolean);
        e.light.hidden = false;
        // use the light's own icon if it has one (e.g. a cupboard for cabinet lights)
        var lic = c.light_icon || (lights[0] && lights[0].attributes.icon) || "mdi:lightbulb";
        var licEl = e.light.querySelector("ha-icon");
        if (licEl.getAttribute("icon") !== lic) licEl.setAttribute("icon", lic);
        e.light.classList.toggle("on", lights.some(function (l) { return l.state === "on"; }));
        e.light.classList.toggle("na", !lights.length || lights.every(function (l) { return l.state === "unavailable" || l.state === "unknown"; }));
      } else {
        e.light.hidden = true;
      }

      var blinds = listOf(c.blinds).filter(function (id) { return h.states[id]; });
      if (blinds.length) {
        var openOnes = blinds.filter(function (id) { return h.states[id].state !== "closed"; });
        var moving = blinds.some(function (id) { return /ing$/.test(h.states[id].state); });
        e.blind.hidden = false;
        e.blind.classList.toggle("on", openOnes.length > 0);
        e.blind.querySelector("ha-icon").setAttribute("icon", moving ? "mdi:blinds-horizontal" : openOnes.length ? "mdi:blinds-horizontal" : "mdi:blinds-horizontal-closed");
        e.blind.title = (blinds.length > 1 ? openOnes.length + " of " + blinds.length + " blinds open" : (openOnes.length ? "Blind open" : "Blind closed")) +
          " – tap to " + (openOnes.length ? "close" : "open") + ", hold for details";
      } else {
        e.blind.hidden = true;
      }

      var accEl = this.shadowRoot.querySelector(".acc");
      if (accEl && h.states[c.climate]) {
        var cst = h.states[c.climate];
        accEl.classList.toggle("off", cst.state === "off");
        accEl.querySelectorAll(".md button").forEach(function (b) { b.classList.toggle("on", b.getAttribute("data-m") === cst.state); });
        var ct = parseFloat(cst.attributes.current_temperature);
        accEl.querySelector(".cur").textContent = isNaN(ct) ? "" : "Now " + ct.toFixed(1) + "°";
        if (this._pendingT === undefined) {
          var tt = parseFloat(cst.attributes.temperature);
          accEl.querySelector(".sp span").textContent = isNaN(tt) ? "–" : tt.toFixed(1) + "°";
        }
      }
      if (c.climate && h.states[c.climate] && !accEl) {
        var zs = h.states[c.climate];
        var main = c.ac && h.states[c.ac];
        var acMode = main ? main.state : null;
        var open = zs.state !== "off" && zs.state !== "unavailable";
        var running = open && (!main || (acMode !== "off" && acMode !== "unavailable"));
        e.zone.hidden = false;
        e.zone.classList.toggle("on", running);
        e.zone.style.setProperty("--zc", ZONE_COLORS[acMode] || ZONE_COLORS[zs.state] || "var(--primary-color)");
        var txt;
        if (!c.ac) {
          var ML = { cool: "cooling", heat: "heating", heat_cool: "auto", fan_only: "fan", dry: "dry" };
          txt = !open ? "AC off" : "AC " + (ML[zs.state] || zs.state) + (zs.attributes.temperature !== undefined ? " " + zs.attributes.temperature + "°" : "");
        }
        else if (!open) txt = "AC closed";
        else if (zs.state === "heat_cool") txt = "AC auto " + (zs.attributes.temperature !== undefined ? zs.attributes.temperature + "°" : "");
        else txt = "AC open";
        if (open && main && !running) txt += " · unit off";
        e.zonev.textContent = txt;
      } else {
        e.zone.hidden = true;
      }

      this.shadowRoot.querySelectorAll(".app").forEach(function (el) {
        var a = c.appliances[Number(el.getAttribute("data-i"))];
        var S = h.states;
        var status = a.status && S[a.status] ? S[a.status].state : null;
        var pw = num(h, a.power);
        var running = listOf(a.running).some(function (id) { return S[id] && S[id].state === "on"; }) ||
          (status !== null && (a.running_states || []).indexOf(status) !== -1) ||
          (status !== null && a.idle_states && a.idle_states.indexOf(status) === -1) ||
          (!a.running && !a.status && pw !== null && pw > (a.threshold || 10));
        var pretty = function (t) { t = String(t).replace(/_/g, " "); return t.charAt(0).toUpperCase() + t.slice(1); };
        var bits = [];
        if (running) {
          if (status !== null && ((a.running_states || []).indexOf(status) !== -1 || a.idle_states)) bits.push(pretty(status));
          else bits.push("Running");
          var rem = num(h, a.remaining);
          if (rem !== null && rem > 0) bits.push(Math.round(rem) + " min left");
          var p = num(h, a.progress);
          if (p !== null && p > 0) bits.push(Math.round(p) + "%");
          var fin = a.finish && S[a.finish] ? Date.parse(S[a.finish].state) : NaN;
          if (!isNaN(fin) && fin > Date.now()) {
            var d = new Date(fin);
            bits.push("done " + d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));
          }
          if (pw !== null && pw > 1) bits.push(pw >= 1000 ? (pw / 1000).toFixed(1) + " kW" : Math.round(pw) + " W");
        } else {
          bits.push(status !== null && status !== "unknown" && status !== "unavailable" ? pretty(status) : "Idle");
        }
        var warns = (a.alerts || []).filter(function (x) {
          if (typeof x === "object") return S[x.entity] && (x.states || ["on"]).indexOf(S[x.entity].state) !== -1;
          return S[x] && S[x].state === "on";
        }).map(function (x) {
          if (typeof x === "object") return x.text || "check";
          var n = (S[x].attributes.friendly_name || x).toLowerCase();
          return n.indexOf("softener") !== -1 ? "softener low" : n.indexOf("detergent") !== -1 ? "detergent low" : "check";
        });
        el.classList.toggle("run", !!running);
        var span = el.querySelector("span");
        span.innerHTML = "<b>" + esc(a.name || "") + "</b> " + esc(bits.join(" · ")) +
          (warns.length ? " <span class='warn'>· " + esc(warns.join(", ")) + "</span>" : "");
      });

      var self = this;
      this.shadowRoot.querySelectorAll(".x").forEach(function (el) {
        var x = c.extras[Number(el.getAttribute("data-i"))];
        el.querySelector("ha-icon").setAttribute("icon", x.icon || "mdi:information-outline");
        var v = num(h, x.entity);
        var st = h.states[x.entity];
        var val = v !== null ? (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(x.digits === undefined ? 1 : x.digits)) : (st ? st.state : "–");
        el.querySelector("span").textContent = (x.name ? x.name + " " : "") + val + (x.unit !== undefined ? x.unit : unit(h, x.entity));
      });
    }
  }

  /* ===================================================================== */
  /* tabs-card                                                              */
  /* ===================================================================== */
  class TabsCard extends HTMLElement {
    setConfig(config) {
      if (!config || !Array.isArray(config.tabs) || !config.tabs.length) throw new Error("tabs: [{ title, card }] required");
      this._config = config;
      this._cards = null;
      this._idx = 0;
      try {
        var saved = localStorage.getItem("tabs-card:" + (config.id || config.tabs.map(function (t) { return t.title; }).join("|")));
        if (saved !== null && config.tabs[Number(saved)]) this._idx = Number(saved);
      } catch (e) {}
      this._render();
    }

    set hass(h) {
      this._hass = h;
      (this._cards || []).forEach(function (c) { if (c) c.hass = h; });
    }

    getCardSize() { return 6; }
    getGridOptions() { return { columns: 12, rows: "auto" }; }

    async _render() {
      var self = this, c = this._config;
      if (!this.shadowRoot) this.attachShadow({ mode: "open" });
      this.shadowRoot.innerHTML =
        "<style>" +
        ":host{display:block;}" +
        ".tabs{display:flex;gap:6px;margin:0 0 8px;}" +
        ".tabs button{flex:1;height:32px;border:none;border-radius:16px;font:inherit;font-size:13px;font-weight:500;cursor:pointer;" +
        "background:var(--ha-color-fill-neutral-normal-resting, rgba(127,127,127,0.18));color:var(--primary-text-color);" +
        "display:inline-flex;align-items:center;justify-content:center;gap:6px;}" +
        ".tabs button ha-icon{--mdc-icon-size:17px;}" +
        ".tabs button.active{background:var(--primary-color);color:var(--text-primary-color,#fff);}" +
        ".slot > *{display:none;}" +
        ".slot > .show{display:block;}" +
        ".slot{min-width:0;}" +
        ".slot.stack{display:grid;grid-template-columns:minmax(0,1fr);align-items:start;}" +
        ".slot.stack > *{grid-area:1 / 1;display:block;visibility:hidden;min-width:0;max-width:100%;}" +
        ".slot.stack > .show{visibility:visible;}" +
        "</style>" +
        "<div class='tabs'></div><div class='slot'></div>";
      var tabsEl = this.shadowRoot.querySelector(".tabs");
      var slot = this.shadowRoot.querySelector(".slot");
      this._buttons = c.tabs.map(function (t, i) {
        var b = document.createElement("button");
        b.innerHTML = (t.icon ? "<ha-icon icon='" + esc(t.icon) + "'></ha-icon>" : "") + esc(t.title || ("Tab " + (i + 1)));
        b.addEventListener("click", function () { self._select(i); });
        tabsEl.appendChild(b);
        return b;
      });
      var helpers = await window.loadCardHelpers();
      this._cards = c.tabs.map(function (t) {
        var el = helpers.createCardElement(t.card);
        el._tabCfg = t.card;
        if (self._hass) el.hass = self._hass;
        slot.appendChild(el);
        return el;
      });
      this._select(this._idx);
      if (c.equal_height !== false && window.ResizeObserver) {
        slot.classList.add("stack");
        this._slot = slot;
        if (this._ro) this._ro.disconnect();
        this._ro = new ResizeObserver(function () { self._fit(); });
        this._ro.observe(slot);
        this._cards.forEach(function (el) { if (el._tabCfg.type !== "iframe") self._ro.observe(el); });
      }
    }

    _fit() {
      if (!this._slot || !this._cards) return;
      var self = this, w = this._slot.clientWidth;
      var tallest = 0, plain = this._cards.filter(function (el) { return el._tabCfg.type !== "iframe"; });
      // measure natural heights with any stretching removed, then stretch the shorter cards to match
      plain.forEach(function (el) { el.style.minHeight = ""; });
      // on a phone-width screen let each tab be its natural height instead of the tallest one's
      if (window.innerWidth < (Number(this._config.equal_height_min_width) || 700)) {
        this._slot.classList.remove("stack");
        plain.forEach(function (el) {
          el.style.display = ""; el.style.flexDirection = "";
          var hc = (el.shadowRoot && el.shadowRoot.querySelector("ha-card")) || el.querySelector("ha-card");
          if (hc && hc._stretched) { hc.style.flex = ""; hc.style.justifyContent = ""; hc.style.display = ""; hc.style.flexDirection = ""; hc._stretched = false; }
        });
        this._narrow = true;
        return;
      }
      if (this._narrow) { this._narrow = false; this._slot.classList.add("stack"); }
      plain.forEach(function (el) { el._natH = el.offsetHeight; tallest = Math.max(tallest, el._natH); });
      if (!w || !tallest) return;
      plain.forEach(function (el) {
        var hc = (el.shadowRoot && el.shadowRoot.querySelector("ha-card")) || el.querySelector("ha-card");
        if (el._natH >= tallest - 1) {
          if (hc && hc._stretched) { hc.style.flex = ""; hc.style.justifyContent = ""; hc.style.display = ""; hc.style.flexDirection = ""; hc._stretched = false; }
          return;
        }
        el.style.minHeight = tallest + "px";
        el.style.display = "flex"; el.style.flexDirection = "column";
        if (hc) {
          hc._stretched = true;
          hc.style.flex = "1 1 auto"; hc.style.boxSizing = "border-box";
          if (self._config.center_short !== false) { hc.style.display = "flex"; hc.style.flexDirection = "column"; hc.style.justifyContent = "center"; }
        }
      });
      this._cards.forEach(function (el) {
        if (el._tabCfg.type !== "iframe" || !el.setConfig) return;
        // extra = height the iframe card adds on top of its aspect-ratio box
        if (el._fitRatioNum && el.offsetHeight) el._fitExtra = Math.max(0, el.offsetHeight - w * el._fitRatioNum / 100);
        var num = Math.max(10, (tallest - (el._fitExtra || 0)) / w * 100);
        var ratio = num.toFixed(1) + "%";
        if (el._fitRatio !== ratio) {
          el._fitRatio = ratio;
          el._fitRatioNum = Number(num.toFixed(1));
          el.setConfig(Object.assign({}, el._tabCfg, { aspect_ratio: ratio }));
        }
      });
    }

    _select(i) {
      this._idx = i;
      try {
        localStorage.setItem("tabs-card:" + (this._config.id || this._config.tabs.map(function (t) { return t.title; }).join("|")), String(i));
      } catch (e) {}
      (this._buttons || []).forEach(function (b, j) { b.classList.toggle("active", j === i); });
      (this._cards || []).forEach(function (c, j) { if (c) c.classList.toggle("show", j === i); });
    }
  }

  /* ===================================================================== */
  /* attention-card                                                         */
  /* ===================================================================== */
  var ATTN_DEFAULTS = {
    people: ["person.james", "person.erin"],
    lights: ["light.inside_lights", "light.study_light", "light.range_hood_light", "light.kitchen_cabinet", "light.back_room_light_1"],
    climates: ["climate.izone_controller_000110201", "climate.faikin_wifi_module_mqtt_hvac"],
    fans: ["fan.samsung_range_hood_ahd_ww_tp1_22_common", "switch.range_hood"],
    doors: ["binary_sensor.door_sensor_opening", "binary_sensor.door_sensor_left"],
    filter: "sensor.samsung_range_hood_ahd_ww_tp1_22_common_filter_status",
    washer: "binary_sensor.samsung_washer_da_wm_tp2_20_common_running",
    dishwasher: "sensor.dishwasher_device_status",
    dishwasher_remaining: "sensor.dishwasher_current_program_remaining_time",
    rain_rate: "sensor.ws3900c_rain_rate",
    show_updates: true,
    show_unavailable_lights: false
  };

  class AttentionCard extends HTMLElement {
    static getStubConfig() { return {}; }
    setConfig(config) { this._config = Object.assign({}, ATTN_DEFAULTS, config || {}); this._key = null; }
    getCardSize() { return 1; }
    getGridOptions() { return { columns: 12, rows: "auto" }; }

    connectedCallback() {
      var self = this;
      if (!this._tick) this._tick = setInterval(function () { if (self._hass) self.hass = self._hass; }, 30000);
    }
    disconnectedCallback() { clearInterval(this._tick); this._tick = null; }

    set hass(h) {
      this._hass = h;
      var items = this._items();
      var key = JSON.stringify(items);
      if (key === this._key) return;
      this._key = key;
      this._render(items);
    }

    _items() {
      var c = this._config, h = this._hass, S = h.states, out = [];
      var isOn = function (id) { return S[id] && S[id].state === "on"; };
      var nameOf = function (id) {
        var n = S[id] ? S[id].attributes.friendly_name || id : id;
        var p = n.indexOf(" (");
        if (p !== -1) { var q = n.indexOf(")", p); n = n.slice(0, p) + (q !== -1 ? n.slice(q + 1) : ""); }
        if (n.indexOf("Samsung ") === 0) n = n.slice(8);
        return n.trim();
      };
      var people = c.people.filter(function (p) { return S[p]; });
      var away = people.length && people.every(function (p) { return S[p].state !== "home"; });

      if (away) {
        var lightsOn = c.lights.filter(isOn);
        if (lightsOn.length) out.push({ icon: "mdi:lightbulb-alert", color: "var(--warning-color, #ffa600)",
          text: lightsOn.length === 1 ? nameOf(lightsOn[0]) + " is on and nobody's home" : lightsOn.length + " lights on and nobody's home",
          entity: lightsOn[0] });
        var acOn = c.climates.filter(function (id) { return S[id] && ["off", "unavailable", "unknown"].indexOf(S[id].state) === -1; });
        if (acOn.length) out.push({ icon: "mdi:air-conditioner", color: "var(--warning-color, #ffa600)",
          text: nameOf(acOn[0]) + " is running and nobody's home", entity: acOn[0] });
        var fanOn = c.fans.filter(isOn);
        if (fanOn.length) out.push({ icon: "mdi:fan-alert", color: "var(--warning-color, #ffa600)",
          text: "Range hood is on and nobody's home", entity: fanOn[0] });
      }

      c.doors.forEach(function (id) {
        if (isOn(id)) out.push({ icon: "mdi:door-open", color: "var(--warning-color, #ffa600)", text: nameOf(id) + " is open", entity: id });
      });

      var rr = num(h, c.rain_rate);
      if (rr !== null && rr > 0) out.push({ icon: "mdi:weather-pouring", color: "var(--state-sensor-precipitation-color, #2196f3)",
        text: "Raining · " + rr.toFixed(1) + " mm/h", entity: c.rain_rate });

      if (c.filter && S[c.filter] && ["wash", "replace"].indexOf(S[c.filter].state) !== -1) {
        out.push({ icon: "mdi:air-filter", color: "var(--warning-color, #ffa600)",
          text: "Range hood filter needs " + (S[c.filter].state === "wash" ? "a wash" : "replacing"), entity: c.filter });
      }

      if (c.washer && isOn(c.washer)) out.push({ icon: "mdi:washing-machine", color: "var(--primary-color)", text: "Washer running", entity: c.washer });
      if (c.dishwasher && S[c.dishwasher] && /run|wash|dry|rinse/i.test(S[c.dishwasher].state)) {
        var rem = num(h, c.dishwasher_remaining);
        out.push({ icon: "mdi:dishwasher", color: "var(--primary-color)",
          text: "Dishwasher running" + (rem !== null ? " · " + Math.round(rem) + " min left" : ""), entity: c.dishwasher });
      }

      if (c.show_updates) {
        var ups = Object.keys(S).filter(function (k) { return k.indexOf("update.") === 0 && S[k].state === "on"; });
        if (ups.length) out.push({ icon: "mdi:package-up", color: "var(--primary-color)",
          text: ups.length === 1 ? "Update available: " + nameOf(ups[0]).replace(/ Firmware$/, "") : ups.length + " updates available",
          entity: ups.length === 1 ? ups[0] : null, nav: ups.length > 1 ? "/config/updates" : null });
      }
      (c.extra || []).forEach(function (x) {
        var st = S[x.entity];
        var numv = st ? parseFloat(st.state) : NaN;
        var match = !st ? false :
          x.above !== undefined ? (!isNaN(numv) && numv > Number(x.above)) :
          x.below !== undefined ? (!isNaN(numv) && numv < Number(x.below)) :
          (x.state === undefined ? st.state === "on" : String(st.state) === String(x.state));
        if (match && x.when) {
          // extra condition, e.g. { entity: sun.sun, state: below_horizon }
          match = [].concat(x.when).every(function (w) {
            var ws = S[w.entity];
            return !!ws && (w.state === undefined ? ws.state === "on" : [].concat(w.state).map(String).indexOf(String(ws.state)) !== -1);
          });
        }
        if (match) {
          var mins = (Date.now() - Date.parse(st.last_changed)) / 60000;
          if (x.for && mins < x.for) return;
          if (x.until && mins >= x.until) return;
          var txt = x.text || nameOf(x.entity);
          if (x.show_value && !isNaN(numv)) txt += " · " + (Math.abs(numv) >= 100 ? Math.round(numv) : numv) + (x.unit || "");
          if (x.for) txt += " · " + (mins >= 90 ? Math.floor(mins / 60) + " h " + Math.floor(mins % 60) + " min" : Math.floor(mins) + " min");
          out.push({ icon: x.icon || "mdi:alert-circle-outline", color: x.color || "var(--warning-color, #ffa600)", text: txt, entity: x.entity });
        }
      });
      return out;
    }

    _render(items) {
      var self = this;
      if (!this.shadowRoot) this.attachShadow({ mode: "open" });
      this.style.display = items.length ? "" : "none";
      if (!items.length) { this.shadowRoot.innerHTML = ""; return; }
      this.shadowRoot.innerHTML =
        "<style>" +
        ":host{display:block;}" +
        ".row{display:flex;flex-wrap:nowrap;gap:8px;overflow-x:auto;scrollbar-width:none;}.row::-webkit-scrollbar{display:none;}.it{flex:none;}" +
        ".it{display:inline-flex;align-items:center;gap:8px;padding:8px 14px 8px 10px;border-radius:18px;font-size:13px;font-weight:500;cursor:pointer;" +
        "background:var(--ha-card-background, var(--card-background-color, #1c1c1c));border:1px solid var(--c);color:var(--primary-text-color);" +
        "box-shadow:var(--ha-card-box-shadow, none);}" +
        ".it ha-icon{--mdc-icon-size:20px;color:var(--c);}" +
        "</style><div class='row'></div>";
      var row = this.shadowRoot.querySelector(".row");
      items.forEach(function (it) {
        var d = document.createElement("div");
        d.className = "it";
        d.style.setProperty("--c", it.color);
        d.innerHTML = "<ha-icon icon='" + esc(it.icon) + "'></ha-icon><span>" + esc(it.text) + "</span>";
        d.addEventListener("click", function () {
          if (it.nav) { history.pushState(null, "", it.nav); fire(window, "location-changed", { replace: false }); }
          else moreInfo(self, it.entity);
        });
        row.appendChild(d);
      });
    }
  }

  /* ===================================================================== */
  /* rooms-card: several room-cards as rows in one card                    */
  /* ===================================================================== */
  class RoomsCard extends HTMLElement {
    static getStubConfig() { return { rooms: [{ name: "Room" }] }; }
    setConfig(config) {
      if (!config || !Array.isArray(config.rooms) || !config.rooms.length) throw new Error("Set rooms: a list of room-card configs");
      this._config = config;
      this._built = false;
      if (this._hass) this.hass = this._hass;
    }
    set hass(h) {
      this._hass = h;
      if (!this._built) this._build();
      (this._kids || []).forEach(function (k) { k.hass = h; });
    }
    getCardSize() { return 1 + this._config.rooms.length; }
    getGridOptions() { return { columns: 12, min_columns: 6, rows: "auto" }; }
    _build() {
      this._built = true;
      var c = this._config;
      if (!this.shadowRoot) this.attachShadow({ mode: "open" });
      this.shadowRoot.innerHTML = "<style>" +
        "ha-card{padding:" + (c.title ? "10px" : "4px") + " 12px 4px;}" +
        ".title{font-size:13px;font-weight:500;color:var(--secondary-text-color);text-transform:uppercase;letter-spacing:0.06em;padding:0 2px 2px;}" +
        "room-card + room-card{border-top:1px solid var(--divider-color, rgba(127,127,127,0.25));}" +
        "</style><ha-card>" + (c.title ? "<div class='title'>" + esc(c.title) + "</div>" : "") + "</ha-card>";
      var card = this.shadowRoot.querySelector("ha-card");
      this._kids = c.rooms.map(function (r) {
        var el = document.createElement("room-card");
        el.setConfig(Object.assign({}, r, { row: true, show_temp: false }));
        card.appendChild(el);
        return el;
      });
    }
  }

  [["room-card", RoomCard, "Room Card", "Room temperature, humidity, AC zone and light."],
   ["rooms-card", RoomsCard, "Rooms Card", "Several rooms as compact rows: lights, blinds, AC and appliances."],
   ["tabs-card", TabsCard, "Tabs Card", "Shows one of several cards, with tabs to switch between them."],
   ["attention-card", AttentionCard, "Attention Card", "Things that need attention; hides itself when all is well."]
  ].forEach(function (d) {
    if (!customElements.get(d[0])) customElements.define(d[0], d[1]);
    window.customCards = window.customCards || [];
    window.customCards.push({ type: d[0], name: d[2], description: d[3] });
  });
  console.info("%c HOME-CARDS %c v" + VERSION + " ",
    "color:white;background:#03a9f4;font-weight:700;",
    "color:#03a9f4;background:white;font-weight:700;");
})();
