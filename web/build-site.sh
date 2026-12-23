#!/usr/bin/env bash
# build-site.sh SITE_DIR -- the static web site: runtime, Java runtime image, JabRef, page.
#
#   SITE/runtime/openjdk25.{js,wasm}       VM + class-library natives + JavaFX natives
#   SITE/runtime/openjdk25-jre.{json,data.gz}  Java runtime image, mounted at /java
#   SITE/app/jabref-app.{json,data.gz.NNN} JabRef jars (in pieces under 50 MB), mounted at /app
#   SITE/index.html, page.*, *.js          the page
#
# Inputs (see build.sh): out/jdk25 (jdk/package-jdk.sh), out/jfx (jfx/build-jfx.sh),
# out/jabref-app (jabref/build-app.sh), upstream/kit, envs/host.
set -euo pipefail
JW=$(cd "$(dirname "$0")/.." && pwd)
SITE=${1:?usage: build-site.sh SITE_DIR}
: "${BOOT_JDK:?source envs/activate.sh first}"
unset EMCC_CFLAGS            # the emscripten activation sets -g0, which drops function names
JDKP=$JW/out/jdk25
JMODS=$JW/upstream/jdk25u/build/emscripten-zero/wasm-jmods
KIT=$JW/upstream/kit
WORK=$JW/out/site-work
rm -rf "$SITE" "$WORK"
mkdir -p "$SITE/runtime" "$SITE/app" "$WORK"
SITE=$(cd "$SITE" && pwd)

# 1. VM: libjvm, the class-library natives and the JavaFX natives in one module.
#    The launcher sources come from this tree (out/jdk25 may be a cached build).
cp "$JW"/jdk/kit/{jvm-main.c,poll-wait.c} "$JDKP/share/openjdk25-wasm/"
jni=()
for a in "$JW"/out/jfx/lib/lib*.a; do jni+=(--jni-archive "$a"); done
bash "$JW/jdk/openjdk25-wasm-link" --prefix "$JDKP" --host-prefix "$JW/envs/host" --module \
  -o "$SITE/runtime/openjdk25.js" "${jni[@]}" -- --profiling-funcs

# 2. Java runtime image: the whole JDK except the developer tools
DROP="jdk.compiler jdk.javadoc jdk.jshell jdk.jdeps jdk.jlink jdk.jpackage jdk.jartool jdk.jdi
      jdk.jdwp.agent jdk.jfr jdk.management.jfr jdk.editpad jdk.internal.ed jdk.internal.le
      jdk.internal.opt jdk.jstatd jdk.jcmd jdk.jconsole jdk.management.agent"
mods=$(for m in "$JMODS"/*.jmod; do basename "$m" .jmod; done |
       grep -vxF -f <(tr -s ' \n' '\n' <<<"$DROP" | grep -v '^$') | paste -sd,)
"$BOOT_JDK/bin/jlink" --module-path "$JMODS" --add-modules "$mods" \
  --strip-debug --no-man-pages --no-header-files --disable-plugin generate-jli-classes \
  --output "$WORK/jre"
# files jlink does not produce: native library placeholders, fonts, jvm.cfg
cp -a "$JDKP"/jdk-wasm/lib/*.so "$JDKP/jdk-wasm/lib/zero" "$JDKP/jdk-wasm/lib/fonts" \
      "$JDKP/jdk-wasm/lib/fontconfig.properties" "$JDKP/jdk-wasm/lib/jvm.cfg" "$WORK/jre/lib/"
cp "$JW/jfx/fonts/logicalfonts.properties" "$WORK/jre/lib/fonts/"
rm -f "$WORK/jre/lib/ct.sym"          # only javac --release reads it
bash "$KIT/stage-jre.sh" "$WORK/jre" "$WORK/jre-staged"
python3 "$KIT/pack-jre.py" "$WORK/jre-staged" "$SITE/runtime/openjdk25-jre" --root /java --gzip

# 3. JabRef
python3 "$JW/tools/pack_app.py" "$JW/out/jabref-app" "$SITE/app" --gzip --name jabref-app --split 45

# 4. page
cp "$JW"/web/{index.html,page.js,page.css,jfxwasm.js,jabref-web.js} "$KIT/coi-serviceworker.js" "$SITE/"
JREV=$(git -C "$JW/upstream/jabref" rev-parse --short HEAD 2>/dev/null || echo unknown)
printf '{"jabref":"main@%s","jdk":"25.0.5.1","javafx":"27.0.1.1","date":"%s"}\n' \
  "$JREV" "$(date -u +%Y-%m-%d)" > "$SITE/build-info.json"
rm -rf "$WORK"
echo "site: $SITE ($(du -sh "$SITE" | cut -f1))"
