#!/usr/bin/env bash
# build.sh -- build the JabRef web site from source.
#
#   ./build.sh                 all stages, in order
#   ./build.sh STAGE...        only the named stages
#
# Stages:
#   envs     conda environments (emscripten, boot JDK 25, wasm libraries)     envs/
#   sources  OpenJDK 25u, OpenJFX 27u, JabRef and the kit, patched;
#            JavaFX jars from Maven Central                                    upstream/, dl/
#   jdk      OpenJDK 25 (Zero interpreter) for wasm32-emscripten              out/jdk25
#   jfx      JavaFX natives and the Monocle "Wasm" platform                   out/jfx
#   jabref   JabRef (gradle :jabgui:installDist)                              upstream/jabref/jabgui/build
#   app      JabRef jars for the browser + the web launcher                   out/jabref-app
#   site     the static site                                                  out/site
#
# Needs: Linux x86_64, git, curl, python3, about 10 GB of disk. The jdk stage is the long one.
# Stages can be re-run: `make` and gradle only rebuild what changed.
set -euo pipefail
JW=$(cd "$(dirname "$0")" && pwd)
cd "$JW"

JDK_REPO=https://github.com/openjdk/jdk25u.git      JDK_REF=jdk-25.0.5.1-ga
JFX_REPO=https://github.com/openjdk/jfx27u.git      JFX_REF=27.0.1.1-ga
JABREF_REPO=https://github.com/JabRef/jabref.git    JABREF_REF=984c192333a760e3941e2dacc3807185c8340449
KIT_REPO=https://github.com/wangyenshu/openjdk21-kit.git  KIT_REF=v0.2.0
JFX_VERSION=27.0.1.1
MAVEN=https://repo1.maven.org/maven2/org/openjfx
ORIG_JAVA_TOOL_OPTIONS=${JAVA_TOOL_OPTIONS-}     # proxy settings gradle may need

log() { printf '\n=== %s\n' "$*"; }
activate() { . "$JW/envs/activate.sh"; }

# clone REPO at REF (tag or commit) into DIR, shallow; skipped once DIR has a checkout
fetch() {
  local repo=$1 ref=$2 dir=$3
  # check DIR/.git first: git -C alone would find an enclosing repository
  [ -e "$dir/.git" ] && git -C "$dir" rev-parse -q --verify HEAD >/dev/null && return 0
  git init -q "$dir"
  git -C "$dir" remote add origin "$repo" 2>/dev/null || git -C "$dir" remote set-url origin "$repo"
  git -C "$dir" fetch -q --depth 1 origin "$ref"
  git -C "$dir" checkout -q FETCH_HEAD
}

# apply a patch series once (branch jabref-web marks a patched tree)
patch_tree() {
  local dir=$1; shift
  git -C "$dir" rev-parse -q --verify refs/heads/jabref-web >/dev/null && return 0
  git -C "$dir" -c user.name=jabref-web -c user.email=jabref-web@localhost am -q "$@"
  git -C "$dir" branch jabref-web
}

stage_envs() {
  log "environments"
  bash envs/create.sh
}

stage_sources() {
  log "sources"
  mkdir -p upstream dl/javafx
  fetch "$JDK_REPO" "$JDK_REF" upstream/jdk25u
  patch_tree upstream/jdk25u "$JW"/patches/jdk25u/*.patch
  fetch "$JFX_REPO" "$JFX_REF" upstream/jfx27u
  patch_tree upstream/jfx27u "$JW"/patches/jfx27u/*.patch
  fetch "$KIT_REPO" "$KIT_REF" upstream/kit
  fetch "$JABREF_REPO" "$JABREF_REF" upstream/jabref
  git -C upstream/jabref submodule update --init --depth 1 ||
    git -C upstream/jabref submodule update --init
  for p in "$JW"/patches/jabref/*.patch; do      # apply unless already applied
    git -C upstream/jabref apply --reverse --check "$p" 2>/dev/null || git -C upstream/jabref apply "$p"
  done
  # published JavaFX jars: Java classes for compiling Monocle against (natives are not used).
  # javafx-graphics 27.0.1.1 has no linux (x64) jar on Maven Central; the aarch64 one has the
  # same classes.
  for j in base:linux controls:linux fxml:linux graphics:linux-aarch64 swing:linux; do
    local m=${j%%:*} c=${j#*:}
    local f=dl/javafx/javafx-$m-$JFX_VERSION-$c.jar
    [ -f "$f" ] && continue
    curl -fsSL --retry 5 --retry-delay 5 -o "$f.part" "$MAVEN/javafx-$m/$JFX_VERSION/javafx-$m-$JFX_VERSION-$c.jar"
    mv "$f.part" "$f"
  done
}

stage_jdk() {
  log "OpenJDK 25 for wasm"
  activate
  bash jdk/build-jdk.sh upstream/jdk25u
  bash jdk/package-jdk.sh upstream/jdk25u out/jdk25
}

stage_jfx() {
  log "JavaFX for wasm"
  activate
  bash jfx/build-jfx.sh upstream/jfx27u dl/javafx out/jdk25 out/jfx
}

stage_jabref() {
  log "JabRef"
  activate
  (
    cd upstream/jabref
    export JAVA_HOME=$BOOT_JDK
    [ -n "$ORIG_JAVA_TOOL_OPTIONS" ] && export JAVA_TOOL_OPTIONS=$ORIG_JAVA_TOOL_OPTIONS
    ./gradlew --no-daemon --console=plain \
      -Dorg.gradle.jvmargs="-Xmx3g" \
      -Porg.gradle.java.installations.paths="$JAVA_HOME" \
      -Porg.gradle.java.installations.auto-download=false \
      :jabgui:installDist -x test
  )
}

stage_app() {
  log "JabRef for the browser"
  activate
  bash jabref/build-app.sh upstream/jabref/jabgui/build/install/jabgui out/jfx out/jabref-app
}

stage_site() {
  log "site"
  activate
  bash web/build-site.sh out/site
}

ALL="envs sources jdk jfx jabref app site"
stages=("$@")
[ ${#stages[@]} -gt 0 ] || read -r -a stages <<<"$ALL"
for s in "${stages[@]}"; do
  case " $ALL " in *" $s "*) "stage_$s" ;; *) echo "unknown stage: $s (stages: $ALL)" >&2; exit 2 ;; esac
done
log "done. Serve the site with: python3 tools/serve.py out/site 8000"
