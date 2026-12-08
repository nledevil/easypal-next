#!/usr/bin/env bash
# Builds rtty.mjs and rtty.wasm (fldigi's RTTY modem for the web page) into $OUT with emcc.
#   source ~/emsdk/emsdk_env.sh
#   OUT=$PWD/modem/build-wasm bash modem/modes/rtty/build.sh
# With CXX=c++ (or clang++) instead, builds a native test program, rtty-native-test, into $OUT.
#
# The vendored fldigi files (../../../third_party/fldigi, unchanged) are copied into a staging
# folder first, headers apart from sources, so that the headers rtty.h includes and this folder
# replaces (modem.h, fsk.h, digiscope.h...) come from fldigi/ here even if other modes vendor
# fldigi's own copies beside rtty.h.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
fl="$root/third_party/fldigi/src"
OUT="${OUT:-$root/modem/build-wasm}"
mkdir -p "$OUT"
stage="$(mktemp -d "${TMPDIR:-/tmp}/rtty-build.XXXXXX")"
trap 'rm -rf "$stage"' EXIT

mkdir -p "$stage/include" "$stage/src"
for h in rtty.h complex.h filters.h fftfilt.h gfft.h misc.h globals.h; do cp "$fl/include/$h" "$stage/include/"; done
cp "$fl/rtty/rtty.cxx" "$fl/filters/filters.cxx" "$fl/filters/fftfilt.cxx" "$stage/src/"

srcs=("$stage/src/rtty.cxx" "$stage/src/filters.cxx" "$stage/src/fftfilt.cxx"
      "$here/fldigi_shim.cpp" "$here/rtty_core.cpp")
flags=(-std=c++17 -O2 -I"$here/fldigi" -I"$here" -I"$stage/include")
quiet=(-w)   # fldigi's code is noisy; the shim builds clean with -Wall separately

if [[ -n "${CXX:-}" ]]; then
  "$CXX" "${flags[@]}" "${quiet[@]}" "${srcs[@]}" "$here/test/native_test.cpp" -o "$OUT/rtty-native-test"
  echo "built $OUT/rtty-native-test"
  exit 0
fi

em++ "${flags[@]}" "${quiet[@]}" "${srcs[@]}" "$here/rtty_wasm.cpp" \
  -lembind \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createRtty \
  -sENVIRONMENT=web,worker,node \
  -sALLOW_MEMORY_GROWTH=1 \
  -o "$OUT/rtty.mjs"
ls -l "$OUT/rtty.mjs" "$OUT/rtty.wasm"
