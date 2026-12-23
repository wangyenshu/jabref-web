#!/usr/bin/env bash
# build-jdk.sh -- build OpenJDK 25 (Zero) for emscripten-wasm32 from a patched jdk25u tree.
#
#   build-jdk.sh SRC_DIR [make targets...]
#
# Derived from emscripten-forge's openjdk21 recipe (build.sh). Differences for 25:
#   * no --enable-static-build (removed in JDK 23); `make static-libs-image` builds the
#     static archives, compiled with -DSTATIC_BUILD=1 by the build system itself.
#   * boot JDK 25.
set -euxo pipefail

SRC_DIR=$(cd "$1" && pwd)
shift

: "${BOOT_JDK:?source envs/activate.sh first}"
: "${HOST_PREFIX:?}"
: "${BUILD_PREFIX:?}"
JOBS="${JOBS:-$(nproc)}"
CONF=emscripten-zero

EMSDK_SYSROOT="$(em-config CACHE)/sysroot"
EMSDK_LLVM_BIN="$(em-config LLVM_ROOT)"

THREAD_FLAGS="-pthread -sUSE_PTHREADS=1 -sSHARED_MEMORY=1"

FFI_INCLUDE="$HOST_PREFIX/include/libffi-pthread"
FFI_LIB="$HOST_PREFIX/lib/libffi-pthread"

JVM_FEATURES="zero,serialgc,epsilongc,parallelgc,g1gc,cds,jvmti,management,services,jni-check,vm-structs"

EXTRA_INC="$SRC_DIR/build/extra-include"
mkdir -p "$EXTRA_INC"
cp -R "$BUILD_PREFIX/include/cups" "$EXTRA_INC/"

cd "$SRC_DIR"
CONFIGURE_ARGS=(
  --with-conf-name="$CONF"
  --build="$(uname -m)-pc-linux-gnu"
  --openjdk-target=wasm32-unknown-emscripten
  --with-boot-jdk="$BOOT_JDK"
  --with-build-jdk="$BOOT_JDK"
  --with-toolchain-type=clang
  --with-jvm-variants=zero
  --with-jvm-features="$JVM_FEATURES"
  --disable-jvm-feature-jfr
  --disable-jvm-feature-jvmci
  --disable-jvm-feature-dtrace
  --disable-jvm-feature-compiler1
  --disable-jvm-feature-compiler2
  --disable-jvm-feature-shenandoahgc
  --disable-jvm-feature-zgc
  --with-libffi-include="$FFI_INCLUDE"
  --with-libffi-lib="$FFI_LIB"
  --with-sysroot="$EMSDK_SYSROOT"
  --with-extra-cflags="$THREAD_FLAGS -D__EMSCRIPTEN__ -I$HOST_PREFIX/include -I$EXTRA_INC"
  --with-extra-cxxflags="$THREAD_FLAGS -D__EMSCRIPTEN__ -fwasm-exceptions -I$HOST_PREFIX/include -I$EXTRA_INC"
  --with-extra-ldflags="-pthread"
  --with-freetype=bundled
  --with-libjpeg=bundled
  --with-giflib=bundled
  --with-libpng=bundled
  --with-lcms=bundled
  --with-zlib=bundled
  --with-cups=no
  --disable-warnings-as-errors
  --with-debug-level=release
  --with-native-debug-symbols=none
  --disable-precompiled-headers
  --with-num-cores="$JOBS"
  CC=emcc CXX=em++ AR=emar
  NM="$EMSDK_LLVM_BIN/llvm-nm"
  STRIP="$EMSDK_LLVM_BIN/llvm-strip"
  OBJCOPY="$EMSDK_LLVM_BIN/llvm-objcopy"
  OBJDUMP="$EMSDK_LLVM_BIN/llvm-objdump"
  BUILD_CC=clang BUILD_CXX=clang++
)

if [ ! -f "build/$CONF/spec.gmk" ] || \
   [ "$(cat "build/$CONF/.configure-args" 2>/dev/null)" != "${CONFIGURE_ARGS[*]}" ]; then
  bash configure "${CONFIGURE_ARGS[@]}"
  echo "${CONFIGURE_ARGS[*]}" > "build/$CONF/.configure-args"
fi

if [ $# -gt 0 ]; then
  make CONF="$CONF" JOBS="$JOBS" "$@"
  exit 0
fi

# class files, the static libjvm and the static class-library natives (lib*.a)
make CONF="$CONF" buildtools copy gendata java JOBS="$JOBS"
make CONF="$CONF" hotspot-zero-static-libs JOBS="$JOBS"
make CONF="$CONF" static-libs-image JOBS="$JOBS"
