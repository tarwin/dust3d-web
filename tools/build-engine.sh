#!/usr/bin/env bash
# Builds the WASM engine into public/engine (browser) and build/engine/node (tests).
# Needs the Emscripten SDK: https://emscripten.org/docs/getting_started/downloads.html
set -euo pipefail
cd "$(dirname "$0")/.."
if ! command -v emcc >/dev/null; then
  for env in "${EMSDK:-}/emsdk_env.sh" "$HOME/emsdk/emsdk_env.sh"; do
    [ -f "$env" ] && { source "$env" >/dev/null 2>&1; break; }
  done
fi
command -v emcc >/dev/null || { echo "emcc not found: install/activate emsdk first" >&2; exit 1; }
git submodule update --init vendor/dust3d
emcmake cmake -S engine -B build/engine -DCMAKE_BUILD_TYPE="${BUILD_TYPE:-Release}" >/dev/null
cmake --build build/engine -j"$(getconf _NPROCESSORS_ONLN)"
