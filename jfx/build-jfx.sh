#!/usr/bin/env bash
# build-jfx.sh JFX_SRC JFX_JARS JDK_PREFIX OUT
#
# OpenJFX for the wasm JDK:
#   OUT/modules/*.jar   JavaFX module jars. javafx.graphics is the published jar plus
#                       Monocle (not in desktop builds) and its Wasm platform, compiled
#                       from JFX_SRC; native .so files are removed from all jars.
#   OUT/lib/*.a         the natives JavaFX loads on the software path, compiled with
#                       emcc as static libraries (JNI_OnLoad_<lib> entry points):
#                       glass_wasm, prism_sw, javafx_font, javafx_font_freetype, javafx_iio
#
# JFX_SRC   openjdk/jfx27u checkout with the wasm patches applied
# JFX_JARS  directory with the published javafx-*-<version>-linux*.jar files
# JDK_PREFIX the packaged wasm JDK (lib/wasm-native, share/openjdk25-wasm/include)
set -euo pipefail
JFX=$(cd "$1" && pwd)
JARS=$(cd "$2" && pwd)
JDKP=$(cd "$3" && pwd)
OUT=$4
mkdir -p "$OUT"; OUT=$(cd "$OUT" && pwd)
: "${BOOT_JDK:?source envs/activate.sh first}"
JDK_SRC="${JDK_SRC:-$(dirname "$0")/../upstream/jdk25u}"
JDK_SRC=$(cd "$JDK_SRC" && pwd)
G=$JFX/modules/javafx.graphics/src/main
W=$OUT/work
rm -rf "$W" "$OUT/modules" "$OUT/lib"
mkdir -p "$W" "$OUT/modules" "$OUT/lib"
unset EMCC_CFLAGS

jar_of() { ls "$JARS"/javafx-"$1"-*.jar | head -1; }
MP="$(jar_of base):$(jar_of graphics)"

# ------------------------------------------------------------------ Java
# Monocle (+ Wasm platform) as part of javafx.graphics, and JNI headers for the
# classes whose natives are built below.
echo "== javac: Monocle"
# only these sources are compiled; everything else comes from the published jar
SRC="$W/src"
mkdir -p "$SRC"
(cd "$G/java" && cp --parents -r com/sun/glass/ui/monocle "$SRC/" && cp --parents \
   com/sun/pisces/AbstractSurface.java com/sun/pisces/JavaSurface.java \
   com/sun/pisces/PiscesRenderer.java com/sun/pisces/Transform6.java \
   com/sun/pisces/RendererBase.java com/sun/javafx/font/freetype/OSFreetype.java \
   com/sun/javafx/iio/jpeg/JPEGImageLoader.java "$SRC/")
find "$SRC" -name '*.java' > "$W/sources.txt"
if ! "$BOOT_JDK/bin/javac" --release 25 -nowarn -implicit:none -encoding UTF-8 \
     --module-path "$MP" --patch-module "javafx.graphics=$SRC" \
     -d "$W/classes" -h "$W/hdr" @"$W/sources.txt" > "$W/javac.log" 2>&1; then
  cat "$W/javac.log" >&2; echo "javac failed" >&2; exit 1
fi
grep -v '^Note:' "$W/javac.log" || true

echo "== jars"
for j in "$JARS"/javafx-*.jar; do
  name=$(basename "$j" | sed -E 's/-[0-9][^-]*(-linux[^.]*)?\.jar$//')   # javafx-graphics
  case $name in javafx-web|javafx-media) continue ;; esac               # not used
  cp "$j" "$OUT/modules/$name.jar"
  zip -q -d "$OUT/modules/$name.jar" '*.so' >/dev/null 2>&1 || true
done
# only the Monocle package goes into the jar: the other recompiled classes are unchanged
(cd "$W/classes" && zip -q -r "$OUT/modules/javafx-graphics.jar" com/sun/glass/ui/monocle)
(cd "$G/resources" && zip -q -r "$OUT/modules/javafx-graphics.jar" com/sun/glass/ui/monocle)   # cursor images

# ------------------------------------------------------------------ natives
THREAD="-pthread -sUSE_PTHREADS=1 -sSHARED_MEMORY=1"
# -ffile-prefix-map: __FILE__ in the binary is relative to the source tree, not this machine
CFLAGS=(-O2 $THREAD -msimd128 -sSUPPORT_LONGJMP=wasm -DSTATIC_BUILD=1 -DINLINE=inline -ffile-prefix-map="$JFX/="
        -I"$JDKP/share/openjdk25-wasm/include" -I"$W/hdr" -w)
lib() {   # lib NAME FLAGS... -- SOURCES...
  local name=$1; shift
  local flags=() srcs=()
  while [ "$1" != "--" ]; do flags+=("$1"); shift; done; shift
  srcs=("$@")
  local od="$W/obj/$name"; mkdir -p "$od"
  local objs=()
  for s in "${srcs[@]}"; do
    local o="$od/$(basename "${s%.*}").o"
    emcc "${CFLAGS[@]}" "${flags[@]}" -c "$s" -o "$o"
    objs+=("$o")
  done
  rm -f "$OUT/lib/lib$name.a"
  emar rcs "$OUT/lib/lib$name.a" "${objs[@]}"
  echo "   lib$name.a (${#objs[@]} objects)"
}
echo "== natives"
lib glass_wasm -- "$G/native-glass/wasm/glass_wasm.c"
lib prism_sw -I"$G/native-prism-sw" -- "$G"/native-prism-sw/*.c
lib javafx_font -I"${HOST_PREFIX:?}/include" -- "$G/native-font/fontpath_linux.c"
lib javafx_font_freetype -D_ENABLE_HARFBUZZ \
    -I"$JDK_SRC/src/java.desktop/share/native/libfreetype/include" -- "$G/native-font/freetype.c"
# JavaFX's libjpeg (v9) and its loader share function names with the JDK's libjavajpeg
# (v6b) in the one wasm module: build once, then rename every global symbol except the
# JNI entry points and build again.
lib javafx_iio -I"$G/native-iio/libjpeg" -- "$G/native-iio/jpegloader.c" "$G"/native-iio/libjpeg/*.c
"$(em-config LLVM_ROOT)/llvm-nm" --defined-only "$OUT/lib/libjavafx_iio.a" 2>/dev/null \
  | awk '$2 ~ /^[TDBR]$/ { print $3 }' | grep -vE '^(Java_|JNI_On)' | sort -u \
  | sed 's/.*/#define & jfxiio_&/' > "$W/jfxiio_rename.h"
echo "   renaming $(wc -l < "$W/jfxiio_rename.h") symbols of javafx_iio"
lib javafx_iio -include "$W/jfxiio_rename.h" -I"$G/native-iio/libjpeg" -- "$G/native-iio/jpegloader.c" "$G"/native-iio/libjpeg/*.c

# placeholders: the JDK and JavaFX check a library file exists before using the static one
for a in "$OUT"/lib/lib*.a; do touch "$OUT/lib/$(basename "$a" .a).so"; done
echo "done: $OUT"
