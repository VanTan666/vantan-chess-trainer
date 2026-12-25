#!/usr/bin/env bash
set -euo pipefail
dest="${1:-.personal-stockfish}"
mkdir -p "$dest"
dest="$(cd "$dest" && pwd)"
deb="$dest/stockfish.deb"
# Exact publicly distributed Debian binary used by the baseline, not the floating Ubuntu apt version.
curl --fail --location --retry 3 --max-time 120 --output "$deb.tmp" https://deb.debian.org/debian/pool/main/s/stockfish/stockfish_17-1_amd64.deb
echo "05a3fc698931f7b8c5faf8cdf3e2212e2bb971ce35d468085570d6f025e57ea1  $deb.tmp" | sha256sum --check -
mv "$deb.tmp" "$deb"
dpkg-deb --extract "$deb" "$dest"
binary="$dest/usr/games/stockfish"
echo "38faa5883b03652f847a87ed168b1bfee81b361db9584dae59a51cb91e69d9d6  $binary" | sha256sum --check -
printf 'uci\nquit\n' | "$binary" >"$dest/engine-version.txt"
grep -Fx 'id name Stockfish 17.1' "$dest/engine-version.txt"
