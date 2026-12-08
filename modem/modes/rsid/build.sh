#!/usr/bin/env bash
# Builds fldigi's RSID (third_party/fldigi, unchanged) with this folder's shim into
# $OUT/rsid.mjs + rsid.wasm, with plain emcc:
#   source ~/emsdk/emsdk_env.sh
#   OUT=$PWD/modem/build-wasm bash modem/modes/rsid/build.sh
# rsid_wasm.cpp compiles rsid.cxx (which includes rsid_defs.cxx) into itself, to read its table.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
fl="$here/../../../third_party/fldigi/src"
OUT="${OUT:-$here/../../build-wasm}"
mkdir -p "$OUT"
em++ -O2 -std=c++17 -lembind -w \
  -I"$here/shim" -I"$fl/include" -I"$fl/rsid" \
  "$fl/filters/filters.cxx" "$fl/misc/misc.cxx" \
  "$here/rsid_shim.cpp" "$here/rsid_wasm.cpp" \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createRsid \
  -sENVIRONMENT=web,worker,node -sALLOW_MEMORY_GROWTH=1 \
  -o "$OUT/rsid.mjs"
ls -l "$OUT/rsid.mjs" "$OUT/rsid.wasm"
