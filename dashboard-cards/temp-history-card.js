/*
 * Temperature History Card for Home Assistant
 * Outside vs inside (room average) over time, with AC running periods shaded,
 * per-room lines you can toggle, headline stats and touch-to-read values.
 *
 *   type: custom:temp-history-card
 *   title: Inside vs outside
 *   hours: 24
 *   outside: { entity: sensor.outdoor_temperature, name: Outside }
 *   rooms:
 *     - { entity: sensor.lounge_temperature, name: Lounge }
 *   ac:
 *     - { entity: climate.ducted, name: Ducted, shade: true }
 */
(function () {
  var VERSION = "1.7.1";
  var RAIN_COLOR = "#4fc3f7";
  var ROOM_COLORS = ["#ffd54f", "#ef5350", "#66bb6a", "#ab47bc", "#26c6da", "#8d6e63", "#ff8a65", "#9ccc65"];
  var OUT_COLOR = "var(--energy-grid-consumption-color, #4fa3f7)";
  var OUT_HEX = "#4fa3f7";
  var AVG_COLOR = "#ff9800";
  var MODE_COLORS = {
    cool: "#2b9af9", heat: "#ff8100", heat_cool: "#43a047", auto: "#43a047",
    fan_only: "#9e9e9e", dry: "#efbd07"
  };
  var MODE_LABEL = { cool: "cooling", heat: "heating", heat_cool: "auto", auto: "auto", fan_only: "fan", dry: "dry" };

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function hourLabel(t) {
    var d = new Date(t), h = d.getHours();
    var ap = h >= 12 ? "pm" : "am", h12 = h % 12 === 0 ? 12 : h % 12;
    if (h === 0) return d.toLocaleDateString([], { day: "numeric", month: "short" });
    return h12 + ap;
  }
  function timeLabel(t) {
    return new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  function dur(ms) {
    var m = Math.round(ms / 60000), h = Math.floor(m / 60);
    return h ? h + "h " + (m % 60) + "m" : m + "m";
  }
  function stamp(e) {
    if (e.lu !== undefined) return e.lu * 1000;
    if (e.lc !== undefined) return e.lc * 1000;
    return Date.parse(e.last_updated || e.last_changed);
  }
  function valueAt(series, t) {
    // last value at or before t (binary search)
    var lo = 0, hi = series.length - 1, ans = -1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (series[mid].t <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans === -1 ? null : series[ans].v;
  }

  class TempHistoryCard extends HTMLElement {
    setConfig(config) {
      if (!config || !config.outside) throw new Error("outside: { entity } is required");
      this._config = Object.assign({ title: "Inside vs outside", hours: 24, rooms: [], ac: [], refresh: 5 }, config);
      this._config.rooms = this._config.rooms.map(function (r, i) {
        r = typeof r === "string" ? { entity: r } : Object.assign({}, r);
        r.color = r.color || ROOM_COLORS[i % ROOM_COLORS.length];
        return r;
      });
      this._config.ac = this._config.ac.map(function (a) { return typeof a === "string" ? { entity: a } : a; });
      var key = "temp-history-card-v2:" + this._config.title;
      try { this._manual = JSON.parse(localStorage.getItem(key)) || {}; } catch (e) { this._manual = {}; }
      this._storeKey = key;
      this._data = null;
      this._built = false;
    }

    set hass(h) {
      this._hass = h;
      if (!this._built) this._build();
      var now = Date.now();
      if (!this._loading && (!this._data || now - this._loadedAt > this._config.refresh * 60000)) this._load();
      else this._stats();
    }

    getCardSize() { return 6; }
    getGridOptions() { return { columns: 12, rows: "auto" }; }

    connectedCallback() {
      var self = this;
      if (!this._ro && window.ResizeObserver) {
        this._ro = new ResizeObserver(function () { self._draw(); });
      }
      if (this._ro && this._chartEl) this._ro.observe(this._chartEl);
      if (this._config && this._config.fill_column && !this._fillT) {
        this._fillT = setInterval(function () { self._fitColumn(); }, 2000);
        setTimeout(function () { self._fitColumn(); }, 600);
      }
    }
    disconnectedCallback() {
      if (this._ro) this._ro.disconnect();
      if (this._fillT) { clearInterval(this._fillT); this._fillT = null; }
      this._closeBig();
    }

    /* Grow the chart so this column ends level with the tallest column beside it. */
    _fitColumn() {
      if (!this.isConnected || !this._chartEl || !this._chartEl.clientWidth) return;
      var up = function (n) { return n.parentNode instanceof ShadowRoot ? n.parentNode.host : n.parentNode; };
      var sec = null, view = null, n = this;
      while (n && n !== document) {
        if (!sec && n.tagName === "HUI-GRID-SECTION") sec = n;
        if (n.tagName === "HUI-SECTIONS-VIEW") { view = n; break; }
        n = up(n);
      }
      if (!sec || !view) return;
      var deep = function (root, fn) {
        var kids = root.shadowRoot ? [root.shadowRoot] : [];
        (root.children ? Array.prototype.slice.call(root.children) : []).forEach(function (k) { kids.push(k); });
        kids.forEach(function (k) {
          if (k.tagName && fn(k) === false) return;
          if (k.shadowRoot || (k.children && k.children.length)) deep(k, fn);
        });
      };
      var bottomOf = function (s) {
        var m = 0;
        deep(s, function (e) {
          if (e.tagName === "HA-CARD") { var b = e.getBoundingClientRect(); if (b.height > 0) m = Math.max(m, b.bottom); return false; }
        });
        return m;
      };
      var secs = [];
      deep(view, function (e) { if (e.tagName === "HUI-GRID-SECTION") { secs.push(e); return false; } });
      var top = sec.getBoundingClientRect().top, target = 0;
      secs.forEach(function (s) {
        if (s === sec) return;
        var r = s.getBoundingClientRect();
        if (r.height > 0 && Math.abs(r.top - top) < 8) target = Math.max(target, bottomOf(s));
      });
      var cur = this._fillExtra || 0, next = 0;
      var hc = this.shadowRoot.querySelector("ha-card");
      if (!target) {
        // single-column layout (phone): no column beside us to line up with, so use a comfortable fixed height
        var base = Number(this._config.chart_height) || 120;
        next = Math.max(0, (Number(this._config.stacked_chart_height) || 150) - base);
      } else if (hc) {
        // natural content height of this card (children span + padding), whatever the card is stretched to
        var cs = getComputedStyle(hc), lo = Infinity, hi = -Infinity;
        Array.prototype.forEach.call(hc.children, function (k) {
          var b = k.getBoundingClientRect(); if (!b.height) return;
          lo = Math.min(lo, b.top); hi = Math.max(hi, b.bottom);
        });
        if (hi > lo) {
          var contentH = hi - lo + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
          var want = target - hc.getBoundingClientRect().top;
          next = Math.max(0, Math.min(Number(this._config.fill_max) || 300, Math.round(want - (contentH - cur))));
        }
      }
      if (Math.abs(next - cur) > 2) { this._fillExtra = next; this._draw(); }
    }

    _build() {
      if (!this.shadowRoot) this.attachShadow({ mode: "open" });
      var c = this._config;
      this.shadowRoot.innerHTML =
        "<style>" +
        ":host{display:block;}" +
        "ha-card{padding:14px 14px 10px;box-sizing:border-box;}" +
        ".head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:8px;}" +
        ".title{font-size:16px;font-weight:500;cursor:pointer;display:inline-flex;align-items:center;gap:6px;}" +
        ".title ha-icon{--mdc-icon-size:16px;color:var(--secondary-text-color);}" +
        ".range{font-size:12px;color:var(--secondary-text-color);}" +
        ".stats{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-bottom:10px;}" +
        ".st{background:var(--ha-color-fill-neutral-quiet-resting, rgba(127,127,127,0.08));border-radius:12px;padding:7px 10px;min-width:0;}" +
        ".st .k{font-size:11px;color:var(--secondary-text-color);display:flex;align-items:center;gap:5px;}" +
        ".st .k i{width:8px;height:8px;border-radius:50%;display:inline-block;}" +
        ".st .v{font-size:18px;font-weight:500;font-variant-numeric:tabular-nums;white-space:nowrap;}" +
        ".st .s{font-size:11px;color:var(--secondary-text-color);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}" +
        ".chart{position:relative;width:100%;touch-action:pan-y;}" +
        ".chart svg{display:block;width:100%;}" +
        ".tip{position:absolute;top:4px;pointer-events:none;background:var(--card-background-color,#1c1c1c);border:1px solid var(--divider-color,rgba(127,127,127,.35));" +
        "border-radius:10px;padding:6px 9px;font-size:12px;line-height:17px;white-space:nowrap;box-shadow:0 2px 10px rgba(0,0,0,.35);z-index:2;}" +
        ".tip[hidden]{display:none;}" +
        ".tip b{font-weight:500;}" +
        ".tip i{width:8px;height:8px;border-radius:50%;display:inline-block;margin-right:5px;}" +
        ".legend{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:4px 6px;margin-top:8px;container-type:inline-size;}" +
        ".legend .lg{min-width:0;width:100%;box-sizing:border-box;padding:0 8px;gap:5px;}" +
        "@container (max-width:330px){.legend .lg{padding:0 6px;gap:4px;font-size:11px;}.legend .lg .h{min-width:24px;font-size:10px;}}" +
        ".lg .n{flex:1;min-width:0;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}" +
        ".lg .t{font-weight:500;font-variant-numeric:tabular-nums;}" +
        ".lg .h{min-width:30px;text-align:right;font-size:11px;color:var(--secondary-text-color);font-variant-numeric:tabular-nums;}" +
        ".lg.off .n{text-decoration:none;}" +
        ".lg{display:inline-flex;align-items:center;gap:6px;height:26px;padding:0 10px;border-radius:13px;font-size:12px;cursor:pointer;border:none;font:inherit;font-size:12px;" +
        "background:var(--ha-color-fill-neutral-quiet-resting, rgba(127,127,127,0.10));color:var(--primary-text-color);}" +
        ".lg i{width:10px;height:3px;border-radius:2px;display:inline-block;}" +
        ".lg.off{opacity:0.55;}.lg.off i{opacity:0.3;}" +
        ".lg.auto{box-shadow:inset 0 0 0 1px var(--secondary-text-color);}" +
        ".lg.reset{color:var(--primary-color);font-weight:500;}" +
        ".msg{font-size:13px;color:var(--secondary-text-color);padding:30px 0;text-align:center;}" +
        (c.compact_stats ? ".stats{display:flex;flex-wrap:wrap;gap:2px 12px;margin-bottom:6px;}.st{background:none;padding:0;display:flex;align-items:center;gap:5px;min-width:0;}" +
          ".st .v{display:none;}.st .k{font-size:12px;}.st .s{font-size:12px;color:var(--primary-text-color);}" : "") +
        "</style>" +
        "<ha-card>" +
        "<div class='head'><div class='title'>" + esc(c.title) + " <ha-icon icon='mdi:arrow-expand'></ha-icon></div><div class='range'>last " + c.hours + " h</div></div>" +
        "<div class='stats'>" +
        "<div class='st'><div class='k'><i style='background:" + OUT_HEX + "'></i>" + esc(c.outside.name || "Outside") + "</div><div class='v' data-k='out'>–</div><div class='s' data-k='outs'></div></div>" +
        "<div class='st'><div class='k'><i style='background:" + AVG_COLOR + "'></i>Inside avg</div><div class='v' data-k='in'>–</div><div class='s' data-k='ins'></div></div>" +
        "<div class='st'><div class='k'><i style='background:#2b9af9'></i>AC</div><div class='v' data-k='ac'>–</div><div class='s' data-k='acs'></div></div>" +
        (c.info || []).map(function (x, i) {
          return "<div class='st info' data-entity='" + esc(x.more || x.entity || "") + "'><div class='k'><i style='background:" + (x.color || "#9e9e9e") + "'></i>" + esc(x.name || "") +
            "</div><div class='v' data-k='info" + i + "'>–</div><div class='s' data-k='infos" + i + "'></div></div>";
        }).join("") +
        "</div>" +
        "<div class='chart'><div class='msg'>Loading history…</div><div class='tip' hidden></div></div>" +
        "<div class='legend'></div>" +
        "</ha-card>";
      this._chartEl = this.shadowRoot.querySelector(".chart");
      var me = this;
      this.shadowRoot.querySelectorAll(".st.info").forEach(function (el) {
        el.style.cursor = "pointer";
        el.addEventListener("click", function () {
          var id = el.getAttribute("data-entity");
          if (id) me.dispatchEvent(new CustomEvent("hass-more-info", { detail: { entityId: id }, bubbles: true, composed: true }));
        });
      });
      this._tip = this.shadowRoot.querySelector(".tip");
      if (this._ro) this._ro.observe(this._chartEl);
      var self = this;
      this._wireChart(this._chartEl);
      var title = this.shadowRoot.querySelector(".title");
      title.setAttribute("role", "button"); title.setAttribute("tabindex", "0"); title.title = "Show bigger";
      title.addEventListener("click", function () { self._openBig(); });
      title.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); self._openBig(); } });
      this._built = true;
      this._legend();
    }

    _devOf(id) {
      var d = this._data;
      if (!d || !d.avg.length || !d.rooms[id] || !d.rooms[id].length) return null;
      var peak = 0;
      d.avg.forEach(function (p) {
        var v = valueAt(d.rooms[id], p.t);
        if (v !== null) peak = Math.max(peak, Math.abs(v - p.v));
      });
      var self = this, sum = 0, n = 0, mine = this._nowVal(id);
      this._config.rooms.forEach(function (r) { if (r.in_average === false) return; var v = self._nowVal(r.entity); if (v !== null) { sum += v; n++; } });
      return { now: mine !== null && n ? Math.abs(mine - sum / n) : 0, peak: peak };
    }

    _autoShown(id) {
      var c = this._config;
      if (c.auto === false) return false;
      var dv = this._devOf(id);
      if (!dv) return false;
      return dv.now >= (Number(c.auto_threshold) || 1) || dv.peak >= (Number(c.auto_peak) || 2);
    }

    _isHidden(id) {
      if (Object.prototype.hasOwnProperty.call(this._manual, id)) return !!this._manual[id];
      if (id === "__out" || id === "__avg") return false;
      return !this._autoShown(id);
    }

    _legend() {
      var c = this._config, self = this, lg = this.shadowRoot.querySelector(".legend");
      lg.innerHTML = "";
      var items = [{ id: "__out", name: c.outside.name || "Outside", color: OUT_HEX, fixed: true },
                   { id: "__avg", name: "Inside avg", color: AVG_COLOR, fixed: true }]
        .concat(c.rooms.map(function (r) { return { id: r.entity, name: r.name || r.entity, color: r.color }; }));
      items.forEach(function (it) {
        var b = document.createElement("button");
        var hidden = self._isHidden(it.id);
        var manual = Object.prototype.hasOwnProperty.call(self._manual, it.id);
        var auto = !it.fixed && !manual && !hidden;
        b.className = "lg" + (hidden ? " off" : "") + (auto ? " auto" : "");
        b.title = auto ? "Shown automatically – differs from the average" : "";
        b.title = b.title || (hidden ? "Tap to show on the chart" : "Tap to hide from the chart");
        b.innerHTML = "<i style='background:" + it.color + "'></i><span class='n'>" + esc(it.name) + "</span>" +
          "<span class='t' data-t='" + esc(it.id) + "'></span><span class='h' data-h='" + esc(it.id) + "'></span>";
        b.addEventListener("click", function () { self._toggleSeries(it.id); });
        lg.appendChild(b);
      });
      var anyManualRoom = c.rooms.some(function (r) { return Object.prototype.hasOwnProperty.call(self._manual, r.entity); });
      if (anyManualRoom && c.auto !== false) {
        var rb = document.createElement("button");
        rb.className = "lg reset";
        rb.title = "Let rooms show automatically again";
        rb.textContent = "Auto";
        rb.addEventListener("click", function () {
          c.rooms.forEach(function (r) { delete self._manual[r.entity]; });
          try { localStorage.setItem(self._storeKey, JSON.stringify(self._manual)); } catch (e) {}
          self._legend();
          self._draw();
        });
        lg.appendChild(rb);
      }
      this._legendValues();
      this._bigLegend();
    }

    _legendItems() {
      var c = this._config;
      return [{ id: "__out", name: c.outside.name || "Outside", color: OUT_HEX, fixed: true },
              { id: "__avg", name: "Inside avg", color: AVG_COLOR, fixed: true }]
        .concat(c.rooms.map(function (r) { return { id: r.entity, name: r.name || r.entity, color: r.color }; }));
    }

    _toggleSeries(id) {
      this._manual[id] = !this._isHidden(id);
      try { localStorage.setItem(this._storeKey, JSON.stringify(this._manual)); } catch (e) {}
      this._legend();
      this._draw();
    }

    _hum(id) {
      var st = id && this._hass.states[id];
      var v = st ? parseFloat(st.state) : NaN;
      return isNaN(v) ? null : v;
    }

    _legendValues() {
      if (!this._hass || !this.shadowRoot) return;
      var c = this._config, self = this, r = this.shadowRoot;
      var inAvg = c.rooms.filter(function (rm) { return rm.in_average !== false; });
      var tSum = 0, tN = 0, hSum = 0, hN = 0;
      inAvg.forEach(function (rm) {
        var t = self._nowVal(rm.entity); if (t !== null) { tSum += t; tN++; }
        var hh = self._hum(rm.humidity); if (hh !== null) { hSum += hh; hN++; }
      });
      var vals = { __out: [this._nowVal(c.outside.entity), this._hum(c.outside.humidity)],
                   __avg: [tN ? tSum / tN : null, hN ? hSum / hN : null] };
      c.rooms.forEach(function (rm) { vals[rm.entity] = [self._nowVal(rm.entity), self._hum(rm.humidity)]; });
      r.querySelectorAll("[data-t]").forEach(function (el) {
        var v = vals[el.getAttribute("data-t")];
        el.textContent = v && v[0] !== null ? v[0].toFixed(1) + "°" : "–";
      });
      r.querySelectorAll("[data-h]").forEach(function (el) {
        var v = vals[el.getAttribute("data-h")];
        el.textContent = v && v[1] !== null ? Math.round(v[1]) + "%" : "";
      });
    }

    // Fetch history for the last `hours` and shape it for drawing.
    async _fetch(hours, endMs) {
      var c = this._config, h = this._hass;
        var end = endMs ? new Date(endMs) : new Date(), start = new Date(end.getTime() - hours * 3600000);
        var ids = [c.outside.entity].concat(c.rooms.map(function (r) { return r.entity; })).concat(c.ac.map(function (a) { return a.entity; }));
        var res = await h.callWS({
          type: "history/history_during_period",
          start_time: start.toISOString(), end_time: end.toISOString(),
          entity_ids: ids, minimal_response: true, no_attributes: true, significant_changes_only: false
        });
        var t0 = start.getTime();
        var climRooms = c.rooms.filter(function (r) { return r.entity.indexOf("climate.") === 0; }).map(function (r) { return r.entity; });
        var resA = {};
        if (climRooms.length) {
          resA = await h.callWS({
            type: "history/history_during_period",
            start_time: start.toISOString(), end_time: end.toISOString(),
            entity_ids: climRooms, minimal_response: false, no_attributes: false, significant_changes_only: false
          });
        }
        var num = function (id) {
          var out = [];
          if (id.indexOf("climate.") === 0) {
            var last = null;
            (resA[id] || []).forEach(function (e) {
              var a = e.a || e.attributes;
              var v = a ? parseFloat(a.current_temperature) : NaN;
              if (isNaN(v)) v = last;
              if (v !== null && v !== undefined && !isNaN(v)) { out.push({ t: Math.max(t0, stamp(e)), v: v }); last = v; }
            });
            return out;
          }
          (res[id] || []).forEach(function (e) {
            var v = parseFloat(e.s !== undefined ? e.s : e.state);
            if (!isNaN(v)) out.push({ t: Math.max(t0, stamp(e)), v: v });
          });
          return out;
        };
        var segs = function (id) {
          var arr = (res[id] || []).map(function (e) { return { t: Math.max(t0, stamp(e)), s: e.s !== undefined ? e.s : e.state }; });
          var out = [];
          for (var i = 0; i < arr.length; i++) {
            var s = arr[i].s;
            if (s === "off" || s === "unavailable" || s === "unknown") continue;
            var t1 = i + 1 < arr.length ? arr[i + 1].t : Date.now();
            out.push({ t0: arr[i].t, t1: t1, s: s });
          }
          return out;
        };
        var data = { t0: t0, t1: end.getTime(), hours: hours, live: !endMs, outside: num(c.outside.entity), rooms: {}, ac: {} };
        c.rooms.forEach(function (r) { data.rooms[r.entity] = num(r.entity); });
        c.ac.forEach(function (a) { data.ac[a.entity] = segs(a.entity); });
        // inside average on a 10-minute grid (30 minutes for longer ranges)
        var avg = [], grid = hours > 48 ? 1800000 : 600000;
        for (var t = t0; t <= data.t1; t += grid) {
          var sum = 0, n = 0;
          c.rooms.forEach(function (r) {
            if (r.in_average === false) return;
            var v = valueAt(data.rooms[r.entity], t);
            if (v !== null) { sum += v; n++; }
          });
          if (n) avg.push({ t: t, v: sum / n });
        }
        data.avg = avg;
        // rain: 5-minute totals grouped into bars (30 min / 1 h / 3 h depending on the range)
        if (c.rain) {
          try {
            var rs = await h.callWS({ type: "recorder/statistics_during_period", start_time: start.toISOString(), end_time: end.toISOString(),
              statistic_ids: [c.rain], period: "5minute", types: ["change"] });
            var bucket = (hours <= 24 ? 0.5 : hours <= 72 ? 1 : 3) * 3600000, bars = {};
            (rs[c.rain] || []).forEach(function (r) {
              var st = typeof r.start === "number" ? r.start : Date.parse(r.start);
              var v = Math.max(0, r.change || 0);
              if (!v) return;
              var k = Math.floor(st / bucket) * bucket;
              bars[k] = (bars[k] || 0) + v;
            });
            data.rain = Object.keys(bars).map(function (k) { return { t0: +k, t1: +k + bucket, mm: bars[k] }; })
              .sort(function (a, b) { return a.t0 - b.t0; });
            data.rainBucket = bucket;
          } catch (e) { data.rain = []; }
        }
        return data;
    }

    async _load() {
      this._loading = true;
      try {
        var data = await this._fetch(this._config.hours);
        this._data = data;
        this._loadedAt = Date.now();
        this._legend();
        this._draw();
        this._stats();
      } catch (err) {
        var m = this.shadowRoot.querySelector(".msg");
        if (m) m.textContent = "Couldn't load history: " + (err && err.message ? err.message : err);
      } finally {
        this._loading = false;
      }
    }

    _nowVal(id) {
      var st = this._hass.states[id];
      var v = !st ? NaN : id.indexOf("climate.") === 0 ? parseFloat(st.attributes.current_temperature) : parseFloat(st.state);
      return isNaN(v) ? null : v;
    }

    _stats() {
      if (!this._built || !this._hass) return;
      var c = this._config, d = this._data, r = this.shadowRoot;
      var set = function (k, t) { var el = r.querySelector("[data-k='" + k + "']"); if (el) el.textContent = t; };
      var out = this._nowVal(c.outside.entity);
      set("out", out === null ? "–" : out.toFixed(1) + "°");
      if (d && d.outside.length) {
        var vs = d.outside.map(function (p) { return p.v; });
        set("outs", Math.min.apply(null, vs).toFixed(1) + "° – " + Math.max.apply(null, vs).toFixed(1) + "°");
      }
      var sum = 0, n = 0, self = this;
      c.rooms.forEach(function (rm) { if (rm.in_average === false) return; var v = self._nowVal(rm.entity); if (v !== null) { sum += v; n++; } });
      var inside = n ? sum / n : null;
      set("in", inside === null ? "–" : inside.toFixed(1) + "°");
      if (inside !== null && out !== null) {
        var diff = inside - out;
        set("ins", Math.abs(diff) < 0.3 ? "same as outside" : Math.abs(diff).toFixed(1) + "° " + (diff > 0 ? "warmer" : "cooler"));
      }
      // AC: current state + runtime in window
      var running = [], total = 0;
      c.ac.forEach(function (a) {
        var st = self._hass.states[a.entity];
        if (st && ["off", "unavailable", "unknown"].indexOf(st.state) === -1) running.push((a.name || "AC") + " " + (MODE_LABEL[st.state] || st.state));
        if (d && d.ac[a.entity]) d.ac[a.entity].forEach(function (s) { total += Math.max(0, s.t1 - s.t0); });
      });
      set("ac", running.length ? "On" : "Off");
      set("acs", running.length ? running.join(", ") : (total ? "ran " + dur(total) : "not used"));
      (c.info || []).forEach(function (x, i) {
        var parts = (x.items || [{ entity: x.entity }]).map(function (it) {
          var st = self._hass.states[it.entity];
          if (!st || st.state === "unknown" || st.state === "unavailable") return null;
          var n = parseFloat(st.state);
          var val = isNaN(n) ? st.state.charAt(0).toUpperCase() + st.state.slice(1).replace(/_/g, " ")
                             : (Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 10) / 10) + (it.unit !== undefined ? it.unit : "");
          return (it.label ? it.label + " " : "") + val;
        }).filter(Boolean);
        set("infos" + i, parts.join(" · "));
        set("info" + i, parts[0] || "–");
      });
      this._legendValues();
    }

    _draw() {
      if (this._chartEl && this._data) this._render(this._chartEl, this._data, (Number(this._config.chart_height) || 170) + (this._fillExtra || 0));
      if (this._big && this._big.data) this._render(this._big.chart, this._big.data, this._big.CH);
    }

    // Draw `d` into chart element `el` with a plot height of CH.
    _render(el, d, CH) {
      var c = this._config, W = el.clientWidth;
      if (!W) return;
      var acRows = c.ac.length, stripH = 7, stripGap = 4;
      var rainOn = !!(c.rain && d.rain);
      var L = acRows ? 46 : 30, R = rainOn ? 34 : 8, T = 8, B = 18;
      var H = T + CH + B + acRows * (stripH + stripGap) + (acRows ? 4 : 0);
      var self = this;

      var visible = [];
      if (!this._isHidden("__out")) visible.push({ id: "__out", name: c.outside.name || "Outside", color: OUT_HEX, pts: d.outside, w: 2.4 });
      if (!this._isHidden("__avg")) visible.push({ id: "__avg", name: "Inside avg", color: AVG_COLOR, pts: d.avg, w: 2.4 });
      c.rooms.forEach(function (r) {
        if (!self._isHidden(r.entity)) visible.push({ id: r.entity, name: r.name || r.entity, color: r.color, pts: d.rooms[r.entity] || [], w: 1.4 });
      });
      var all = [];
      visible.forEach(function (s) { s.pts.forEach(function (p) { all.push(p.v); }); });
      if (!all.length) all = [15, 25];
      var vmin = Math.floor(Math.min.apply(null, all) - 0.5), vmax = Math.ceil(Math.max.apply(null, all) + 0.5);
      if (vmax - vmin < 4) { var mid = (vmax + vmin) / 2; vmin = Math.floor(mid - 2); vmax = Math.ceil(mid + 2); }
      var step = vmax - vmin > 16 ? 5 : vmax - vmin > 8 ? 2 : 1;
      var x = function (t) { return L + (t - d.t0) / (d.t1 - d.t0) * (W - L - R); };
      var y = function (v) { return T + (vmax - v) / (vmax - vmin) * CH; };
      // rain scale (right-hand axis, mm/h)
      var rainMax = 0, bucketH = (d.rainBucket || 3600000) / 3600000;
      if (rainOn) d.rain.forEach(function (b) { rainMax = Math.max(rainMax, b.mm / bucketH); });
      var rTop = rainMax <= 2 ? 2 : rainMax <= 5 ? 5 : rainMax <= 10 ? 10 : Math.ceil(rainMax / 10) * 10;
      var yr = function (v) { return T + CH - v / rTop * CH; };
      el._geom = { x: x, y: y, L: L, R: R, W: W, T: T, CH: CH, visible: visible };
      el._data = d;

      var svg = "<svg width='" + W + "' height='" + H + "' viewBox='0 0 " + W + " " + H + "'>";
      // AC shading (first AC with shade !== false gets the background band)
      c.ac.forEach(function (a, i) {
        (d.ac[a.entity] || []).forEach(function (s) {
          var col = MODE_COLORS[s.s] || "#2b9af9";
          var x0 = Math.max(L, x(s.t0)), x1 = Math.min(W - R, x(s.t1));
          if (x1 - x0 < 0.5) return;
          if (i === 0 && a.shade !== false) svg += "<rect x='" + x0 + "' y='" + T + "' width='" + (x1 - x0) + "' height='" + CH + "' fill='" + col + "' opacity='0.13'/>";
          var sy = T + CH + B + 2 + i * (stripH + stripGap);
          svg += "<rect x='" + x0 + "' y='" + sy + "' width='" + Math.max(1.5, x1 - x0) + "' height='" + stripH + "' rx='2' fill='" + col + "' opacity='0.85'/>";
        });
        var sy2 = T + CH + B + 2 + i * (stripH + stripGap);
        svg += "<rect x='" + L + "' y='" + sy2 + "' width='" + (W - L - R) + "' height='" + stripH + "' rx='2' fill='rgba(127,127,127,0.12)'/>";
        svg += "<text x='" + (L - 4) + "' y='" + (sy2 + stripH - 0.5) + "' text-anchor='end' font-size='9' fill='var(--secondary-text-color)'>" + esc((a.name || "AC").slice(0, 7)) + "</text>";
      });
      // rain bars behind everything else
      if (rainOn) {
        d.rain.forEach(function (b) {
          var x0 = Math.max(L, x(b.t0)), x1 = Math.min(W - R, x(b.t1));
          if (x1 - x0 < 0.5) return;
          var yy0 = yr(b.mm / bucketH);
          svg += "<rect x='" + (x0 + 0.5) + "' y='" + yy0 + "' width='" + Math.max(1, x1 - x0 - 1) + "' height='" + (T + CH - yy0) + "' rx='1.5' fill='" + RAIN_COLOR + "' opacity='0.45'/>";
        });
        var rStep = rTop / 2;
        for (var rv = rStep; rv <= rTop + 0.001; rv += rStep) {
          svg += "<text x='" + (W - R + 4) + "' y='" + (yr(rv) + 3.5) + "' font-size='10' fill='" + RAIN_COLOR + "'>" + rv + "</text>";
        }
        svg += "<text x='" + (W - R + 4) + "' y='" + (T + CH + 13) + "' font-size='9' fill='" + RAIN_COLOR + "'>mm/h</text>";
      }
      // grid + y labels
      for (var v = Math.ceil(vmin / step) * step; v <= vmax; v += step) {
        var yy = y(v);
        svg += "<line x1='" + L + "' x2='" + (W - R) + "' y1='" + yy + "' y2='" + yy + "' stroke='rgba(127,127,127,0.18)' stroke-width='1'/>";
        svg += "<text x='" + (L - 6) + "' y='" + (yy + 3.5) + "' text-anchor='end' font-size='10' fill='var(--secondary-text-color)'>" + v + "°</text>";
      }
      // time labels: spaced to fit the width; days named on longer ranges
      var pxPerH = (W - L - R) / (d.hours || c.hours);
      var every = pxPerH > 45 ? 2 : pxPerH > 8 ? 4 : pxPerH > 3 ? 12 : 24;
      var first = new Date(d.t0); first.setMinutes(0, 0, 0); first = first.getTime() + 3600000;
      for (var t = first; t <= d.t1; t += 3600000) {
        var hr = new Date(t).getHours();
        if (hr % every) continue;
        var xx = x(t);
        svg += "<line x1='" + xx + "' x2='" + xx + "' y1='" + T + "' y2='" + (T + CH) + "' stroke='rgba(127,127,127,0.10)' stroke-width='1'/>";
        svg += "<text x='" + xx + "' y='" + (T + CH + 13) + "' text-anchor='middle' font-size='10' fill='" + (hr === 0 ? "var(--primary-text-color)" : "var(--secondary-text-color)") + "'" + (hr === 0 ? " font-weight='600'" : "") + ">" +
          (hr === 0 && (d.hours || c.hours) > 24 ? new Date(t).toLocaleDateString([], { weekday: "short", day: "numeric" }) : hourLabel(t)) + "</text>";
      }
      // lines: rooms first (thin), then outside and average on top
      var order = visible.slice().sort(function (a, b) { return a.w - b.w; });
      order.forEach(function (s) {
        if (!s.pts.length) return;
        var pts = s.pts.slice();
        var last = pts[pts.length - 1];
        if (last.t < d.t1) pts.push({ t: d.t1, v: (s.id === "__avg" || d.live === false) ? last.v : (self._nowVal(s.id === "__out" ? c.outside.entity : s.id) !== null ? self._nowVal(s.id === "__out" ? c.outside.entity : s.id) : last.v) });
        var dstr = "", lastX = -10;
        pts.forEach(function (p, i) {
          var px = x(p.t), py = y(p.v);
          if (i && px - lastX < 1.5 && i < pts.length - 1) return;
          dstr += (dstr ? "L" : "M") + px.toFixed(1) + "," + py.toFixed(1);
          lastX = px;
        });
        svg += "<path d='" + dstr + "' fill='none' stroke='" + s.color + "' stroke-width='" + s.w + "' stroke-linejoin='round' stroke-linecap='round'" + (s.w < 2 ? " opacity='0.85'" : "") + "/>";
      });
      svg += "<line class='cur' x1='0' x2='0' y1='" + T + "' y2='" + (T + CH) + "' stroke='var(--primary-text-color)' stroke-width='1' opacity='0' />";
      svg += "</svg>";
      var msg = el.querySelector(".msg"); if (msg) msg.remove();
      var old = el.querySelector("svg"); if (old) old.remove();
      el.insertAdjacentHTML("afterbegin", svg);
    }

    _cursor(el, px) {
      var line = el && el.querySelector(".cur");
      if (!line) return;
      if (px === null) { line.setAttribute("opacity", "0"); return; }
      line.setAttribute("x1", px); line.setAttribute("x2", px); line.setAttribute("opacity", "0.35");
    }

    _hover(el, e) {
      var g = el._geom, d = el._data, c = this._config, tip = el.querySelector(".tip");
      if (!g || !d || !tip || el._dragging) return;
      var rect = el.getBoundingClientRect();
      var px = e.clientX - rect.left;
      if (px < g.L || px > g.W - g.R) { tip.hidden = true; this._cursor(el, null); return; }
      var t = d.t0 + (px - g.L) / (g.W - g.L - g.R) * (d.t1 - d.t0);
      var rows = g.visible.map(function (s) {
        var v = valueAt(s.pts, t);
        return v === null ? "" : "<div><i style='background:" + s.color + "'></i>" + esc(s.name) + " <b>" + v.toFixed(1) + "°</b></div>";
      }).join("");
      var acRows = c.ac.map(function (a) {
        var seg = (d.ac[a.entity] || []).filter(function (s) { return s.t0 <= t && t < s.t1; })[0];
        return seg ? "<div><i style='background:" + (MODE_COLORS[seg.s] || "#2b9af9") + "'></i>" + esc(a.name || "AC") + " <b>" + esc(MODE_LABEL[seg.s] || seg.s) + "</b></div>" : "";
      }).join("");
      var rb = (d.rain || []).filter(function (b) { return b.t0 <= t && t < b.t1; })[0];
      if (c.rain && d.rain) acRows += "<div><i style='background:" + RAIN_COLOR + "'></i>Rain <b>" + (rb ? rb.mm.toFixed(1) + " mm" : "none") + "</b>" +
        (rb ? " <span style='color:var(--secondary-text-color)'>in " + ((d.rainBucket || 3600000) / 3600000 >= 1 ? ((d.rainBucket / 3600000) + " h") : "30 min") + "</span>" : "") + "</div>";
      var when = (d.hours || c.hours) > 24 ? new Date(t).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : timeLabel(t);
      tip.innerHTML = "<div style='color:var(--secondary-text-color);margin-bottom:2px'>" + when + "</div>" + rows + acRows;
      tip.hidden = false;
      var tw = tip.offsetWidth;
      var left = px + 12;
      if (left + tw > g.W) left = px - tw - 12;
      tip.style.left = Math.max(0, left) + "px";
      this._cursor(el, px);
    }

    _wireChart(el) {
      var self = this;
      el.addEventListener("pointermove", function (e) { self._hover(el, e); });
      el.addEventListener("pointerdown", function (e) { self._hover(el, e); });
      el.addEventListener("pointerleave", function () { var tip = el.querySelector(".tip"); if (tip) tip.hidden = true; self._cursor(el, null); });
    }

    // ------------------------------------------------------------- enlarged view

    _openBig() {
      if (this._big) return;
      var self = this, c = this._config;
      var host = document.createElement("div");
      host.attachShadow({ mode: "open" });
      host.shadowRoot.innerHTML =
        "<style>" +
        ".ov{position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;" +
        "font-family:var(--paper-font-body1_-_font-family, Roboto, sans-serif);color:var(--primary-text-color);}" +
        ".box{background:var(--card-background-color,#1c1c1c);border-radius:18px;width:min(1200px,95vw);max-height:94vh;box-sizing:border-box;" +
        "padding:16px 18px 14px;overflow:auto;box-shadow:0 10px 40px rgba(0,0,0,0.5);}" +
        ".top{display:flex;align-items:center;gap:10px;margin-bottom:10px;}" +
        ".title{font-size:18px;font-weight:500;flex:1;}" +
        ".rng{display:flex;gap:6px;}" +
        "button{font:inherit;border:none;cursor:pointer;color:var(--primary-text-color);background:var(--ha-color-fill-neutral-quiet-resting, rgba(127,127,127,0.14));}" +
        ".rng button{height:30px;padding:0 14px;border-radius:15px;font-size:13px;}" +
        ".rng button.on{background:var(--primary-color);color:var(--text-primary-color,#fff);}" +
        ".x{width:34px;height:34px;border-radius:50%;font-size:20px;line-height:34px;padding:0;}" +
        ".chart{position:relative;width:100%;touch-action:pan-y;}" +
        ".chart svg{display:block;width:100%;}" +
        ".tip{position:absolute;top:4px;pointer-events:none;background:var(--card-background-color,#1c1c1c);border:1px solid var(--divider-color,rgba(127,127,127,.35));" +
        "border-radius:10px;padding:6px 9px;font-size:12px;line-height:17px;white-space:nowrap;box-shadow:0 2px 10px rgba(0,0,0,.35);z-index:2;}" +
        ".tip[hidden]{display:none;}.tip b{font-weight:500;}" +
        ".tip i{width:8px;height:8px;border-radius:50%;display:inline-block;margin-right:5px;}" +
        ".legend{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;}" +
        ".lg{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border-radius:15px;font-size:13px;}" +
        ".lg i{width:12px;height:3px;border-radius:2px;display:inline-block;}" +
        ".lg .h{font-size:12px;color:var(--secondary-text-color);}" +
        ".lg.off{opacity:0.55;}.lg.off i{opacity:0.3;}" +
        ".lg.auto{box-shadow:inset 0 0 0 1px var(--secondary-text-color);}" +
        ".sub{display:flex;align-items:center;gap:8px;margin:0 0 6px;font-size:13px;color:var(--secondary-text-color);}" +
        ".sub button{height:28px;min-width:34px;padding:0 10px;border-radius:14px;font-size:16px;line-height:28px;}" +
        ".sub button.now{font-size:12px;}" +
        ".sub button:disabled{opacity:0.35;cursor:default;}" +
        ".sub .when{flex:1;text-align:center;}" +
        ".chart{overflow:hidden;}.chart.drag{cursor:grabbing;}" +
        ".msg{font-size:13px;color:var(--secondary-text-color);padding:60px 0;text-align:center;}" +
        "</style>" +
        "<div class='ov'><div class='box' role='dialog' aria-label='" + esc(c.title) + "'>" +
        "<div class='top'><div class='title'>" + esc(c.title) + "</div>" +
        "<div class='rng'><button data-h='24'>24 hours</button><button data-h='72'>3 days</button><button data-h='168'>7 days</button></div>" +
        "<button class='x' aria-label='Close'>×</button></div>" +
        "<div class='sub'><button class='pv' aria-label='Earlier'>‹</button><span class='when'></span>" +
        "<button class='nx' aria-label='Later'>›</button><button class='now'>Now</button></div>" +
        "<div class='chart'><div class='msg'>Loading…</div><div class='tip' hidden></div></div>" +
        "<div class='legend'></div>" +
        "</div></div>";
      // inherit the theme's colours from the dashboard
      var cs = getComputedStyle(this);
      ["--primary-text-color", "--secondary-text-color", "--card-background-color", "--primary-color", "--divider-color", "--text-primary-color"].forEach(function (v) {
        var val = cs.getPropertyValue(v); if (val) host.style.setProperty(v, val);
      });
      document.body.appendChild(host);
      var r = host.shadowRoot;
      this._big = { host: host, chart: r.querySelector(".chart"), CH: 300, data: null };
      this._wireChart(this._big.chart);
      this._wirePan(this._big.chart);
      r.querySelector(".pv").addEventListener("click", function () { self._shiftBig(-0.5); });
      r.querySelector(".nx").addEventListener("click", function () { self._shiftBig(0.5); });
      r.querySelector(".now").addEventListener("click", function () { self._bigRange(self._bigHours || 24, null); });
      var close = function () { self._closeBig(); };
      r.querySelector(".x").addEventListener("click", close);
      r.querySelector(".ov").addEventListener("click", function (e) { if (e.target.classList.contains("ov")) close(); });
      this._esc = function (e) { if (e.key === "Escape") close(); };
      document.addEventListener("keydown", this._esc);
      r.querySelectorAll(".rng button").forEach(function (b) {
        b.addEventListener("click", function () { self._bigRange(Number(b.getAttribute("data-h"))); });
      });
      this._bigResize = function () { self._sizeBig(); self._draw(); };
      window.addEventListener("resize", this._bigResize);
      this._sizeBig();
      this._bigLegend();
      this._bigEnd = null;
      this._bigRange(this._bigHours || 24, null);
    }

    _sizeBig() {
      if (!this._big) return;
      var acRows = this._config.ac.length;
      this._big.CH = Math.max(180, Math.min(520, window.innerHeight - 250 - acRows * 11));
    }

    async _bigRange(hours, end) {
      if (!this._big) return;
      var big = this._big;
      if (end === undefined) end = this._bigEnd;
      if (end && end > Date.now() - 60000) end = null;
      this._bigHours = hours;
      this._bigEnd = end || null;
      this._bigWhen();
      big.host.shadowRoot.querySelectorAll(".rng button").forEach(function (b) { b.classList.toggle("on", Number(b.getAttribute("data-h")) === hours); });
      var resetSvg = function () { var sv = big.chart.querySelector("svg"); if (sv) sv.style.transform = ""; };
      if (!this._bigEnd && hours === this._config.hours && this._data) { big.data = this._data; this._draw(); resetSvg(); return; }
      var msg = big.chart.querySelector(".msg");
      var want = this._bigEnd;
      try {
        var d = await this._fetch(hours, want);
        if (this._big !== big || this._bigHours !== hours || this._bigEnd !== want) return;
        big.data = d;
        this._draw();
        resetSvg();
      } catch (e) {
        if (msg) msg.textContent = "Couldn't load history (" + (e && e.message ? e.message : e) + ")";
      }
    }

    _bigLegend() {
      if (!this._big) return;
      var self = this, lg = this._big.host.shadowRoot.querySelector(".legend");
      lg.innerHTML = "";
      this._legendItems().forEach(function (it) {
        var b = document.createElement("button");
        var hidden = self._isHidden(it.id);
        var manual = Object.prototype.hasOwnProperty.call(self._manual, it.id);
        b.className = "lg" + (hidden ? " off" : "") + (!it.fixed && !manual && !hidden ? " auto" : "");
        var v = it.id === "__out" ? self._nowVal(self._config.outside.entity) : it.id === "__avg" ? null : self._nowVal(it.id);
        b.innerHTML = "<i style='background:" + it.color + "'></i>" + esc(it.name) + "<span class='h'>" + (v === null ? "" : v.toFixed(1) + "°") + "</span>";
        b.addEventListener("click", function () { self._toggleSeries(it.id); });
        lg.appendChild(b);
      });
    }

    // Drag the enlarged chart sideways to move through time.
    _wirePan(el) {
      var self = this, st = null;
      el.addEventListener("pointerdown", function (e) {
        st = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false };
      });
      el.addEventListener("pointermove", function (e) {
        if (!st || e.pointerId !== st.id) return;
        var dx = e.clientX - st.x;
        if (!st.moved && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(e.clientY - st.y)) {
          st.moved = true; el._dragging = true;
          try { el.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
          var tip = el.querySelector(".tip"); if (tip) tip.hidden = true;
          self._cursor(el, null);
          el.classList.add("drag");
        }
        if (st.moved) {
          var svg = el.querySelector("svg");
          if (svg) svg.style.transform = "translateX(" + dx + "px)";
        }
      });
      var end = function (e) {
        if (!st || (e && e.pointerId !== st.id)) return;
        var moved = st.moved, dx = e ? e.clientX - st.x : 0;
        st = null; el._dragging = false; el.classList.remove("drag");
        if (!moved) return;
        var g = el._geom, d = el._data;
        if (!g || !d) return;
        var ms = -dx / (g.W - g.L - g.R) * (d.t1 - d.t0);
        self._bigRange(self._bigHours, (self._bigEnd || Date.now()) + ms);
      };
      el.addEventListener("pointerup", end);
      el.addEventListener("pointercancel", end);
    }

    _shiftBig(frac) {
      var span = (this._bigHours || 24) * 3600000;
      this._bigRange(this._bigHours || 24, (this._bigEnd || Date.now()) + frac * span);
    }

    _bigWhen() {
      if (!this._big) return;
      var r = this._big.host.shadowRoot, hours = this._bigHours || 24;
      var end = this._bigEnd || Date.now(), start = end - hours * 3600000;
      var fmt = function (t) { return new Date(t).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }); };
      r.querySelector(".when").textContent = this._bigEnd ? fmt(start) + "  –  " + fmt(end) : "Last " + (hours === 24 ? "24 hours" : hours / 24 + " days") + " · drag to look back";
      r.querySelector(".nx").disabled = !this._bigEnd;
      r.querySelector(".now").disabled = !this._bigEnd;
    }

    _closeBig() {
      if (!this._big) return;
      this._big.host.remove();
      this._big = null;
      document.removeEventListener("keydown", this._esc);
      window.removeEventListener("resize", this._bigResize);
    }
  }

  if (!customElements.get("temp-history-card")) customElements.define("temp-history-card", TempHistoryCard);
  window.customCards = window.customCards || [];
  window.customCards.push({ type: "temp-history-card", name: "Temperature History Card",
    description: "Outside vs inside temperatures with AC running periods shaded." });
  console.info("%c TEMP-HISTORY-CARD %c v" + VERSION + " ",
    "color:white;background:#ff9800;font-weight:700;", "color:#ff9800;background:white;font-weight:700;");
})();
