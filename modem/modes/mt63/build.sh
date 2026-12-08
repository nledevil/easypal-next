#!/usr/bin/env bash
# Builds mt63.mjs and mt63.wasm (fldigi's MT63 modem for the web page) into $OUT with emcc.
#   source ~/emsdk/emsdk_env.sh
#   OUT=$PWD/modem/build-wasm bash modem/modes/mt63/build.sh
# With CXX=c++ (or clang++) instead, builds a native test program, mt63-native-test, into $OUT.
#
# The vendored fldigi files (../../../third_party/fldigi, unchanged) are copied into a staging
# folder first, headers apart from sources, so that the headers mt63.h includes and this folder
# replaces (modem.h...) come from fldigi/ here even if other modes vendor fldigi's own copies
# beside mt63.h. symbol.dat and mt63intl.dat (the symbol shape and the interleave patterns) go
# beside mt63base.cxx, which includes them.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
fl="$root/third_party/fldigi/src"
OUT="${OUT:-$root/modem/build-wasm}"
mkdir -p "$OUT"
stage="$(mktemp -d "${TMPDIR:-/tmp}/mt63-build.XXXXXX")"
trap 'rm -rf "$stage"' EXIT

mkdir -p "$stage/include" "$stage/src"
for h in mt63.h mt63base.h dsp.h globals.h; do cp "$fl/include/$h" "$stage/include/"; done
cp "$fl/mt63/mt63.cxx" "$fl/mt63/mt63base.cxx" "$fl/mt63/dsp.cxx" "$fl/mt63/symbol.dat" "$fl/mt63/mt63intl.dat" "$stage/src/"

srcs=("$stage/src/mt63.cxx" "$stage/src/mt63base.cxx" "$stage/src/dsp.cxx" "$here/fldigi_shim.cpp" "$here/mt63_core.cpp")
flags=(-std=c++17 -O2 -I"$here/fldigi" -I"$here" -I"$stage/include")
quiet=(-w)   # fldigi's code is noisy; the shim builds clean with -Wall separately

if [[ -n "${CXX:-}" ]]; then
  "$CXX" "${flags[@]}" "${quiet[@]}" "${srcs[@]}" "$here/test/native_test.cpp" -o "$OUT/mt63-native-test"
  echo "built $OUT/mt63-native-test"
  exit 0
fi

em++ "${flags[@]}" "${quiet[@]}" "${srcs[@]}" "$here/mt63_wasm.cpp" \
  -lembind \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createMt63 \
  -sENVIRONMENT=web,worker,node \
  -sALLOW_MEMORY_GROWTH=1 \
  -o "$OUT/mt63.mjs"
ls -l "$OUT/mt63.mjs" "$OUT/mt63.wasm"
