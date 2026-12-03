import mqtt from 'mqtt';
import { parseTelemetryPayload } from './telemetry.js';

export function buildBrokerUrl(config) {
  const protocol = config.protocol === 'wss' ? 'wss' : 'ws';
  const host = String(config.host || '').trim() || 'localhost';
  const port = String(config.port || '').trim() || '9001';
  return `${protocol}://${host}:${port}`;
}

export function createMqttController({ onStatus, onReading, onPayloadError }) {
  let client = null;
  let activeUrl = '';
  let activeTopic = '';
  let manualDisconnect = false;

  function disconnect() {
    manualDisconnect = true;
    if (client) {
      const prev = client;
      client = null;
      try {
        prev.removeAllListeners();
        prev.end(true);
      } catch {
        // Ignore teardown errors.
      }
    }
    onStatus({ state: 'disconnected', url: activeUrl, topic: activeTopic, error: '' });
  }

  function connect(config, password = '') {
    disconnect();
    manualDisconnect = false;

    activeUrl = buildBrokerUrl(config);
    activeTopic = String(config.topic || '').trim() || 'plant/bench/telemetry';

    let hasConnected = false;
    let hadError = false;

    onStatus({
      state: 'connecting',
      url: activeUrl,
      topic: activeTopic,
      error: ''
    });

    const options = {
      clientId: `plant-web-${Math.random().toString(16).slice(2, 8)}`,
      clean: true,
      connectTimeout: 6000,
      reconnectPeriod: 0
    };

    if (config.username) {
      options.username = config.username;
      options.password = password;
    }

    try {
      client = mqtt.connect(activeUrl, options);
    } catch (err) {
      onStatus({
        state: 'error',
        url: activeUrl,
        topic: activeTopic,
        error: err instanceof Error ? err.message : 'Unable to open WebSocket.'
      });
      return;
    }

    const currentClient = client;

    currentClient.on('connect', () => {
      if (client !== currentClient) return;
      hasConnected = true;
      currentClient.subscribe(activeTopic, { qos: 0 }, (err) => {
        if (client !== currentClient) return;
        if (err) {
          hadError = true;
          onStatus({
            state: 'error',
            url: activeUrl,
            topic: activeTopic,
            error: `Subscribe failed for ${activeTopic}: ${err.message}`
          });
          return;
        }
        onStatus({
          state: 'connected',
          url: activeUrl,
          topic: activeTopic,
          error: ''
        });
      });
    });

    currentClient.on('message', (_topic, message) => {
      if (client !== currentClient) return;
      const text = typeof message === 'string' ? message : message.toString();
      const parsed = parseTelemetryPayload(text, 'mqtt', Date.now());
      if (parsed.error) {
        onPayloadError(parsed.error);
        return;
      }
      onReading(parsed.reading);
    });

    currentClient.on('error', (err) => {
      if (client !== currentClient) return;
      hadError = true;
      const msg =
        err && err.message ? err.message : 'WebSocket connection refused or timed out.';
      onStatus({
        state: 'error',
        url: activeUrl,
        topic: activeTopic,
        error: msg
      });
      try {
        currentClient.end(true);
      } catch {
        // Ignore teardown errors.
      }
      client = null;
    });

    currentClient.on('close', () => {
      if (client !== currentClient) return;
      client = null;
      if (manualDisconnect || hadError) {
        return;
      }
      if (!hasConnected) {
        onStatus({
          state: 'error',
          url: activeUrl,
          topic: activeTopic,
          error: 'WebSocket connection refused or timed out.'
        });
        return;
      }
      onStatus({
        state: 'error',
        url: activeUrl,
        topic: activeTopic,
        error: 'Broker closed the connection unexpectedly.'
      });
    });
  }

  return {
    connect,
    disconnect
  };
}
