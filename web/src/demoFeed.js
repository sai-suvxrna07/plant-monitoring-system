import { DEFAULT_PLANT_NAME, RANGES } from './config.js';

const SOIL_DRY_RAW = 820;
const SOIL_WET_RAW = 340;
const LDR_DARK_RAW = 40;
const LDR_BRIGHT_RAW = 920;
const LDR_MAX_LUX = 1500;

function soilPctToRaw(pct) {
  const clamped = Math.max(0, Math.min(100, pct));
  return Math.round(SOIL_DRY_RAW - (clamped / 100) * (SOIL_DRY_RAW - SOIL_WET_RAW));
}

function luxToLdrRaw(lux) {
  const norm = Math.sqrt(Math.max(0, Math.min(LDR_MAX_LUX, lux)) / LDR_MAX_LUX);
  return Math.round(LDR_DARK_RAW + norm * (LDR_BRIGHT_RAW - LDR_DARK_RAW));
}

// Deterministic, realistic indoor bench fern curve (mild drying drift + passing clouds)
const SEED_SEQUENCE = [
  { offsetSec: 150, soilPct: 50.8, lightLux: 455, rssiDbm: -57 },
  { offsetSec: 120, soilPct: 50.1, lightLux: 438, rssiDbm: -58 },
  { offsetSec: 90, soilPct: 49.6, lightLux: 470, rssiDbm: -58 },
  { offsetSec: 60, soilPct: 49.0, lightLux: 422, rssiDbm: -59 },
  { offsetSec: 30, soilPct: 48.6, lightLux: 405, rssiDbm: -58 },
  { offsetSec: 2, soilPct: 48.2, lightLux: 428, rssiDbm: -58 }
];

const STREAM_STEPS = [
  { soilPct: 47.9, lightLux: 440, rssiDbm: -58 },
  { soilPct: 47.5, lightLux: 462, rssiDbm: -57 },
  { soilPct: 47.2, lightLux: 430, rssiDbm: -59 },
  { soilPct: 46.8, lightLux: 398, rssiDbm: -58 },
  { soilPct: 46.4, lightLux: 415, rssiDbm: -58 },
  { soilPct: 46.0, lightLux: 452, rssiDbm: -57 },
  { soilPct: 45.6, lightLux: 474, rssiDbm: -58 },
  { soilPct: 45.2, lightLux: 436, rssiDbm: -59 }
];

function makeReading(sample, receivedAt, uptimeSec) {
  const soilPct = Math.round(sample.soilPct * 10) / 10;
  const lightLux = Math.round(sample.lightLux);
  return {
    plant: DEFAULT_PLANT_NAME,
    soilPct,
    soilRaw: soilPctToRaw(soilPct),
    lightLux,
    lightRaw: luxToLdrRaw(lightLux),
    dryAlert: soilPct < RANGES.soil.dryBelow,
    uptimeSec,
    rssiDbm: sample.rssiDbm,
    source: 'demo',
    receivedAt
  };
}

export function createDemoFeed({ onReading, intervalMs = 4500 }) {
  let timerId = null;
  let stepIndex = 0;
  let baseUptime = 1820;
  let forceDryNext = false;
  let running = false;

  function seedHistory() {
    const now = Date.now();
    return SEED_SEQUENCE.map((item) =>
      makeReading(item, now - item.offsetSec * 1000, baseUptime - item.offsetSec)
    ).reverse();
  }

  function emitNext() {
    baseUptime += Math.round(intervalMs / 1000);
    let sample;
    if (forceDryNext) {
      forceDryNext = false;
      sample = { soilPct: 28.4, lightLux: 390, rssiDbm: -60 };
    } else {
      sample = STREAM_STEPS[stepIndex % STREAM_STEPS.length];
      stepIndex += 1;
    }
    onReading(makeReading(sample, Date.now(), baseUptime));
  }

  function start() {
    if (running) return;
    running = true;
    timerId = window.setInterval(emitNext, intervalMs);
  }

  function stop() {
    running = false;
    if (timerId !== null) {
      window.clearInterval(timerId);
      timerId = null;
    }
  }

  function triggerDryPacket() {
    forceDryNext = true;
    emitNext();
  }

  function stepOnce() {
    emitNext();
  }

  function isRunning() {
    return running;
  }

  return {
    seedHistory,
    start,
    stop,
    stepOnce,
    triggerDryPacket,
    isRunning
  };
}
