#include <Arduino.h>
#include <ESP8266WiFi.h>
#include <PubSubClient.h>
#include "config.h"

namespace {

constexpr uint8_t kSampleCount = 8;
constexpr uint16_t kSettleMs = 40;
constexpr uint16_t kSampleDelayMs = 5;
constexpr uint32_t kMqttRetryMs = 5000;
constexpr uint32_t kWifiRetryMs = 10000;

WiFiClient wifiClient;
PubSubClient mqttClient(wifiClient);

unsigned long lastPublishMs = 0;
unsigned long lastMqttAttemptMs = 0;
unsigned long lastWifiAttemptMs = 0;

int readMultiplexedChannel(uint8_t powerPin) {
  digitalWrite(PIN_SOIL_POWER, LOW);
  digitalWrite(PIN_LDR_POWER, LOW);

  digitalWrite(powerPin, HIGH);
  delay(kSettleMs);

  long sum = 0;
  for (uint8_t i = 0; i < kSampleCount; ++i) {
    sum += analogRead(PIN_ADC);
    delay(kSampleDelayMs);
  }

  digitalWrite(powerPin, LOW);
  return static_cast<int>(sum / kSampleCount);
}

float soilRawToPercent(int raw) {
  if (SOIL_DRY_RAW == SOIL_WET_RAW) {
    return 0.0f;
  }
  float pct = 100.0f * static_cast<float>(SOIL_DRY_RAW - raw) /
              static_cast<float>(SOIL_DRY_RAW - SOIL_WET_RAW);
  if (pct < 0.0f) return 0.0f;
  if (pct > 100.0f) return 100.0f;
  return pct;
}

float ldrRawToApproxLux(int raw) {
  if (LDR_BRIGHT_RAW <= LDR_DARK_RAW) {
    return 0.0f;
  }
  float norm = static_cast<float>(raw - LDR_DARK_RAW) /
               static_cast<float>(LDR_BRIGHT_RAW - LDR_DARK_RAW);
  if (norm < 0.0f) norm = 0.0f;
  if (norm > 1.0f) norm = 1.0f;
  // LDR voltage dividers compress at the top end; squaring gives a closer
  // indoor-bench curve than a straight linear map. Still approximate.
  return norm * norm * LDR_MAX_LUX;
}

void ensureWifiConnected() {
  if (WiFi.status() == WL_CONNECTED) {
    return;
  }

  unsigned long now = millis();
  if (lastWifiAttemptMs != 0 && (now - lastWifiAttemptMs) < kWifiRetryMs) {
    return;
  }
  lastWifiAttemptMs = now;

  Serial.print("[wifi] connecting to ");
  Serial.println(WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
}

void ensureMqttConnected() {
  if (WiFi.status() != WL_CONNECTED || mqttClient.connected()) {
    return;
  }

  unsigned long now = millis();
  if (lastMqttAttemptMs != 0 && (now - lastMqttAttemptMs) < kMqttRetryMs) {
    return;
  }
  lastMqttAttemptMs = now;

  Serial.print("[mqtt] connecting to ");
  Serial.print(MQTT_HOST);
  Serial.print(":");
  Serial.println(MQTT_PORT);

  bool ok = mqttClient.connect(MQTT_CLIENT_ID, MQTT_USERNAME, MQTT_PASSWORD);
  if (ok) {
    Serial.println("[mqtt] connected");
  } else {
    Serial.print("[mqtt] failed, rc=");
    Serial.println(mqttClient.state());
  }
}

void publishReading() {
  int soilRaw = readMultiplexedChannel(PIN_SOIL_POWER);
  int lightRaw = readMultiplexedChannel(PIN_LDR_POWER);

  float soilPct = soilRawToPercent(soilRaw);
  float lightLux = ldrRawToApproxLux(lightRaw);
  bool dryAlert = soilPct < SOIL_DRY_PCT_THRESHOLD;

  digitalWrite(PIN_DRY_LED, dryAlert ? HIGH : LOW);

  unsigned long uptimeSec = millis() / 1000UL;
  long rssi = (WiFi.status() == WL_CONNECTED) ? WiFi.RSSI() : 0;

  char payload[256];
  int len = snprintf(
      payload,
      sizeof(payload),
      "{\"plant\":\"%s\",\"soil_pct\":%.1f,\"soil_raw\":%d,"
      "\"light_lux\":%.0f,\"light_raw\":%d,\"dry_alert\":%s,"
      "\"uptime_s\":%lu,\"rssi_dbm\":%ld}",
      PLANT_NAME,
      soilPct,
      soilRaw,
      lightLux,
      lightRaw,
      dryAlert ? "true" : "false",
      uptimeSec,
      rssi);

  if (len <= 0 || static_cast<size_t>(len) >= sizeof(payload)) {
    Serial.println("[telemetry] payload buffer overflow");
    return;
  }

  Serial.println(payload);

  if (mqttClient.connected()) {
    bool sent = mqttClient.publish(MQTT_TOPIC, payload, true);
    if (!sent) {
      Serial.println("[mqtt] publish failed");
    }
  }
}

}  // namespace

void setup() {
  Serial.begin(115200);
  delay(200);

  pinMode(PIN_SOIL_POWER, OUTPUT);
  pinMode(PIN_LDR_POWER, OUTPUT);
  pinMode(PIN_DRY_LED, OUTPUT);

  digitalWrite(PIN_SOIL_POWER, LOW);
  digitalWrite(PIN_LDR_POWER, LOW);
  digitalWrite(PIN_DRY_LED, LOW);

  mqttClient.setServer(MQTT_HOST, MQTT_PORT);
  mqttClient.setBufferSize(384);

  ensureWifiConnected();
}

void loop() {
  ensureWifiConnected();
  ensureMqttConnected();

  if (mqttClient.connected()) {
    mqttClient.loop();
  }

  unsigned long now = millis();
  if (lastPublishMs == 0 || (now - lastPublishMs) >= PUBLISH_INTERVAL_MS) {
    lastPublishMs = now;
    publishReading();
  }
}
