#!/usr/bin/env bash
# Download pinned archives into the project's private cache. No system install.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
mkdir -p .regtest
chmod 700 .regtest
cd .regtest

# https://bitcoincore.org/bin/bitcoin-core-29.1/SHA256SUMS
# https://github.com/lightningnetwork/lnd/releases/download/v0.18.5-beta/manifest-v0.18.5-beta.txt
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64)
    core=arm64-apple-darwin; lightning=darwin-arm64
    core_sha=62dc8481f8c484548923f932a4facc5172e8367febb837174d2d7843ab0ca8db
    lightning_sha=f62d4e88142ebcb1a477ef64393667a095513f795e804a48db743c1c1ae34654 ;;
  Darwin-x86_64)
    core=x86_64-apple-darwin; lightning=darwin-amd64
    core_sha=eed72e5ccbee0148bde65a00081f6dc3491bc60c0da641e698a9b8e0f1340b4a
    lightning_sha=591fb4b2a4710f416925fa23e74e5bc650e60a649893434a1ebb5eab15d8e07e ;;
  Linux-x86_64)
    core=x86_64-linux-gnu; lightning=linux-amd64
    core_sha=2dddeaa8c0626ec446b6f21b64c0f3565a1e7e67ff0b586d25043cbd686c9455
    lightning_sha=ffffa63b28a031a330eae4db234ada1bd27003059757c1a0d3aeb0d8d7351c4f ;;
  Linux-aarch64|Linux-arm64)
    core=aarch64-linux-gnu; lightning=linux-arm64
    core_sha=d6be913e1abc5effe57f50630b4bff2f89b38c092182c47f1fcde0ae12afc71c
    lightning_sha=2b3512746a1583c67c585436282ab84fb483bdee3815954d170e39ccfbb3942c ;;
  *) echo "Supported platforms: macOS or Linux (arm64 or x86_64)." >&2; exit 1 ;;
esac

fetch() {
  local url="$1" file="${1##*/}" sha="$2"
  if [[ ! -f "$file" ]]; then
    echo "Downloading $file" >&2
    curl --proto '=https' --proto-redir '=https' --fail --silent --show-error --location \
      --connect-timeout 15 --max-time 300 --retry 2 --output "$file.part" "$url"
    mv "$file.part" "$file"
  fi
  python3 -I - "$file" "$sha" <<'PY'
import hashlib, sys
path, expected = sys.argv[1:]
digest = hashlib.sha256()
with open(path, 'rb') as stream:
    for block in iter(lambda: stream.read(1048576), b''):
        digest.update(block)
if digest.hexdigest() != expected:
    sys.exit(f'Checksum mismatch for {path}. Remove the bad file in .regtest/ before retrying.')
PY
}

btc="bitcoin-29.1-$core.tar.gz"
ln="lnd-$lightning-v0.18.5-beta"
fetch "https://bitcoincore.org/bin/bitcoin-core-29.1/$btc" "$core_sha"
fetch "https://github.com/lightningnetwork/lnd/releases/download/v0.18.5-beta/$ln.tar.gz" "$lightning_sha"
mkdir -p bin
tar -xzf "$btc" -C bin --strip-components=2 bitcoin-29.1/bin/bitcoin-cli bitcoin-29.1/bin/bitcoind
tar -xzf "$ln.tar.gz" -C bin --strip-components=1 "$ln/lnd" "$ln/lncli"
chmod 700 bin/{bitcoin-cli,bitcoind,lnd,lncli}
