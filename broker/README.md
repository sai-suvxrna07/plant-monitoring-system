# Local Mosquitto Broker

Docker Compose configuration for Eclipse Mosquitto 2 with two listeners:

- `1883` — standard MQTT TCP (used by the ESP8266)
- `9001` — MQTT over WebSockets (used by the web dashboard in `../web`)

Anonymous access is disabled (`allow_anonymous false`), so you must create `mosquitto/config/passwd` before starting the container.

## 1. Create the password file

Run from inside `broker/`:

```bash
docker run --rm -v "$PWD/mosquitto/config:/mosquitto/config" eclipse-mosquitto:2 \
  mosquitto_passwd -c -b /mosquitto/config/passwd plant-node REPLACE_WITH_PASSWORD
```

Optionally add a separate read account for the browser dashboard:

```bash
docker run --rm -v "$PWD/mosquitto/config:/mosquitto/config" eclipse-mosquitto:2 \
  mosquitto_passwd -b /mosquitto/config/passwd dashboard REPLACE_WITH_PASSWORD
```

Fix permissions if Docker warns about world-readable password files:

```bash
chmod 0700 mosquitto/config/passwd
```

`broker/mosquitto/config/passwd` is in `.gitignore` so credentials stay local.

## 2. Start the broker

```bash
docker compose up -d
docker compose logs -f
```

## 3. Publish a test packet

You can verify the broker and dashboard without an ESP8266 plugged in:

```bash
docker compose exec mosquitto mosquitto_pub \
  -h localhost -p 1883 \
  -u plant-node -P REPLACE_WITH_PASSWORD \
  -t plant/bench/telemetry \
  -m '{"plant":"Bench fern","soil_pct":46.5,"soil_raw":551,"light_lux":430,"light_raw":625,"dry_alert":false,"uptime_s":120,"rssi_dbm":-59}'
```

## Network security note

The original Grade 11 setup ran behind a network firewall in front of the broker so the ports were not left open directly on the public internet. This Docker Compose setup does **not** ship a production firewall or TLS certificates — it exposes unencrypted MQTT (`1883`) and WebSockets (`9001`) for local or home-LAN use only. If you ever expose this broker outside a private network, put it behind a firewall and terminate TLS (`8883` / `wss://`) first.
