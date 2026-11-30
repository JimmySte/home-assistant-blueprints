/* Energy history card: last 24 h of solar, home use, grid and car charging,
 * in the same style as the temperature history card.
 * Data comes from Home Assistant's 5-minute statistics.
 */
(function () {
  var VERSION = "1.3.1";
  var DEFAULTS = {
    title: "Solar & power",
    hours: 24,
    chart_height: 120,
    solar_power: "sensor.sungrow_sg80rs_active_generation",
    home_power: "sensor.current_load",
    grid_import_power: "sensor.sungrow_sg80rs_active_import_from_grid",
    grid_export_power: "sensor.sungrow_sg80rs_active_export_to_grid",
    ev_power: "sensor.garage_byd_charger_power",
    solar_today: "sensor.sungrow_sg80rs_daily_generation",
    home_today: "sensor.sungrow_sg80rs_daily_load_energy",
    import_today: "sensor.sungrow_sg80rs_daily_import_from_grid",
    export_today: "sensor.sungrow_sg80rs_daily_export_to_grid",
    forecast_today: "sensor.energy_production_today",
    forecast_remaining: "sensor.energy_production_today_remaining",
    offpeak_start: "00:00",
    offpeak_end: "06:00",
    export_threshold: 100
  };
  var SERIES = [
    { key: "solar", name: "Solar", color: "#ff9800", area: true, w: 1.6, today: "solar_today" },
    { key: "home", name: "Home", color: "#e0e0e0", w: 2.2, today: "home_today" },
    { key: "import", name: "Grid in", color: "#488fc2", w: 1.6, today: "import_today" },
    { key: "export", name: "Grid out", color: "#8353d1", w: 1.6, today: "export_today" },
    { key: "ev", name: "BYD", color: "#e91e63", w: 1.6, today: null }
  ];
  var ENTITY = { solar: "solar_power", home: "home_power", import: "grid_import_power", export: "grid_export_power", ev: "ev_power" };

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
  function timeLabel(t) { return new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); }
  function kw(w) { return w == null || isNaN(w) ? "–" : (Math.abs(w) >= 1000 ? (w / 1000).toFixed(1) + " kW" : Math.round(w) + " W"); }
  function valueAt(series, t) {
    var lo = 0, hi = series.length - 1, ans = -1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (series[mid].t <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans === -1 ? null : series[ans].v;
  }
  function hm(s) { var p = String(s).split(":"); return (+p[0]) * 60 + (+(p[1] || 0)); }

  class EnergyHistoryCard extends HTMLElement {
    static getStubConfig() { return {}; }

    setConfig(config) {
      this._config = Object.assign({}, DEFAULTS, config || {});
      this._key = "energy-history-card:" + this._config.title;
      try { this._hidden = JSON.parse(localStorage.getItem(this._key) || "[]"); } catch (e) { this._hidden = []; }
      if (this._hass) this._build();
    }
    getCardSize() { return 6; }
    getGridOptions() { return { columns: 12, rows: "auto" }; }

    set hass(h) {
      var first = !this._hass;
      this._hass = h;
      if (first || !this.shadowRoot || !this._chartEl) this._build();
      var now = Date.now();
      if (!this._loadedAt || now - this._loadedAt > 5 * 60000) { this._loadedAt = now; this._load(); }
      this._updateStats();
      this._updateBigLegend();
    }

    connectedCallback() {
      var self = this;
      if (!this._ro && window.ResizeObserver) this._ro = new ResizeObserver(function () { self._draw(); });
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

    _isHidden(k) { return this._hidden.indexOf(k) !== -1; }

    _build() {
      if (!this.shadowRoot) this.attachShadow({ mode: "open" });
      var c = this._config, self = this;
      this.shadowRoot.innerHTML =
        "<style>" +
        ":host{display:block;}" +
        "ha-card{padding:14px 14px 10px;box-sizing:border-box;}" +
        ".head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin-bottom:8px;}" +
        ".title{font-size:16px;font-weight:500;cursor:pointer;display:inline-flex;align-items:center;gap:6px;}" +
        ".title ha-icon{--mdc-icon-size:16px;color:var(--secondary-text-color);}" +
        ".range{font-size:12px;color:var(--secondary-text-color);}" +
        ".stats{display:flex;flex-wrap:wrap;gap:2px 12px;margin-bottom:6px;font-size:12px;}" +
        ".st{display:flex;align-items:center;gap:5px;min-width:0;color:var(--secondary-text-color);}" +
        ".st i{width:8px;height:8px;border-radius:50%;display:inline-block;}" +
        ".st b{font-weight:400;color:var(--primary-text-color);white-space:nowrap;}" +
        ".chart{position:relative;width:100%;touch-action:pan-y;}" +
        ".chart svg{display:block;width:100%;}" +
        ".tip{position:absolute;top:4px;pointer-events:none;background:var(--card-background-color,#1c1c1c);border:1px solid var(--divider-color,rgba(127,127,127,.35));" +
        "border-radius:10px;padding:6px 9px;font-size:12px;line-height:17px;white-space:nowrap;box-shadow:0 2px 10px rgba(0,0,0,.35);z-index:2;}" +
        ".tip[hidden]{display:none;}.tip b{font-weight:500;}" +
        ".tip i{width:8px;height:8px;border-radius:50%;display:inline-block;margin-right:5px;}" +
        ".legend{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:4px 6px;margin-top:8px;container-type:inline-size;}" +
        ".lg{display:inline-flex;align-items:center;gap:5px;height:26px;padding:0 8px;border-radius:13px;cursor:pointer;border:none;font:inherit;font-size:12px;" +
        "min-width:0;width:100%;box-sizing:border-box;background:var(--ha-color-fill-neutral-quiet-resting, rgba(127,127,127,0.10));color:var(--primary-text-color);}" +
        ".lg i{width:10px;height:3px;border-radius:2px;display:inline-block;flex:none;}" +
        ".lg .n{flex:1;min-width:0;text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}" +
        ".lg .t{font-weight:500;font-variant-numeric:tabular-nums;white-space:nowrap;}" +
        ".lg .h{min-width:42px;text-align:right;font-size:11px;color:var(--secondary-text-color);font-variant-numeric:tabular-nums;white-space:nowrap;}" +
        ".lg.off{opacity:0.55;}.lg.off i{opacity:0.3;}" +
        "@container (max-width:330px){.lg{padding:0 6px;gap:4px;font-size:11px;}.lg .h{min-width:36px;font-size:10px;}}" +
        ".msg{font-size:13px;color:var(--secondary-text-color);padding:30px 0;text-align:center;}" +
        "</style>" +
        "<ha-card>" +
        "<div class='head'><div class='title' role='button' tabindex='0' title='Show bigger'>" + esc(c.title) + " <ha-icon icon='mdi:arrow-expand'></ha-icon></div><div class='range'>last " + c.hours + " h</div></div>" +
        "<div class='stats'></div>" +
        "<div class='chart'><div class='msg'>Loading history…</div><div class='tip' hidden></div></div>" +
        "<div class='legend'>" + SERIES.map(function (s) {
          return "<button class='lg' data-k='" + s.key + "'><i style='background:" + s.color + "'></i><span class='n'>" + esc(s.name) +
            "</span><span class='t'></span><span class='h'></span></button>";
        }).join("") + "</div>" +
        "</ha-card>";
      this._chartEl = this.shadowRoot.querySelector(".chart");
      this._tip = this.shadowRoot.querySelector(".tip");
      if (this._ro) this._ro.observe(this._chartEl);
      this.shadowRoot.querySelectorAll(".lg").forEach(function (b) {
        b.addEventListener("click", function () { self._toggle(b.getAttribute("data-k")); });
      });
      this._wireChart(this._chartEl);
      var title = this.shadowRoot.querySelector(".title");
      title.addEventListener("click", function () { self._openBig(); });
      title.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); self._openBig(); } });
      this.shadowRoot.querySelector(".stats").addEventListener("click", function (e) {
        var el = e.target.closest("[data-more]");
        if (el) self._moreInfo(el.getAttribute("data-more"));
      });
      if (this._data) this._draw();
    }

    _moreInfo(id) {
      var ev = new Event("hass-more-info", { bubbles: true, composed: true });
      ev.detail = { entityId: id };
      this.dispatchEvent(ev);
    }

    _num(id) {
      var s = this._hass && this._hass.states[id];
      var v = s ? parseFloat(s.state) : NaN;
      return isNaN(v) ? null : v;
    }

    // Fetch statistics for the last `hours` and shape them for drawing.
    async _fetch(hours, endMs) {
      var c = this._config, self = this;
      var ids = SERIES.map(function (s) { return c[ENTITY[s.key]]; }).filter(function (id) { return self._hass.states[id]; });
      var period = hours > 72 ? "hour" : "5minute", step = period === "hour" ? 3600000 : 300000;
      var t1 = endMs || Date.now(), t0 = t1 - hours * 3600000;
      var st = await this._hass.callWS({
        type: "recorder/statistics_during_period", start_time: new Date(t0).toISOString(), end_time: new Date(t1).toISOString(),
        statistic_ids: ids, period: period, types: ["mean"]
      });
      var d = { t0: t0, t1: t1, s: {}, step: step, hours: hours, live: !endMs };
      SERIES.forEach(function (s) {
        var rows = st[c[ENTITY[s.key]]] || [];
        d.s[s.key] = rows.filter(function (r) { return r.mean != null; }).map(function (r) {
          return { t: (typeof r.start === "number" ? r.start : Date.parse(r.start)) + step / 2, v: Math.max(0, r.mean) };
        });
      });
      // periods when exporting (averages above the threshold)
      d.exportSegs = [];
      var cur = null;
      (d.s.export || []).forEach(function (p) {
        var a = p.t - step / 2, b = p.t + step / 2;
        if (p.v > c.export_threshold) {
          if (cur && a - cur.t1 < 1000) cur.t1 = b;
          else { cur = { t0: a, t1: b }; d.exportSegs.push(cur); }
        } else cur = null;
      });
      // today's highest solar so far (resets at midnight)
      var mid = new Date(); mid.setHours(0, 0, 0, 0);
      d.peak = (d.s.solar || []).reduce(function (a, p) { return p.t >= mid.getTime() && (!a || p.v > a.v) ? p : a; }, null);
      d.evToday = (d.s.ev || []).reduce(function (a, p) { return p.t >= mid.getTime() ? a + p.v * step / 3600000 / 1000 : a; }, 0);
      return d;
    }

    async _load() {
      try {
        var d = await this._fetch(this._config.hours);
        this._data = d;
        if (this._chartEl) this._chartEl._data = d;
        this._draw();
        this._updateStats();
      } catch (e) {
        var msg = this._chartEl && this._chartEl.querySelector(".msg");
        if (msg) msg.textContent = "Couldn't load history (" + (e && e.message ? e.message : e) + ")";
      }
    }

    _updateStats() {
      if (!this.shadowRoot || !this._hass) return;
      var c = this._config, self = this, d = this._data;
      var solarToday = this._num(c.solar_today), homeToday = this._num(c.home_today), impToday = this._num(c.import_today);
      var fc = this._num(c.forecast_today), left = this._num(c.forecast_remaining);
      var selfPct = homeToday ? Math.max(0, Math.min(100, Math.round(100 * (1 - (impToday || 0) / homeToday)))) : null;
      var parts = [];
      parts.push("<span class='st' data-more='" + esc(c.solar_today) + "'><i style='background:#ff9800'></i>Solar today <b>" +
        (solarToday == null ? "–" : solarToday.toFixed(1) + " kWh") + (fc != null ? " of " + fc.toFixed(0) + " forecast" : "") + "</b></span>");
      var pk = d && d.peak && new Date(d.peak.t).toDateString() === new Date().toDateString() ? d.peak : null;
      var solarNow = this._num(c.solar_power);
      // remember the highest live reading today too, so the peak never goes backwards between history loads
      var today = new Date().toDateString();
      if (!this._livePeak || this._livePeak.day !== today) this._livePeak = { v: 0, t: 0, day: today };
      if (solarNow != null && solarNow > this._livePeak.v) this._livePeak = { v: solarNow, t: Date.now(), day: today };
      if (this._livePeak.v > 0 && (!pk || this._livePeak.v > pk.v)) pk = this._livePeak;
      if (pk && pk.v > 50) parts.push("<span class='st'><i style='background:#ffc107'></i>Peak today <b>" + kw(pk.v) + " at " + timeLabel(pk.t) + "</b></span>");
      if (selfPct != null) parts.push("<span class='st' data-more='" + esc(c.home_today) + "'><i style='background:#4caf50'></i>Self-powered <b>" + selfPct + "% today</b></span>");
      var expToday = this._num(c.export_today);
      if (expToday != null && expToday > 0.05) parts.push("<span class='st' data-more='" + esc(c.export_today) + "'><i style='background:#8353d1'></i>Exported <b>" + expToday.toFixed(1) + " kWh today</b></span>");
      if (left != null && left > 0.05) parts.push("<span class='st' data-more='" + esc(c.forecast_remaining) + "'><i style='background:#ffe082'></i>Still to come <b>" + left.toFixed(1) + " kWh</b></span>");
      this.shadowRoot.querySelector(".stats").innerHTML = parts.join("");
      SERIES.forEach(function (s) {
        var b = self.shadowRoot.querySelector(".lg[data-k='" + s.key + "']");
        if (!b) return;
        var id = c[ENTITY[s.key]];
        b.hidden = !self._hass.states[id];
        b.classList.toggle("off", self._isHidden(s.key));
        b.querySelector(".t").textContent = kw(self._num(id));
        var today = s.today ? self._num(c[s.today]) : (d ? d.evToday : null);
        b.querySelector(".h").textContent = today == null ? "" : today.toFixed(1) + " kWh";
      });
    }

    _draw() {
      if (this._chartEl && this._data) {
        this._chartEl._data = this._data;
        this._render(this._chartEl, (Number(this._config.chart_height) || 120) + (this._fillExtra || 0));
      }
      if (this._big && this._big.chart._data) this._render(this._big.chart, this._big.CH);
    }

    // Draw the chart for `el` (which carries its own data in el._data).
    _render(el, CH) {
      var d = el._data, c = this._config, self = this;
      if (!d) return;
      var W = el.clientWidth;
      if (!W) return;
      var L = 34, R = 8, T = 8, B = 18, stripH = 7;
      var H = T + CH + B + stripH + 6;
      var visible = SERIES.filter(function (s) { return !self._isHidden(s.key) && (d.s[s.key] || []).length; });
      var max = 500;
      visible.forEach(function (s) { d.s[s.key].forEach(function (p) { if (p.v > max) max = p.v; }); });
      var stepKw = max > 8000 ? 2 : max > 3000 ? 1 : 0.5;
      var vmax = Math.ceil(max / 1000 / stepKw) * stepKw * 1000;
      var x = function (t) { return L + (t - d.t0) / (d.t1 - d.t0) * (W - L - R); };
      var y = function (v) { return T + (vmax - v) / vmax * CH; };
      el._geom = { L: L, R: R, W: W, visible: visible };
      var EXP = "#8353d1";

      var svg = "<svg width='" + W + "' height='" + H + "' viewBox='0 0 " + W + " " + H + "'>";
      // cheap off-peak window, shaded
      var day0 = new Date(d.t0); day0.setHours(0, 0, 0, 0);
      for (var day = day0.getTime() - 86400000; day < d.t1; day += 86400000) {
        var a = day + hm(c.offpeak_start) * 60000, b = day + hm(c.offpeak_end) * 60000;
        if (b <= a) b += 86400000;
        var xa = Math.max(L, x(a)), xb = Math.min(W - R, x(b));
        if (xb - xa > 1) {
          svg += "<rect x='" + xa + "' y='" + T + "' width='" + (xb - xa) + "' height='" + CH + "' fill='#488fc2' opacity='0.07'/>";
          if (xb - xa > 40) svg += "<text x='" + ((xa + xb) / 2) + "' y='" + (T + 11) + "' text-anchor='middle' font-size='9' fill='var(--secondary-text-color)' opacity='0.8'>off-peak</text>";
        }
      }
      // exporting: shaded band in the chart and a strip under the time axis
      var sy = T + CH + B + 2;
      svg += "<rect x='" + L + "' y='" + sy + "' width='" + (W - L - R) + "' height='" + stripH + "' rx='2' fill='rgba(127,127,127,0.12)'/>";
      svg += "<text x='" + (L - 4) + "' y='" + (sy + stripH - 0.5) + "' text-anchor='end' font-size='9' fill='var(--secondary-text-color)'>Export</text>";
      if (!this._isHidden("export")) (d.exportSegs || []).forEach(function (sg) {
        var x0 = Math.max(L, x(sg.t0)), x1 = Math.min(W - R, x(sg.t1));
        if (x1 - x0 < 0.5) return;
        svg += "<rect x='" + x0 + "' y='" + T + "' width='" + (x1 - x0) + "' height='" + CH + "' fill='" + EXP + "' opacity='0.13'/>";
        svg += "<rect x='" + x0 + "' y='" + sy + "' width='" + Math.max(1.5, x1 - x0) + "' height='" + stripH + "' rx='2' fill='" + EXP + "' opacity='0.85'/>";
      });
      for (var v = 0; v <= vmax + 1; v += stepKw * 1000) {
        var yy = y(v);
        svg += "<line x1='" + L + "' x2='" + (W - R) + "' y1='" + yy + "' y2='" + yy + "' stroke='rgba(127,127,127,0.18)' stroke-width='1'/>";
        svg += "<text x='" + (L - 6) + "' y='" + (yy + 3.5) + "' text-anchor='end' font-size='10' fill='var(--secondary-text-color)'>" + (v / 1000) + (v === 0 ? "" : "k") + "</text>";
      }
      // time labels: every 4 h for a day, 12 h for 3 days, midnight only for a week (more when wide)
      var pxPerH = (W - L - R) / d.hours;
      var every = pxPerH > 45 ? 2 : pxPerH > 8 ? 4 : pxPerH > 3 ? 12 : 24;
      var first = new Date(d.t0); first.setMinutes(0, 0, 0); first = first.getTime() + 3600000;
      for (var t = first; t <= d.t1; t += 3600000) {
        var hr = new Date(t).getHours();
        if (hr % every) continue;
        var xx = x(t);
        svg += "<line x1='" + xx + "' x2='" + xx + "' y1='" + T + "' y2='" + (T + CH) + "' stroke='rgba(127,127,127," + (hr === 0 ? "0.22" : "0.10") + ")' stroke-width='1'/>";
        var lab = hr === 0 && d.hours > 24 ? new Date(t).toLocaleDateString([], { weekday: "short", day: "numeric" }) : hourLabel(t);
        svg += "<text x='" + xx + "' y='" + (T + CH + 13) + "' text-anchor='middle' font-size='10' fill='" + (hr === 0 ? "var(--primary-text-color)" : "var(--secondary-text-color)") + "'" + (hr === 0 ? " font-weight='600'" : "") + ">" + lab + "</text>";
      }
      visible.forEach(function (s) {
        var pts = d.s[s.key].slice();
        var now = self._num(c[ENTITY[s.key]]);
        if (now != null && d.live !== false) pts.push({ t: d.t1, v: Math.max(0, now) });
        var dstr = "";
        pts.forEach(function (p) { dstr += (dstr ? "L" : "M") + x(p.t).toFixed(1) + "," + y(p.v).toFixed(1); });
        if (s.area) {
          svg += "<path d='" + dstr + "L" + x(pts[pts.length - 1].t).toFixed(1) + "," + y(0) + "L" + x(pts[0].t).toFixed(1) + "," + y(0) + "Z' fill='" + s.color + "' opacity='0.22'/>";
        }
        svg += "<path d='" + dstr + "' fill='none' stroke='" + s.color + "' stroke-width='" + s.w + "' stroke-linejoin='round' stroke-linecap='round'/>";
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
      var g = el._geom, d = el._data, tip = el.querySelector(".tip");
      if (!g || !d || !tip || el._dragging) return;
      var rect = el.getBoundingClientRect();
      var px = e.clientX - rect.left;
      if (px < g.L || px > g.W - g.R) { tip.hidden = true; this._cursor(el, null); return; }
      var t = d.t0 + (px - g.L) / (g.W - g.L - g.R) * (d.t1 - d.t0);
      var rows = g.visible.map(function (s) {
        var v = valueAt(d.s[s.key], t);
        return v === null ? "" : "<div><i style='background:" + s.color + "'></i>" + esc(s.name) + " <b>" + kw(v) + "</b></div>";
      }).join("");
      var seg = (d.exportSegs || []).filter(function (s) { return s.t0 <= t && t < s.t1; })[0];
      var when = d.hours > 24 ? new Date(t).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : timeLabel(t);
      tip.innerHTML = "<div style='color:var(--secondary-text-color);margin-bottom:2px'>" + when +
        (seg ? " · <span style='color:#a78bfa'>exporting</span>" : "") + "</div>" + rows;
      tip.hidden = false;
      var tw = tip.offsetWidth, left = px + 12;
      if (left + tw > g.W) left = px - tw - 12;
      tip.style.left = Math.max(0, left) + "px";
      this._cursor(el, px);
    }

    _wireChart(el) {
      var self = this;
      var move = function (e) { self._hover(el, e); };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerdown", move);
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
        "<div class='legend'>" + SERIES.map(function (s) {
          return "<button class='lg' data-k='" + s.key + "'><i style='background:" + s.color + "'></i>" + esc(s.name) + "<span class='h'></span></button>";
        }).join("") + "</div>" +
        "</div></div>";
      // inherit the theme's colours from the dashboard
      var cs = getComputedStyle(this);
      ["--primary-text-color", "--secondary-text-color", "--card-background-color", "--primary-color", "--divider-color", "--text-primary-color"].forEach(function (v) {
        var val = cs.getPropertyValue(v); if (val) host.style.setProperty(v, val);
      });
      document.body.appendChild(host);
      var r = host.shadowRoot;
      this._big = { host: host, chart: r.querySelector(".chart"), CH: 300 };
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
      r.querySelectorAll(".lg").forEach(function (b) {
        b.addEventListener("click", function () { self._toggle(b.getAttribute("data-k")); });
      });
      this._bigResize = function () { self._sizeBig(); self._draw(); };
      window.addEventListener("resize", this._bigResize);
      this._sizeBig();
      this._bigEnd = null;
      this._bigRange(this._bigHours || 24, null);
    }

    _sizeBig() {
      if (!this._big) return;
      this._big.CH = Math.max(180, Math.min(520, window.innerHeight - 230));
    }

    async _bigRange(hours, end) {
      if (!this._big) return;
      var big = this._big, self = this;
      if (end === undefined) end = this._bigEnd;
      if (end && end > Date.now() - 60000) end = null;
      this._bigHours = hours;
      this._bigEnd = end || null;
      this._bigWhen();
      big.host.shadowRoot.querySelectorAll(".rng button").forEach(function (b) { b.classList.toggle("on", Number(b.getAttribute("data-h")) === hours); });
      this._updateBigLegend();
      var resetSvg = function () { var sv = big.chart.querySelector("svg"); if (sv) sv.style.transform = ""; };
      if (!this._bigEnd && hours === this._config.hours && this._data) { big.chart._data = this._data; this._draw(); resetSvg(); return; }
      var want = this._bigEnd;
      try {
        var d = await this._fetch(hours, want);
        if (this._big !== big || this._bigHours !== hours || this._bigEnd !== want) return;
        big.chart._data = d;
        this._draw();
        resetSvg();
      } catch (e) {
        var msg = big.chart.querySelector(".msg");
        if (msg) msg.textContent = "Couldn't load history (" + (e && e.message ? e.message : e) + ")";
      }
    }

    _updateBigLegend() {
      if (!this._big) return;
      var self = this;
      this._big.host.shadowRoot.querySelectorAll(".lg").forEach(function (b) {
        var k = b.getAttribute("data-k");
        b.hidden = !self._hass.states[self._config[ENTITY[k]]];
        b.classList.toggle("off", self._isHidden(k));
        b.querySelector(".h").textContent = kw(self._num(self._config[ENTITY[k]]));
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

    _toggle(k) {
      var i = this._hidden.indexOf(k);
      if (i === -1) this._hidden.push(k); else this._hidden.splice(i, 1);
      try { localStorage.setItem(this._key, JSON.stringify(this._hidden)); } catch (e) { /* ignore */ }
      this._updateStats(); this._updateBigLegend(); this._draw();
    }
  }

  if (!customElements.get("energy-history-card")) customElements.define("energy-history-card", EnergyHistoryCard);
  window.customCards = window.customCards || [];
  window.customCards.push({ type: "energy-history-card", name: "Energy History Card", description: "Last 24 h of solar, home use, grid and car charging." });
  console.info("%c ENERGY-HISTORY-CARD %c v" + VERSION + " ", "color:white;background:#ff9800;font-weight:700;", "color:#ff9800;background:white;font-weight:700;");
})();
