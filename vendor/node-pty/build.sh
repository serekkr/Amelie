#!/usr/bin/env bash
# Rebuilds prebuilds/linux-x64/pty.node from the official node-pty package, in a container
# with an old glibc (Debian 11) so it also runs on older distributions. The module uses
# N-API: it does NOT need rebuilding when Electron changes. lib/ holds the package's own
# files, only the ones Linux needs.
#   run: bash vendor/node-pty/build.sh     (needs podman)
set -euo pipefail
V=1.1.0; HERE="$(cd "$(dirname "$0")" && pwd)"; T="$(mktemp -d)"
(cd "$T" && npm pack "node-pty@$V" --silent && tar xzf "node-pty-$V.tgz")
podman run --rm --security-opt label=disable -v "$T/package:/w" -w /w docker.io/library/node:22-bullseye \
  sh -c 'npm install --ignore-scripts --omit=dev --silent && npx --yes node-gyp rebuild && strip build/Release/pty.node'
install -Dm755 "$T/package/build/Release/pty.node" "$HERE/prebuilds/linux-x64/pty.node"
echo "ok — sources left in $T"
