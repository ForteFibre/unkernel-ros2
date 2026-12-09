#!/usr/bin/env bash
# Builds CPython 3.14.11 for wasm32-wasip1-threads with the _kwproc built-in module
# (subprocess/pipe/waitpid/chmod/getcwd/chdir over unkernel's extended kwwasi).
#
# Output: build/wasi-python/
# Prerequisite: wasi-sdk 29.0 (downloaded automatically or reused from /tmp/wasi-llvm).
set -euo pipefail
cd "$(dirname "$0")/.."

REPO="$PWD"
WORK="${WASI_PYTHON_WORK:-/tmp/wasi-python}"
OUT="$REPO/build/wasi-python"
PY_VER="${PY_VER:-3.14.11}"
WASI_VER=29
WASI_SDK="wasi-sdk-${WASI_VER}.0-x86_64-linux"
WASI_SDK_URL="https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-${WASI_VER}/${WASI_SDK}.tar.gz"

export PATH="/usr/local/bin:/usr/bin:/bin"
mkdir -p "$WORK"
cd "$WORK"

if [ -d "/tmp/wasi-llvm/$WASI_SDK" ]; then
  WASI_SDK_PATH="/tmp/wasi-llvm/$WASI_SDK"
elif [ -d "$WORK/$WASI_SDK" ]; then
  WASI_SDK_PATH="$WORK/$WASI_SDK"
else
  echo "=== Downloading $WASI_SDK ==="
  curl -fSL -o wasi-sdk.tar.gz "$WASI_SDK_URL"
  tar -xzf wasi-sdk.tar.gz
  WASI_SDK_PATH="$WORK/$WASI_SDK"
fi

if [ ! -d "$WORK/src" ]; then
  echo "=== Downloading CPython $PY_VER ==="
  curl -fSL -o cpython.tar.gz "https://github.com/python/cpython/archive/refs/tags/v${PY_VER}.tar.gz"
  tar -xzf cpython.tar.gz
  mv "cpython-${PY_VER}" src
fi

cp "$REPO/wasi-python/_kwprocmodule.c" "$WORK/src/Modules/_kwprocmodule.c"

echo "=== Stage 1: Build native host Python $PY_VER ==="
if [ ! -x "$WORK/build-host/python" ]; then
  mkdir -p "$WORK/build-host"
  cd "$WORK/build-host"
  CC=/usr/bin/gcc CXX=/usr/bin/g++ "$WORK/src/configure" --disable-test-modules
  make -j"$(nproc)" python
fi

echo "=== Stage 2: Cross-compile CPython $PY_VER (wasm32-wasip1-threads + _kwproc) ==="
mkdir -p "$WORK/build-wasi/Modules"
cd "$WORK/build-wasi"
cat > Modules/Setup.local <<'EOF'
*static*
_kwproc _kwprocmodule.c
EOF

export WASI_SDK_PATH
export CONFIG_SITE="$WORK/src/Tools/wasm/wasi/config.site-wasm32-wasi"
export PKG_CONFIG_PATH=""
export PKG_CONFIG_LIBDIR="${WASI_SDK_PATH}/share/wasi-sysroot/lib/pkgconfig:${WASI_SDK_PATH}/share/wasi-sysroot/share/pkgconfig"
export PKG_CONFIG_SYSROOT_DIR="${WASI_SDK_PATH}/share/wasi-sysroot"
export CC="${WASI_SDK_PATH}/bin/clang --target=wasm32-wasip1-threads --sysroot=${WASI_SDK_PATH}/share/wasi-sysroot -pthread"
export CPP="${WASI_SDK_PATH}/bin/clang-cpp --target=wasm32-wasip1-threads --sysroot=${WASI_SDK_PATH}/share/wasi-sysroot"
export AR="${WASI_SDK_PATH}/bin/llvm-ar"
export RANLIB="${WASI_SDK_PATH}/bin/ranlib"
export CFLAGS="-O2 -mcpu=lime1 -pthread -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_GETPID"
export LDFLAGS="-pthread -lwasi-emulated-signal -lwasi-emulated-process-clocks -lwasi-emulated-getpid -Wl,--import-memory,--shared-memory,--max-memory=2147483648,-z,stack-size=4194304,--stack-first"

if [ ! -f Makefile ]; then
  "$WORK/src/configure" \
    --host=wasm32-unknown-wasip1 \
    --build="$("$WORK/src/config.guess")" \
    --with-build-python="$WORK/build-host/python" \
    --prefix=/usr/local/wasi-python \
    --disable-ipv6 \
    --disable-test-modules \
    --without-ensurepip
fi

make -j"$(nproc)" python.wasm
rm -rf "$WORK/stage"
make install DESTDIR="$WORK/stage"

"$WASI_SDK_PATH/bin/llvm-strip" "$WORK/stage/usr/local/wasi-python/bin/python3.14.wasm"
ln -sf python3.14.wasm "$WORK/stage/usr/local/wasi-python/bin/python3"
ln -sf _sysconfigdata__wasi_wasm32-wasi.py "$WORK/stage/usr/local/wasi-python/lib/python3.14/_sysconfigdata__linux_wasm32-wasi.py"

SITE="$WORK/stage/usr/local/wasi-python/lib/python3.14/site-packages"
cp "$REPO/wasi-python/_kwproc_init.py" "$SITE/_kwproc_init.py"
echo "import _kwproc_init" > "$SITE/_kwproc_init.pth"

# Strip static archives (~80 MB), C headers, and unused GUI/test stdlib dirs.
rm -rf \
  "$WORK/stage/usr/local/wasi-python/include" \
  "$WORK/stage/usr/local/wasi-python/share" \
  "$WORK/stage/usr/local/wasi-python/lib/pkgconfig" \
  "$WORK/stage/usr/local/wasi-python/lib/libpython3.14.a" \
  "$WORK/stage/usr/local/wasi-python/lib/python3.14/config-3.14-wasm32-wasi/libpython3.14.a" \
  "$WORK/stage/usr/local/wasi-python/lib/python3.14/ensurepip" \
  "$WORK/stage/usr/local/wasi-python/lib/python3.14/idlelib" \
  "$WORK/stage/usr/local/wasi-python/lib/python3.14/tkinter" \
  "$WORK/stage/usr/local/wasi-python/lib/python3.14/turtledemo" \
  "$WORK/stage/usr/local/wasi-python/lib/python3.14/pydoc_data"

rm -rf "$OUT"
cp -a "$WORK/stage/usr/local/wasi-python" "$OUT"
ls -lh "$OUT/bin/python3.14.wasm"
