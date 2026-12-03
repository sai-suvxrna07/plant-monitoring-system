#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
APPLY_SCRIPT="$SCRIPT_DIR/apply.sh"
REMOVE_SCRIPT="$SCRIPT_DIR/remove.sh"

if [[ "$EUID" -ne 0 ]]; then
  echo "error: test.sh must be run as root (use sudo)" >&2
  exit 1
fi

for cmd in ip nft python3; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "error: required command not found: $cmd" >&2
    exit 1
  fi
done

PREFIX="pbfw-$$"
NS_ROUTER="${PREFIX}-router"
NS_BROKER="${PREFIX}-broker"
NS_ALLOWED="${PREFIX}-allowed"
NS_BLOCKED="${PREFIX}-blocked"

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/plant-fw-test.XXXXXX")"
SERVER_PID=""
PASSED=0
FAILED=0

cleanup() {
  if [[ -n "$SERVER_PID" ]]; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  for ns in "$NS_ALLOWED" "$NS_BLOCKED" "$NS_BROKER" "$NS_ROUTER"; do
    ip netns del "$ns" 2>/dev/null || true
  done
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

pass() {
  PASSED=$((PASSED + 1))
  printf '[PASS] %s\n' "$1"
}

fail() {
  FAILED=$((FAILED + 1))
  printf '[FAIL] %s\n' "$1" >&2
}

get_counter_packets() {
  local counter_name="$1"
  local out
  out="$(ip netns exec "$NS_ROUTER" nft list counter inet plant_broker_fw "$counter_name" 2>/dev/null || true)"
  awk '/packets/ { for (i = 1; i <= NF; i++) if ($i == "packets") { print $(i + 1); exit } }' <<< "$out"
}

get_log_drop_packets() {
  local out
  out="$(ip netns exec "$NS_ROUTER" nft list chain inet plant_broker_fw log_and_drop 2>/dev/null || true)"
  awk '/counter packets/ { for (i = 1; i <= NF; i++) if ($i == "packets") { print $(i + 1); exit } }' <<< "$out"
}

tcp_probe() {
  local ns="$1"
  local host="$2"
  local port="$3"
  local timeout_s="${4:-1.0}"
  ip netns exec "$ns" python3 - "$host" "$port" "$timeout_s" <<'PY'
import socket, sys
host, port, timeout_s = sys.argv[1], int(sys.argv[2]), float(sys.argv[3])
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.settimeout(timeout_s)
try:
    s.connect((host, port))
    data = s.recv(64)
    s.close()
    sys.exit(0 if data.startswith(b"OK:") else 2)
except Exception:
    sys.exit(1)
PY
}

echo "=== Setting up isolated network namespaces (${PREFIX}-*) ==="
ip netns add "$NS_ROUTER"
ip netns add "$NS_BROKER"
ip netns add "$NS_ALLOWED"
ip netns add "$NS_BLOCKED"

# Router <-> Broker (simulates Docker bridge 172.28.0.0/24)
ip link add "${PREFIX}b0" type veth peer name "${PREFIX}b1"
ip link set "${PREFIX}b0" netns "$NS_ROUTER"
ip link set "${PREFIX}b1" netns "$NS_BROKER"
ip netns exec "$NS_ROUTER" ip link set "${PREFIX}b0" name br-docker
ip netns exec "$NS_BROKER" ip link set "${PREFIX}b1" name eth0
ip netns exec "$NS_ROUTER" ip addr add 172.28.0.1/24 dev br-docker
ip netns exec "$NS_BROKER" ip addr add 172.28.0.2/24 dev eth0
ip netns exec "$NS_ROUTER" ip link set br-docker up
ip netns exec "$NS_BROKER" ip link set lo up
ip netns exec "$NS_BROKER" ip link set eth0 up
ip netns exec "$NS_BROKER" ip route add default via 172.28.0.1

# Router <-> Allowed LAN client (10.200.0.0/24)
ip link add "${PREFIX}a0" type veth peer name "${PREFIX}a1"
ip link set "${PREFIX}a0" netns "$NS_ROUTER"
ip link set "${PREFIX}a1" netns "$NS_ALLOWED"
ip netns exec "$NS_ROUTER" ip link set "${PREFIX}a0" name eth-lan
ip netns exec "$NS_ALLOWED" ip link set "${PREFIX}a1" name eth0
ip netns exec "$NS_ROUTER" ip addr add 10.200.0.1/24 dev eth-lan
ip netns exec "$NS_ALLOWED" ip addr add 10.200.0.10/24 dev eth0
ip netns exec "$NS_ROUTER" ip link set eth-lan up
ip netns exec "$NS_ALLOWED" ip link set lo up
ip netns exec "$NS_ALLOWED" ip link set eth0 up
ip netns exec "$NS_ALLOWED" ip route add default via 10.200.0.1

# Router <-> Blocked external client (10.201.0.0/24)
ip link add "${PREFIX}u0" type veth peer name "${PREFIX}u1"
ip link set "${PREFIX}u0" netns "$NS_ROUTER"
ip link set "${PREFIX}u1" netns "$NS_BLOCKED"
ip netns exec "$NS_ROUTER" ip link set "${PREFIX}u0" name eth-wan
ip netns exec "$NS_BLOCKED" ip link set "${PREFIX}u1" name eth0
ip netns exec "$NS_ROUTER" ip addr add 10.201.0.1/24 dev eth-wan
ip netns exec "$NS_BLOCKED" ip addr add 10.201.0.10/24 dev eth0
ip netns exec "$NS_ROUTER" ip link set eth-wan up
ip netns exec "$NS_BLOCKED" ip link set lo up
ip netns exec "$NS_BLOCKED" ip link set eth0 up
ip netns exec "$NS_BLOCKED" ip route add default via 10.201.0.1

ip netns exec "$NS_ROUTER" ip link set lo up
ip netns exec "$NS_ROUTER" sysctl -qw net.ipv4.ip_forward=1

# Simulate Docker's PREROUTING DNAT + filter FORWARD DOCKER accept rules
ip netns exec "$NS_ROUTER" nft -f - <<'EOF'
table ip docker_sim_nat {
    chain prerouting {
        type nat hook prerouting priority dstnat; policy accept;
        ip daddr { 10.200.0.1, 10.201.0.1 } tcp dport 1883 dnat to 172.28.0.2:1883
        ip daddr { 10.200.0.1, 10.201.0.1 } tcp dport 9001 dnat to 172.28.0.2:9001
    }
}
table ip docker_sim_filter {
    chain forward {
        type filter hook forward priority filter; policy accept;
        ip daddr 172.28.0.2 tcp dport { 1883, 9001 } accept
    }
}
EOF

# Start lightweight TCP servers on 1883 and 9001 inside the broker namespace
cat > "$TMP_DIR/broker_stub.py" <<'PY'
import socket, threading, time

def handle(conn, port):
    try:
        conn.sendall(f"OK:{port}\n".encode())
        # Keep socket open until peer closes so concurrent connection tests hold state.
        while conn.recv(64):
            pass
    except Exception:
        pass
    finally:
        conn.close()

def serve(port):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(("0.0.0.0", port))
    s.listen(64)
    while True:
        conn, _ = s.accept()
        threading.Thread(target=handle, args=(conn, port), daemon=True).start()

for p in (1883, 9001):
    threading.Thread(target=serve, args=(p,), daemon=True).start()

while True:
    time.sleep(60)
PY

ip netns exec "$NS_BROKER" python3 "$TMP_DIR/broker_stub.py" &
SERVER_PID=$!
sleep 0.3

# Env 1: normal + connlimit isolation (high rate limit, MAX_CONNS_PER_IP=3)
cat > "$TMP_DIR/fw_conn.env" <<'EOF'
MQTT_PORT=1883
WS_PORT=9001
ALLOWED_CIDRS="127.0.0.1/32,10.200.0.0/24"
MAX_CONNS_PER_IP=3
NEW_CONN_RATE="20/second"
NEW_CONN_BURST=20
LOG_RATE="10/minute"
LOG_BURST=10
LOG_PREFIX="plant-broker-fw"
DOCKER_BRIDGE="br-docker"
EOF

# Env 2: TLS port syntax check (8883)
cat > "$TMP_DIR/fw_tls.env" <<'EOF'
MQTT_PORT=8883
WS_PORT=9001
ALLOWED_CIDRS="10.200.0.0/24"
MAX_CONNS_PER_IP=10
NEW_CONN_RATE="5/second"
NEW_CONN_BURST=10
LOG_RATE="5/minute"
LOG_BURST=10
LOG_PREFIX="plant-broker-fw"
EOF

# Env 3: rate-limit isolation (NEW_CONN_RATE=2/second, burst 3, high connlimit)
cat > "$TMP_DIR/fw_rate.env" <<'EOF'
MQTT_PORT=1883
WS_PORT=9001
ALLOWED_CIDRS="127.0.0.1/32,10.200.0.0/24"
MAX_CONNS_PER_IP=50
NEW_CONN_RATE="2/second"
NEW_CONN_BURST=3
LOG_RATE="10/minute"
LOG_BURST=10
LOG_PREFIX="plant-broker-fw"
DOCKER_BRIDGE="br-docker"
EOF

echo "=== Running firewall checks ==="

# 1. Dry-run syntax checks (1883 and 8883)
if ip netns exec "$NS_ROUTER" "$APPLY_SCRIPT" --env "$TMP_DIR/fw_conn.env" --dry-run >/dev/null 2>&1 \
   && ip netns exec "$NS_ROUTER" "$APPLY_SCRIPT" --env "$TMP_DIR/fw_tls.env" --dry-run >/dev/null 2>&1; then
  pass "Rules parse cleanly with nft -c for MQTT 1883 and 8883 + WS 9001"
else
  fail "Dry-run syntax check failed"
fi

# 2. Apply and idempotent re-apply
if ip netns exec "$NS_ROUTER" "$APPLY_SCRIPT" --env "$TMP_DIR/fw_conn.env" >/dev/null \
   && ip netns exec "$NS_ROUTER" "$APPLY_SCRIPT" --env "$TMP_DIR/fw_conn.env" >/dev/null; then
  pass "apply.sh loads table atomically and is idempotent on repeat run"
else
  fail "apply.sh load or idempotent re-apply failed"
fi

# 3. Allowed source reaches MQTT (1883) and WebSocket (9001) via DNAT/forward
if tcp_probe "$NS_ALLOWED" 10.200.0.1 1883 1.5 && tcp_probe "$NS_ALLOWED" 10.200.0.1 9001 1.5; then
  pass "Allowed source (10.200.0.10) reaches forwarded ports 1883 and 9001"
else
  fail "Allowed source could not reach 1883 or 9001"
fi

# 4. Non-allowed source is dropped on both 1883 and 9001
if ! tcp_probe "$NS_BLOCKED" 10.201.0.1 1883 0.8 && ! tcp_probe "$NS_BLOCKED" 10.201.0.1 9001 0.8; then
  NOT_ALLOWED_DROPS="$(get_counter_packets drop_not_allowed)"
  if [[ "${NOT_ALLOWED_DROPS:-0}" -gt 0 ]]; then
    pass "Non-allowed source (10.201.0.10) dropped on 1883 and 9001 (drop_not_allowed=${NOT_ALLOWED_DROPS} packets)"
  else
    fail "Non-allowed source failed to connect, but drop_not_allowed counter was 0"
  fi
else
  fail "Non-allowed source unexpectedly reached 1883 or 9001"
fi

# 5. Invalid TCP packet (stray ACK without prior SYN) from allowed source is dropped
ip netns exec "$NS_ALLOWED" python3 - <<'PY'
import socket, struct

def checksum(data):
    if len(data) % 2:
        data += b'\x00'
    s = sum(struct.unpack('!%dH' % (len(data) // 2), data))
    s = (s >> 16) + (s & 0xffff)
    s += s >> 16
    return ~s & 0xffff

src_ip = socket.inet_aton('10.200.0.10')
dst_ip = socket.inet_aton('10.200.0.1')
sport, dport = 54321, 1883
seq, ack = 1000, 1
offset_res = (5 << 4)
flags = 0x10  # ACK only (no SYN, no existing connection)
window = 1024
tcp_hdr = struct.pack('!HHLLBBHHH', sport, dport, seq, ack, offset_res, flags, window, 0, 0)
pseudo = struct.pack('!4s4sBBH', src_ip, dst_ip, 0, socket.IPPROTO_TCP, len(tcp_hdr))
ck = checksum(pseudo + tcp_hdr)
tcp_hdr = struct.pack('!HHLLBBHHH', sport, dport, seq, ack, offset_res, flags, window, ck, 0)

s = socket.socket(socket.AF_INET, socket.SOCK_RAW, socket.IPPROTO_TCP)
s.sendto(tcp_hdr, ('10.200.0.1', 0))
s.close()
PY
sleep 0.1
INVALID_DROPS="$(get_counter_packets drop_invalid)"
if [[ "${INVALID_DROPS:-0}" -gt 0 ]]; then
  pass "Invalid stray TCP ACK from allowed source dropped (drop_invalid=${INVALID_DROPS} packets)"
else
  fail "Invalid TCP packet was not counted by drop_invalid"
fi

# 6. Per-source concurrent connection limit (MAX_CONNS_PER_IP=3)
CONNLIMIT_RESULT="$(ip netns exec "$NS_ALLOWED" python3 - <<'PY'
import socket
conns = []
ok = 0
blocked = 0
try:
    for i in range(4):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.settimeout(0.8)
        try:
            s.connect(("10.200.0.1", 1883))
            data = s.recv(32)
            if data.startswith(b"OK:"):
                ok += 1
                conns.append(s)
            else:
                blocked += 1
                s.close()
        except Exception:
            blocked += 1
            s.close()
finally:
    for s in conns:
        s.close()
print(f"{ok} {blocked}")
PY
)"
read -r CONN_OK CONN_BLOCKED <<< "$CONNLIMIT_RESULT"
CONNLIMIT_DROPS="$(get_counter_packets drop_connlimit)"
if [[ "$CONN_OK" -eq 3 && "$CONN_BLOCKED" -eq 1 && "${CONNLIMIT_DROPS:-0}" -gt 0 ]]; then
  pass "Per-source conn limit enforced: 3/3 allowed, 4th dropped (drop_connlimit=${CONNLIMIT_DROPS} packets)"
else
  fail "Per-source conn limit check unexpected: ok=${CONN_OK}, blocked=${CONN_BLOCKED}, counter=${CONNLIMIT_DROPS:-0}"
fi

# 7. Per-source new-connection rate limit (NEW_CONN_RATE=2/second, burst 3)
ip netns exec "$NS_ROUTER" "$APPLY_SCRIPT" --env "$TMP_DIR/fw_rate.env" >/dev/null
RATELIMIT_RESULT="$(ip netns exec "$NS_ALLOWED" python3 - <<'PY'
import socket, threading

results = [None] * 12

def probe(idx):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(0.5)
    try:
        s.connect(("10.200.0.1", 1883))
        data = s.recv(32)
        results[idx] = data.startswith(b"OK:")
    except Exception:
        results[idx] = False
    finally:
        s.close()

threads = [threading.Thread(target=probe, args=(i,)) for i in range(12)]
for t in threads:
    t.start()
for t in threads:
    t.join()

ok = sum(1 for r in results if r)
blocked = len(results) - ok
print(f"{ok} {blocked}")
PY
)"
read -r RATE_OK RATE_BLOCKED <<< "$RATELIMIT_RESULT"
RATELIMIT_DROPS="$(get_counter_packets drop_ratelimit)"
LOG_DROPS="$(get_log_drop_packets)"
if [[ "$RATE_OK" -ge 1 && "$RATE_OK" -le 4 && "$RATE_BLOCKED" -ge 8 && "${RATELIMIT_DROPS:-0}" -gt 0 ]]; then
  pass "Per-source rate limit enforced: burst of 12 -> ${RATE_OK} allowed, ${RATE_BLOCKED} dropped (drop_ratelimit=${RATELIMIT_DROPS} packets)"
else
  fail "Per-source rate limit check unexpected: ok=${RATE_OK}, blocked=${RATE_BLOCKED}, counter=${RATELIMIT_DROPS:-0}"
fi

# 8. Rate-limited drop logging chain counted drops
if [[ "${LOG_DROPS:-0}" -gt 0 ]]; then
  pass "Rate-limited log_and_drop chain active and counting drops (${LOG_DROPS} packets in final phase)"
else
  fail "log_and_drop chain counter was 0"
fi

# 9. Reversible removal and idempotency
if ip netns exec "$NS_ROUTER" "$REMOVE_SCRIPT" --env "$TMP_DIR/fw_rate.env" >/dev/null \
   && ip netns exec "$NS_ROUTER" "$REMOVE_SCRIPT" --env "$TMP_DIR/fw_rate.env" >/dev/null \
   && ! ip netns exec "$NS_ROUTER" nft list table inet plant_broker_fw >/dev/null 2>&1 \
   && tcp_probe "$NS_BLOCKED" 10.201.0.1 1883 1.5; then
  pass "remove.sh cleanly deletes table (idempotent) and restores prior reachability"
else
  fail "remove.sh did not cleanly remove firewall or restore reachability"
fi

echo "=== Summary: ${PASSED} passed, ${FAILED} failed ==="
[[ "$FAILED" -eq 0 ]]
