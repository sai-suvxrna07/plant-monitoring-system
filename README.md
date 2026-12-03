# Plant Monitoring System (ESP8266 + MQTT)

This is a reconstruction of my self-funded Grade 11 computer technology final project, built end to end around an ESP8266 Wi-Fi board, a soil moisture sensor, an LDR light sensor, and a custom Mosquitto MQTT broker.

Originally, the project had a companion Android app that was up on Google Play for about a month. That app is no longer maintained, so this repository pairs the ESP8266 C++ firmware with a small local web dashboard you can run in a browser today. The web app is a local replacement for viewing telemetry, not the original Play Store app.

The hardware layout follows the standard NodeMCU ESP8266 analog soil-sensor + dry-LED pattern (see [Smart Plant Monitor with ESP8266 on Hackster](https://www.hackster.io/varunprasadeng/smart-plant-monitor-with-esp8266-kiwisiot-c481d3) for a similar board setup), adapted here to read an LDR alongside the soil sensor over `A0` and publish JSON directly to a self-hosted Mosquitto broker instead of a hosted IoT platform.

## Repository layout

- `firmware/` — ESP8266 Arduino C++ sketch (`ESP8266WiFi` + `PubSubClient`), PlatformIO config, wiring notes, and `config.h.example`
- `broker/` — Docker Compose setup for Eclipse Mosquitto with password authentication and WebSocket support
- `web/` — Vite + vanilla JS dashboard with a built-in demo feed and live MQTT-over-WebSocket client

## 1. Flash the ESP8266 (`firmware/`)

Create your local credentials header from the template (ignored by git):

```bash
cp firmware/include/config.h.example firmware/include/config.h
```

Edit `firmware/include/config.h` with your 2.4 GHz Wi-Fi credentials, Mosquitto IP/username/password, and calibrated `SOIL_DRY_RAW` / `SOIL_WET_RAW` values.

With PlatformIO:

```bash
cd firmware
pio run -t upload
pio device monitor
```

Arduino IDE instructions and the full `A0` diode-multiplexing wiring table (soil sensor on `D1`, LDR on `D2`, dry-soil LED on `D5`) are in [`firmware/README.md`](firmware/README.md).

## 2. Run Mosquitto (`broker/`)

Create a local password file (not committed) and start the broker:

```bash
cd broker
docker run --rm -v "$PWD/mosquitto/config:/mosquitto/config" eclipse-mosquitto:2 \
  mosquitto_passwd -c -b /mosquitto/config/passwd plant-node YOUR_PASSWORD
docker compose up -d
```

Mosquitto listens on `1883` (TCP for the ESP8266) and `9001` (WebSockets for the browser).

Note on security: the original Grade 11 deployment sat behind a network firewall in front of the broker. This Docker Compose file is for local or LAN use only and does not include a production firewall or TLS certificates. See [`broker/README.md`](broker/README.md) for a `mosquitto_pub` test command.

## 3. Open the dashboard (`web/`)

```bash
cd web
npm install
npm run dev
```

Open the local URL Vite prints (default `http://127.0.0.1:5173`).

- The page starts in **Demo feed** mode with clearly labeled simulated readings so you can inspect the interface without running a broker or flashing hardware.
- Click **Broker settings** (or **Use MQTT broker**) to enter your Mosquitto host, WebSocket port (`9001`), username, password, and topic (`plant/bench/telemetry`). Host, port, username, and topic are saved in `localStorage`; the password stays in memory for the current tab only.
