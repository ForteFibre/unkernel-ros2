#!/usr/bin/env bash
# Interactive shell on Ubuntu 26.04 + ROS 2 Lyrical in unkernel (Ctrl-] quits).
# Changes persist on out/data.img (created on first use). Extra arguments go
# to the unkernel CLI (e.g. --timeout 30 --input '{5}poweroff\n').
set -euo pipefail
cd "$(dirname "$0")/.."
WASI_MOUNT=()
if [ -f build/wasi-llvm/libexec/llvm-driver ]; then
	WASI_MOUNT=(--mount "$PWD/build/wasi-llvm:/usr/local/wasi-llvm:ro")
fi
exec pnpm exec unkernel --distro out/ros2-lyrical-arm64.ext4 --data out/data.img --mem "${MEM:-3072}" --cpus "${CPUS:-4}" --wasi "${WASI_MOUNT[@]}" "$@"
