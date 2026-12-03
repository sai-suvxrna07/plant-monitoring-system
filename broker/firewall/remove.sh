#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${FIREWALL_ENV:-$SCRIPT_DIR/firewall.env}"
TABLE_OVERRIDE=""

usage() {
  cat <<'EOF'
Usage: sudo ./remove.sh [--env PATH] [--table NAME]

Removes the nftables table created by apply.sh. Safe to run repeatedly
(idempotent) and does not touch Docker's own chains or other host rules.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --env)
      [[ $# -ge 2 ]] || { echo "error: --env requires a path" >&2; exit 1; }
      ENV_FILE="$2"
      shift 2
      ;;
    --table)
      [[ $# -ge 2 ]] || { echo "error: --table requires a name" >&2; exit 1; }
      TABLE_OVERRIDE="$2"
      shift 2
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

NFT_TABLE="plant_broker_fw"
if [[ -f "$ENV_FILE" ]]; then
  # shellcheck source=/dev/null
  source "$ENV_FILE"
  NFT_TABLE="${NFT_TABLE:-plant_broker_fw}"
fi
if [[ -n "$TABLE_OVERRIDE" ]]; then
  NFT_TABLE="$TABLE_OVERRIDE"
fi

if [[ ! "$NFT_TABLE" =~ ^[a-zA-Z_][a-zA-Z0-9_]*$ ]]; then
  echo "error: invalid table name: $NFT_TABLE" >&2
  exit 1
fi

if [[ "$EUID" -ne 0 ]]; then
  echo "error: remove.sh must be run as root (use sudo)" >&2
  exit 1
fi

if ! command -v nft >/dev/null 2>&1; then
  echo "error: nftables (nft) is not installed on this host" >&2
  exit 1
fi

if nft list table inet "$NFT_TABLE" >/dev/null 2>&1; then
  nft delete table inet "$NFT_TABLE"
  echo "Removed nftables table inet ${NFT_TABLE}."
else
  echo "nftables table inet ${NFT_TABLE} is not loaded; nothing to remove."
fi
