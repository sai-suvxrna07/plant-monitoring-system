import { DEFAULT_PLANT_NAME, RANGES, STALE_THRESHOLD_MS } from './config.js';

function toFiniteNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const num = Number(value);
    if (Number.isFinite(num)) return num;
  }
  return null;
}

export function parseTelemetryPayload(rawText, source, receivedAt = Date.now()) {
  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    return { error: 'Received non-JSON payload.' };
  }

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { error: 'Payload must be a JSON object.' };
  }

  const soilPct = toFiniteNumber(data.soil_pct ?? data.soil ?? data.moisture);
  const lightLux = toFiniteNumber(data.light_lux ?? data.light ?? data.lux);

  if (soilPct === null || lightLux === null) {
    return {
      error: 'Payload must include numeric soil_pct and light_lux fields.'
    };
  }

  const soilRaw = toFiniteNumber(data.soil_raw);
  const lightRaw = toFiniteNumber(data.light_raw);
  const uptimeSec = toFiniteNumber(data.uptime_s);
  const rssiDbm = toFiniteNumber(data.rssi_dbm);

  const clampedSoil = Math.max(0, Math.min(100, soilPct));
  const clampedLight = Math.max(0, lightLux);
  const dryAlert =
    typeof data.dry_alert === 'boolean'
      ? data.dry_alert
      : clampedSoil < RANGES.soil.dryBelow;

  const plant =
    typeof data.plant === 'string' && data.plant.trim()
      ? data.plant.trim()
      : DEFAULT_PLANT_NAME;

  return {
    reading: {
      plant,
      soilPct: Math.round(clampedSoil * 10) / 10,
      soilRaw: soilRaw !== null ? Math.round(soilRaw) : null,
      lightLux: Math.round(clampedLight),
      lightRaw: lightRaw !== null ? Math.round(lightRaw) : null,
      dryAlert,
      uptimeSec: uptimeSec !== null ? Math.max(0, Math.round(uptimeSec)) : null,
      rssiDbm: rssiDbm !== null ? Math.round(rssiDbm) : null,
      source,
      receivedAt
    }
  };
}

export function classifySoil(soilPct) {
  if (soilPct < RANGES.soil.dryBelow) {
    return { key: 'dry', label: 'Dry', tone: 'warn' };
  }
  if (soilPct > RANGES.soil.wetAbove) {
    return { key: 'wet', label: 'Saturated', tone: 'ok' };
  }
  return { key: 'ok', label: 'In range', tone: 'ok' };
}

export function classifyLight(lightLux) {
  if (lightLux < RANGES.light.lowBelow) {
    return { key: 'low', label: 'Low light', band: 'Dim', tone: 'warn' };
  }
  if (lightLux > RANGES.light.brightAbove) {
    return { key: 'bright', label: 'Direct sun', band: 'Direct sun', tone: 'ok' };
  }
  return { key: 'ok', label: 'In range', band: 'Indirect bright', tone: 'ok' };
}

export function classifyReading(reading) {
  const soil = classifySoil(reading.soilPct);
  const light = classifyLight(reading.lightLux);

  if (soil.key === 'dry') {
    return { label: 'Soil dry', tone: 'warn', soil, light };
  }
  if (light.key === 'low') {
    return { label: 'Low light', tone: 'warn', soil, light };
  }
  return { label: 'In range', tone: 'ok', soil, light };
}

export function isStale(reading, now = Date.now()) {
  if (!reading) return false;
  return now - reading.receivedAt >= STALE_THRESHOLD_MS;
}

export function formatElapsed(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 60) return `${totalSec}s ago`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return `${mins}m ${secs}s ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ${mins % 60}m ago`;
}

export function formatStaleWindow(ms) {
  const mins = Math.max(2, Math.floor(ms / 60_000));
  return `${mins} minutes`;
}

export function formatClockTime(timestamp) {
  const d = new Date(timestamp);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function formatUptime(uptimeSec) {
  if (uptimeSec === null || uptimeSec === undefined) return '—';
  const hrs = Math.floor(uptimeSec / 3600);
  const mins = Math.floor((uptimeSec % 3600) / 60);
  const secs = uptimeSec % 60;
  if (hrs > 0) return `${hrs}h ${String(mins).padStart(2, '0')}m`;
  if (mins > 0) return `${mins}m ${String(secs).padStart(2, '0')}s`;
  return `${secs}s`;
}

export function formatDelta(current, previous, unit, decimals = 1) {
  if (previous === null || previous === undefined) return '—';
  const diff = current - previous;
  const rounded =
    decimals === 0 ? Math.round(diff) : Math.round(diff * 10 ** decimals) / 10 ** decimals;
  if (rounded === 0) return `0${unit}`;
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${decimals === 0 ? rounded : rounded.toFixed(decimals)}${unit}`;
}
