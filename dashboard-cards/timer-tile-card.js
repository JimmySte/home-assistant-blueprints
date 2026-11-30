/*
 * Timer Tile Card for Home Assistant
 * A tile-style card for a light, switch, fan or input_boolean, with preset
 * buttons that turn the device on and then off again after a set time.
 *
 * The timer runs on the Home Assistant server through the companion script
 * (script.timer_tile by default), so it still works when no dashboard is open.
 *
 * Example:
 *   type: custom:timer-tile-card
 *   entity: light.lounge
 *   presets: [10, 20, 30, 60]   # minutes (optional)
 *   name: Lounge lamp           # optional
 *   icon: mdi:lamp              # optional
 *   script: script.timer_tile   # optional
 */

const CARD_VERSION = "1.1.0";
const STORE_KEY = "timer-tile-card-timers";

const ACTIVE_COLORS = {
  light: "var(--state-light-active-color, var(--amber-color, #ff9800))",
  switch: "var(--state-switch-active-color, var(--amber-color, #ffc107))",
  fan: "var(--state-fan-active-color, var(--cyan-color, #00bcd4))",
  input_boolean: "var(--state-input_boolean-active-color, var(--amber-color, #ffc107))",
};

function loadTimers() {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY)) || {};
  } catch (e) {
    return {};
  }
}

function saveTimers(timers) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(timers));
  } catch (e) {
    /* storage unavailable – countdown just won't survive a reload */
  }
}

function presetLabel(minutes) {
  const m = Number(minutes);
  if (m < 1) return `${Math.round(m * 60)}s`;
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h}h ${rest}m` : `${h}h`;
}

function formatRemaining(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

class TimerTileCard extends HTMLElement {
  static getStubConfig(hass) {
    const entity =
      Object.keys(hass.states).find((id) =>
        ["light", "switch", "fan"].includes(id.split(".")[0])
      ) || "light.example";
    return { entity, presets: [10, 20, 30, 60] };
  }

  setConfig(config) {
    if (!config || !config.entity) {
      throw new Error("Please set an entity (a light, switch, fan or input_boolean)");
    }
    const presets = (config.presets || [10, 20, 30, 60])
      .map(Number)
      .filter((n) => n > 0);
    if (!presets.length) throw new Error("presets must be a list of minutes, e.g. [10, 20, 30, 60]");
    this._config = { script: "script.timer_tile", ...config, presets };
    if (config.more_info_timers) {
      const tm = (window.timerTileMoreInfo = window.timerTileMoreInfo || {});
      tm.paths = tm.paths || new Set();
      tm.paths.add(location.pathname.split("/")[1] || "");
      if (config.presets) tm.presets = presets;
      import("/local/timer-tile-more-info.js?v=5");
    }
    this._built = false;
    if (this._hass) {
      this._build();
      this._update();
    }
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._built) this._build();
    if (!this._unsubs && this.isConnected) this._subscribe();
    this._update();
  }

  connectedCallback() {
    if (!this._ticker) {
      this._ticker = setInterval(() => this._update(), 1000);
    }
    if (this._hass && !this._unsubs) this._subscribe();
  }

  disconnectedCallback() {
    clearInterval(this._ticker);
    this._ticker = null;
    this._unsubscribe();
  }

  getCardSize() {
    return 2;
  }

  getGridOptions() {
    return { columns: 6, min_columns: 6, rows: 2, min_rows: 2 };
  }

  /* ---------- server events (keeps other open dashboards in sync) ---------- */

  _subscribe() {
    const conn = this._hass && this._hass.connection;
    if (!conn) return;
    this._unsubs = [];
    const handler = (ev) => this._onEvent(ev);
    ["timer_tile_started", "timer_tile_cancel", "timer_tile_finished"].forEach((type) => {
      conn
        .subscribeEvents(handler, type)
        .then((unsub) => {
          if (this._unsubs) this._unsubs.push(unsub);
          else unsub();
        })
        .catch(() => {
          /* non-admin users can't subscribe to custom events – that's fine */
        });
    });
  }

  _unsubscribe() {
    (this._unsubs || []).forEach((unsub) => {
      try {
        unsub();
      } catch (e) {}
    });
    this._unsubs = null;
  }

  _onEvent(ev) {
    const data = ev.data || {};
    if (!this._config || data.device !== this._config.entity) return;
    const timers = loadTimers();
    if (ev.event_type === "timer_tile_started") {
      timers[data.device] = { ends: data.ends, minutes: Number(data.minutes) };
    } else {
      delete timers[data.device];
    }
    saveTimers(timers);
    this._update();
  }

  /* ---------- actions ---------- */

  _runScript(minutes) {
    const { entity, script } = this._config;
    return this._hass.callService("script", "turn_on", {
      entity_id: script,
      variables: { device: entity, minutes },
    });
  }

  _onPreset(minutes) {
    const { entity } = this._config;
    const timers = loadTimers();
    const current = this._activeTimer();
    if (current && current.minutes === minutes) {
      // Tapping the running preset again cancels the timer (device stays on).
      delete timers[entity];
      saveTimers(timers);
      this._runScript(0);
    } else {
      timers[entity] = {
        ends: new Date(Date.now() + minutes * 60000).toISOString(),
        minutes,
      };
      saveTimers(timers);
      this._runScript(minutes);
    }
    this._update();
  }

  _toggle() {
    this._hass.callService("homeassistant", "toggle", {
      entity_id: this._config.entity,
    });
  }

  _moreInfo() {
    this.dispatchEvent(
      new CustomEvent("hass-more-info", {
        detail: { entityId: this._config.entity },
        bubbles: true,
        composed: true,
      })
    );
  }

  /* ---------- state helpers ---------- */

  _activeTimer() {
    const stateObj = this._hass && this._hass.states[this._config.entity];
    const timers = loadTimers();
    const t = timers[this._config.entity];
    if (!t) return null;
    const ends = Date.parse(t.ends);
    const running = !!stateObj && !["off", "unavailable", "unknown"].includes(stateObj.state);
    if (!running || isNaN(ends) || ends <= Date.now()) {
      delete timers[this._config.entity];
      saveTimers(timers);
      return null;
    }
    return { ends, minutes: Number(t.minutes) };
  }

  _color(stateObj) {
    if (!stateObj || ["off", "unavailable", "unknown"].includes(stateObj.state)) {
      return "var(--state-inactive-color, var(--disabled-text-color, #8a8a8a))";
    }
    if (this._config.entity.startsWith("climate.")) {
      return `var(--state-climate-${stateObj.state}-color, var(--state-climate-heat_cool-color, var(--amber-color, #ffc107)))`;
    }
    const rgb = stateObj.attributes && stateObj.attributes.rgb_color;
    if (Array.isArray(rgb) && rgb.length === 3) return `rgb(${rgb.join(",")})`;
    const domain = this._config.entity.split(".")[0];
    return ACTIVE_COLORS[domain] || "var(--primary-color)";
  }

  /* ---------- rendering ---------- */

  _build() {
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    this.shadowRoot.innerHTML = `
      <style>
        :host { display: block; height: 100%; }
        ha-card {
          height: 100%;
          box-sizing: border-box;
          display: flex;
          flex-direction: column;
          justify-content: center;
          gap: 10px;
          padding: 10px;
          --tile-color: var(--state-inactive-color, #8a8a8a);
          transition: box-shadow 180ms ease-in-out;
        }
        .row { display: flex; align-items: center; gap: 10px; min-width: 0; }
        .icon {
          position: relative;
          flex: none;
          width: 36px;
          height: 36px;
          border-radius: 50%;
          display: flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          color: var(--tile-color);
          outline: none;
          transition: color 180ms ease-in-out, transform 180ms ease-in-out;
        }
        .icon::before {
          content: "";
          position: absolute;
          inset: 0;
          border-radius: 50%;
          background: var(--tile-color);
          opacity: 0.2;
          transition: background-color 180ms ease-in-out;
        }
        .icon:focus-visible { transform: scale(1.1); }
        .icon:active { transform: scale(0.95); }
        ha-state-icon { position: relative; --mdc-icon-size: 24px; }
        .info {
          flex: 1;
          min-width: 0;
          cursor: pointer;
          outline: none;
          display: flex;
          flex-direction: column;
          justify-content: center;
        }
        .name {
          font-size: 14px;
          font-weight: 500;
          line-height: 20px;
          letter-spacing: 0.1px;
          color: var(--primary-text-color);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .state {
          font-size: 12px;
          line-height: 16px;
          letter-spacing: 0.4px;
          color: var(--secondary-text-color);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .state .remaining { color: var(--primary-text-color); font-variant-numeric: tabular-nums; }
        .presets { display: flex; gap: 8px; }
        button.preset {
          flex: 1;
          min-width: 0;
          height: 40px;
          border: none;
          border-radius: var(--ha-card-border-radius, 12px);
          font: inherit;
          font-size: 14px;
          font-weight: 500;
          cursor: pointer;
          color: var(--primary-text-color);
          background: color-mix(in srgb, var(--tile-color) 18%, transparent);
          transition: background-color 180ms ease-in-out, color 180ms ease-in-out;
          -webkit-tap-highlight-color: transparent;
        }
        button.preset:hover { background: color-mix(in srgb, var(--tile-color) 28%, transparent); }
        button.preset.active { background: var(--tile-color); color: var(--text-primary-color, #fff); }
        button.preset:disabled { cursor: default; opacity: 0.4; }
        .warning {
          font-size: 12px;
          color: var(--error-color, #db4437);
        }
      </style>
      <ha-card>
        <div class="row">
          <div class="icon" role="button" tabindex="0" title="Toggle">
            <ha-state-icon></ha-state-icon>
          </div>
          <div class="info" role="button" tabindex="0">
            <div class="name"></div>
            <div class="state"></div>
          </div>
        </div>
        <div class="presets"></div>
        <div class="warning" hidden></div>
      </ha-card>
    `;

    const root = this.shadowRoot;
    this._els = {
      card: root.querySelector("ha-card"),
      icon: root.querySelector(".icon"),
      stateIcon: root.querySelector("ha-state-icon"),
      info: root.querySelector(".info"),
      name: root.querySelector(".name"),
      state: root.querySelector(".state"),
      presets: root.querySelector(".presets"),
      warning: root.querySelector(".warning"),
    };

    const onKey = (fn) => (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        fn();
      }
    };
    this._els.icon.addEventListener("click", () => this._toggle());
    this._els.icon.addEventListener("keydown", onKey(() => this._toggle()));
    this._els.info.addEventListener("click", () => this._moreInfo());
    this._els.info.addEventListener("keydown", onKey(() => this._moreInfo()));

    this._els.presets.innerHTML = "";
    this._buttons = this._config.presets.map((minutes) => {
      const b = document.createElement("button");
      b.className = "preset";
      b.textContent = presetLabel(minutes);
      b.title = `Turn on for ${presetLabel(minutes)}`;
      b.addEventListener("click", () => this._onPreset(minutes));
      this._els.presets.appendChild(b);
      return { minutes, el: b };
    });

    this._built = true;
  }

  _update() {
    if (!this._built || !this._hass || !this._config) return;
    const { entity, script } = this._config;
    const stateObj = this._hass.states[entity];
    const els = this._els;

    if (!stateObj) {
      els.name.textContent = this._config.name || entity;
      els.state.textContent = "Entity not found";
      this._buttons.forEach((b) => (b.el.disabled = true));
      return;
    }

    const unavailable = ["unavailable", "unknown"].includes(stateObj.state);
    const timer = this._activeTimer();

    els.card.style.setProperty("--tile-color", this._color(stateObj));
    els.stateIcon.hass = this._hass;
    els.stateIcon.stateObj = stateObj;
    if (this._config.icon) els.stateIcon.icon = this._config.icon;

    els.name.textContent =
      this._config.name || stateObj.attributes.friendly_name || entity;

    const stateText = this._hass.formatEntityState
      ? this._hass.formatEntityState(stateObj)
      : stateObj.state;
    if (timer) {
      els.state.innerHTML = "";
      els.state.append(`${stateText} · `);
      const span = document.createElement("span");
      span.className = "remaining";
      span.textContent = `${formatRemaining(timer.ends - Date.now())} left`;
      els.state.append(span);
    } else {
      els.state.textContent = stateText;
    }

    this._buttons.forEach((b) => {
      b.el.disabled = unavailable;
      b.el.classList.toggle("active", !!timer && timer.minutes === b.minutes);
      b.el.title =
        timer && timer.minutes === b.minutes
          ? "Cancel timer (leaves it on)"
          : `Turn on for ${presetLabel(b.minutes)}`;
    });

    const scriptMissing = !this._hass.states[script];
    els.warning.hidden = !scriptMissing;
    if (scriptMissing) {
      els.warning.textContent = `${script} not found. Create the Timer Tile script first.`;
    }
  }
}

customElements.define("timer-tile-card", TimerTileCard);

window.customCards = window.customCards || [];
window.customCards.push({
  type: "timer-tile-card",
  name: "Timer Tile Card",
  description: "Tile-style card with preset on-timers (e.g. 10, 20, 30, 60 minutes).",
  preview: true,
});

console.info(
  `%c TIMER-TILE-CARD %c v${CARD_VERSION} `,
  "color: white; background: #ff9800; font-weight: 700;",
  "color: #ff9800; background: white; font-weight: 700;"
);
