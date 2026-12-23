# Source this before running the build scripts by hand (build.sh does it itself):
# emscripten and clang from envs/tools, autoconf/make and the boot JDK 25 from envs/build,
# wasm libraries (x11.wasm, fontconfig, libffi) from envs/host. Safe under `set -euo pipefail`.
__jw_opts=$(set +o); set +eu
unset _JAVA_OPTIONS JAVA_TOOL_OPTIONS
export JW="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
__jw_tools="${JW_TOOLS:-$JW/envs/tools}"
export CONDA_PREFIX="$__jw_tools"
. "$__jw_tools/etc/conda/activate.d/activate_emscripten_emscripten-wasm32.sh"
export PATH="$__jw_tools/bin:$JW/envs/build/bin:$PATH"
export BOOT_JDK="$JW/envs/build/lib/jvm"
export HOST_PREFIX="$JW/envs/host"
export BUILD_PREFIX="$JW/envs/build"
eval "$__jw_opts"; unset __jw_opts __jw_tools
