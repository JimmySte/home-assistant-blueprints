/* Gate Watch card: the live gate check, recent checks, a 24-hour chart and every saved picture.
 * Pictures come from Gate Watch's private image API (/api/gate_watch/...),
 * which needs the viewer's Home Assistant login.
 */
(function () {
  var VERSION = "2.0.0";

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c];
    });
  }
  function when(ts) {
    var d = new Date(ts * 1000);
    return d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  }
  function clock(ts) {
    return new Date(ts * 1000).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }
  function likely(pct) {
    return pct >= 95 ? "almost certainly" : pct >= 80 ? "very likely" : pct >= 65 ? "likely" : pct >= 55 ? "probably" : "unsure";
  }
  var MODE_LABEL = { day: "Day", night: "Night (infrared)" };
  var POS_LABEL = { ajar: "Ajar", half: "Half open", full: "Fully open" };
  var UNDO_SECONDS = 5;

  class GateWatchCard extends HTMLElement {
    static getStubConfig() { return { entity: "binary_sensor.side_gate" }; }

    setConfig(config) {
      this._config = Object.assign({ entity: "binary_sensor.side_gate", camera: "camera.h2_driveway_fluent", title: "Side gate pictures" }, config || {});
      this._urls = this._urls || {};
      this._open = this._open || { night: true, day: true };
      this._built = false;
      if (this._hass) this.hass = this._hass;
    }

    getCardSize() { return 14; }
    getGridOptions() { return { columns: "full", rows: "auto" }; }

    connectedCallback() {
      var self = this;
      if (!this._tick) this._tick = setInterval(function () { self._refreshLive(); }, 10000);
      if (!this._chartTick) this._chartTick = setInterval(function () { self._loadChart(); }, 5 * 60000);
    }
    disconnectedCallback() {
      clearInterval(this._tick); this._tick = null;
      clearInterval(this._chartTick); this._chartTick = null;
    }

    set hass(h) {
      this._hass = h;
      if (!this._built) this._build();
      var st = h.states[this._config.entity];
      var a = st ? st.attributes : {};
      var key = st ? JSON.stringify([a.references || {}, a.to_review || 0, a.tags_version || 0, a.network_version || 0]) : "";
      if (key !== this._refKey) { this._refKey = key; this._loadList(); }
      var rkey = st ? a.last_check + "|" + (a.recent_count || 0) : "";
      if (rkey !== this._recentKey) { this._recentKey = rkey; this._loadRecent(); }
      if (!this._chartLoaded) { this._chartLoaded = true; this._loadChart(); }
      this._updateStatus();
    }

    _build() {
      var self = this;
      if (!this.shadowRoot) this.attachShadow({ mode: "open" });
      this.shadowRoot.innerHTML =
        "<style>" +
        ":host{display:block;}" +
        "ha-card{padding:16px;}" +
        ".top{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:16px;align-items:start;}" +
        "@media (max-width:800px){.top{grid-template-columns:1fr;}}" +
        "h2{margin:0 0 10px;font-size:18px;font-weight:500;}" +
        "h3{margin:0;font-size:15px;font-weight:500;}" +
        ".frame{position:relative;border-radius:10px;overflow:hidden;background:#000;aspect-ratio:16/9;}" +
        ".frame img.pic{width:100%;height:100%;object-fit:cover;display:block;}" +
        ".box{position:absolute;border:2px solid #ffd54f;border-radius:2px;pointer-events:none;box-sizing:border-box;}" +
        ".badge{position:absolute;left:8px;top:8px;font-size:12px;font-weight:500;padding:2px 9px;border-radius:10px;background:rgba(0,0,0,0.6);color:#fff;display:flex;align-items:center;gap:5px;}" +
        ".badge.motion::before{content:'';width:8px;height:8px;border-radius:50%;background:#ff5252;animation:pulse 1.2s infinite;}" +
        "@keyframes pulse{50%{opacity:.3}}" +
        ".badge.fitbad{background:rgba(219,68,55,0.88);}" +
        ".badge.fitweak{background:rgba(255,152,0,0.88);color:#000;}" +
        ".status{display:flex;flex-direction:column;gap:10px;}" +
        ".state{font-size:30px;font-weight:500;line-height:34px;}" +
        ".state.open{color:var(--warning-color,#ffa600);}" +
        ".state.closed{color:var(--success-color,#43a047);}" +
        ".verdict{font-size:15px;}" +
        ".verdict b{font-weight:500;}" +
        ".meter{height:8px;border-radius:4px;background:var(--divider-color,rgba(127,127,127,0.3));overflow:hidden;margin-top:6px;}" +
        ".meter i{display:block;height:100%;background:var(--primary-color);}" +
        ".kv{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;font-size:13px;color:var(--secondary-text-color);margin-top:8px;}" +
        ".kv b{color:var(--primary-text-color);font-weight:500;font-variant-numeric:tabular-nums;}" +
        "details>summary{cursor:pointer;font-size:13px;color:var(--secondary-text-color);user-select:none;}" +
        ".btns{display:flex;flex-wrap:wrap;gap:8px;align-items:center;}" +
        "button{font:inherit;font-size:13px;font-weight:500;border:none;border-radius:16px;padding:7px 14px;cursor:pointer;" +
        "background:var(--ha-color-fill-neutral-normal-resting,rgba(127,127,127,0.2));color:var(--primary-text-color);}" +
        "button.arm{background:var(--warning-color,#ffa600);color:#000;}" +
        "button.wrong{background:rgba(219,68,55,0.16);color:var(--error-color,#db4437);}" +
        "button.chip{padding:5px 12px;font-size:12px;}" +
        "button.sug{box-shadow:inset 0 0 0 1.5px var(--primary-color);}" +
        "button:disabled{opacity:0.5;cursor:default;}" +
        ".ask{display:none;flex-wrap:wrap;gap:6px;align-items:center;padding:8px 10px;border-radius:10px;background:rgba(127,127,127,0.1);font-size:13px;}" +
        ".ask.show{display:flex;}" +
        ".toast{display:none;align-items:center;gap:10px;padding:8px 12px;border-radius:10px;background:var(--primary-color);color:var(--text-primary-color,#fff);font-size:13px;}" +
        ".toast.show{display:flex;}" +
        ".toast span{flex:1;}" +
        ".toast button{background:rgba(255,255,255,0.2);color:inherit;padding:4px 12px;}" +
        ".hint{font-size:12px;color:var(--secondary-text-color);}" +
        ".sec{margin-top:22px;}" +
        ".sechd{display:flex;align-items:baseline;gap:10px;margin-bottom:8px;}" +
        ".sechd .hint{flex:1;}" +
        ".chart svg{display:block;width:100%;height:120px;}" +
        ".strip{display:flex;gap:10px;overflow-x:auto;padding-bottom:6px;scroll-snap-type:x proximity;}" +
        ".rc{flex:0 0 168px;scroll-snap-align:start;cursor:pointer;border-radius:10px;padding:4px;outline:2px solid transparent;}" +
        ".rc.sel{outline-color:var(--primary-color);}" +
        ".rc .frame{border-radius:8px;}" +
        ".rc .cap{margin-top:4px;}" +
        ".rcact{margin-top:8px;}" +
        ".grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:14px;}" +
        ".tile{display:flex;flex-direction:column;gap:6px;}" +
        ".tile .frame{outline:2px solid transparent;outline-offset:2px;}" +
        ".tile.best .frame{outline-color:var(--primary-color);}" +
        ".cap{display:flex;align-items:center;gap:8px;font-size:13px;flex-wrap:wrap;}" +
        ".tag{font-weight:500;padding:1px 8px;border-radius:10px;font-size:12px;white-space:nowrap;}" +
        ".tag.open{background:rgba(255,166,0,0.2);color:var(--warning-color,#ffa600);}" +
        ".tag.closed{background:rgba(67,160,71,0.2);color:var(--success-color,#43a047);}" +
        ".cap .t{color:var(--secondary-text-color);flex:1;white-space:nowrap;}" +
        ".cap button{padding:3px 10px;font-size:12px;}" +
        "select{font:inherit;font-size:12px;padding:2px 6px;border-radius:8px;border:1px solid var(--divider-color,rgba(127,127,127,0.4));background:transparent;color:var(--primary-text-color);}" +
        "select option{color:#000;}" +
        ".bestnote{font-size:12px;color:var(--primary-color);font-weight:500;min-height:15px;}" +
        ".empty{font-size:13px;color:var(--secondary-text-color);}" +
        ".coverage{display:flex;flex-wrap:wrap;gap:6px 18px;font-size:13px;color:var(--secondary-text-color);margin-bottom:6px;}" +
        ".coverage b{color:var(--primary-text-color);font-weight:500;}" +
        ".coverage .low{color:var(--warning-color,#ffa600);}" +
        ".group{margin-top:16px;}" +
        ".group>summary{font-size:15px;font-weight:500;color:var(--secondary-text-color);margin-bottom:10px;}" +
        ".review{margin-top:22px;padding:14px;border-radius:12px;background:rgba(255,166,0,0.08);border:1px solid rgba(255,166,0,0.35);}" +
        ".review .hint{margin:4px 0 10px;}" +
        ".rbtns{display:flex;flex-wrap:wrap;gap:6px;}" +
        "</style>" +
        "<ha-card>" +
        "<div class='top'>" +
        "<div><h2></h2><div class='frame live'><img class='pic'><div class='box'></div><div class='badge motion' style='display:none'>Motion</div></div>" +
        "<div class='hint' style='margin-top:6px'>Live camera. The yellow box is the area that's checked.</div></div>" +
        "<div class='status'>" +
        "<div><div class='state'>–</div><div class='verdict'></div><div class='meter'><i></i></div><div class='hint sub' style='margin-top:4px'></div></div>" +
        "<div class='btns'><button class='wrong' data-a='wrong'>Wrong?</button><button data-a='check'>Check now</button></div>" +
        "<div class='ask wrongask'></div>" +
        "<div class='btns'><button data-a='save-open'>Save as open</button><button data-a='save-closed'>Save as closed</button></div>" +
        "<div class='ask saveask'></div>" +
        "<div class='toast'><span></span><button>Undo</button></div>" +
        "<div class='hint'>Set the gate, check the live picture, then tap Save. Every saved picture teaches the neural network.</div>" +
        "<details class='details'><summary>Details</summary><div class='kv'></div></details>" +
        "</div></div>" +
        "<div class='sec chart'><div class='sechd'><h3>Last 24 hours</h3><span class='hint'>Chance the gate is open, from each check. Shaded = Gate Watch said open.</span></div><div class='chartbody hint'>Loading…</div></div>" +
        "<div class='sec recent'><div class='sechd'><h3>Recent checks</h3><span class='hint'>Tap one that's wrong to save it with the right answer.</span></div><div class='strip'></div><div class='ask rcact'></div></div>" +
        "<div class='reviews'></div>" +
        "<div class='sec pics'><div class='sechd'><h3>Saved pictures</h3></div><div class='coverage'></div><div class='groups'></div></div>" +
        "</ha-card>";
      var r = this.shadowRoot;
      r.querySelector("h2").textContent = this._config.title;
      r.querySelectorAll(".btns button").forEach(function (b) {
        b.addEventListener("click", function () { self._action(b); });
      });
      r.querySelector(".toast button").addEventListener("click", function () { self._undo(); });
      this._built = true;
      this._refreshLive();
    }

    _st() { return this._hass && this._hass.states[this._config.entity]; }
    _slug() { return this._config.entity.split(".")[1] || ""; }

    _region() {
      var st = this._st();
      return (st && st.attributes.region) || [0.26, 0.23, 0.69, 0.70];
    }

    _placeBox(box) {
      var g = this._region();
      box.style.left = g[0] * 100 + "%";
      box.style.top = g[1] * 100 + "%";
      box.style.width = (g[2] - g[0]) * 100 + "%";
      box.style.height = (g[3] - g[1]) * 100 + "%";
    }

    _refreshLive() {
      if (!this._built || !this._hass) return;
      var cam = this._hass.states[this._config.camera];
      var img = this.shadowRoot.querySelector(".live img");
      if (cam && cam.attributes.entity_picture) {
        img.src = cam.attributes.entity_picture + (cam.attributes.entity_picture.indexOf("?") > -1 ? "&" : "?") + "t=" + Date.now();
      }
      this._placeBox(this.shadowRoot.querySelector(".live .box"));
    }

    _updateStatus() {
      if (!this._built) return;
      var r = this.shadowRoot, st = this._st();
      if (!st) { r.querySelector(".state").textContent = "Entity not found"; return; }
      var a = st.attributes, open = st.state === "on";
      var s = r.querySelector(".state");
      s.textContent = st.state === "on" ? "Open" : st.state === "off" ? "Closed" : st.state;
      s.className = "state " + (open ? "open" : "closed");
      // chance the gate is in the state shown
      var pct;
      if (a.probability_open != null) pct = open ? Number(a.probability_open) : 100 - Number(a.probability_open);
      else if (a.confidence != null) pct = 50 + Number(a.confidence) / 2;
      var v = r.querySelector(".verdict");
      if (pct == null) v.textContent = "No check yet";
      else {
        var agree = a.probability_open == null || (Number(a.probability_open) >= 50) === open;
        v.innerHTML = agree ? "<b>" + esc(likely(pct)) + "</b> · " + Math.round(pct) + "% chance " + (open ? "open" : "closed") :
          "<b>latest picture disagrees</b> · " + Math.round(100 - pct) + "% chance " + (open ? "closed" : "open");
      }
      r.querySelector(".meter i").style.width = Math.max(0, Math.min(100, pct || 0)) + "%";
      r.querySelector(".sub").textContent = a.held_no_motion ? "The picture looks " + a.pending + ", but nothing has moved, so it's holding." :
        a.pending ? "Seen " + a.pending + " once, confirming…" : "";
      r.querySelector(".badge.motion").style.display = a.motion_now ? "" : "none";
      var w = r.querySelector("[data-a='wrong']");
      if (!w._busy) w.textContent = "Wrong? It's " + (open ? "closed" : "open");
      var net = a.network || "–";
      var netTxt = net === "ready" ? "ready · trained on " + (a.network_trained_on || 0) + " pictures" :
        net === "training" ? "training…" : net === "downloading" ? "downloading (one-off, 14 MB)…" : net;
      var refs = a.references || {};
      var rows = [
        ["Decided by", a.method === "neural network" ? "Neural network (with edge directions)" : "Picture match" + (net !== "ready" ? " (network not ready)" : "")],
        ["Neural network", netTxt],
        ["Chance open", a.probability_open == null ? "–" : a.probability_open + "%"],
        ["Picture match says", a.match_says ? a.match_says + " · " + a.match_confidence + "% sure" : "–"],
        ["Camera mode", MODE_LABEL[a.mode] || a.mode],
        ["Camera view", a.view_quality == null ? "–" : Math.round(a.view_quality) + "% as sharp as normal" +
          (this._hass.states[this._config.entity + "_camera_view"] && this._hass.states[this._config.entity + "_camera_view"].state === "on" ? " · looks obscured" : " · clear")],
        ["Saved", "night " + (refs.open_night || 0) + " open / " + (refs.closed_night || 0) + " closed · day " + (refs.open_day || 0) + " open / " + (refs.closed_day || 0) + " closed"],
        ["Last motion", a.last_motion || "none since restart"],
        ["Last check", a.last_check]
      ];
      r.querySelector(".kv").innerHTML = rows.map(function (x) {
        return "<span>" + esc(x[0]) + "</span><b>" + esc(x[1] === undefined ? "–" : x[1]) + "</b>";
      }).join("");
      r.querySelectorAll(".groups .tile[data-file]").forEach(function (t) {
        var f = t.getAttribute("data-file");
        var isBest = f === a.best_open || f === a.best_closed;
        t.classList.toggle("best", isBest);
        t.querySelector(".bestnote").textContent = isBest ? "Closest " + (f === a.best_open ? "open" : "closed") + " picture match right now" : "";
      });
    }

    // ---------------------------------------------------------------- actions
    _call(service, data) {
      var self = this;
      return this._hass.callService("gate_watch", service, data || {}, { entity_id: this._config.entity })
        .then(function () { setTimeout(function () { self._refreshLive(); }, 1500); })
        .catch(function (e) { alert("Gate Watch: " + (e && e.message ? e.message : e)); });
    }

    // Ask how open (for "open" answers), then run cb(position or null).
    _ask(el, state, text, cb) {
      var self = this;
      if (state !== "open") { el.classList.remove("show"); cb(null); return; }
      el.innerHTML = "<span>" + esc(text) + "</span>" +
        ["ajar", "half", "full"].map(function (p) { return "<button class='chip' data-p='" + p + "'>" + POS_LABEL[p] + "</button>"; }).join("") +
        "<button class='chip' data-p=''>Skip</button><button class='chip' data-p='x'>Cancel</button>";
      el.classList.add("show");
      el.querySelectorAll("button").forEach(function (b) {
        b.addEventListener("click", function () {
          var p = b.getAttribute("data-p");
          el.classList.remove("show");
          if (p !== "x") cb(p || null);
        });
      });
    }

    // Run fn after a few seconds unless Undo is tapped.
    _later(text, fn) {
      var self = this, r = this.shadowRoot, toast = r.querySelector(".toast");
      this._undo(true);
      var left = UNDO_SECONDS;
      var show = function () { toast.querySelector("span").textContent = text + " in " + left + " s"; };
      show(); toast.classList.add("show");
      this._pend = setInterval(function () {
        left -= 1;
        if (left <= 0) {
          clearInterval(self._pend); self._pend = null;
          toast.querySelector("span").textContent = text + "…";
          fn().then(function () { toast.classList.remove("show"); });
        } else show();
      }, 1000);
    }

    _undo(silent) {
      if (this._pend) { clearInterval(this._pend); this._pend = null; }
      this.shadowRoot.querySelector(".toast").classList.remove("show");
    }

    _action(btn) {
      var self = this, a = btn.getAttribute("data-a"), r = this.shadowRoot;
      if (a === "check") { btn.disabled = true; this._call("check_now").then(function () { btn.disabled = false; }); return; }
      if (a === "wrong") {
        var st = this._st(); if (!st) return;
        var right = st.state === "on" ? "closed" : "open";
        var latest = (this._recent || [])[0];
        this._ask(r.querySelector(".wrongask"), right, "How open is it?", function (pos) {
          var what = "Saving this check as " + right + (pos ? " (" + POS_LABEL[pos].toLowerCase() + ")" : "");
          self._later(what, function () {
            if (latest && Date.now() / 1000 - latest.time < 300) {
              var d = { id: latest.id, state: right }; if (pos) d.position = pos;
              return self._call("label_recent", d);
            }
            var d2 = { state: right }; if (pos) d2.position = pos;
            return self._call("capture_reference", d2);
          });
        });
        return;
      }
      var state = a === "save-open" ? "open" : "closed";
      this._ask(r.querySelector(".saveask"), state, "How open is it?", function (pos) {
        self._later("Saving the live picture as " + state + (pos ? " (" + POS_LABEL[pos].toLowerCase() + ")" : ""), function () {
          var d = { state: state }; if (pos) d.position = pos;
          return self._call("capture_reference", d);
        });
      });
    }

    _arm(btn, label, fn) {
      if (btn._armed) {
        clearTimeout(btn._armed); btn._armed = null; btn.classList.remove("arm"); btn.textContent = btn._orig;
        fn();
        return;
      }
      btn._orig = btn.textContent;
      btn.textContent = label;
      btn.classList.add("arm");
      btn._armed = setTimeout(function () { btn._armed = null; btn.classList.remove("arm"); btn.textContent = btn._orig; }, 4000);
    }

    async _fetchUrl(path) {
      if (this._urls[path]) return this._urls[path];
      var res = await this._hass.fetchWithAuth(path);
      if (!res.ok) throw new Error("HTTP " + res.status);
      var url = URL.createObjectURL(await res.blob());
      this._urls[path] = url;
      return url;
    }
    _img(file) { return this._fetchUrl("/api/gate_watch/image/" + encodeURIComponent(file)); }

    // ---------------------------------------------------------------- chart
    async _loadChart() {
      if (!this._hass || !this._built) return;
      var el = this.shadowRoot.querySelector(".chartbody");
      var end = Date.now(), start = end - 24 * 3600e3, rows;
      try {
        var res = await this._hass.callWS({
          type: "history/history_during_period", start_time: new Date(start).toISOString(), end_time: new Date(end).toISOString(),
          entity_ids: [this._config.entity], minimal_response: false, no_attributes: false, significant_changes_only: false
        });
        rows = res[this._config.entity] || [];
      } catch (e) { el.textContent = "Couldn't load the history (" + (e.message || e) + ")"; return; }
      var pts = [], spans = [], curOpen = null, curStart = start;
      rows.forEach(function (x) {
        var t = (x.lu || x.lc) * 1000, a = x.a || {};
        var isOpen = x.s === "on";
        if (curOpen === null) { curOpen = isOpen; curStart = Math.max(start, t); }
        else if (isOpen !== curOpen) { if (curOpen) spans.push([curStart, t]); curOpen = isOpen; curStart = t; }
        var p = a.probability_open != null ? Number(a.probability_open) :
          (a.confidence != null && (x.s === "on" || x.s === "off") ? (x.s === "on" ? 50 + a.confidence / 2 : 50 - a.confidence / 2) : null);
        if (p != null && t >= start) pts.push([t, p, a.probability_open != null]);
      });
      if (curOpen) spans.push([curStart, end]);
      if (!pts.length) { el.textContent = "No checks in the last 24 hours yet."; return; }
      var W = 1000, H = 120, L = 30, R = 8, T = 6, B = 18;
      var X = function (t) { return L + (t - start) / (end - start) * (W - L - R); };
      var Y = function (p) { return T + (1 - p / 100) * (H - T - B); };
      var svg = "<svg viewBox='0 0 " + W + " " + H + "' preserveAspectRatio='none'>";
      spans.forEach(function (s) {
        svg += "<rect x='" + X(s[0]).toFixed(1) + "' y='" + T + "' width='" + Math.max(1, X(s[1]) - X(s[0])).toFixed(1) + "' height='" + (H - T - B) + "' fill='var(--warning-color,#ffa600)' opacity='0.18'/>";
      });
      [0, 50, 100].forEach(function (p) {
        svg += "<line x1='" + L + "' x2='" + (W - R) + "' y1='" + Y(p) + "' y2='" + Y(p) + "' stroke='var(--divider-color,rgba(127,127,127,0.4))' stroke-width='1'" + (p === 50 ? " stroke-dasharray='6 5'" : "") + " vector-effect='non-scaling-stroke'/>";
        svg += "<text x='" + (L - 6) + "' y='" + (Y(p) + 4) + "' text-anchor='end' font-size='11' fill='var(--secondary-text-color)'>" + p + "%</text>";
      });
      for (var h = 0; h <= 24; h += 6) {
        var t = start + h * 3600e3;
        svg += "<text x='" + X(t) + "' y='" + (H - 4) + "' text-anchor='" + (h === 0 ? "start" : h === 24 ? "end" : "middle") + "' font-size='11' fill='var(--secondary-text-color)'>" +
          (h === 24 ? "now" : new Date(t).toLocaleTimeString(undefined, { hour: "numeric" })) + "</text>";
      }
      var seg = [], segs = [];
      pts.forEach(function (p, i) {
        if (i && (p[0] - pts[i - 1][0] > 20 * 60000 || p[2] !== pts[i - 1][2])) { segs.push(seg); seg = []; }
        seg.push(p);
      });
      segs.push(seg);
      segs.forEach(function (sg) {
        if (!sg.length) return;
        svg += "<polyline fill='none' stroke='var(--primary-color)' stroke-width='2' vector-effect='non-scaling-stroke' stroke-linejoin='round'" +
          (sg[0][2] ? "" : " stroke-dasharray='3 3' opacity='0.6'") + " points='" + sg.map(function (p) { return X(p[0]).toFixed(1) + "," + Y(p[1]).toFixed(1); }).join(" ") + "'/>";
      });
      svg += "</svg>";
      el.innerHTML = svg + "<div class='hint'>Dashed = picture match (before the network was ready).</div>";
    }

    // ---------------------------------------------------------------- recent checks
    async _loadRecent() {
      if (!this._hass || !this._built) return;
      var self = this, r = this.shadowRoot, strip = r.querySelector(".strip");
      var list = [];
      try {
        var res = await this._hass.fetchWithAuth("/api/gate_watch/recent");
        if (res.ok) list = await res.json();
      } catch (e) { /* older Gate Watch */ }
      var slug = this._slug();
      list = list.filter(function (x) { return x.gate === slug; });
      this._recent = list;
      var key = list.map(function (x) { return x.id + (x.labelled || ""); }).join(",");
      if (key === this._recentDrawn) return;
      this._recentDrawn = key;
      if (!list.length) { strip.innerHTML = "<div class='empty'>No checks since Home Assistant started.</div>"; return; }
      strip.innerHTML = list.map(function (x) {
        var pct = x.chance != null ? (x.open ? x.chance : 100 - x.chance) : 50 + x.confidence / 2;
        return "<div class='rc' data-id='" + x.id + "'><div class='frame'><img class='pic' alt=''><div class='box'></div>" +
          (x.labelled ? "<div class='badge'>Saved as " + esc(x.labelled) + "</div>" : "") + "</div>" +
          "<div class='cap'><span class='tag " + (x.open ? "open" : "closed") + "'>" + (x.open ? "Open" : "Closed") + "</span>" +
          "<span class='t'>" + Math.round(pct) + "% · " + esc(clock(x.time)) + (x.mode === "night" ? " · night" : "") + "</span></div></div>";
      }).join("");
      strip.querySelectorAll(".rc").forEach(function (c) {
        var id = Number(c.getAttribute("data-id")), x = list.find(function (y) { return y.id === id; });
        self._placeBox(c.querySelector(".box"));
        self._fetchUrl("/api/gate_watch/recent/" + slug + "/" + id).then(function (u) { c.querySelector(".pic").src = u; }).catch(function () {});
        c.addEventListener("click", function () { self._pickRecent(c, x); });
      });
    }

    _pickRecent(c, x) {
      var self = this, r = this.shadowRoot, act = r.querySelector(".rcact");
      r.querySelectorAll(".rc").forEach(function (e) { e.classList.toggle("sel", e === c); });
      act.innerHTML = "<span>Check at " + esc(clock(x.time)) + " — it was really:</span>" +
        "<button class='chip' data-s='open'>Open</button><button class='chip' data-s='closed'>Closed</button><button class='chip' data-s='x'>Cancel</button>";
      act.classList.add("show");
      act.querySelectorAll("button").forEach(function (b) {
        b.addEventListener("click", function () {
          var s = b.getAttribute("data-s");
          if (s === "x") { act.classList.remove("show"); c.classList.remove("sel"); return; }
          self._ask(act, s, "How open was it?", function (pos) {
            act.classList.remove("show"); c.classList.remove("sel");
            self._later("Saving the " + clock(x.time) + " check as " + s + (pos ? " (" + POS_LABEL[pos].toLowerCase() + ")" : ""), function () {
              var d = { id: x.id, state: s }; if (pos) d.position = pos;
              return self._call("label_recent", d);
            });
          });
          if (s === "closed") { /* _ask ran cb immediately */ }
        });
      });
    }

    // ---------------------------------------------------------------- "not sure" snapshots
    async _loadReviews() {
      var el = this.shadowRoot.querySelector(".reviews");
      var list = [];
      try {
        var res = await this._hass.fetchWithAuth("/api/gate_watch/reviews");
        if (res.ok) list = await res.json();
      } catch (e) { /* older Gate Watch without reviews */ }
      var self = this, slug = this._slug();
      list = list.filter(function (x) { return x.gate === slug; });
      if (!list.length) { el.innerHTML = ""; return; }
      el.innerHTML = "<div class='review'><h3>Not sure — was this open or closed? · " + list.length + "</h3>" +
        "<div class='hint'>Snapshots it wasn't sure about. Labelling one turns it into a saved picture; Dismiss just throws it away (e.g. someone standing in the way).</div>" +
        "<div class='grid'>" + list.map(function (x) {
          return "<div class='tile' data-review='" + esc(x.file) + "'>" +
            "<div class='frame'><img class='pic' alt=''><div class='box'></div></div>" +
            "<div class='cap'><span class='tag " + x.guess + "'>" + (x.quiet ? "Probably " : "Guessed ") + (x.guess === "open" ? "open" : "closed") + "</span>" +
            "<span class='t'>" + esc(x.confidence) + "% sure · " + esc(when(x.time)) + " · " + (x.mode === "night" ? "night" : "day") + "</span></div>" +
            (x.quiet ? "<div class='hint' style='margin:0'>Nothing had moved for 30+ minutes, so the gate was most likely still " + x.guess + ".</div>" : "") +
            "<div class='rbtns'><button class='chip" + (x.quiet && x.guess === "open" ? " sug" : "") + "' data-l='open'>It was open</button>" +
            "<button class='chip" + (x.quiet && x.guess === "closed" ? " sug" : "") + "' data-l='closed'>It was closed</button><button class='chip' data-l='dismiss'>Dismiss</button></div>" +
            "<div class='ask'></div></div>";
        }).join("") + "</div></div>";
      el.querySelectorAll(".tile").forEach(function (t) {
        var f = t.getAttribute("data-review");
        self._placeBox(t.querySelector(".box"));
        self._img(f).then(function (u) { t.querySelector(".pic").src = u; }).catch(function () {});
        t.querySelectorAll("button[data-l]").forEach(function (b) {
          var l = b.getAttribute("data-l");
          b.addEventListener("click", function () {
            if (l === "dismiss") {
              self._later("Dismissing that snapshot", function () { return self._call("dismiss_review", { file: f }); });
              return;
            }
            self._ask(t.querySelector(".ask"), l, "How open was it?", function (pos) {
              self._later("Saving that snapshot as " + l + (pos ? " (" + POS_LABEL[pos].toLowerCase() + ")" : ""), function () {
                var d = { file: f, state: l }; if (pos) d.position = pos;
                return self._call("label_review", d);
              });
            });
          });
        });
      });
    }

    // ---------------------------------------------------------------- saved pictures
    async _loadList() {
      this._loadReviews();
      if (!this._hass || !this._built) return;
      var r = this.shadowRoot, groupsEl = r.querySelector(".groups");
      var list;
      try {
        var res = await this._hass.fetchWithAuth("/api/gate_watch/references");
        if (!res.ok) throw new Error("HTTP " + res.status);
        list = await res.json();
      } catch (e) {
        groupsEl.innerHTML = "<div class='empty'>Couldn't load the pictures (" + esc(e.message) + "). " +
          "Gate Watch may need a Home Assistant restart to pick up its picture feed.</div>";
        return;
      }
      var self = this, slug = this._slug();
      list = list.filter(function (x) { return x.gate === slug; });

      // coverage summary
      var count = function (f) { return list.filter(f).length; };
      var part = function (label, n, want) {
        return "<span>" + label + " <b class='" + (n < want ? "low" : "") + "'>" + n + "</b>" + (n < want ? " <span class='low'>· could do with more</span>" : "") + "</span>";
      };
      var opens = list.filter(function (x) { return x.state === "open"; });
      var pos = { ajar: 0, half: 0, full: 0, none: 0 };
      opens.forEach(function (x) { pos[x.position || "none"] += 1; });
      var misfits = count(function (x) { return x.fit != null && x.fit < 50; });
      r.querySelector(".coverage").innerHTML =
        part("Night closed", count(function (x) { return x.mode === "night" && x.state === "closed"; }), 6) +
        part("Night open", count(function (x) { return x.mode === "night" && x.state === "open"; }), 6) +
        part("Day closed", count(function (x) { return x.mode === "day" && x.state === "closed"; }), 6) +
        part("Day open", count(function (x) { return x.mode === "day" && x.state === "open"; }), 6) +
        part("Ajar", pos.ajar, 5) +
        "<span>Half open <b>" + pos.half + "</b> · Fully open <b>" + pos.full + "</b> · Open, not tagged <b>" + pos.none + "</b></span>" +
        (misfits ? "<span class='low'>" + misfits + " picture" + (misfits === 1 ? " doesn't" : "s don't") + " fit the rest — see the red badges</span>" : "");

      var groups = [["night", "Night (infrared)"], ["day", "Day"]];
      groupsEl.innerHTML = groups.map(function (g) {
        var items = list.filter(function (x) { return x.mode === g[0]; })
          .sort(function (a, b) { return a.state === b.state ? a.time - b.time : (a.state === "closed" ? -1 : 1); });
        return "<details class='group' data-g='" + g[0] + "'" + (self._open[g[0]] ? " open" : "") + "><summary>" + esc(g[1]) + " · " + items.length + " picture" + (items.length === 1 ? "" : "s") + "</summary>" +
          (items.length ? "<div class='grid'>" + items.map(function (x) {
            var fit = x.fit;
            var badge = fit == null ? "" : fit < 50 ? "<div class='badge fitbad' title='A network trained without this picture thinks it shows the other state'>Doesn't fit · " + Math.round(fit) + "%</div>" :
              fit < 70 ? "<div class='badge fitweak' title='A network trained without this picture was unsure about it'>Weak fit · " + Math.round(fit) + "%</div>" : "";
            var posSel = x.state === "open" ? "<select data-pos='" + esc(x.file) + "' title='How open'>" +
              "<option value='none'" + (!x.position ? " selected" : "") + ">How open?</option>" +
              ["ajar", "half", "full"].map(function (p) { return "<option value='" + p + "'" + (x.position === p ? " selected" : "") + ">" + POS_LABEL[p] + "</option>"; }).join("") +
              "</select>" : "";
            return "<div class='tile' data-file='" + esc(x.file) + "'>" +
              "<div class='frame'><img class='pic' alt=''><div class='box'></div>" + badge + "</div>" +
              "<div class='cap'><span class='tag " + x.state + "'>" + (x.state === "open" ? "Open" : "Closed") + "</span>" + posSel +
              "<span class='t'>" + esc(when(x.time)) + "</span><button data-del='" + esc(x.file) + "'>Delete</button></div>" +
              "<div class='bestnote'></div></div>";
          }).join("") + "</div>" : "<div class='empty'>None saved yet.</div>") + "</details>";
      }).join("");
      groupsEl.querySelectorAll("details.group").forEach(function (d) {
        d.addEventListener("toggle", function () { self._open[d.getAttribute("data-g")] = d.open; });
      });
      groupsEl.querySelectorAll(".tile").forEach(function (t) {
        var f = t.getAttribute("data-file"), x = list.find(function (y) { return y.file === f; });
        self._placeBox(t.querySelector(".box"));
        if (x.full) self._img(x.full).then(function (u) { t.querySelector(".pic").src = u; }).catch(function () {});
        var del = t.querySelector("button[data-del]");
        del.addEventListener("click", function () {
          self._arm(del, "Tap again to delete", function () { del.disabled = true; self._call("delete_reference", { file: f }); });
        });
        var sel = t.querySelector("select[data-pos]");
        if (sel) sel.addEventListener("change", function () { self._call("set_position", { file: f, position: sel.value }); });
      });
      this._updateStatus();
    }
  }

  if (!customElements.get("gate-watch-card")) customElements.define("gate-watch-card", GateWatchCard);
  window.customCards = window.customCards || [];
  window.customCards.push({ type: "gate-watch-card", name: "Gate Watch Card", description: "Live gate check, recent checks, history and the saved reference pictures." });
  console.info("%c GATE-WATCH-CARD %c v" + VERSION + " ", "color:white;background:#ff9800;font-weight:700;", "color:#ff9800;background:white;font-weight:700;");
})();
