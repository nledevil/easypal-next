#!/usr/bin/env bash
# Builds thor.mjs and thor.wasm (fldigi's THOR and DominoEX modems for the web page) into $OUT
# with emcc.
#   source ~/emsdk/emsdk_env.sh
#   OUT=$PWD/modem/build-wasm bash modem/modes/thor/build.sh
# With CXX=c++ (or clang++) instead, builds a native test program, thor-native-test, into $OUT.
#
# The vendored fldigi files (../../../third_party/fldigi, unchanged) are copied into a staging
# folder first, headers apart from sources, so that the headers thor.h and dominoex.h include and
# this folder replaces (modem.h, sound.h, picture.h...) come from fldigi/ here even if other modes
# vendor fldigi's own copies beside thor.h. thor-pic.cxx, THOR's pictures, is not vendored:
# thor.cxx includes it into itself, and finds the stand-in in fldigi/ here.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
fl="$root/third_party/fldigi/src"
OUT="${OUT:-$root/modem/build-wasm}"
mkdir -p "$OUT"
stage="$(mktemp -d "${TMPDIR:-/tmp}/thor-build.XXXXXX")"
trap 'rm -rf "$stage"' EXIT

mkdir -p "$stage/include" "$stage/src"
for h in thor.h thorvaricode.h dominoex.h dominovar.h mfskvaricode.h interleave.h viterbi.h \
         filters.h fftfilt.h gfft.h mbuffer.h complex.h misc.h globals.h; do
  cp "$fl/include/$h" "$stage/include/"
done
cp "$fl/thor/thor.cxx" "$fl/thor/thorvaricode.cxx" "$fl/dominoex/dominoex.cxx" "$fl/dominoex/dominovar.cxx" \
   "$fl/mfsk/mfskvaricode.cxx" "$fl/mfsk/interleave.cxx" "$fl/filters/viterbi.cxx" \
   "$fl/filters/filters.cxx" "$fl/filters/fftfilt.cxx" "$fl/misc/misc.cxx" "$stage/src/"

srcs=("$stage"/src/*.cxx "$here/fldigi_shim.cpp" "$here/thor_core.cpp")
flags=(-std=c++17 -O2 -I"$here/fldigi" -I"$here" -I"$stage/include")
quiet=(-w)   # fldigi's code is noisy; the shim builds clean with -Wall separately

if [[ -n "${CXX:-}" ]]; then
  "$CXX" "${flags[@]}" "${quiet[@]}" "${srcs[@]}" "$here/test/native_test.cpp" -o "$OUT/thor-native-test"
  echo "built $OUT/thor-native-test"
  exit 0
fi

em++ "${flags[@]}" "${quiet[@]}" "${srcs[@]}" "$here/thor_wasm.cpp" \
  -lembind \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createThor \
  -sENVIRONMENT=web,worker,node \
  -sALLOW_MEMORY_GROWTH=1 \
  -o "$OUT/thor.mjs"
ls -l "$OUT/thor.mjs" "$OUT/thor.wasm"
