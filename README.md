# Plant Monitoring System

An end-to-end ESP8266 plant monitor that reads soil moisture and ambient light, drives a local dry-soil indicator LED, publishes JSON telemetry over MQTT to a self-hosted Mosquitto broker behind a Linux `nftables` firewall, and displays readings in a local web dashboard. The firmware multiplexes both analog sensors onto the ESP8266's single `A0` pin using GPIO power switching (`D1` and `D2`) and `1N4148` diodes, while the web app connects over MQTT WebSockets or runs on a built-in simulated demo feed when no hardware or broker is attached.

![Plant Monitoring System web dashboard showing the simulated demo feed](docs/screenshots/dashboard-demo.png)

*Screenshot of the web dashboard running on its built-in simulated demo feed (no live hardware or broker connected). Additional states: [dry-soil alert](docs/screenshots/dashboard-dry-alert.png), [stale/no-packets warning](docs/screenshots/dashboard-stale.png), [broker settings panel](docs/screenshots/dashboard-broker-settings.png), and [mobile layout](docs/screenshots/dashboard-mobile.png).*

## Architecture

```text
+-----------------------------------+
| NodeMCU ESP8266 (ESP-12E)         |
|  - Soil probe (D1 -> A0)          |
|  - LDR divider (D2 -> A0)         |
|  - Dry-soil LED (D5)              |
+-----------------+-----------------+
                  | MQTT JSON (TCP :1883)
                  | user: plant-node (write plant/+/telemetry)
                  v
+-----------------------------------+
| Linux host: nftables firewall     |
|  table inet plant_broker_fw       |
|  forward/input (priority -10)     |
|  - default drop on 1883/8883,9001 |
|  - ALLOWED_CIDRS allow-list       |
|  - per-IP conn & rate limits      |
+-----------------+-----------------+
                  |
                  v
+-----------------------------------+
| Eclipse Mosquitto 2 (Docker)      |
|  - allow_anonymous false          |
|  - password file + topic ACLs     |
+-----------------+-----------------+
                  | MQTT over WebSockets (TCP :9001)
                  | user: dashboard (read plant/+/telemetry)
                  v
+-----------------------------------+
| Local Web Dashboard (Vite + JS)   |
|  - Live MQTT view + demo feed     |
|  - Dry/low-light/stale alerts     |
+-----------------------------------+
```

## What's in the repo

| Path | What it contains |
| --- | --- |
| [`firmware/`](firmware/README.md) | ESP8266 Arduino C++ sketch (`ESP8266WiFi` + `PubSubClient`), PlatformIO config, `A0` multiplexing wiring table, and `config.h.example` |
| [`broker/`](broker/README.md) | Docker Compose setup for Eclipse Mosquitto 2 with `allow_anonymous false`, password auth template, and topic ACLs (`mosquitto/config/acl`) |
| `broker/firewall/` | Reversible, idempotent Linux `nftables` scripts (`apply.sh`, `remove.sh`, `firewall.env.example`) and a network-namespace test script (`test.sh`) |
| `web/` | Vite + vanilla JS botanical field-sheet dashboard (soil-core column, sun-arc dial, ruled field log, MQTT-over-WebSocket client, and simulated demo feed) with CC0 fern backdrop in `web/public/` |
| `docs/screenshots/` | Headless Chrome captures of the running dashboard in demo, dry-alert, stale, broker-settings, and mobile views |

## Firewall and broker security

Docker's published ports bypass standard host `INPUT` firewall rules by inserting `PREROUTING` DNAT and `FORWARD` accept rules. `broker/firewall/apply.sh` addresses that on Linux by loading an isolated `nftables` table (`inet plant_broker_fw`) with `forward` and `input` hooks at `priority filter - 10` — after Docker's DNAT and before Docker's `FORWARD` / `DOCKER` accept rules (the `nftables` equivalent of `DOCKER-USER`).

- **Packet filtering:** default drop on the MQTT port (`1883` or `8883`) and WebSocket port (`9001`), explicit source allow-list via `ALLOWED_CIDRS` in `broker/firewall/firewall.env`, per-source concurrent connection cap (`MAX_CONNS_PER_IP`), per-source new-connection rate limit (`NEW_CONN_RATE` / `NEW_CONN_BURST`), invalid TCP packet drops, and rate-limited kernel logging.
- **Broker auth and ACLs:** `allow_anonymous false`, separate credentials in local `passwd`, and `mosquitto/config/acl` restricting `plant-node` to `write` on `plant/+/telemetry` and `dashboard` to `read` on `plant/+/telemetry`.
- **Verification:** `sudo ./broker/firewall/test.sh` tests the real `apply.sh` and `remove.sh` scripts inside isolated Linux network namespaces with simulated Docker DNAT + `FORWARD` rules (9/9 checks passing: syntax for 1883/8883/9001, idempotent reload, allowed traffic, non-allowed drops, stray TCP ACK drops, concurrent connection cap, burst rate limit, drop logging counter, and clean removal).
- **Limits:** this setup does **not** include TLS certificates (traffic on `1883`/`9001` is plaintext unless you configure `8883`/`wss://` yourself), is not a managed WAF, and requires a Linux host with `nftables` (it does not apply to Docker Desktop on macOS or Windows).

## Background

This is a reconstruction of my self-funded Grade 11 computer technology final project. The original build ran behind its own firewall in front of its own MQTT server and had a companion Android app on Google Play for about a month; that app is no longer maintained, so this repo pairs the ESP8266 firmware with a Dockerized Mosquitto broker, Linux `nftables` firewall scripts, and a local web dashboard.

## Run it

Detailed wiring, calibration, and broker options are in [`firmware/README.md`](firmware/README.md) and [`broker/README.md`](broker/README.md).

```bash
# 1. Start the dashboard (opens on the simulated demo feed at http://127.0.0.1:5173)
cd web && npm install && npm run dev

# 2. Create Mosquitto accounts and start the broker (from broker/)
cd ../broker
docker run --rm -v "$PWD/mosquitto/config:/mosquitto/config" eclipse-mosquitto:2 \
  mosquitto_passwd -c -b /mosquitto/config/passwd plant-node YOUR_NODE_PASSWORD
docker run --rm -v "$PWD/mosquitto/config:/mosquitto/config" eclipse-mosquitto:2 \
  mosquitto_passwd -b /mosquitto/config/passwd dashboard YOUR_DASHBOARD_PASSWORD
chmod 0700 mosquitto/config/passwd mosquitto/config/acl
docker compose up -d

# 3. Apply the Linux host firewall (from broker/)
cp firewall/firewall.env.example firewall/firewall.env   # edit ALLOWED_CIDRS first
sudo ./firewall/apply.sh

# 4. Configure and flash the ESP8266 (from firmware/)
cd ../firmware
cp include/config.h.example include/config.h             # add Wi-Fi + MQTT credentials
pio run -t upload
```

## Credits

- Background fern photograph (`web/public/fern-bg.jpg` and mobile crop `web/public/fern-bg-mobile.jpg`): **Annie Spratt**, via [Wikimedia Commons (`File:Ferns (Unsplash C2p1VDKNqqk).jpg`)](https://commons.wikimedia.org/wiki/File:Ferns_(Unsplash_C2p1VDKNqqk).jpg), licensed under [CC0 1.0 Universal Public Domain Dedication](https://creativecommons.org/publicdomain/zero/1.0/deed.en).
