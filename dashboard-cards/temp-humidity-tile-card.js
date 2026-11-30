/**
 * Temp & Humidity Tile Card
 * A compact custom Lovelace card for Home Assistant that shows any
 * number of sensors in one tile, each with its value, a trend arrow
 * (rising / falling / steady), and an optional mini sparkline.
 *
 * INSTALL:
 * 1. Copy this file to <config>/www/temp-humidity-tile-card.js
 * 2. Add it as a dashboard resource:
 *      Settings -> Dashboards -> ... -> Resources -> Add Resource
 *      URL: /local/temp-humidity-tile-card.js   Type: JavaScript Module
 *      (bump to ?v=2, ?v=3, etc. whenever you update the file, so the
 *      browser doesn't keep serving a cached copy)
 * 3. Add a card to any dashboard. Simple (2 sensors, old-style config):
 *
 * type: custom:temp-humidity-tile-card
 * name: Living Room
 * temperature_entity: sensor.living_room_temperature
 * humidity_entity: sensor.living_room_humidity
 * show_graph: true
 * trend_hours: 3
 *
 *    For any number of sensors in one flat row (may wrap), use `sensors`:
 *
 * type: custom:temp-humidity-tile-card
 * name: Living Room
 * show_graph: true
 * trend_hours: 3
 * sensors:
 *   - entity: sensor.outside_temperature
 *     name: Outside
 *     icon: mdi:thermometer
 *     unit: "°"
 *     trend_threshold: 0.3
 *   - entity: sensor.inside_temperature
 *     name: Inside
 *     icon: mdi:thermometer
 *     unit: "°"
 *     trend_threshold: 0.3
 *
 *    To keep each location's sensors together on their own row
 *    (never split apart by wrapping), use `groups` instead:
 *
 * type: custom:temp-humidity-tile-card
 * name: Climate
 * show_graph: true
 * groups:
 *   - name: Outside
 *     sensors:
 *       - entity: sensor.outside_temperature
 *         icon: mdi:thermometer
 *         unit: "°"
 *       - entity: sensor.outside_humidity
 *         icon: mdi:water-percent
 *         unit: "%"
 *   - name: Back Room
 *     sensors:
 *       - entity: sensor.back_room_temperature
 *         icon: mdi:thermometer
 *         unit: "°"
 *       - entity: sensor.back_room_humidity
 *         icon: mdi:water-percent
 *         unit: "%"
 *
 *    Any sensor can also set `more_info_entity` to open a *different*
 *    entity's dialog when clicked (e.g. a helper/template sensor that
 *    displays a derived value, but should link back to its raw source):
 *
 *       - entity: sensor.daily_net_helper
 *         name: Daily Net
 *         icon: mdi:chart-line
 *         unit: "kWh"
 *         more_info_entity: sensor.daily_net_raw
 */

class TempHumidityTileCard extends HTMLElement {
  static getStubConfig() {
    return {
      name: "Climate",
      temperature_entity: "",
      humidity_entity: "",
      show_graph: true,
      trend_hours: 3,
    };
  }

  setConfig(config) {
    let groups = config.groups;

    if (!groups) {
      let sensors = config.sensors;

      // Backwards compatibility: translate the old two-entity config
      // into the generalized sensors list.
      if (!sensors) {
        sensors = [];
        if (config.temperature_entity) {
          sensors.push({
            entity: config.temperature_entity,
            icon: "mdi:thermometer",
            unit: "°",
            trend_threshold: config.temp_trend_threshold ?? 0.3,
          });
        }
        if (config.humidity_entity) {
          sensors.push({
            entity: config.humidity_entity,
            icon: "mdi:water-percent",
            unit: "%",
            trend_threshold: config.humidity_trend_threshold ?? 1,
          });
        }
      }
      groups = [{ sensors }];
    }

    this._allSensors = groups.flatMap((g) => g.sensors || []);
    if (!this._allSensors.length) {
      throw new Error("Define temperature_entity/humidity_entity, a sensors list, or groups");
    }

    this._config = {
      show_graph: true,
      trend_hours: 3,
      ...config,
      groups,
    };
    this._history = {};
    this._states = {};
    this._lastFetch = 0;
    if (!this.shadowRoot) this.attachShadow({ mode: "open" });
    this._renderShell();
  }

  set hass(hass) {
    this._hass = hass;
    for (const sensor of this._allSensors) {
      this._states[sensor.entity] = hass.states[sensor.entity] || null;
    }

    const sig = this._allSensors.map((s) => this._states[s.entity]?.state).join("|");
    if (sig !== this._lastSig) {
      this._lastSig = sig;
      this._scheduleUpdate();
    }
    this._maybeFetchHistory();
  }

  // Coalesces rapid-fire state changes (e.g. power sensors updating every
  // few seconds) into at most one re-render per second, instead of doing a
  // full DOM rebuild + layout measurement pass on every single update.
  _scheduleUpdate() {
    if (this._updateTimeout) return; // already scheduled
    const minInterval = 1000;
    const elapsed = Date.now() - (this._lastRender || 0);
    const delay = Math.max(minInterval - elapsed, 0);
    this._updateTimeout = setTimeout(() => {
      this._updateTimeout = null;
      this._lastRender = Date.now();
      this._updateValues();
    }, delay);
  }

  async _maybeFetchHistory() {
    const now = Date.now();
    if (now - this._lastFetch < 5 * 60 * 1000) return; // throttle: every 5 min
    this._lastFetch = now;

    const hours = this._config.trend_hours;
    const start = new Date(now - hours * 3600 * 1000).toISOString();

    const fetchOne = async (entityId) => {
      if (!entityId) return;
      try {
        const path = `history/period/${start}?filter_entity_id=${entityId}&minimal_response&no_attributes`;
        const result = await this._hass.callApi("GET", path);
        const series = (result?.[0] || [])
          .map((p) => ({ t: new Date(p.last_changed).getTime(), v: parseFloat(p.state) }))
          .filter((p) => !Number.isNaN(p.v));
        this._history[entityId] = series;
      } catch (e) {
        console.warn("temp-humidity-tile-card: history fetch failed", e);
      }
    };

    await Promise.all(this._allSensors.map((s) => fetchOne(s.entity)));
    this._scheduleUpdate();
  }

  _chunk(arr, size) {
    const out = [];
    for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
    return out;
  }

  _showMoreInfo(entityId) {
    if (!entityId) return;
    const event = new CustomEvent("hass-more-info", {
      detail: { entityId },
      bubbles: true,
      composed: true,
    });
    this.dispatchEvent(event);
  }

  _computeTrend(key, threshold) {
    const series = this._history[key];
    if (!series || series.length < 2) return null;
    const first = series[0].v;
    const last = series[series.length - 1].v;
    const diff = last - first;
    if (diff > threshold) return "up";
    if (diff < -threshold) return "down";
    return "flat";
  }

  _trendIcon(trend) {
    if (trend === "up") return "mdi:trending-up";
    if (trend === "down") return "mdi:trending-down";
    if (trend === "flat") return "mdi:trending-neutral";
    return null;
  }

  _trendColor(trend) {
    if (trend === "up") return "var(--warning-color, #f0ad4e)";
    if (trend === "down") return "var(--info-color, #039be5)";
    return "var(--secondary-text-color)";
  }

  _sparkline(key, color, clickEntity) {
    const series = this._history[key];
    if (!series || series.length < 2) return "";
    const w = 46;
    const h = 18;
    const values = series.map((p) => p.v);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = max - min || 1;
    const step = w / (series.length - 1);
    const points = series
      .map((p, i) => {
        const x = (i * step).toFixed(1);
        const y = (h - ((p.v - min) / range) * h).toFixed(1);
        return `${x},${y}`;
      })
      .join(" ");
    return `
      <svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" class="spark" data-entity="${clickEntity}">
        <polyline points="${points}" fill="none" stroke="${color}" stroke-width="1.5"
          stroke-linejoin="round" stroke-linecap="round" />
      </svg>`;
  }

  _cell(sensor) {
    const state = this._states[sensor.entity];
    const val = state ? state.state : "—";
    const unit = state?.attributes?.unit_of_measurement || sensor.unit || "";
    const threshold = sensor.trend_threshold ?? 0.5;
    const trend = this._computeTrend(sensor.entity, threshold);
    const trendIcon = this._trendIcon(trend);
    const color = this._trendColor(trend);
    const clickEntity = sensor.more_info_entity || sensor.entity;
    const graph = this._config.show_graph ? this._sparkline(sensor.entity, color, clickEntity) : "";
    const label = sensor.name ? `<div class="cell-label">${sensor.name}</div>` : "";

    return `
      <div class="cell">
        ${label}
        <div class="cell-row">
          <ha-icon icon="${sensor.icon || "mdi:eye"}" class="row-icon"></ha-icon>
          <div class="row-main">
            <div class="row-value" data-entity="${clickEntity}">${val}${unit ? ` ${unit}` : ""}</div>
          </div>
          ${graph}
          ${trendIcon ? `<ha-icon icon="${trendIcon}" class="trend-icon" style="color:${color}"></ha-icon>` : ""}
        </div>
      </div>`;
  }

  _renderShell() {
    this.shadowRoot.innerHTML = `
      <style>
        ha-card {
          padding: 12px 16px;
          display: flex;
          flex-direction: column;
          gap: 8px;
          container-type: inline-size;
        }
        .title {
          font-size: 0.95em;
          font-weight: 500;
          color: var(--primary-text-color);
        }
        #rows {
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .group-label {
          font-size: 0.8em;
          font-weight: 600;
          color: var(--secondary-text-color);
        }
        .group {
          display: flex;
          flex-direction: column;
          gap: 3px;
        }
        .row {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 10px;
        }
        .cell {
          display: flex;
          flex-direction: column;
          gap: 2px;
          flex: 1 1 0;
          min-width: 170px;
        }
        .cell:not(:first-child) {
          border-left: 1px solid var(--divider-color, rgba(127, 127, 127, 0.25));
          padding-left: 10px;
        }
        .cell-label {
          font-size: 0.75em;
          font-weight: 500;
          color: var(--secondary-text-color);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .cell-row {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .row-icon {
          color: var(--state-icon-color, var(--paper-item-icon-color));
          flex: 0 0 auto;
        }
        .row-main {
          flex: 0 1 auto;
          min-width: 44px;
        }
        .row-value {
          font-size: 1.3em;
          color: var(--primary-text-color);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          cursor: pointer;
        }
        .spark {
          flex: 0 0 auto;
          cursor: pointer;
        }
        .trend-icon {
          flex: 0 0 auto;
          --mdc-icon-size: 18px;
        }
        @container (max-width: 380px) {
          .cell {
            min-width: 90px;
          }
          .spark {
            display: none;
          }
        }
      </style>
      <ha-card>
        ${this._config.name ? `<div class="title">${this._config.name}</div>` : ""}
        <div id="rows"></div>
      </ha-card>
    `;
  }

  _updateValues() {
    if (!this.shadowRoot) return;
    const rowsEl = this.shadowRoot.getElementById("rows");
    if (!rowsEl) return;

    const groupsHtml = this._config.groups
      .map((group) => {
        const perRow = group.columns || 2;
        const chunks = this._chunk(group.sensors || [], perRow);
        const rowsHtml = chunks
          .map((chunk) => `<div class="row">${chunk.map((s) => this._cell(s)).join("")}</div>`)
          .join("");
        const label = group.name ? `<div class="group-label">${group.name}</div>` : "";
        return `<div class="group">${label}${rowsHtml}</div>`;
      })
      .join("");

    rowsEl.innerHTML = groupsHtml;

    rowsEl.querySelectorAll(".spark, .row-value").forEach((el) => {
      el.addEventListener("click", () => this._showMoreInfo(el.dataset.entity));
    });

    this._fitTextSizes();
  }

  _fitTextSizes() {
    if (!this.shadowRoot) return;
    const ICON_W = 24; // fixed ha-icon size, avoids measuring before its glyph loads
    const TREND_W = 18;
    const rows = this.shadowRoot.querySelectorAll(".cell-row");
    rows.forEach((row) => {
      const main = row.querySelector(".row-main");
      const value = row.querySelector(".row-value");
      const spark = row.querySelector(".spark");
      const trend = row.querySelector(".trend-icon");
      if (!main || !value) return;

      const gap = parseFloat(getComputedStyle(row).gap) || 8;
      const sparkW = spark ? spark.getBoundingClientRect().width : 0; // explicit width attr, safe to measure
      const trendW = trend ? TREND_W : 0;
      const itemCount = 2 + (spark ? 1 : 0) + (trend ? 1 : 0); // icon + main (+ spark) (+ trend)
      const gaps = (itemCount - 1) * gap;
      const available = Math.max(row.clientWidth - ICON_W - sparkW - trendW - gaps, 0);

      main.style.maxWidth = `${available}px`;

      let size = 1.3;
      value.style.fontSize = `${size}em`;
      while (value.scrollWidth > value.clientWidth + 1 && size > 0.55) {
        size -= 0.05;
        value.style.fontSize = `${size}em`;
      }
    });
  }

  connectedCallback() {
    if (!this._resizeObserver) {
      this._resizeObserver = new ResizeObserver(() => {
        cancelAnimationFrame(this._resizeRaf);
        this._resizeRaf = requestAnimationFrame(() => this._fitTextSizes());
      });
    }
    this._resizeObserver.observe(this);
  }

  disconnectedCallback() {
    if (this._resizeObserver) this._resizeObserver.unobserve(this);
    cancelAnimationFrame(this._resizeRaf);
    clearTimeout(this._updateTimeout);
  }

  getCardSize() {
    return 1;
  }
}

customElements.define("temp-humidity-tile-card", TempHumidityTileCard);

window.customCards = window.customCards || [];
window.customCards.push({
  type: "temp-humidity-tile-card",
  name: "Temp & Humidity Tile",
  description: "Shows temperature and humidity in one tile with trend arrows and sparklines.",
  preview: false,
});