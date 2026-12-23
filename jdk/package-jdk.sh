#!/usr/bin/env bash
# package-jdk.sh SRC_DIR PREFIX -- lay out a built jdk25u (emscripten-zero) like the
# emscripten-forge openjdk21 package: lib/wasm-native/*.a, jdk-wasm/ (class-library image),
# share/openjdk25-wasm/ (launcher sources and page kit).
# Mirrors steps 4-6 of emscripten-forge's openjdk21 build.sh.
set -euo pipefail
SRC_DIR=$(cd "$1" && pwd)
PREFIX=$2
: "${BOOT_JDK:?source envs/activate.sh first}"
KIT_SRC="${KIT_SRC:-$(dirname "$0")/../upstream/kit}"
KIT_SRC=$(cd "$KIT_SRC" && pwd)
B="$SRC_DIR/build/emscripten-zero"
S="$B/support"
mkdir -p "$PREFIX"
PREFIX=$(cd "$PREFIX" && pwd)
WASM_NATIVE_DIR="$PREFIX/lib/wasm-native"
JDK_IMAGE_DIR="$PREFIX/jdk-wasm"
KIT_DIR="$PREFIX/share/openjdk25-wasm"
rm -rf "$WASM_NATIVE_DIR" "$JDK_IMAGE_DIR" "$KIT_DIR"
mkdir -p "$WASM_NATIVE_DIR" "$KIT_DIR"

# 4. static archives
find "$S/native" -path '*/static/*' -name 'lib*.a' -type f -exec cp {} "$WASM_NATIVE_DIR/" \;
cp "$B/hotspot/variant-zero/libjvm/objs/static/libjvm.a" "$WASM_NATIVE_DIR/"
rm -f "$WASM_NATIVE_DIR/libjsig.a"   # signal chaining shim: not used by a static VM

# 5. class-library image from this build's classes (jmod + jlink of the boot JDK)
VERSION="$(sed -n 's/^VERSION_SHORT := //p' "$B/spec.gmk")"
STAGE="$B/wasm-jmods-stage"
JMODS="$B/wasm-jmods"
rm -rf "$STAGE" "$JMODS"
mkdir -p "$STAGE" "$JMODS"
for mdir in "$B"/jdk/modules/*/; do
  m=$(basename "$mdir")
  case $m in jdk.incubator.vector) ;; jdk.incubator.*) continue ;; esac
  cls="$STAGE/$m/classes"
  mkdir -p "$cls"
  cp -a "$mdir/." "$cls/"
  find "$cls" -name '_the.*' -delete
  args=(--class-path "$cls" --module-version "$VERSION" --target-platform linux-other)
  if [ -d "$S/modules_libs/$m" ]; then
    libs="$STAGE/$m/libs"
    mkdir -p "$libs"
    cp -a "$S/modules_libs/$m/." "$libs/"
    find "$libs" \( -name '*.a' -o -name '*.symbols' -o -name '*.so' -o -name '*.wasm' -o -name '*.js' \) -delete
    find "$libs" -type d -empty -delete
    [ -d "$libs" ] && args+=(--libs "$libs")
  fi
  [ -d "$S/modules_conf/$m" ] && args+=(--config "$S/modules_conf/$m")
  [ -d "$S/modules_legal/$m" ] && args+=(--legal-notices "$S/modules_legal/$m")
  "$BOOT_JDK/bin/jmod" create "${args[@]}" "$JMODS/$m.jmod"
done
"$BOOT_JDK/bin/jlink" --module-path "$JMODS" --add-modules ALL-MODULE-PATH \
  --output "$JDK_IMAGE_DIR" --strip-debug --no-man-pages --no-header-files \
  --disable-plugin generate-jli-classes
# native libraries are statically linked; the JDK checks the files exist before it
# resolves their entry points from the static symbol table
for a in "$WASM_NATIVE_DIR"/lib*.a; do
  n=$(basename "$a" .a)
  case $n in libjvm) continue ;; esac
  touch "$JDK_IMAGE_DIR/lib/$n.so"
done
mkdir -p "$JDK_IMAGE_DIR/lib/zero"
touch "$JDK_IMAGE_DIR/lib/zero/libjvm.so"
[ -f "$JDK_IMAGE_DIR/lib/jvm.cfg" ] || printf -- '-zero KNOWN\n' > "$JDK_IMAGE_DIR/lib/jvm.cfg"

# fonts: no fontconfig in the browser; lib/fontconfig.properties + lib/fonts
mkdir -p "$JDK_IMAGE_DIR/lib/fonts"
FONTS="${BUILD_PREFIX:?}/fonts"
cp "$FONTS"/DejaVu{Sans,Sans-Bold,Sans-Oblique,Sans-BoldOblique,Serif,Serif-Bold,Serif-Italic,Serif-BoldItalic,SansMono,SansMono-Bold,SansMono-Oblique,SansMono-BoldOblique}.ttf \
  "$JDK_IMAGE_DIR/lib/fonts/"
cp "$KIT_SRC/LICENSE-DejaVu" "$JDK_IMAGE_DIR/lib/fonts/LICENSE-DejaVu"
cp "$KIT_SRC/fontconfig.properties" "$JDK_IMAGE_DIR/lib/fontconfig.properties"

# 6. kit: launcher sources and JNI headers
cp "$KIT_SRC"/{shell.html,x11-display-share.c,coi-serviceworker.js} "$KIT_DIR/"
cp "$(dirname "$0")/kit/jvm-main.c" "$KIT_DIR/"   # thread dumps without JVM_DumpAllStacks
cp "$(dirname "$0")/kit/poll-wait.c" "$KIT_DIR/"   # poll() that honours its timeout
mkdir -p "$KIT_DIR/include"
cp "$SRC_DIR/src/java.base/share/native/include/jni.h" \
   "$SRC_DIR/src/java.base/unix/native/include/jni_md.h" "$KIT_DIR/include/"
echo "packaged $(ls "$WASM_NATIVE_DIR" | wc -l) archives, image $(du -sh "$JDK_IMAGE_DIR" | cut -f1)"
