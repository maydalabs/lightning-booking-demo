#!/usr/bin/env bash
# A private regtest chain, two LND wallets and one guest-funded channel.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
state="$PWD/.regtest"
bin="$state/bin"
export HOME="$state"
fail() { echo "$*" >&2; exit 1; }

btc() {
  "$bin/bitcoin-cli" -regtest -datadir="$state/bitcoin" -rpcconnect=127.0.0.1 -rpcport=28364 "$@"
}

lncli() {
  local role="$1" rpc=28365
  shift
  [[ "$role" == merchant ]] && rpc=28366
  "$bin/lncli" --lnddir="$state/$role" --network=regtest --rpcserver="127.0.0.1:$rpc" "$@"
}

guest() { lncli guest "$@"; }
merchant() { lncli merchant "$@"; }

wait_for() {
  local deadline=$((SECONDS + 60))
  until "$@" >/dev/null 2>&1; do
    (( SECONDS < deadline )) || fail "Timed out waiting for $1. See .regtest/ for local logs."
    sleep 0.25
  done
}

# Detach from the caller's terminal. Each node logs only inside its own directory.
start_node() {
  local role="$1" rpc="$2" peer="$3"
  if lncli "$role" getinfo >/dev/null 2>&1; then return; fi
  python3 -I -c '
import subprocess, sys
subprocess.Popen(sys.argv[1:], start_new_session=True, stdin=subprocess.DEVNULL)
' "$bin/lnd" --lnddir="$state/$role" --alias="demo-$role" \
    --noseedbackup --nobootstrap --norest --bitcoin.regtest --bitcoin.node=bitcoind \
    --bitcoind.dir="$state/bitcoin" --bitcoind.rpccookie="$state/bitcoin/regtest/.cookie" \
    --bitcoind.rpchost=127.0.0.1:28364 --bitcoind.rpcpolling \
    --bitcoind.blockpollinginterval=300ms --bitcoind.txpollinginterval=500ms \
    --rpclisten="127.0.0.1:$rpc" --listen="127.0.0.1:$peer" \
    >>"$state/$role/console.log" 2>&1
}

synced() {
  lncli "$1" getinfo | jq -e --argjson height "$(btc getblockcount)" \
    '.chains[0].network == "regtest" and .synced_to_chain and .block_height == $height'
}

connected() {
  guest listpeers | jq -e --arg key "$1" 'any(.peers[]; .pub_key == $key)'
}
funded() { guest walletbalance | jq -e '(.confirmed_balance | tonumber) >= 1100000'; }
active() { lncli "$1" listchannels | jq -e 'any(.channels[]; .active)'; }

start() {
  for tool in jq python3 curl tar; do
    command -v "$tool" >/dev/null || fail "Please install $tool to run this demo."
  done
  mkdir -p "$state"/{bitcoin,guest,merchant}
  chmod 700 "$state"
  if [[ ! -x "$bin/bitcoind" || ! -x "$bin/bitcoin-cli" || ! -x "$bin/lnd" || ! -x "$bin/lncli" ]]; then
    scripts/install-regtest.sh
  fi
  if ! btc getblockcount >/dev/null 2>&1; then
    "$bin/bitcoind" -daemonwait -regtest -server -datadir="$state/bitcoin" \
      -rpcbind=127.0.0.1 -rpcallowip=127.0.0.1 -rpcport=28364 \
      -listen=0 -networkactive=0 -discover=0 -dnsseed=0 -fixedseeds=0 -dns=0 \
      -txindex=1 -fallbackfee=0.0001 -dbcache=64 -disablewallet=1 -printtoconsole=0
    wait_for btc getblockcount
    # Give even an older, stopped chain a fresh tip before syncing LND.
    btc generatetodescriptor 1 'raw(51)' >/dev/null
  fi
  start_node guest 28365 28367
  start_node merchant 28366 28368
  wait_for synced guest
  wait_for synced merchant
  local merchant_id address
  merchant_id="$(merchant getinfo | jq -er '.identity_pubkey')"
  if ! connected "$merchant_id" >/dev/null; then
    guest connect "$merchant_id@127.0.0.1:28368" >/dev/null || connected "$merchant_id" >/dev/null
  fi
  wait_for connected "$merchant_id"

  if guest listchannels | jq -e '.channels | length == 0' >/dev/null; then
    if guest pendingchannels | jq -e '.pending_open_channels | length == 0' >/dev/null; then
      # Pay a single coinbase to the guest and mine enough blocks to mature it.
      if ! funded >/dev/null; then
        address="$(guest newaddress p2wkh | jq -er '.address | select(startswith("bcrt1"))')"
        btc generatetoaddress 1 "$address" >/dev/null
        btc generatetodescriptor 105 'raw(51)' >/dev/null
        wait_for funded
        wait_for synced guest
        wait_for synced merchant
      fi
      guest openchannel --node_key="$merchant_id" --local_amt=1000000 \
        --sat_per_vbyte=5 --private >/dev/null
    fi
    btc generatetodescriptor 6 'raw(51)' >/dev/null
  fi
  wait_for active guest
  wait_for active merchant
  status
}

status() {
  local role
  btc getblockchaininfo | jq '{chain, blocks}'
  for role in guest merchant; do
    lncli "$role" listchannels | jq --arg role "$role" \
      '{role: $role, channels: [.channels[] | {active, private, capacity, local_balance, remote_balance}]}'
  done
}

offline() { ! lncli "$1" getinfo >/dev/null 2>&1; }
stop() {
  local role
  for role in guest merchant; do
    if ! offline "$role"; then
      lncli "$role" stop >/dev/null
      wait_for offline "$role"
    fi
  done
  if btc getblockcount >/dev/null 2>&1; then
    btc stop >/dev/null
    wait_for test ! -f "$state/bitcoin/regtest/.cookie"
  fi
  echo 'Regtest stopped. Local state remains in .regtest/.'
}

case "${1:-}" in
  start) start ;;
  stop) stop ;;
  status) status ;;
  merchant|guest)
    [[ -x "$bin/lncli" ]] || fail 'First run scripts/regtest.sh start'
    [[ "${2:-}" =~ ^[a-z][a-z0-9]*$ ]] || fail 'Expected an lncli command.'
    lncli "$@" ;;
  *) fail 'Usage: scripts/regtest.sh start|stop|status|merchant <lncli command> ...|guest <lncli command> ...' ;;
esac
