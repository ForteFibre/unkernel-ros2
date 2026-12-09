#!/usr/bin/env bash
# Builds a WASI-native LLVM/Clang/LLD multi-call binary (llvm-driver, wasm32-wasip1)
# targeting aarch64-linux-gnu, for native WebAssembly execution inside unkernel via
# kwwasi (binfmt_misc + serveWasiPrograms).
#
# Output: build/wasi-llvm/{bin,libexec,lib/clang/22/include}
#   - libexec/llvm-driver: single Wasm binary providing clang, clang++, ld.lld, llvm-ar, etc.
#   - bin/clang, bin/clang++: wrapper handling -c in-process and link via ld.lld
#
# Based on YoWASP/clang (LLVM 22.1.0 + WASI patch 97196c8e), plus two fixes for
# unkernel/kwwasi:
#   1. Process.inc: check ::close(FD) < 0 before returning errnoAsErrorCode()
#   2. raw_ostream.cpp: return 64 KiB buffer in raw_fd_ostream::preferred_buffer_size()
#      on __wasi__ (st_blksize is 0 in wasi-libc, which otherwise makes output unbuffered
#      and causes ~150k extra WASI syscalls per object file).
set -euo pipefail
cd "$(dirname "$0")/.."

WORK="${WASI_LLVM_WORK:-/tmp/wasi-llvm}"
OUT="$PWD/build/wasi-llvm"
WASI_VER=29
WASI_SDK="wasi-sdk-${WASI_VER}.0-x86_64-linux"
WASI_SDK_URL="https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-${WASI_VER}/${WASI_SDK}.tar.gz"
LLVM_COMMIT="97196c8eeb1d495fa43bb8af2fb26af5ef5b89fb"
LLVM_URL="https://github.com/YoWASP/llvm-project/archive/${LLVM_COMMIT}.tar.gz"

export PATH="/usr/local/bin:/usr/bin:/bin"
mkdir -p "$WORK"
cd "$WORK"

if [ ! -d "$WASI_SDK" ]; then
  echo "=== Downloading $WASI_SDK ==="
  curl -fSL -o wasi-sdk.tar.gz "$WASI_SDK_URL"
  tar -xzf wasi-sdk.tar.gz
fi
WASI_SDK_PATH="$WORK/$WASI_SDK"

if [ ! -d llvm-src ]; then
  echo "=== Downloading YoWASP/llvm-project@${LLVM_COMMIT:0:8} ==="
  curl -fSL -o llvm-src.tar.gz "$LLVM_URL"
  tar -xzf llvm-src.tar.gz
  mv "llvm-project-${LLVM_COMMIT}" llvm-src
fi

# Patch 1: SafelyCloseFileDescriptor must not return stale errno when close() succeeds.
python3 - <<'PY'
p = "llvm-src/llvm/lib/Support/Unix/Process.inc"
s = open(p).read()
old = "#if defined(__wasi__)\n  ::close(FD);\n  return errnoAsErrorCode();\n#else"
new = "#if defined(__wasi__)\n  if (::close(FD) < 0)\n    return errnoAsErrorCode();\n  return std::error_code();\n#else"
if old in s:
    open(p, "w").write(s.replace(old, new, 1))
    print("Patched Process.inc")
PY

# Patch 2: 64 KiB output buffer on WASI (st_blksize is 0 in wasi-libc).
python3 - <<'PY'
p = "llvm-src/llvm/lib/Support/raw_ostream.cpp"
s = open(p).read()
old = "#elif defined(__MVS__)"
new = "#elif defined(__wasi__)\n  if (FD == 1 || FD == 2)\n    return 0;\n  return 65536;\n#elif defined(__MVS__)"
if "#elif defined(__wasi__)" not in s and old in s:
    open(p, "w").write(s.replace(old, new, 1))
    print("Patched raw_ostream.cpp")
PY

WASI_TARGET="wasm32-wasip1"
WASI_CFLAGS="--sysroot ${WASI_SDK_PATH}/share/wasi-sysroot -mcpu=lime1 -D_WASI_EMULATED_MMAN -flto=thin"
WASI_LDFLAGS="--sysroot ${WASI_SDK_PATH}/share/wasi-sysroot -lwasi-emulated-mman -Wl,--max-memory=4294967296 -Wl,-z,stack-size=8388608,--stack-first -flto=thin -Wl,--strip-all"

cat > Toolchain-WASI-LLVM.cmake <<END
set(CMAKE_SYSTEM_NAME WASI)
set(CMAKE_SYSTEM_VERSION 1)
set(CMAKE_SYSTEM_PROCESSOR wasm32)
set(WASI 1)
list(APPEND CMAKE_MODULE_PATH "${WASI_SDK_PATH}/share/cmake")

set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_PACKAGE ONLY)

set(CMAKE_C_COMPILER ${WASI_SDK_PATH}/bin/clang)
set(CMAKE_C_COMPILER_TARGET ${WASI_TARGET})
set(CMAKE_CXX_COMPILER ${WASI_SDK_PATH}/bin/clang++)
set(CMAKE_CXX_COMPILER_TARGET ${WASI_TARGET})
set(CMAKE_LINKER ${WASI_SDK_PATH}/bin/wasm-ld)
set(CMAKE_AR ${WASI_SDK_PATH}/bin/ar)
set(CMAKE_RANLIB ${WASI_SDK_PATH}/bin/ranlib)

set(CMAKE_C_FLAGS "${WASI_CFLAGS}")
set(CMAKE_CXX_FLAGS "${WASI_CFLAGS}")
set(CMAKE_EXE_LINKER_FLAGS "${WASI_LDFLAGS}")
END

echo "=== Stage 1: Native llvm-tblgen & clang-tblgen ==="
if [ ! -f llvm-tblgen-build/bin/llvm-tblgen ] || [ ! -f llvm-tblgen-build/bin/clang-tblgen ]; then
  cmake -G Ninja -B llvm-tblgen-build -S llvm-src/llvm \
    -DCMAKE_C_COMPILER=/usr/bin/gcc \
    -DCMAKE_CXX_COMPILER=/usr/bin/g++ \
    -DCMAKE_BUILD_TYPE=Release \
    -DLLVM_BUILD_RUNTIME=OFF \
    -DLLVM_BUILD_TOOLS=OFF \
    -DLLVM_INCLUDE_UTILS=OFF \
    -DLLVM_INCLUDE_RUNTIMES=OFF \
    -DLLVM_INCLUDE_EXAMPLES=OFF \
    -DLLVM_INCLUDE_TESTS=OFF \
    -DLLVM_INCLUDE_BENCHMARKS=OFF \
    -DLLVM_INCLUDE_DOCS=OFF \
    -DLLVM_TARGETS_TO_BUILD=AArch64 \
    -DLLVM_ENABLE_PROJECTS="clang" \
    -DCLANG_BUILD_EXAMPLES=OFF \
    -DCLANG_BUILD_TOOLS=OFF \
    -DCLANG_INCLUDE_TESTS=OFF
  cmake --build llvm-tblgen-build --target llvm-tblgen clang-tblgen
fi

echo "=== Stage 2: Cross-compile llvm-driver (clang + lld, AArch64) to wasm32-wasip1 ==="
cmake -G Ninja -B llvm-build -S llvm-src/llvm \
  -DCMAKE_TOOLCHAIN_FILE="$WORK/Toolchain-WASI-LLVM.cmake" \
  -DLLVM_NATIVE_TOOL_DIR="$WORK/llvm-tblgen-build/bin" \
  -DCMAKE_BUILD_TYPE=MinSizeRel \
  -DLLVM_ENABLE_ASSERTIONS=OFF \
  -DLLVM_BUILD_SHARED_LIBS=OFF \
  -DLLVM_ENABLE_PIC=OFF \
  -DLLVM_BUILD_STATIC=ON \
  -DLLVM_ENABLE_THREADS=OFF \
  -DLLVM_ENABLE_ZLIB=OFF \
  -DLLVM_ENABLE_ZSTD=OFF \
  -DLLVM_ENABLE_LIBXML2=OFF \
  -DLLVM_ENABLE_TERMINFO=OFF \
  -DLLVM_BUILD_RUNTIME=OFF \
  -DLLVM_BUILD_TOOLS=OFF \
  -DLLVM_INCLUDE_UTILS=OFF \
  -DLLVM_BUILD_UTILS=OFF \
  -DLLVM_INCLUDE_RUNTIMES=OFF \
  -DLLVM_INCLUDE_EXAMPLES=OFF \
  -DLLVM_INCLUDE_TESTS=OFF \
  -DLLVM_INCLUDE_BENCHMARKS=OFF \
  -DLLVM_INCLUDE_DOCS=OFF \
  -DLLVM_TARGETS_TO_BUILD=AArch64 \
  -DLLVM_DEFAULT_TARGET_TRIPLE=aarch64-linux-gnu \
  -DLLVM_TOOL_LLVM_DRIVER_BUILD=ON \
  -DLLVM_TOOL_LLVM_AR_BUILD=ON \
  -DLLVM_TOOL_LLVM_NM_BUILD=ON \
  -DLLVM_TOOL_LLVM_OBJCOPY_BUILD=ON \
  -DLLVM_TOOL_LLVM_OBJDUMP_BUILD=ON \
  -DLLVM_TOOL_LLVM_READOBJ_BUILD=ON \
  -DLLVM_TOOL_LLVM_SIZE_BUILD=ON \
  -DLLVM_TOOL_LLVM_GSYMUTIL_BUILD=OFF \
  -DLLVM_TOOL_DSYMUTIL_BUILD=OFF \
  -DLLVM_TOOL_LLVM_DWP_BUILD=OFF \
  -DLLVM_TOOL_LLVM_DEBUGINFOD_BUILD=OFF \
  -DLLVM_TOOL_LLVM_DEBUGINFOD_FIND_BUILD=OFF \
  -DLLVM_TOOL_LLVM_ML_BUILD=OFF \
  -DLLVM_TOOL_LLVM_LIPO_BUILD=OFF \
  -DLLVM_TOOL_LLVM_LIBTOOL_DARWIN_BUILD=OFF \
  -DLLVM_TOOL_LLVM_IFS_BUILD=OFF \
  -DLLVM_TOOL_LLVM_RC_BUILD=OFF \
  -DLLVM_TOOL_LLVM_CXXFILT_BUILD=OFF \
  -DLLVM_TOOL_LLVM_CGDATA_BUILD=OFF \
  -DLLVM_TOOL_LLVM_SYMBOLIZER_BUILD=OFF \
  -DLLVM_ENABLE_PROJECTS="clang;lld" \
  -DCLANG_ENABLE_ARCMT=OFF \
  -DCLANG_ENABLE_STATIC_ANALYZER=OFF \
  -DCLANG_INCLUDE_TESTS=OFF \
  -DCLANG_BUILD_TOOLS=OFF \
  -DCLANG_TOOL_CLANG_SCAN_DEPS_BUILD=OFF \
  -DCLANG_TOOL_CLANG_INSTALLAPI_BUILD=OFF \
  -DCLANG_BUILD_EXAMPLES=OFF \
  -DCLANG_INCLUDE_DOCS=OFF \
  -DCLANG_LINKS_TO_CREATE="clang;clang++" \
  -DLLD_BUILD_TOOLS=OFF

cmake --build llvm-build --target llvm-driver clang-resource-headers

echo "=== Staging $OUT ==="
rm -rf "$OUT"
mkdir -p "$OUT/bin" "$OUT/libexec" "$OUT/lib/clang/22"
cp llvm-build/bin/llvm "$OUT/libexec/llvm-driver"
chmod 755 "$OUT/libexec/llvm-driver"
for t in clang clang++ ld.lld lld llvm-ar llvm-ranlib llvm-nm llvm-objcopy llvm-objdump llvm-readobj llvm-size llvm-strip; do
  ln -sf llvm-driver "$OUT/libexec/$t"
done
cp -r llvm-build/lib/clang/22/include "$OUT/lib/clang/22/"

cat > "$OUT/bin/clang-wrapper" <<'WRAP'
#!/bin/bash
set -euo pipefail
SELF_DIR="$(cd "$(dirname "$0")" && pwd)"
LIBEXEC="$SELF_DIR/../libexec"
RESDIR="$SELF_DIR/../lib/clang/22"
TOOL="$(basename "$0")"
case "$TOOL" in
  clang++|c++|g++|wasi-clang++) REAL_TOOL="clang++" ;;
  *) REAL_TOOL="clang" ;;
esac

# Fast path: compile-only / preprocess / assembly / depgen / PCH / standalone info.
# Clang runs -cc1 in-process (-fintegrated-cc1 is default), so no subprocesses are needed.
FAST=0
HAS_V=0
for arg in "$@"; do
  case "$arg" in
    -c|-E|-S|-M|-MM|-fsyntax-only|-###|--version|-dumpmachine|-dumpversion|-print-*|c++-header|c-header)
      FAST=1
      break
      ;;
    -v)
      HAS_V=1
      ;;
  esac
done

if [ "$FAST" = 0 ] && [ "$HAS_V" = 1 ] && [ "$#" -eq 1 ]; then
  FAST=1
fi

if [ "$FAST" = 1 ]; then
  exec "$LIBEXEC/$REAL_TOOL" -resource-dir="$RESDIR" --target=aarch64-linux-gnu "$@"
fi

# Link or compile+link path: ask clang -### with --ld-path for exact subcommands,
# then execute each through WASI-native llvm-driver (clang -cc1 and/or ld.lld).
TMP_ERR="$(mktemp)"
TMP_FILES=()
cleanup() {
  rm -f "$TMP_ERR" "${TMP_FILES[@]:-}"
}
trap cleanup EXIT

if ! "$LIBEXEC/$REAL_TOOL" -resource-dir="$RESDIR" --target=aarch64-linux-gnu --ld-path="$LIBEXEC/ld.lld" -### "$@" 2>"$TMP_ERR"; then
  cat "$TMP_ERR" >&2
  exit 1
fi

if [ "$HAS_V" = 1 ]; then
  cat "$TMP_ERR" >&2
fi

RAN=0
while IFS= read -r line; do
  case "$line" in
    ' "'*)
      eval "set -- $line"
      cmd="$1"
      shift
      base="$(basename "$cmd")"
      case "$base" in
        clang*|cc1*)
          prev=""
          for a in "$@"; do
            if [ "$prev" = "-o" ] && [[ "$a" == /tmp/* ]]; then
              TMP_FILES+=("$a")
            fi
            prev="$a"
          done
          "$LIBEXEC/$REAL_TOOL" "$@"
          RAN=1
          ;;
        ld.lld*|lld*|ld*)
          "$LIBEXEC/ld.lld" "$@"
          RAN=1
          ;;
        *)
          "$cmd" "$@"
          RAN=1
          ;;
      esac
      ;;
  esac
done < "$TMP_ERR"

if [ "$RAN" = 0 ]; then
  exec "$LIBEXEC/$REAL_TOOL" -resource-dir="$RESDIR" --target=aarch64-linux-gnu "$@"
fi
WRAP
chmod 755 "$OUT/bin/clang-wrapper"
ln -sf clang-wrapper "$OUT/bin/clang"
ln -sf clang-wrapper "$OUT/bin/clang++"
for t in ld.lld llvm-ar llvm-ranlib llvm-nm llvm-objcopy llvm-objdump llvm-readobj llvm-size llvm-strip; do
  ln -sf "../libexec/$t" "$OUT/bin/$t"
done
ls -lh "$OUT/libexec/llvm-driver"
