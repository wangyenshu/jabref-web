#!/usr/bin/env bash
# create.sh -- the conda environments of the build, made with micromamba:
#   envs/tools  emscripten 4.0.9, clang, node (emscripten-forge "openjdk-tools")
#   envs/build  boot JDK 25, autoconf, make and other build tools (conda-forge)
#   envs/host   wasm32 libraries: x11.wasm, fontconfig, libffi (emscripten-forge)
# Uses micromamba from PATH, or downloads it into envs/bin.
set -euo pipefail
JW=$(cd "$(dirname "$0")/.." && pwd)
MM=${MICROMAMBA:-$(command -v micromamba || true)}
if [ -z "$MM" ]; then
  mkdir -p "$JW/envs"
  curl -fsSL https://micro.mamba.pm/api/micromamba/linux-64/latest | tar -xj -C "$JW/envs" bin/micromamba
  MM=$JW/envs/bin/micromamba
fi
export MAMBA_ROOT_PREFIX=${MAMBA_ROOT_PREFIX:-$JW/envs/.mamba}
EF=https://repo.prefix.dev/emscripten-forge-4x
[ -d "$JW/envs/tools" ] || "$MM" create -y -q -p "$JW/envs/tools" --platform linux-64 \
  -c "$EF" -c conda-forge openjdk-tools=0.2.0
[ -d "$JW/envs/build" ] || "$MM" create -y -q -p "$JW/envs/build" -c conda-forge \
  openjdk=25 libcups font-ttf-dejavu autoconf make pkg-config zip unzip file
[ -d "$JW/envs/host" ] || "$MM" create -y -q -p "$JW/envs/host" --platform emscripten-wasm32 \
  -c "$EF" -c conda-forge x11-wasm=0.1.1 fontconfig libffi-pthread
echo "environments ready in $JW/envs"
