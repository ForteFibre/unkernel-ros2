#!/usr/bin/env bash
# Builds the unkernel distro images of Ubuntu 26.04 + ROS 2 Lyrical (arm64):
#   out/ros2-lyrical-arm64.erofs  zstd-compressed, for the web page (R2)
#   out/ros2-lyrical-arm64.ext4   uncompressed, for Node (scripts/run.sh)
# 1. the root file system of the official Docker image (no arm64 code runs
#    on the host), with unkernel's files (scripts/stage.sh, as root in a
#    container): build/base.ext4
# 2. BAKE_PKGS installed by apt inside unkernel itself (scripts/bake.mjs)
# 3. both staged again with those packages merged in, into the final images
set -euo pipefail
cd "$(dirname "$0")"

ROS_IMAGE=${ROS_IMAGE:-ros:lyrical-ros-base}
BAKE_PKGS=${BAKE_PKGS:-ros-lyrical-demo-nodes-cpp ros-lyrical-demo-nodes-py}
mkdir -p build out

docker pull --platform linux/arm64 "$ROS_IMAGE"
cid=$(docker create --platform linux/arm64 "$ROS_IMAGE")
docker export "$cid" -o build/ros.tar
docker rm -f "$cid" >/dev/null

stage() {
	docker run --rm --platform linux/amd64 \
		-e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" "$@" \
		-v "$PWD:/repo:ro" -v "$PWD/build:/work" -v "$PWD/out:/work/out" \
		ubuntu:26.04 bash -c 'apt-get update -qq && apt-get install -y -qq e2fsprogs erofs-utils >/dev/null 2>&1 && bash /repo/scripts/stage.sh'
}
stage -e OUT=/work/base -e FORMATS=ext4
node scripts/bake.mjs build/base.ext4 build/pkgs.tar build/pkgs.gone $BAKE_PKGS
stage -e OUT=/work/out/ros2-lyrical-arm64 -e FORMATS="erofs ext4" -e PKGS_TAR=/work/pkgs.tar -e PKGS_GONE=/work/pkgs.gone

docker run --rm -v "$PWD/build:/work" ubuntu:26.04 rm -rf /work/stage /work/ros.tar /work/base.ext4
ls -lh out/ros2-lyrical-arm64.erofs out/ros2-lyrical-arm64.ext4
