#!/usr/bin/env bash
# Builds fldigi's PSK modem (third_party/fldigi, unchanged) with this folder's shim into
# $OUT/psk.mjs + psk.wasm, with plain emcc:
#   source ~/emsdk/emsdk_env.sh
#   OUT=$PWD/modem/build-wasm bash modem/modes/psk/build.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
fl="$here/../../../third_party/fldigi/src"
OUT="${OUT:-$here/../../build-wasm}"
mkdir -p "$OUT"
emcc -O2 -std=c++17 -lembind -Wno-vla-cxx-extension -Wno-unused-but-set-variable \
  -I"$here/shim" -I"$here" -I"$fl/include" \
  "$fl/psk/psk.cxx" "$fl/psk/pskvaricode.cxx" "$fl/psk/pskcoeff.cxx" "$fl/psk/pskeval.cxx" \
  "$fl/filters/filters.cxx" "$fl/filters/viterbi.cxx" \
  "$fl/mfsk/interleave.cxx" "$fl/mfsk/mfskvaricode.cxx" "$fl/misc/misc.cxx" \
  "$here/psk_shim.cpp" "$here/psk_engine.cpp" "$here/psk_wasm.cpp" \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createPsk \
  -sENVIRONMENT=web,worker,node -sALLOW_MEMORY_GROWTH=1 \
  -o "$OUT/psk.mjs"
ls -l "$OUT/psk.mjs" "$OUT/psk.wasm"
