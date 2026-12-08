#!/usr/bin/env bash
# Builds mfsk.mjs and mfsk.wasm (fldigi's MFSK modem for the web page) into $OUT with emcc.
#   source ~/emsdk/emsdk_env.sh
#   OUT=$PWD/modem/build-wasm bash modem/modes/mfsk/build.sh
# With CXX=c++ (or clang++) instead, builds a native test program, mfsk-native-test, into $OUT.
#
# The vendored fldigi files (../../../third_party/fldigi, unchanged) are copied into a staging
# folder first, headers apart from sources, so that the headers mfsk.h and mfsk.cxx include and
# this folder replaces (modem.h, picture.h, FL/...) come from fldigi/ here even if other modes
# vendor fldigi's own copies beside mfsk.h. mfsk-pic.cxx (MFSK pictures), which mfsk.cxx includes,
# is not vendored: fldigi/mfsk-pic.cxx here stands in for it.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
fl="$root/third_party/fldigi/src"
OUT="${OUT:-$root/modem/build-wasm}"
mkdir -p "$OUT"
stage="$(mktemp -d "${TMPDIR:-/tmp}/mfsk-build.XXXXXX")"
trap 'rm -rf "$stage"' EXIT

mkdir -p "$stage/include" "$stage/src"
for h in mfsk.h interleave.h mfskvaricode.h viterbi.h filters.h complex.h mbuffer.h misc.h globals.h; do cp "$fl/include/$h" "$stage/include/"; done
cp "$fl/mfsk/mfsk.cxx" "$fl/mfsk/interleave.cxx" "$fl/mfsk/mfskvaricode.cxx" \
   "$fl/filters/filters.cxx" "$fl/filters/viterbi.cxx" "$fl/misc/misc.cxx" "$stage/src/"

srcs=("$stage/src/mfsk.cxx" "$stage/src/interleave.cxx" "$stage/src/mfskvaricode.cxx"
      "$stage/src/filters.cxx" "$stage/src/viterbi.cxx" "$stage/src/misc.cxx"
      "$here/fldigi_shim.cpp" "$here/mfsk_core.cpp")
flags=(-std=c++17 -O2 -I"$here/fldigi" -I"$here" -I"$stage/include")
quiet=(-w)   # fldigi's code is noisy; the shim builds clean with -Wall separately

if [[ -n "${CXX:-}" ]]; then
  "$CXX" "${flags[@]}" "${quiet[@]}" "${srcs[@]}" "$here/test/native_test.cpp" -o "$OUT/mfsk-native-test"
  echo "built $OUT/mfsk-native-test"
  exit 0
fi

em++ "${flags[@]}" "${quiet[@]}" "${srcs[@]}" "$here/mfsk_wasm.cpp" \
  -lembind \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createMfsk \
  -sENVIRONMENT=web,worker,node \
  -sALLOW_MEMORY_GROWTH=1 \
  -o "$OUT/mfsk.mjs"
ls -l "$OUT/mfsk.mjs" "$OUT/mfsk.wasm"
