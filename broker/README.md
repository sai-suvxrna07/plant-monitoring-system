# Mosquitto Broker & Linux Firewall

Docker Compose setup for Eclipse Mosquitto 2 with password authentication, topic ACLs, and an nftables firewall for Linux hosts.

Listeners:

- `1883` — MQTT over TCP (ESP8266 sensor node)
- `9001` — MQTT over WebSockets (web dashboard in `../web`)

Anonymous access is disabled (`allow_anonymous false`). You must create `mosquitto/config/passwd` before starting the container.

## 1. Create the password file

Run from inside `broker/`:

```bash
docker run --rm -v "$PWD/mosquitto/config:/mosquitto/config" eclipse-mosquitto:2 \
  mosquitto_passwd -c -b /mosquitto/config/passwd plant-node REPLACE_WITH_PASSWORD
docker run --rm -v "$PWD/mosquitto/config:/mosquitto/config" eclipse-mosquitto:2 \
  mosquitto_passwd -b /mosquitto/config/passwd dashboard REPLACE_WITH_PASSWORD
chmod 0700 mosquitto/config/passwd mosquitto/config/acl
```

`broker/mosquitto/config/passwd` is in `.gitignore` so credentials stay local.

### Topic ACLs (`mosquitto/config/acl`)

`mosquitto.conf` enforces `acl_file /mosquitto/config/acl` alongside `allow_anonymous false`:

- `plant-node` — `topic write plant/+/telemetry` (publish only, cannot subscribe or publish outside `plant/+/telemetry`)
- `dashboard` — `topic read plant/+/telemetry` (subscribe only, cannot publish)

Any topic not listed in `mosquitto/config/acl` is denied by default.

## 2. Start the broker

```bash
docker compose up -d
docker compose logs -f
```

## 3. Apply the Linux firewall (`firewall/`)

Docker publishes ports by inserting `PREROUTING` DNAT and `FORWARD` accept rules that bypass standard host `INPUT` firewall rules. `broker/firewall/apply.sh` loads an isolated `nftables` table (`inet plant_broker_fw`) with `forward` and `input` chains at `priority filter - 10` — after Docker's DNAT and before Docker's `FORWARD` / `DOCKER` accept rules (the `nftables` equivalent of `DOCKER-USER`).

Apply in three steps from `broker/`:

```bash
cp firewall/firewall.env.example firewall/firewall.env
# Edit firewall/firewall.env and set ALLOWED_CIDRS to your LAN subnet or device IPs
sudo ./firewall/apply.sh
```

Remove cleanly at any time (idempotent; leaves Docker's chains and other host rules untouched):

```bash
sudo ./firewall/remove.sh
```

Inspect active rules and drop counters:

```bash
sudo nft list table inet plant_broker_fw
```

### What the firewall enforces

- Default drop on the configured MQTT port (`1883` or `8883`) and WebSocket port (`9001`), including UDP on those ports.
- Source allow-list from `ALLOWED_CIDRS` in `firewall/firewall.env` (supports IPv4 and IPv6 CIDRs; `firewall.env` is gitignored).
- Per-source concurrent TCP connection cap (`MAX_CONNS_PER_IP`, default `10`).
- Per-source new TCP connection rate limit (`NEW_CONN_RATE` and `NEW_CONN_BURST`, default `5/second` burst `10`).
- Drops invalid packets (`ct state invalid` and new TCP packets without a pure `SYN` flag).
- Rate-limited kernel logging of dropped packets (`LOG_RATE` / `LOG_BURST`, visible in `dmesg` or `journalctl -k` with prefix `plant-broker-fw drop:`).
- Atomic, idempotent reload on repeated `apply.sh` runs and clean removal with `remove.sh`.

### What it does not do

- It does **not** add TLS. Traffic on `1883` and `9001` is unencrypted unless you add TLS certificates to Mosquitto and switch to `8883` / `wss://`.
- It is **not** a managed WAF or upstream DDoS mitigation service; it filters packets at L3/L4 on the Linux host running Docker.
- It requires a **Linux host** with `nftables`. It does not work on Docker Desktop for macOS or Windows because Docker runs inside a separate Linux VM there.
- The original Grade 11 project ran behind its own firewall in front of its own MQTT server; this repository is a reconstruction using Docker Compose, Mosquitto ACLs, and `nftables`.

## 4. Verify the firewall and broker

Run the self-contained firewall verification script on a Linux host (creates temporary network namespaces with simulated Docker DNAT + `FORWARD` rules and cleans them up on exit without touching host rules):

```bash
sudo ./firewall/test.sh
```

Actual output summary from `sudo ./firewall/test.sh` on Linux 6.12 (`nftables` 1.0.9):

```text
[PASS] Rules parse cleanly with nft -c for MQTT 1883 and 8883 + WS 9001
[PASS] apply.sh loads table atomically and is idempotent on repeat run
[PASS] Allowed source (10.200.0.10) reaches forwarded ports 1883 and 9001
[PASS] Non-allowed source (10.201.0.10) dropped on 1883 and 9001 (drop_not_allowed=2 packets)
[PASS] Invalid stray TCP ACK from allowed source dropped (drop_invalid=1 packets)
[PASS] Per-source conn limit enforced: 3/3 allowed, 4th dropped (drop_connlimit=1 packets)
[PASS] Per-source rate limit enforced: burst of 12 -> 3 allowed, 9 dropped (drop_ratelimit=9 packets)
[PASS] Rate-limited log_and_drop chain active and counting drops (9 packets in final phase)
[PASS] remove.sh cleanly deletes table (idempotent) and restores prior reachability
=== Summary: 9 passed, 0 failed ===
```

Publish a test packet through the running Compose broker:

```bash
docker compose exec mosquitto mosquitto_pub \
  -h localhost -p 1883 \
  -u plant-node -P REPLACE_WITH_PASSWORD \
  -t plant/bench/telemetry \
  -m '{"plant":"Bench fern","soil_pct":46.5,"soil_raw":551,"light_lux":430,"light_raw":625,"dry_alert":false,"uptime_s":120,"rssi_dbm":-59}'
```
