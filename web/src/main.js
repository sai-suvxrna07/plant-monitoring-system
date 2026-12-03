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

function renderShell() {
  const cfg = state.brokerConfig;
  root.innerHTML = `
    <main class="shell">
      <header class="topbar">
        <div class="plant-ident">
          <h1 class="plant-name" id="plant-name">${escapeHtml(DEFAULT_PLANT_NAME)}</h1>
          <span class="plant-topic mono" id="active-topic">${escapeHtml(getActiveTopic())}</span>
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

      <section class="history-section" aria-label="Recent readings">
        <div class="history-header">
          <div class="history-title-group">
            <h2 class="history-title">Recent readings</h2>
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
        <span>Local reconstruction dashboard for the ESP8266 soil &amp; light MQTT node.</span>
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

  // Save config fields on change even before clicking Connect
  for (const id of ['#cfg-protocol', '#cfg-host', '#cfg-port', '#cfg-username', '#cfg-topic']) {
    document.querySelector(id).addEventListener('change', () => {
      const { config } = readFormConfig();
      state.brokerConfig = saveBrokerConfig(config);
      updateLiveRegions();
    });
  }
}

function renderSoilPanel(latest, previous) {
  if (!latest) {
    return `
      <div class="sensor-header">
        <h2 class="sensor-title">Soil moisture</h2>
        <span class="sensor-state">No data</span>
      </div>
      <div class="reading-figure">
        <span class="reading-value">—</span>
        <span class="reading-unit">%</span>
      </div>
      <div class="meter-wrap">
        <div class="meter-track">
          <div class="meter-target" style="left: 35%; width: 35%;"></div>
        </div>
        <div class="meter-ticks">
          <span>0%</span><span>35% floor</span><span>70%</span><span>100%</span>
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
  const fillWidth = Math.max(0, Math.min(100, latest.soilPct));
  const delta = formatDelta(latest.soilPct, previous ? previous.soilPct : null, '%', 1);

  return `
    <div class="sensor-header">
      <h2 class="sensor-title">Soil moisture</h2>
      <span class="sensor-state" data-tone="${soil.tone}">${soil.label}</span>
    </div>
    <div class="reading-figure">
      <span class="reading-value" data-tone="${soil.tone}">${latest.soilPct.toFixed(1)}</span>
      <span class="reading-unit">%</span>
    </div>
    <div class="meter-wrap">
      <div class="meter-track">
        <div class="meter-target" style="left: 35%; width: 35%;"></div>
        <div class="meter-fill" data-tone="${soil.tone}" style="width: ${fillWidth}%;"></div>
      </div>
      <div class="meter-ticks">
        <span>0%</span><span>35% floor</span><span>70%</span><span>100%</span>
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
  const maxLux = RANGES.light.max;
  const targetLeft = (RANGES.light.lowBelow / maxLux) * 100;
  const targetWidth = ((RANGES.light.brightAbove - RANGES.light.lowBelow) / maxLux) * 100;

  if (!latest) {
    return `
      <div class="sensor-header">
        <h2 class="sensor-title">Ambient light</h2>
        <span class="sensor-state">No data</span>
      </div>
      <div class="reading-figure">
        <span class="reading-value">—</span>
        <span class="reading-unit">lx</span>
      </div>
      <div class="meter-wrap">
        <div class="meter-track">
          <div class="meter-target" style="left: ${targetLeft.toFixed(1)}%; width: ${targetWidth.toFixed(1)}%;"></div>
        </div>
        <div class="meter-ticks">
          <span>0 lx</span><span>250 lx</span><span>1200 lx</span><span>1500+ lx</span>
        </div>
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
  const fillWidth = Math.max(0, Math.min(100, (latest.lightLux / maxLux) * 100));
  const delta = formatDelta(latest.lightLux, previous ? previous.lightLux : null, ' lx', 0);

  return `
    <div class="sensor-header">
      <h2 class="sensor-title">Ambient light</h2>
      <span class="sensor-state" data-tone="${light.tone}">${light.label}</span>
    </div>
    <div class="reading-figure">
      <span class="reading-value" data-tone="${light.tone}">${latest.lightLux}</span>
      <span class="reading-unit">lx</span>
    </div>
    <div class="meter-wrap">
      <div class="meter-track">
        <div class="meter-target" style="left: ${targetLeft.toFixed(1)}%; width: ${targetWidth.toFixed(1)}%;"></div>
        <div class="meter-fill" data-tone="${light.tone}" style="width: ${fillWidth.toFixed(1)}%;"></div>
      </div>
      <div class="meter-ticks">
        <span>0 lx</span><span>250 lx</span><span>1200 lx</span><span>1500+ lx</span>
      </div>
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
          <td class="mono">${formatClockTime(entry.receivedAt)}</td>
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
    count === 1 ? '1 packet · newest first' : `${count} packets · newest first`;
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
