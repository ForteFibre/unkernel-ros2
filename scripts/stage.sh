#!/usr/bin/env bash
# Runs as root inside an amd64 container (build.sh): turns the exported
# arm64 ROS root file system (/work/ros.tar) into unkernel distro images
# (labelled kwroot). Nothing arm64 runs here.
#
#   OUT      output path without extension (e.g. /work/out/ubuntu-ros)
#   FORMATS  "ext4", "erofs" or both
#   PKGS_TAR, PKGS_GONE  optional: packages baked by scripts/bake.ts
#            (files of the overlay's upper layer, and its whiteouts)
set -euo pipefail
umask 022

work=/work
repo=/repo
stage=$work/stage
OUT=${OUT:?}
FORMATS=${FORMATS:-ext4}

rm -rf "$stage"
mkdir -p "$stage" "$(dirname "$OUT")"
tar -xpf "$work/ros.tar" -C "$stage" --numeric-owner

# --- unkernel's files ------------------------------------------------------------
cp -a "$repo/rootfs/." "$stage/"
chown -R 0:0 "$stage/usr/local/sbin" "$stage/etc/sudoers.d" "$stage/etc/profile.d" "$stage/etc/apt/apt.conf.d"
chmod 755 "$stage"/usr/local/sbin/{kw-init,poweroff,halt,reboot}
chmod 440 "$stage/etc/sudoers.d/kw-user"
chmod 644 "$stage"/etc/profile.d/{ros2.sh,kw-prompt.sh} "$stage/etc/apt/apt.conf.d/90kw"
echo ubuntu > "$stage/usr/lib/kw-distro"
echo unkernel > "$stage/etc/hostname"
printf '127.0.0.1\tlocalhost\n127.0.1.1\tunkernel\n::1\tlocalhost ip6-localhost ip6-loopback\n' > "$stage/etc/hosts"
: > "$stage/etc/resolv.conf"   # the kw layer's udhcpc writes it
# Interactive non-login shells get the kw profile files too.
printf '\n%s\n' '[ -r /usr/lib/kw/shrc ] && . /usr/lib/kw/shrc' >> "$stage/etc/bash.bashrc"
# Docker's "start no services" policy has no use here; nothing runs services.
rm -f "$stage/usr/sbin/policy-rc.d" "$stage/ros_entrypoint.sh"

# --- the account "user" (uid 1000) -------------------------------------------------
# The image has "ubuntu" at uid 1000; unkernel's SDK and console default to
# "user". Rename it, keeping uid, groups (sudo, audio, video) and home.
for f in passwd group shadow gshadow subuid subgid; do
	[ -f "$stage/etc/$f" ] || continue
	sed -i -E 's/^ubuntu:/user:/; s#/home/ubuntu#/home/user#; s/([:,])ubuntu(,|$)/\1user\2/g' "$stage/etc/$f"
done
mv "$stage/home/ubuntu" "$stage/home/user"
chmod 700 "$stage/home/user"
if [ -d "$repo/demo/ros2_ws" ]; then
	cp -a "$repo/demo/ros2_ws" "$stage/home/user/ros2_ws"
	chown -R 1000:1000 "$stage/home/user/ros2_ws"
	echo "stage.sh: installed demo workspace into /home/user/ros2_ws"
fi
grep -q '^user:x:1000:1000:' "$stage/etc/passwd"
# input (udev would add it; the kw layer's rc gives it the input devices) and users.
if ! grep -q '^input:' "$stage/etc/group"; then
	gid=101; while awk -F: -v g=$gid '$3 == g { f = 1 } END { exit !f }' "$stage/etc/group"; do gid=$((gid + 1)); done
	echo "input:x:$gid:user" >> "$stage/etc/group"
	echo "input:!::user" >> "$stage/etc/gshadow"
fi
sed -i -E 's/^(users:x:100:)$/\1user/' "$stage/etc/group"

# --- baked packages ------------------------------------------------------------------
if [ -n "${PKGS_TAR:-}" ]; then
	while read -r p; do [ -n "$p" ] && rm -rf "${stage:?}/${p#./}"; done < "$PKGS_GONE"
	tar -xpf "$PKGS_TAR" -C "$stage" --numeric-owner
	echo "stage.sh: merged $(tar -tf "$PKGS_TAR" | wc -l) entries from $PKGS_TAR, $(grep -c . "$PKGS_GONE" || true) whiteouts"
fi

# --- optional WASI-native LLVM/Clang/LLD (scripts/build-wasi-llvm.sh) ----------------
if [ -f "$work/wasi-llvm/libexec/llvm-driver" ]; then
	rm -rf "$stage/usr/local/wasi-llvm"
	cp -a "$work/wasi-llvm" "$stage/usr/local/wasi-llvm"
	chown -R 0:0 "$stage/usr/local/wasi-llvm"
	cat > "$stage/etc/profile.d/wasi-llvm.sh" <<'EOF'
# WASI-native Clang/LLD via unkernel kwwasi (set WASI_LLVM=0 to use emulated g++).
if [ "${WASI_LLVM:-1}" != 0 ] && [ -x /usr/local/wasi-llvm/bin/clang++ ] && [ -r /proc/sys/fs/binfmt_misc/wasi ]; then
	export CC=/usr/local/wasi-llvm/bin/clang
	export CXX=/usr/local/wasi-llvm/bin/clang++
	export AR=/usr/local/wasi-llvm/bin/llvm-ar
	export RANLIB=/usr/local/wasi-llvm/bin/llvm-ranlib
fi
EOF
	chmod 644 "$stage/etc/profile.d/wasi-llvm.sh"
	echo "stage.sh: installed WASI-native LLVM into /usr/local/wasi-llvm"
fi

# --- optional WASI-native Python + kwwasi-proc (scripts/build-wasi-python.sh) --------
if [ -f "$work/wasi-python/bin/python3.14.wasm" ]; then
	rm -rf "$stage/usr/local/wasi-python"
	cp -a "$work/wasi-python" "$stage/usr/local/wasi-python"
	# Strip static archives (~80 MB) and unused headers/GUI stdlib to keep the
	# EROFS image under Cloudflare Wrangler's 300 MiB upload limit.
	rm -rf \
		"$stage/usr/local/wasi-python/include" \
		"$stage/usr/local/wasi-python/share" \
		"$stage/usr/local/wasi-python/lib/pkgconfig" \
		"$stage/usr/local/wasi-python/lib/libpython3.14.a" \
		"$stage/usr/local/wasi-python/lib/python3.14/config-3.14-wasm32-wasi/libpython3.14.a" \
		"$stage/usr/local/wasi-python/lib/python3.14/ensurepip" \
		"$stage/usr/local/wasi-python/lib/python3.14/idlelib" \
		"$stage/usr/local/wasi-python/lib/python3.14/tkinter" \
		"$stage/usr/local/wasi-python/lib/python3.14/turtledemo" \
		"$stage/usr/local/wasi-python/lib/python3.14/pydoc_data"
	chown -R 0:0 "$stage/usr/local/wasi-python"
	cat > "$stage/usr/local/bin/colcon" <<'EOF'
#!/bin/sh
if [ "${WASI_PYTHON:-1}" != 0 ] && [ -x /usr/local/wasi-python/bin/python3 ] && [ -x /usr/local/lib/kwwasi-proc ]; then
	exec /usr/local/wasi-python/bin/python3 /usr/bin/colcon "$@"
fi
exec /usr/bin/colcon "$@"
EOF
	chmod 755 "$stage/usr/local/bin/colcon"
	chown 0:0 "$stage/usr/local/bin/colcon"
	echo "stage.sh: installed WASI-native Python into /usr/local/wasi-python (+ /usr/local/bin/colcon wrapper)"
fi
if [ -x "$work/kwwasi-proc" ]; then
	install -m 755 -o 0 -g 0 "$work/kwwasi-proc" "$stage/usr/local/lib/kwwasi-proc"
	echo "stage.sh: installed /usr/local/lib/kwwasi-proc"
fi

# --- the images ---------------------------------------------------------------------
for fmt in $FORMATS; do
	out=$OUT.$fmt
	rm -f "$out"
	case $fmt in
	ext4)
		used=$(du -s --block-size=1M "$stage" | cut -f1)
		size=$((used * 115 / 100 + 128))
		mke2fs -q -t ext4 -L kwroot -m 0 -N $((size * 64)) -d "$stage" "$out" "${size}M"
		e2fsck -fn "$out" >/dev/null
		;;
	erofs)
		# zstd: unkernel's kernel cannot read lz4 images (guest/lib/image.sh).
		# No -Eztailpacking together with -Efragments (same source).
		mkfs.erofs --quiet -L kwroot -zzstd,level=15 -C131072 -Efragments "$out" "$stage"
		fsck.erofs "$out" >/dev/null
		;;
	*) echo "stage.sh: unknown format $fmt" >&2; exit 2 ;;
	esac
	chown "${HOST_UID:-0}:${HOST_GID:-0}" "$out"
	echo "stage.sh: $out ($(du -h --apparent-size "$out" | cut -f1))"
done
