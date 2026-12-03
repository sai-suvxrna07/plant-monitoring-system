#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${FIREWALL_ENV:-$SCRIPT_DIR/firewall.env}"
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage: sudo ./apply.sh [--env PATH] [--dry-run]

Applies an isolated nftables table (inet plant_broker_fw) that guards the
Mosquitto MQTT (1883 or 8883) and WebSocket (9001) ports for both Docker
published ports (forward hook before Docker's filter chain, equivalent to
DOCKER-USER) and direct host listeners (input hook).

Options:
  --env PATH   Path to firewall env file (default: broker/firewall/firewall.env)
  --dry-run    Print the generated nftables ruleset without applying it
  -h, --help   Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --env)
      [[ $# -ge 2 ]] || { echo "error: --env requires a path" >&2; exit 1; }
      ENV_FILE="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "error: unknown argument: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ ! -f "$ENV_FILE" ]]; then
  echo "error: config file not found: $ENV_FILE" >&2
  echo "Create it first: cp \"$SCRIPT_DIR/firewall.env.example\" \"$SCRIPT_DIR/firewall.env\"" >&2
  exit 1
fi

# shellcheck source=/dev/null
source "$ENV_FILE"

MQTT_PORT="${MQTT_PORT:-1883}"
WS_PORT="${WS_PORT:-9001}"
ALLOWED_CIDRS="${ALLOWED_CIDRS:-}"
MAX_CONNS_PER_IP="${MAX_CONNS_PER_IP:-10}"
NEW_CONN_RATE="${NEW_CONN_RATE:-5/second}"
NEW_CONN_BURST="${NEW_CONN_BURST:-10}"
LOG_RATE="${LOG_RATE:-5/minute}"
LOG_BURST="${LOG_BURST:-10}"
LOG_PREFIX="${LOG_PREFIX:-plant-broker-fw}"
DOCKER_BRIDGE="${DOCKER_BRIDGE:-}"
NFT_TABLE="${NFT_TABLE:-plant_broker_fw}"

if [[ "$MQTT_PORT" != "1883" && "$MQTT_PORT" != "8883" ]]; then
  echo "error: MQTT_PORT must be 1883 or 8883 (got: $MQTT_PORT)" >&2
  exit 1
fi

if [[ "$WS_PORT" != "9001" ]]; then
  echo "error: WS_PORT must be 9001 (got: $WS_PORT)" >&2
  exit 1
fi

is_pos_int() {
  [[ "$1" =~ ^[1-9][0-9]*$ ]]
}

is_rate() {
  [[ "$1" =~ ^[1-9][0-9]*/(second|minute|hour|day)$ ]]
}

is_pos_int "$MAX_CONNS_PER_IP" || { echo "error: MAX_CONNS_PER_IP must be a positive integer" >&2; exit 1; }
is_rate "$NEW_CONN_RATE" || { echo "error: NEW_CONN_RATE must match N/(second|minute|hour|day)" >&2; exit 1; }
is_pos_int "$NEW_CONN_BURST" || { echo "error: NEW_CONN_BURST must be a positive integer" >&2; exit 1; }
is_rate "$LOG_RATE" || { echo "error: LOG_RATE must match N/(second|minute|hour|day)" >&2; exit 1; }
is_pos_int "$LOG_BURST" || { echo "error: LOG_BURST must be a positive integer" >&2; exit 1; }

if [[ ! "$LOG_PREFIX" =~ ^[a-zA-Z0-9_.:/-]+$ ]]; then
  echo "error: LOG_PREFIX contains unsupported characters: $LOG_PREFIX" >&2
  exit 1
fi

if [[ ! "$NFT_TABLE" =~ ^[a-zA-Z_][a-zA-Z0-9_]*$ ]]; then
  echo "error: NFT_TABLE must be a valid nftables identifier: $NFT_TABLE" >&2
  exit 1
fi

if [[ -n "$DOCKER_BRIDGE" && ! "$DOCKER_BRIDGE" =~ ^[a-zA-Z0-9_.:-]+$ ]]; then
  echo "error: DOCKER_BRIDGE contains unsupported characters: $DOCKER_BRIDGE" >&2
  exit 1
fi

is_ipv4_cidr() {
  local token="$1"
  local ip="${token%%/*}"
  local prefix=""
  if [[ "$token" == */* ]]; then
    prefix="${token#*/}"
    [[ "$prefix" =~ ^([0-9]|[1-2][0-9]|3[0-2])$ ]] || return 1
  fi
  [[ "$ip" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || return 1
  local IFS=.
  local -a octets
  read -r -a octets <<< "$ip"
  for o in "${octets[@]}"; do
    (( 10#$o >= 0 && 10#$o <= 255 )) || return 1
  done
  return 0
}

is_ipv6_cidr() {
  local token="$1"
  [[ "$token" == *:* ]] || return 1
  local ip="${token%%/*}"
  if [[ "$token" == */* ]]; then
    local prefix="${token#*/}"
    [[ "$prefix" =~ ^[0-9]{1,3}$ ]] || return 1
    (( 10#$prefix >= 0 && 10#$prefix <= 128 )) || return 1
  fi
  [[ "$ip" =~ ^[0-9a-fA-F:]+$ ]]
}

V4_CIDRS=()
V6_CIDRS=()

CLEAN_CIDRS="${ALLOWED_CIDRS//,/ }"
for token in $CLEAN_CIDRS; do
  if is_ipv4_cidr "$token"; then
    V4_CIDRS+=("$token")
  elif is_ipv6_cidr "$token"; then
    V6_CIDRS+=("$token")
  else
    echo "error: invalid CIDR in ALLOWED_CIDRS: $token" >&2
    exit 1
  fi
done

if [[ ${#V4_CIDRS[@]} -eq 0 && ${#V6_CIDRS[@]} -eq 0 ]]; then
  echo "error: ALLOWED_CIDRS must contain at least one IPv4 or IPv6 CIDR" >&2
  exit 1
fi

join_by_comma() {
  local IFS=", "
  echo "$*"
}

V4_ELEMENTS=""
if [[ ${#V4_CIDRS[@]} -gt 0 ]]; then
  V4_ELEMENTS="        elements = { $(join_by_comma "${V4_CIDRS[@]}") }"
fi

V6_ELEMENTS=""
if [[ ${#V6_CIDRS[@]} -gt 0 ]]; then
  V6_ELEMENTS="        elements = { $(join_by_comma "${V6_CIDRS[@]}") }"
fi

FORWARD_MATCH="meta l4proto { tcp, udp } th dport @broker_ports"
if [[ -n "$DOCKER_BRIDGE" ]]; then
  FORWARD_MATCH="oifname \"${DOCKER_BRIDGE}\" ${FORWARD_MATCH}"
fi

TMP_RULES="$(mktemp "${TMPDIR:-/tmp}/plant-broker-fw.XXXXXX.nft")"
trap 'rm -f "$TMP_RULES"' EXIT

cat > "$TMP_RULES" <<EOF
# Managed by broker/firewall/apply.sh — atomic idempotent table replacement.
# Runs at forward/input priority filter - 10 (after Docker PREROUTING DNAT and
# before Docker's filter FORWARD / DOCKER accept chain, equivalent to DOCKER-USER).
add table inet ${NFT_TABLE}
delete table inet ${NFT_TABLE}

table inet ${NFT_TABLE} {
    set allowed_v4 {
        type ipv4_addr
        flags interval
        auto-merge
${V4_ELEMENTS}
    }

    set allowed_v6 {
        type ipv6_addr
        flags interval
        auto-merge
${V6_ELEMENTS}
    }

    set broker_ports {
        type inet_service
        elements = { ${MQTT_PORT}, ${WS_PORT} }
    }

    set conn_limit_v4 {
        type ipv4_addr
        flags dynamic
        size 65536
    }

    set rate_limit_v4 {
        type ipv4_addr
        flags dynamic,timeout
        size 65536
        timeout 1m
    }

    set conn_limit_v6 {
        type ipv6_addr
        flags dynamic
        size 65536
    }

    set rate_limit_v6 {
        type ipv6_addr
        flags dynamic,timeout
        size 65536
        timeout 1m
    }

    counter drop_invalid {}
    counter drop_ratelimit {}
    counter drop_connlimit {}
    counter drop_not_allowed {}
    counter drop_other_proto {}

    chain log_and_drop {
        limit rate ${LOG_RATE} burst ${LOG_BURST} packets log prefix "${LOG_PREFIX} drop: " level warn
        counter drop
    }

    chain broker_guard {
        ct state invalid counter name drop_invalid jump log_and_drop
        ct state established,related counter accept

        meta l4proto != tcp counter name drop_other_proto jump log_and_drop
        ct state new tcp flags & (fin|syn|rst|ack) != syn counter name drop_invalid jump log_and_drop
        ct state != new counter name drop_invalid jump log_and_drop

        ip saddr @allowed_v4 jump check_limits_v4
        ip6 saddr @allowed_v6 jump check_limits_v6

        counter name drop_not_allowed jump log_and_drop
    }

    chain check_limits_v4 {
        update @rate_limit_v4 { ip saddr limit rate over ${NEW_CONN_RATE} burst ${NEW_CONN_BURST} packets } counter name drop_ratelimit jump log_and_drop
        add @conn_limit_v4 { ip saddr ct count over ${MAX_CONNS_PER_IP} } counter name drop_connlimit jump log_and_drop
        counter accept
    }

    chain check_limits_v6 {
        update @rate_limit_v6 { ip6 saddr limit rate over ${NEW_CONN_RATE} burst ${NEW_CONN_BURST} packets } counter name drop_ratelimit jump log_and_drop
        add @conn_limit_v6 { ip6 saddr ct count over ${MAX_CONNS_PER_IP} } counter name drop_connlimit jump log_and_drop
        counter accept
    }

    chain forward {
        type filter hook forward priority filter - 10; policy accept;
        ${FORWARD_MATCH} jump broker_guard
    }

    chain input {
        type filter hook input priority filter - 10; policy accept;
        meta l4proto { tcp, udp } th dport @broker_ports jump broker_guard
    }
}
EOF

if [[ "$DRY_RUN" -eq 1 ]]; then
  cat "$TMP_RULES"
  if command -v nft >/dev/null 2>&1 && [[ "$EUID" -eq 0 ]]; then
    nft -c -f "$TMP_RULES"
    echo "# nft -c syntax check: OK" >&2
  fi
  exit 0
fi

if [[ "$EUID" -ne 0 ]]; then
  echo "error: apply.sh must be run as root (use sudo)" >&2
  exit 1
fi

if ! command -v nft >/dev/null 2>&1; then
  echo "error: nftables (nft) is not installed on this host" >&2
  exit 1
fi

nft -c -f "$TMP_RULES"
nft -f "$TMP_RULES"

echo "Applied nftables table inet ${NFT_TABLE}:"
echo "  protected ports : tcp/${MQTT_PORT}, tcp/${WS_PORT} (default drop)"
echo "  allowed CIDRs   : ${ALLOWED_CIDRS}"
echo "  limits per IP   : max ${MAX_CONNS_PER_IP} concurrent conns, ${NEW_CONN_RATE} burst ${NEW_CONN_BURST} new conns"
echo "  drop logging    : ${LOG_RATE} burst ${LOG_BURST} (prefix: ${LOG_PREFIX} drop: )"
if [[ -n "$DOCKER_BRIDGE" ]]; then
  echo "  forward scope   : oifname ${DOCKER_BRIDGE}"
else
  echo "  forward scope   : all forwarded traffic to broker ports (Docker bridges)"
fi
