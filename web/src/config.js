export const STORAGE_KEY = 'plant-monitor.broker-config.v1';

export const DEFAULT_PLANT_NAME = 'Bench fern';

export const RANGES = {
  soil: {
    min: 0,
    max: 100,
    dryBelow: 35,
    wetAbove: 70,
    unit: '%'
  },
  light: {
    min: 0,
    max: 1500,
    lowBelow: 250,
    brightAbove: 1200,
    unit: 'lx'
  }
};

export const STALE_THRESHOLD_MS = 120_000; // 2 minutes
export const MAX_HISTORY = 24;

export const DEFAULT_BROKER_CONFIG = {
  protocol: 'ws',
  host: 'localhost',
  port: '9001',
  username: 'dashboard',
  topic: 'plant/bench/telemetry'
};

export function loadBrokerConfig() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_BROKER_CONFIG };
    const parsed = JSON.parse(raw);
    return {
      protocol: parsed.protocol === 'wss' ? 'wss' : 'ws',
      host: typeof parsed.host === 'string' && parsed.host.trim() ? parsed.host.trim() : DEFAULT_BROKER_CONFIG.host,
      port: typeof parsed.port === 'string' && parsed.port.trim() ? parsed.port.trim() : DEFAULT_BROKER_CONFIG.port,
      username: typeof parsed.username === 'string' ? parsed.username.trim() : DEFAULT_BROKER_CONFIG.username,
      topic: typeof parsed.topic === 'string' && parsed.topic.trim() ? parsed.topic.trim() : DEFAULT_BROKER_CONFIG.topic
    };
  } catch {
    return { ...DEFAULT_BROKER_CONFIG };
  }
}

export function saveBrokerConfig(config) {
  const safe = {
    protocol: config.protocol === 'wss' ? 'wss' : 'ws',
    host: String(config.host || '').trim() || DEFAULT_BROKER_CONFIG.host,
    port: String(config.port || '').trim() || DEFAULT_BROKER_CONFIG.port,
    username: String(config.username || '').trim(),
    topic: String(config.topic || '').trim() || DEFAULT_BROKER_CONFIG.topic
  };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(safe));
  } catch {
    // Ignore storage quota or private browsing errors.
  }
  return safe;
}
