import './styles.css';
import {
  DEFAULT_PLANT_NAME,
  MAX_HISTORY,
  RANGES,
  loadBrokerConfig,
  saveBrokerConfig
} from './config.js';
import {
  classifyLight,
  classifyReading,
  classifySoil,
  formatClockTime,
  formatDelta,
  formatElapsed,
  formatStaleWindow,
  formatUptime,
  isStale
} from './telemetry.js';
import { createDemoFeed } from './demoFeed.js';
import { buildBrokerUrl, createMqttController } from './mqttClient.js';

const FERN_EMBLEM_SVG = `
  <svg class="leaf-emblem" viewBox="0 0 36 44" fill="none" aria-hidden="true">
    <path d="M18 41 C18 29 17.5 18 19 4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
    <path d="M18 33 C13 31.5 9.5 29.5 6.5 26.5" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
    <path d="M18 31 C23 29.5 26.5 27.5 29.5 24.5" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
    <path d="M18 25 C12.5 23 9 20.5 6.5 17.5" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
    <path d="M18.2 23.5 C23.5 21.8 27 19.2 29.5 16.5" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" />
    <path d="M18.4 17.5 C14 15.8 11 13.5 9 11" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
    <path d="M18.5 16.2 C22.8 14.5 25.5 12.4 27.5 9.8" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
    <path d="M18.7 11 C15.8 9.6 14 8 12.5 6" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" />
    <path d="M18.8 10 C21.5 8.8 23.2 7.3 24.8 5.5" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" />
  </svg>
`;

const MINI_LEAF_SVG = `
  <svg class="mini-leaf" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M3 13 C4.5 7 8 4 13.5 2.5 C12 8 9 11.5 3 13 Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" />
    <path d="M3 13 L10 6" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" />
  </svg>
`;

const state = {
  mode: 'demo', // 'demo' | 'mqtt'
  brokerConfig: loadBrokerConfig(),
  brokerPassword: '',
  brokerPanelOpen: false,
  mqttStatus: {
    state: 'disconnected', // 'disconnected' | 'connecting' | 'connected' | 'error'
    url: '',
    topic: '',
    error: ''
  },
  payloadError: '',
  history: [], // newest first
  demoPaused: false
};

const root = document.querySelector('#app');

const demoFeed = createDemoFeed({
  intervalMs: 4500,
  onReading: (reading) => {
    if (state.mode !== 'demo') return;
    pushReading(reading);
  }
});

const mqttController = createMqttController({
  onStatus: (status) => {
    state.mqttStatus = status;
    if (status.state === 'connected') {
      state.payloadError = '';
    }
    updateLiveRegions();
  },
  onReading: (reading) => {
    if (state.mode !== 'mqtt') return;
    state.payloadError = '';
    pushReading(reading);
  },
  onPayloadError: (message) => {
    if (state.mode !== 'mqtt') return;
    state.payloadError = message;
    updateLiveRegions();
  }
});

function pushReading(reading) {
  state.history = [reading, ...state.history].slice(0, MAX_HISTORY);
  updateLiveRegions();
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function getActiveTopic() {
  return state.brokerConfig.topic || 'plant/bench/telemetry';
}

function getLatestReading() {
  return state.history[0] || null;
}

function getPreviousReading() {
  return state.history[1] || null;
}

function computeConnectionBadge() {
  if (state.mode === 'demo') {
    return {
      text: state.demoPaused ? 'Demo feed · paused' : 'Demo feed · simulated',
      tone: 'neutral'
    };
  }
  switch (state.mqttStatus.state) {
    case 'connected':
      return { text: 'MQTT · connected', tone: 'ok' };
    case 'connecting':
      return { text: 'MQTT · connecting', tone: 'neutral' };
    case 'error':
      return { text: 'MQTT · error', tone: 'warn' };
    default:
      return { text: 'MQTT · disconnected', tone: 'neutral' };
  }
}

function computeStatusLine(now) {
  const topic = getActiveTopic();
  const latest = getLatestReading();
  const url = state.mqttStatus.url || buildBrokerUrl(state.brokerConfig);

  if (state.mode === 'mqtt') {
    if (state.mqttStatus.state === 'error') {
      return {
        tag: 'Error',
        tone: 'warn',
        message: `Broker error (${url}): ${state.mqttStatus.error} Verify Mosquitto WebSocket listener and credentials.`
      };
    }

    if (state.mqttStatus.state === 'connecting') {
      return {
        tag: 'Connecting',
        tone: 'neutral',
        message: `Opening WebSocket to ${url} and subscribing to ${topic}...`
      };
    }

    if (state.mqttStatus.state === 'disconnected') {
      return {
        tag: 'Waiting',
        tone: 'neutral',
        message: `Not connected. Enter Mosquitto host, port, username, and topic above, or switch to the demo feed.`
      };
    }

    if (state.payloadError) {
      return {
        tag: 'Format error',
        tone: 'warn',
        message: `${state.payloadError} Expected JSON like {"soil_pct": 48.2, "light_lux": 420} on ${topic}.`
      };
    }

    if (!latest) {
      return {
        tag: 'Waiting',
        tone: 'neutral',
        message: `Connected to ${url}. Waiting for first packet on ${topic}.`
      };
    }

    const elapsedMs = now - latest.receivedAt;
    if (isStale(latest, now)) {
      return {
        tag: 'Stale',
        tone: 'warn',
        message: `No packets on ${topic} in the last ${formatStaleWindow(elapsedMs)}.`
      };
    }

    const verdict = classifyReading(latest);
    if (verdict.soil.key === 'dry') {
      return {
        tag: 'Dry',
        tone: 'warn',
        message: `Soil dry (${latest.soilPct.toFixed(1)}%, below ${RANGES.soil.dryBelow}% floor) · last packet ${formatElapsed(elapsedMs)}.`
      };
    }
    if (verdict.light.key === 'low') {
      return {
        tag: 'Low light',
        tone: 'warn',
        message: `Low light (${latest.lightLux} lx, below ${RANGES.light.lowBelow} lx target) · last packet ${formatElapsed(elapsedMs)}.`
      };
    }
    return {
      tag: 'In range',
      tone: 'ok',
      message: `Soil ${latest.soilPct.toFixed(1)}%, light ${latest.lightLux} lx · last packet ${formatElapsed(elapsedMs)}.`
    };
  }

  // Demo mode
  if (!latest) {
    return {
      tag: 'Demo feed',
      tone: 'neutral',
      message: 'Demo readings cleared. Click Next packet or Connect to a broker.'
    };
  }

  const elapsedMs = now - latest.receivedAt;
  if (isStale(latest, now)) {
    return {
      tag: 'Stale',
      tone: 'warn',
      message: `No packets on ${topic} in the last ${formatStaleWindow(elapsedMs)} (demo feed paused).`
    };
  }

  const verdict = classifyReading(latest);
  const demoPrefix = 'Demo readings (simulated — no broker connected).';
  if (verdict.soil.key === 'dry') {
    return {
      tag: 'Demo · dry',
      tone: 'warn',
      message: `${demoPrefix} Soil dry (${latest.soilPct.toFixed(1)}%, below ${RANGES.soil.dryBelow}% floor) · last packet ${formatElapsed(elapsedMs)}.`
    };
  }
  if (verdict.light.key === 'low') {
    return {
      tag: 'Demo · low light',
      tone: 'warn',
      message: `${demoPrefix} Low light (${latest.lightLux} lx) · last packet ${formatElapsed(elapsedMs)}.`
    };
  }
  return {
    tag: 'Demo · in range',
    tone: 'ok',
    message: `${demoPrefix} In range · last packet ${formatElapsed(elapsedMs)}.`
  };
}

function renderSoilCoreSvg(soilPct, tone) {
  const topY = 14;
  const height = 136;
  const bottomY = topY + height; // 150
  const tubeX = 40;
  const tubeW = 36;

  const pctToY = (pct) => bottomY - (Math.max(0, Math.min(100, pct)) / 100) * height;
  const dryY = pctToY(RANGES.soil.dryBelow); // 35%
  const wetY = pctToY(RANGES.soil.wetAbove); // 70%

  const hasReading = soilPct !== null && soilPct !== undefined;
  const fillY = hasReading ? pctToY(soilPct) : bottomY;
  const fillH = Math.max(0, bottomY - fillY);
  const fillColor = tone === 'warn' ? '#a15c38' : '#3d5c45';
  const strataColor = tone === 'warn' ? '#7b4325' : '#2b4432';

  // Soil texture speckles clipped inside the moist fill
  const speckles = hasReading
    ? `
      <g clip-path="url(#soil-fill-clip)" opacity="0.28">
        <line x1="${tubeX + 4}" y1="${bottomY - 14}" x2="${tubeX + 18}" y2="${bottomY - 14}" stroke="${strataColor}" stroke-width="1" />
        <line x1="${tubeX + 15}" y1="${bottomY - 29}" x2="${tubeX + 32}" y2="${bottomY - 29}" stroke="${strataColor}" stroke-width="1" />
        <line x1="${tubeX + 5}" y1="${bottomY - 46}" x2="${tubeX + 26}" y2="${bottomY - 46}" stroke="${strataColor}" stroke-width="1" />
        <line x1="${tubeX + 11}" y1="${bottomY - 64}" x2="${tubeX + 31}" y2="${bottomY - 64}" stroke="${strataColor}" stroke-width="1" />
        <line x1="${tubeX + 6}" y1="${bottomY - 84}" x2="${tubeX + 24}" y2="${bottomY - 84}" stroke="${strataColor}" stroke-width="1" />
        <line x1="${tubeX + 13}" y1="${bottomY - 104}" x2="${tubeX + 30}" y2="${bottomY - 104}" stroke="${strataColor}" stroke-width="1" />
        <circle cx="${tubeX + 11}" cy="${bottomY - 21}" r="1.2" fill="${strataColor}" />
        <circle cx="${tubeX + 25}" cy="${bottomY - 37}" r="1.1" fill="${strataColor}" />
        <circle cx="${tubeX + 16}" cy="${bottomY - 56}" r="1.3" fill="${strataColor}" />
        <circle cx="${tubeX + 27}" cy="${bottomY - 75}" r="1.1" fill="${strataColor}" />
        <circle cx="${tubeX + 12}" cy="${bottomY - 94}" r="1.2" fill="${strataColor}" />
      </g>
    `
    : '';

  return `
    <svg class="soil-core-svg" viewBox="0 0 122 166" role="img" aria-label="Soil core sample column${hasReading ? ` at ${soilPct.toFixed(1)}% moisture` : ''}">
      <defs>
        <clipPath id="soil-fill-clip">
          <rect x="${tubeX + 1}" y="${fillY.toFixed(1)}" width="${tubeW - 2}" height="${fillH.toFixed(1)}" />
        </clipPath>
      </defs>

      <!-- Left graduated scale -->
      <g font-family="IBM Plex Mono, monospace" font-size="9" fill="#5f584d" text-anchor="end">
        <text x="${tubeX - 7}" y="${topY + 3}">100</text>
        <text x="${tubeX - 7}" y="${wetY.toFixed(1) * 1 + 3}">70</text>
        <text x="${tubeX - 7}" y="${dryY.toFixed(1) * 1 + 3}" fill="#a15c38" font-weight="600">35</text>
        <text x="${tubeX - 7}" y="${bottomY + 3}">0%</text>
      </g>
      <g stroke="#8c8374" stroke-width="1">
        <line x1="${tubeX - 4}" y1="${topY}" x2="${tubeX}" y2="${topY}" />
        <line x1="${tubeX - 4}" y1="${wetY.toFixed(1)}" x2="${tubeX}" y2="${wetY.toFixed(1)}" />
        <line x1="${tubeX - 5}" y1="${dryY.toFixed(1)}" x2="${tubeX}" y2="${dryY.toFixed(1)}" stroke="#a15c38" />
        <line x1="${tubeX - 4}" y1="${bottomY}" x2="${tubeX}" y2="${bottomY}" />
      </g>

      <!-- Target moisture zone bracket (35-70%) on right -->
      <rect x="${tubeX + tubeW + 3}" y="${wetY.toFixed(1)}" width="4" height="${(dryY - wetY).toFixed(1)}" fill="#3d5c45" opacity="0.22" />
      <path d="M${tubeX + tubeW + 4} ${wetY.toFixed(1)} H${tubeX + tubeW + 8} V${dryY.toFixed(1)} H${tubeX + tubeW + 4}" fill="none" stroke="#3d5c45" stroke-width="1" />
      <text x="${tubeX + tubeW + 12}" y="${((wetY + dryY) / 2 + 3).toFixed(1)}" font-family="IBM Plex Mono, monospace" font-size="8.5" fill="#3d5c45">TARGET</text>

      <!-- Soil core cylinder background (dry upper substrate) -->
      <rect x="${tubeX}" y="${topY}" width="${tubeW}" height="${height}" fill="#ece7dc" stroke="#1c1915" stroke-width="1.25" />

      <!-- Dry substrate light hatching -->
      <g stroke="#cdc6b6" stroke-width="0.8">
        <line x1="${tubeX + 5}" y1="${topY + 18}" x2="${tubeX + 17}" y2="${topY + 18}" />
        <line x1="${tubeX + 19}" y1="${topY + 34}" x2="${tubeX + 31}" y2="${topY + 34}" />
        <line x1="${tubeX + 7}" y1="${topY + 52}" x2="${tubeX + 24}" y2="${topY + 52}" />
      </g>

      <!-- Moist soil core column fill -->
      ${
        hasReading
          ? `
            <rect x="${tubeX + 1}" y="${fillY.toFixed(1)}" width="${tubeW - 2}" height="${fillH.toFixed(1)}" fill="${fillColor}" opacity="0.86" />
            ${speckles}
            <line x1="${tubeX}" y1="${fillY.toFixed(1)}" x2="${tubeX + tubeW}" y2="${fillY.toFixed(1)}" stroke="#1c1915" stroke-width="1.4" />
          `
          : ''
      }

      <!-- Marked 35% dry threshold line -->
      <line x1="${tubeX - 2}" y1="${dryY.toFixed(1)}" x2="${tubeX + tubeW + 10}" y2="${dryY.toFixed(1)}" stroke="#a15c38" stroke-width="1.25" stroke-dasharray="3 2.5" />
      <text x="${tubeX + tubeW + 12}" y="${(dryY + 3).toFixed(1)}" font-family="IBM Plex Mono, monospace" font-size="8.5" font-weight="600" fill="#a15c38">DRY</text>

      <!-- Base cap -->
      <line x1="${tubeX - 4}" y1="${bottomY}" x2="${tubeX + tubeW + 4}" y2="${bottomY}" stroke="#1c1915" stroke-width="1.5" />
      <text x="${tubeX + tubeW / 2}" y="162" font-family="IBM Plex Mono, monospace" font-size="8.5" fill="#5f584d" text-anchor="middle">CORE A0</text>
    </svg>
  `;
}

function polarToCartesian(cx, cy, r, angleDeg) {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy - r * Math.sin(rad)
  };
}

function describeArc(cx, cy, r, startDeg, endDeg) {
  const start = polarToCartesian(cx, cy, r, startDeg);
  const end = polarToCartesian(cx, cy, r, endDeg);
  const largeArc = Math.abs(startDeg - endDeg) > 180 ? 1 : 0;
  // Sweep clockwise along top semicircle (angles go from 180 deg down to 0 deg)
  return `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
}

function renderSunArcSvg(lightLux, tone) {
  const cx = 145;
  const cy = 132;
  const r = 98;
  const maxLux = RANGES.light.max; // 1500

  const luxToDeg = (lux) => 180 - (Math.max(0, Math.min(maxLux, lux)) / maxLux) * 180;

  const trackPath = describeArc(cx, cy, r, 180, 0);
  const targetStartDeg = luxToDeg(RANGES.light.lowBelow); // 250 lx -> 150 deg
  const targetEndDeg = luxToDeg(RANGES.light.brightAbove); // 1200 lx -> 36 deg
  const targetPath = describeArc(cx, cy, r, targetStartDeg, targetEndDeg);

  const hasReading = lightLux !== null && lightLux !== undefined;
  const clampedLux = hasReading ? Math.max(0, Math.min(maxLux, lightLux)) : 0;
  const currentDeg = luxToDeg(clampedLux);
  const activePath = hasReading && clampedLux > 0 ? describeArc(cx, cy, r, 180, currentDeg) : '';
  const sunPt = polarToCartesian(cx, cy, r, currentDeg);
  const activeColor = tone === 'warn' ? '#a15c38' : '#3d5c45';

  // Graduated tick marks along the sun arc
  const ticks = [0, 250, 500, 750, 1000, 1200, 1500]
    .map((val) => {
      const deg = luxToDeg(val);
      const inner = polarToCartesian(cx, cy, r - 8, deg);
      const outer = polarToCartesian(cx, cy, r + 6, deg);
      const isBound = val === 250 || val === 1200;
      return `<line x1="${inner.x.toFixed(1)}" y1="${inner.y.toFixed(1)}" x2="${outer.x.toFixed(1)}" y2="${outer.y.toFixed(1)}" stroke="${isBound ? '#3d5c45' : '#9c9383'}" stroke-width="${isBound ? '1.4' : '1'}" />`;
    })
    .join('');

  // Hand-drawn style sun marker positioned on the arc (no glow, static ink rays)
  let sunMarker = '';
  if (hasReading) {
    const rays = [0, 45, 90, 135, 180, 225, 270, 315]
      .map((a) => {
        const p1 = polarToCartesian(sunPt.x, sunPt.y, 7.5, a);
        const p2 = polarToCartesian(sunPt.x, sunPt.y, 11.2, a);
        return `<line x1="${p1.x.toFixed(1)}" y1="${p1.y.toFixed(1)}" x2="${p2.x.toFixed(1)}" y2="${p2.y.toFixed(1)}" stroke="${activeColor}" stroke-width="1.2" stroke-linecap="round" />`;
      })
      .join('');
    sunMarker = `
      <g>
        ${rays}
        <circle cx="${sunPt.x.toFixed(1)}" cy="${sunPt.y.toFixed(1)}" r="5.5" fill="#f8f5ee" stroke="${activeColor}" stroke-width="1.8" />
        <circle cx="${sunPt.x.toFixed(1)}" cy="${sunPt.y.toFixed(1)}" r="2" fill="${activeColor}" />
      </g>
    `;
  }

  const label250 = polarToCartesian(cx, cy, r + 16, targetStartDeg);
  const label1200 = polarToCartesian(cx, cy, r + 17, targetEndDeg);

  return `
    <svg class="sun-arc-svg" viewBox="0 0 290 156" role="img" aria-label="Ambient light sun arc dial${hasReading ? ` at ${lightLux} lux` : ''}">
      <!-- Horizon baseline -->
      <line x1="22" y1="${cy}" x2="268" y2="${cy}" stroke="#1c1915" stroke-width="1.2" />

      <!-- Base semicircular track -->
      <path d="${trackPath}" fill="none" stroke="#dcd6c7" stroke-width="10" stroke-linecap="butt" />

      <!-- Target indirect-bright arc band (250-1200 lx) -->
      <path d="${targetPath}" fill="none" stroke="#3d5c45" stroke-width="10" opacity="0.2" stroke-linecap="butt" />

      <!-- Active light arc -->
      ${
        activePath
          ? `<path d="${activePath}" fill="none" stroke="${activeColor}" stroke-width="4" stroke-linecap="butt" />`
          : ''
      }

      <!-- Ticks -->
      ${ticks}

      <!-- Threshold labels -->
      <g font-family="IBM Plex Mono, monospace" font-size="9" fill="#5f584d">
        <text x="26" y="${cy + 15}" text-anchor="start">0 lx</text>
        <text x="${(label250.x - 4).toFixed(1)}" y="${(label250.y + 2).toFixed(1)}" text-anchor="end" fill="#3d5c45">250</text>
        <text x="${(label1200.x + 2).toFixed(1)}" y="${(label1200.y + 2).toFixed(1)}" text-anchor="start" fill="#3d5c45">1200</text>
        <text x="264" y="${cy + 15}" text-anchor="end">1500+ lx</text>
        <text x="${cx}" y="${cy + 15}" text-anchor="middle" font-size="8.5" fill="#5f584d">INDIRECT BAND</text>
      </g>

      <!-- Central lux figure -->
      <text x="${cx}" y="${cy - 22}" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="38" font-weight="500" fill="${tone === 'warn' ? '#a15c38' : '#1c1915'}">${hasReading ? lightLux : '—'}</text>
      <text x="${cx}" y="${cy - 6}" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="11" fill="#5f584d">LUX (APPROX)</text>

      <!-- Sun marker on arc -->
      ${sunMarker}
    </svg>
  `;
}

function renderShell() {
  const cfg = state.brokerConfig;
  root.innerHTML = `
    <main class="shell">
      <header class="topbar">
        <div class="specimen-head">
          ${FERN_EMBLEM_SVG}
          <div class="plant-ident">
            <span class="specimen-eyebrow">Specimen sheet · ESP8266 node A0</span>
            <div class="plant-title-row">
              <h1 class="plant-name" id="plant-name">${escapeHtml(DEFAULT_PLANT_NAME)}</h1>
              <span class="specimen-note">window bench · potted fern</span>
            </div>
            <span class="plant-topic mono" id="active-topic">${escapeHtml(getActiveTopic())}</span>
          </div>
        </div>
        <div class="topbar-right">
          <div class="conn-badge" id="conn-badge" data-tone="neutral">
            <span class="conn-swatch" aria-hidden="true"></span>
            <span id="conn-badge-text"></span>
          </div>
          <button type="button" class="btn" id="toggle-broker-btn" aria-expanded="false">
            Broker settings
          </button>
          <button type="button" class="btn btn-subtle" id="switch-mode-btn"></button>
        </div>
      </header>

      <section class="status-bar" id="status-bar" data-tone="neutral" aria-live="polite">
        <div class="status-text">
          <span class="status-tag" id="status-tag"></span>
          <span id="status-message"></span>
        </div>
        <div class="demo-controls" id="demo-controls">
          <button type="button" class="btn" id="demo-step-btn">Next packet</button>
          <button type="button" class="btn" id="demo-dry-btn">Simulate dry</button>
          <button type="button" class="btn btn-subtle" id="demo-pause-btn">Pause</button>
        </div>
      </section>

      <section class="broker-panel" id="broker-panel" hidden>
        <form id="broker-form" autocomplete="off">
          <div class="broker-grid">
            <div class="field">
              <label for="cfg-protocol">Scheme</label>
              <select id="cfg-protocol" name="protocol">
                <option value="ws" ${cfg.protocol === 'ws' ? 'selected' : ''}>ws://</option>
                <option value="wss" ${cfg.protocol === 'wss' ? 'selected' : ''}>wss://</option>
              </select>
            </div>
            <div class="field">
              <label for="cfg-host">Broker host</label>
              <input id="cfg-host" name="host" type="text" value="${escapeHtml(cfg.host)}" placeholder="localhost" required />
            </div>
            <div class="field">
              <label for="cfg-port">WS port</label>
              <input id="cfg-port" name="port" type="text" inputmode="numeric" value="${escapeHtml(cfg.port)}" placeholder="9001" required />
            </div>
            <div class="field">
              <label for="cfg-username">Username</label>
              <input id="cfg-username" name="username" type="text" value="${escapeHtml(cfg.username)}" placeholder="dashboard" />
            </div>
            <div class="field">
              <label for="cfg-password">Password</label>
              <input id="cfg-password" name="password" type="password" autocomplete="off" value="" placeholder="optional" />
            </div>
            <div class="field">
              <label for="cfg-topic">MQTT topic</label>
              <input id="cfg-topic" name="topic" type="text" value="${escapeHtml(cfg.topic)}" placeholder="plant/bench/telemetry" required />
            </div>
          </div>

          <div class="broker-actions">
            <div class="broker-buttons">
              <button type="submit" class="btn btn-primary" id="connect-btn">Connect to broker</button>
              <button type="button" class="btn" id="disconnect-btn">Disconnect</button>
              <button type="button" class="btn btn-subtle" id="use-demo-btn">Use demo feed</button>
            </div>
            <p class="broker-note">
              Host, port, username, and topic are saved in localStorage. Password stays in memory for this tab only.
            </p>
          </div>
        </form>
      </section>

      <section class="sheet" aria-label="Latest telemetry readings">
        <div class="sheet-columns">
          <article class="sensor-col" id="soil-panel"></article>
          <article class="sensor-col" id="light-panel"></article>
        </div>
        <div class="sheet-footer" id="sheet-footer"></div>
      </section>

      <section class="history-section" aria-label="Field log">
        <div class="history-header">
          <div class="history-title-group">
            <h2 class="history-title">Field log</h2>
            <span class="history-hand">newest entry at top</span>
            <span class="history-count" id="history-count"></span>
          </div>
          <button type="button" class="btn btn-subtle" id="clear-history-btn">Clear</button>
        </div>
        <div class="table-wrap">
          <table class="history-table">
            <thead>
              <tr>
                <th>Time</th>
                <th class="num">Soil (%)</th>
                <th class="num">Light (lx)</th>
                <th class="num">Raw (S / L)</th>
                <th>Status</th>
                <th>Source</th>
              </tr>
            </thead>
            <tbody id="history-body"></tbody>
          </table>
        </div>
      </section>

      <footer class="page-footnote">
        <span>Botanical field sheet for the ESP8266 soil &amp; light MQTT node · Photo: Annie Spratt (CC0)</span>
        <span class="mono">Soil target 35–70% · Light target 250–1200 lx</span>
      </footer>
    </main>
  `;

  bindEvents();
  updateLiveRegions();
}

function readFormConfig() {
  const form = document.querySelector('#broker-form');
  const fd = new FormData(form);
  return {
    config: {
      protocol: String(fd.get('protocol') || 'ws'),
      host: String(fd.get('host') || '').trim(),
      port: String(fd.get('port') || '').trim(),
      username: String(fd.get('username') || '').trim(),
      topic: String(fd.get('topic') || '').trim()
    },
    password: String(fd.get('password') || '')
  };
}

function switchToDemoMode() {
  mqttController.disconnect();
  state.mode = 'demo';
  state.payloadError = '';
  state.demoPaused = false;
  state.history = demoFeed.seedHistory();
  demoFeed.start();
  updateLiveRegions();
}

function switchToMqttMode(autoConnect = false) {
  demoFeed.stop();
  state.mode = 'mqtt';
  state.brokerPanelOpen = true;
  state.payloadError = '';
  state.history = [];
  if (autoConnect) {
    const { config, password } = readFormConfig();
    state.brokerConfig = saveBrokerConfig(config);
    state.brokerPassword = password;
    mqttController.connect(state.brokerConfig, state.brokerPassword);
  } else {
    mqttController.disconnect();
  }
  updateLiveRegions();
}

function bindEvents() {
  document.querySelector('#toggle-broker-btn').addEventListener('click', () => {
    state.brokerPanelOpen = !state.brokerPanelOpen;
    updateLiveRegions();
  });

  document.querySelector('#switch-mode-btn').addEventListener('click', () => {
    if (state.mode === 'demo') {
      switchToMqttMode(false);
    } else {
      switchToDemoMode();
    }
  });

  document.querySelector('#broker-form').addEventListener('submit', (event) => {
    event.preventDefault();
    switchToMqttMode(true);
  });

  document.querySelector('#disconnect-btn').addEventListener('click', () => {
    mqttController.disconnect();
    updateLiveRegions();
  });

  document.querySelector('#use-demo-btn').addEventListener('click', () => {
    state.brokerPanelOpen = false;
    switchToDemoMode();
  });

  document.querySelector('#demo-step-btn').addEventListener('click', () => {
    demoFeed.stepOnce();
  });

  document.querySelector('#demo-dry-btn').addEventListener('click', () => {
    demoFeed.triggerDryPacket();
  });

  document.querySelector('#demo-pause-btn').addEventListener('click', () => {
    if (state.demoPaused) {
      state.demoPaused = false;
      demoFeed.start();
    } else {
      state.demoPaused = true;
      demoFeed.stop();
    }
    updateLiveRegions();
  });

  document.querySelector('#clear-history-btn').addEventListener('click', () => {
    state.history = [];
    updateLiveRegions();
  });

  for (const id of ['#cfg-protocol', '#cfg-host', '#cfg-port', '#cfg-username', '#cfg-topic']) {
    document.querySelector(id).addEventListener('change', () => {
      const { config } = readFormConfig();
      state.brokerConfig = saveBrokerConfig(config);
      updateLiveRegions();
    });
  }
}

function soilFieldNote(soil) {
  if (!soil) return 'awaiting soil sample';
  if (soil.key === 'dry') return 'below dry line — water soon';
  if (soil.key === 'wet') return 'saturated — let soil drain';
  return 'moist loam — hold watering';
}

function lightFieldNote(light) {
  if (!light) return 'awaiting LDR sample';
  if (light.key === 'low') return 'dim corner — move toward light';
  if (light.key === 'bright') return 'bright direct sun on bench';
  return 'steady indirect bench light';
}

function renderSoilPanel(latest, previous) {
  if (!latest) {
    return `
      <div class="sensor-header">
        <div class="sensor-title-wrap">
          ${MINI_LEAF_SVG}
          <h2 class="sensor-title">Soil moisture · core sample</h2>
        </div>
        <span class="sensor-state">No data</span>
      </div>
      <div class="soil-instrument">
        <div class="soil-core-wrap">
          ${renderSoilCoreSvg(null, 'neutral')}
        </div>
        <div class="soil-readout-block">
          <div class="reading-figure">
            <span class="reading-value">—</span>
            <span class="reading-unit">%</span>
          </div>
          <p class="field-note">${soilFieldNote(null)}</p>
          <span class="soil-scale-caption">Dry threshold at 35%</span>
        </div>
      </div>
      <ul class="spec-list">
        <li class="spec-row"><span class="spec-key">Target range</span><span class="spec-val">35% – 70%</span></li>
        <li class="spec-row"><span class="spec-key">Dry alert LED (D5)</span><span class="spec-val">—</span></li>
        <li class="spec-row"><span class="spec-key">Raw ADC (A0)</span><span class="spec-val">—</span></li>
        <li class="spec-row"><span class="spec-key">Change vs prev</span><span class="spec-val">—</span></li>
      </ul>
    `;
  }

  const soil = classifySoil(latest.soilPct);
  const delta = formatDelta(latest.soilPct, previous ? previous.soilPct : null, '%', 1);

  return `
    <div class="sensor-header">
      <div class="sensor-title-wrap">
        ${MINI_LEAF_SVG}
        <h2 class="sensor-title">Soil moisture · core sample</h2>
      </div>
      <span class="sensor-state" data-tone="${soil.tone}">${soil.label}</span>
    </div>
    <div class="soil-instrument">
      <div class="soil-core-wrap">
        ${renderSoilCoreSvg(latest.soilPct, soil.tone)}
      </div>
      <div class="soil-readout-block">
        <div class="reading-figure">
          <span class="reading-value" data-tone="${soil.tone}">${latest.soilPct.toFixed(1)}</span>
          <span class="reading-unit">%</span>
        </div>
        <p class="field-note" data-tone="${soil.tone}">${soilFieldNote(soil)}</p>
        <span class="soil-scale-caption">Probe D1 · Dry line 35%</span>
      </div>
    </div>
    <ul class="spec-list">
      <li class="spec-row">
        <span class="spec-key">Target range</span>
        <span class="spec-val">35% – 70%</span>
      </li>
      <li class="spec-row">
        <span class="spec-key">Dry alert LED (D5)</span>
        <span class="spec-val" data-tone="${latest.dryAlert ? 'warn' : 'ok'}">${latest.dryAlert ? 'Active (HIGH)' : 'Off (LOW)'}</span>
      </li>
      <li class="spec-row">
        <span class="spec-key">Raw ADC (A0)</span>
        <span class="spec-val">${latest.soilRaw !== null ? `${latest.soilRaw} / 1023` : '—'}</span>
      </li>
      <li class="spec-row">
        <span class="spec-key">Change vs prev</span>
        <span class="spec-val">${delta}</span>
      </li>
    </ul>
  `;
}

function renderLightPanel(latest, previous) {
  if (!latest) {
    return `
      <div class="sensor-header">
        <div class="sensor-title-wrap">
          ${MINI_LEAF_SVG}
          <h2 class="sensor-title">Ambient light · sun arc</h2>
        </div>
        <span class="sensor-state">No data</span>
      </div>
      <div class="light-instrument">
        ${renderSunArcSvg(null, 'neutral')}
        <p class="field-note light-note">${lightFieldNote(null)}</p>
      </div>
      <ul class="spec-list">
        <li class="spec-row"><span class="spec-key">Target range</span><span class="spec-val">250 – 1200 lx</span></li>
        <li class="spec-row"><span class="spec-key">Light band</span><span class="spec-val">—</span></li>
        <li class="spec-row"><span class="spec-key">Raw LDR (A0)</span><span class="spec-val">—</span></li>
        <li class="spec-row"><span class="spec-key">Change vs prev</span><span class="spec-val">—</span></li>
      </ul>
    `;
  }

  const light = classifyLight(latest.lightLux);
  const delta = formatDelta(latest.lightLux, previous ? previous.lightLux : null, ' lx', 0);

  return `
    <div class="sensor-header">
      <div class="sensor-title-wrap">
        ${MINI_LEAF_SVG}
        <h2 class="sensor-title">Ambient light · sun arc</h2>
      </div>
      <span class="sensor-state" data-tone="${light.tone}">${light.label}</span>
    </div>
    <div class="light-instrument">
      ${renderSunArcSvg(latest.lightLux, light.tone)}
      <p class="field-note light-note" data-tone="${light.tone}">${lightFieldNote(light)}</p>
    </div>
    <ul class="spec-list">
      <li class="spec-row">
        <span class="spec-key">Target range</span>
        <span class="spec-val">250 – 1200 lx</span>
      </li>
      <li class="spec-row">
        <span class="spec-key">Light band</span>
        <span class="spec-val">${light.band}</span>
      </li>
      <li class="spec-row">
        <span class="spec-key">Raw LDR (A0)</span>
        <span class="spec-val">${latest.lightRaw !== null ? `${latest.lightRaw} / 1023` : '—'}</span>
      </li>
      <li class="spec-row">
        <span class="spec-key">Change vs prev</span>
        <span class="spec-val">${delta}</span>
      </li>
    </ul>
  `;
}

function renderSheetFooter(latest, now) {
  const topic = getActiveTopic();
  const stale = isStale(latest, now);
  const lastPacketText = latest
    ? `${formatClockTime(latest.receivedAt)} · ${formatElapsed(now - latest.receivedAt)}`
    : 'No packet yet';
  const uptimeText = latest ? formatUptime(latest.uptimeSec) : '—';
  const rssiText = latest && latest.rssiDbm !== null ? `${latest.rssiDbm} dBm` : '—';

  return `
    <div class="meta-cell">
      <span class="meta-label">Last packet</span>
      <span class="meta-value" ${stale ? 'data-tone="warn"' : ''}>${escapeHtml(lastPacketText)}</span>
    </div>
    <div class="meta-cell">
      <span class="meta-label">Topic</span>
      <span class="meta-value" title="${escapeHtml(topic)}">${escapeHtml(topic)}</span>
    </div>
    <div class="meta-cell">
      <span class="meta-label">Node uptime</span>
      <span class="meta-value">${escapeHtml(uptimeText)}</span>
    </div>
    <div class="meta-cell">
      <span class="meta-label">Wi-Fi RSSI</span>
      <span class="meta-value">${escapeHtml(rssiText)}</span>
    </div>
  `;
}

function renderHistoryRows() {
  if (state.history.length === 0) {
    const topic = escapeHtml(getActiveTopic());
    const hint =
      state.mode === 'mqtt'
        ? `No packets recorded yet on ${topic}.`
        : 'No demo readings recorded. Click Next packet to emit a sample reading.';
    return `<tr class="empty-row"><td colspan="6">${hint}</td></tr>`;
  }

  return state.history
    .map((entry) => {
      const verdict = classifyReading(entry);
      const rawText =
        entry.soilRaw !== null || entry.lightRaw !== null
          ? `${entry.soilRaw ?? '—'} / ${entry.lightRaw ?? '—'}`
          : '—';
      const sourceLabel = entry.source === 'demo' ? 'Demo' : 'MQTT';

      return `
        <tr data-tone="${verdict.tone}">
          <td class="ink-time">${formatClockTime(entry.receivedAt)}</td>
          <td class="num mono">${entry.soilPct.toFixed(1)}%</td>
          <td class="num mono">${entry.lightLux} lx</td>
          <td class="num mono">${rawText}</td>
          <td class="cell-status" data-tone="${verdict.tone}">${verdict.label}</td>
          <td class="source-tag">${sourceLabel}</td>
        </tr>
      `;
    })
    .join('');
}

function updateLiveRegions() {
  const now = Date.now();
  const latest = getLatestReading();
  const previous = getPreviousReading();

  const plantNameEl = document.querySelector('#plant-name');
  if (plantNameEl) {
    plantNameEl.textContent = latest ? latest.plant : DEFAULT_PLANT_NAME;
  }

  const topicEl = document.querySelector('#active-topic');
  if (topicEl) {
    topicEl.textContent = getActiveTopic();
  }

  const badge = computeConnectionBadge();
  const badgeEl = document.querySelector('#conn-badge');
  badgeEl.dataset.tone = badge.tone;
  document.querySelector('#conn-badge-text').textContent = badge.text;

  const toggleBrokerBtn = document.querySelector('#toggle-broker-btn');
  toggleBrokerBtn.setAttribute('aria-expanded', String(state.brokerPanelOpen));
  toggleBrokerBtn.setAttribute('aria-pressed', String(state.brokerPanelOpen));
  document.querySelector('#broker-panel').hidden = !state.brokerPanelOpen;

  const switchModeBtn = document.querySelector('#switch-mode-btn');
  switchModeBtn.textContent = state.mode === 'demo' ? 'Use MQTT broker' : 'Use demo feed';

  const status = computeStatusLine(now);
  const statusBar = document.querySelector('#status-bar');
  statusBar.dataset.tone = status.tone;
  document.querySelector('#status-tag').textContent = status.tag;
  document.querySelector('#status-message').textContent = status.message;

  const demoControls = document.querySelector('#demo-controls');
  demoControls.hidden = state.mode !== 'demo';
  const pauseBtn = document.querySelector('#demo-pause-btn');
  pauseBtn.textContent = state.demoPaused ? 'Resume' : 'Pause';

  document.querySelector('#soil-panel').innerHTML = renderSoilPanel(latest, previous);
  document.querySelector('#light-panel').innerHTML = renderLightPanel(latest, previous);
  document.querySelector('#sheet-footer').innerHTML = renderSheetFooter(latest, now);

  const count = state.history.length;
  document.querySelector('#history-count').textContent =
    count === 1 ? '1 packet' : `${count} packets`;
  document.querySelector('#history-body').innerHTML = renderHistoryRows();
}

// Initial boot: render UI and start clearly-labeled demo feed
state.history = demoFeed.seedHistory();
renderShell();
demoFeed.start();

// Refresh elapsed-time ticker and stale detection every second
window.setInterval(() => {
  updateLiveRegions();
}, 1000);
