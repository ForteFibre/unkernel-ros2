#!/usr/bin/env bash
# Builds the forked unkernel JS SDK (f0reachARR/unkernel@feat/kw-proc, adding kw_proc
# subprocess support to kwwasi) and installs its dist/ into node_modules/unkernel/dist/.
set -euo pipefail
cd "$(dirname "$0")/.."

REPO="$PWD"
WORK="${UNKERNEL_FORK_WORK:-/tmp/unkernel-fork}"
FORK_URL="${UNKERNEL_FORK_URL:-https://github.com/f0reachARR/unkernel.git}"
FORK_BRANCH="${UNKERNEL_FORK_BRANCH:-feat/kw-proc}"

if [ ! -d "$WORK/.git" ]; then
  git clone --depth=1 --branch "$FORK_BRANCH" "$FORK_URL" "$WORK"
fi

mkdir -p "$WORK/vendor/build/bundle" "$WORK/vendor/build/gl-wasm" "$WORK/vendor/build/vk"
cp "$REPO/node_modules/unkernel/dist/unkernel.wasm" "$WORK/vendor/build/bundle/unkernel.wasm"
cp "$REPO/node_modules/unkernel/dist/virgl.mjs" "$REPO/node_modules/unkernel/dist/virgl.wasm" "$WORK/vendor/build/gl-wasm/"
cp "$REPO/node_modules/unkernel/dist/kwvk-naga.wasm" "$WORK/vendor/build/vk/kwvk-naga.wasm"

cd "$WORK"
pnpm install --ignore-scripts
pnpm build
cp -a "$WORK/dist/"* "$REPO/node_modules/unkernel/dist/"
echo "Installed forked unkernel SDK (kw_proc) into node_modules/unkernel/dist/"
