# Local LND payment lab

This demo uses Bitcoin Core 29.1 on a private regression-test chain and two LND 0.18.5-beta nodes. A guest pays a merchant across a single private channel. Regtest coins have no monetary value. Keep this setup local.

## Run

The scripts require Bash, Python 3, jq, curl and tar. They select native binaries for macOS or Linux on arm64 or x86_64. The tested platform is macOS on Apple Silicon.

Run from the project directory.

```sh
scripts/regtest.sh start
scripts/regtest.sh status
```

On first start, the installer fetches the official release archives and checks their SHA-256 hashes against values pinned from the [Bitcoin Core manifest](https://bitcoincore.org/bin/bitcoin-core-29.1/SHA256SUMS) and [LND manifest](https://github.com/lightningnetwork/lnd/releases/download/v0.18.5-beta/manifest-v0.18.5-beta.txt). No system installation or Docker is required.

The guest receives a mined block reward. The script mines 105 more blocks to make that reward spendable, opens a private channel with 1,000,000 regtest sats and mines six blocks to confirm the funding transaction. Both nodes must report an active channel before startup completes. Later starts reuse the channel.

## Check a payment independently

This optional check spends 100 regtest sats and never creates an appointment. It prints only the selected fields. The complete invoice and payment responses contain sensitive fields, including the preimage.

```sh
invoice="$(scripts/regtest.sh merchant addinvoice --amt=100 --expiry=120 --memo='Channel check')"
hash="$(printf '%s' "$invoice" | jq -er '.r_hash')"
request="$(printf '%s' "$invoice" | jq -er '.payment_request')"

scripts/regtest.sh merchant lookupinvoice "$hash" | jq '{state, value, amt_paid_sat}'
scripts/regtest.sh guest payinvoice -f --json --timeout=10s "$request" | jq '{status, value_sat, fee_sat}'
scripts/regtest.sh merchant lookupinvoice "$hash" | jq '{state, value, amt_paid_sat}'
unset invoice hash request
```

The merchant should see `OPEN` before payment and `SETTLED` afterward, with `amt_paid_sat` equal to the string `"100"`. The guest should see `SUCCEEDED` and a zero routing fee on this direct channel.

## Stop and isolate

```sh
scripts/regtest.sh stop
```

Stopping keeps the channel, invoices, private keys, TLS credentials, macaroons, binaries and logs under the ignored, owner-only `.regtest/` directory. Never publish it. For a disposable lab the nodes use `--noseedbackup`. Do not use these settings or wallets with real funds.

Bitcoin Core has peer networking disabled. Its RPC endpoint uses port 28364. The guest and merchant use gRPC ports 28365 and 28366 and peer ports 28367 and 28368, respectively. All listeners bind to 127.0.0.1. LND's REST endpoints and automatic peer discovery are disabled.

Leave these five ports free before the first start. If startup fails, inspect `.regtest/bitcoin/regtest/debug.log`, `.regtest/guest/console.log` and `.regtest/merchant/console.log` locally, then stop the lab before retrying. Use a fresh directory for an independent run. Old appointments refer to invoices in the original merchant wallet.
