#!/usr/bin/env bash
# build-app.sh JABREF_INSTALL JFX_OUT OUT_APPDIR
#
# Prepares JabRef's runtime jars (the :jabgui:installDist lib/ folder) for the wasm JDK:
#   - javafx-graphics gets Monocle and its Wasm platform (from JFX_OUT, see jfx/build-jfx.sh)
#   - native libraries inside jars are removed (none can load in WebAssembly)
#   - jars that only carry native programs are left out (embedded PostgreSQL binaries)
# and adds the web launcher (jabref-web.jar).
set -euo pipefail
SRC=$(cd "$1/lib" && pwd)
JFX=$(cd "$2" && pwd)
OUT=$3
HERE=$(cd "$(dirname "$0")/.." && pwd)
: "${BOOT_JDK:?source envs/activate.sh first}"
rm -rf "$OUT"; mkdir -p "$OUT/lib"
OUT=$(cd "$OUT" && pwd)
W=$(mktemp -d); trap 'rm -rf "$W"' EXIT

for j in "$SRC"/*.jar; do
  n=$(basename "$j")
  case $n in
    embedded-postgres-binaries-*) continue ;;
  esac
  cp "$j" "$W/$n"
  if [[ $n == javafx-graphics-* ]]; then
    # add Monocle + Wasm platform classes and resources from our javafx-graphics build
    mkdir -p "$W/fxg"
    (cd "$W/fxg" && unzip -q -o "$JFX/modules/javafx-graphics.jar" 'com/sun/glass/ui/monocle/*')
    (cd "$W/fxg" && zip -q -r "$W/$n" com)
    rm -rf "$W/fxg"
  fi
  zip -q -d "$W/$n" '*.so' '*.so.*' '*.dll' '*.dylib' '*.jnilib' '*.a' >/dev/null 2>&1 || true
  mv "$W/$n" "$OUT/lib/$n"
done

# web launcher
mkdir -p "$W/classes"
"$BOOT_JDK/bin/javac" --release 25 -nowarn -d "$W/classes" \
  --module-path "$OUT/lib" --add-modules javafx.graphics \
  --add-exports javafx.graphics/com.sun.glass.ui.monocle=ALL-UNNAMED \
  "$HERE"/launcher/src/org/jabref/web/*.java
printf 'Main-Class: org.jabref.web.WebLauncher\n' > "$W/mf"
(cd "$W/classes" && "$BOOT_JDK/bin/jar" cfm0 "$OUT/jabref-web.jar" "$W/mf" .)
echo "app: $(ls "$OUT/lib" | wc -l) jars, $(du -sh "$OUT" | cut -f1)"
