#!/usr/bin/env bash
# Builds hell.mjs and hell.wasm (fldigi's Hellschreiber modem for the web page) into $OUT with emcc.
#   source ~/emsdk/emsdk_env.sh
#   OUT=$PWD/modem/build-wasm bash modem/modes/hell/build.sh
# With CXX=c++ (or clang++) instead, builds a native test program, hell-native-test, into $OUT.
#
# The vendored fldigi files (../../../third_party/fldigi, unchanged) are copied into a staging
# folder first, headers apart from sources, so that the headers feld.h includes and this folder
# replaces (modem.h...) come from fldigi/ here even if other modes vendor fldigi's own copies
# beside feld.h. feldfonts.cxx includes the 15 font files, which go beside it.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
fl="$root/third_party/fldigi/src"
OUT="${OUT:-$root/modem/build-wasm}"
mkdir -p "$OUT"
stage="$(mktemp -d "${TMPDIR:-/tmp}/hell-build.XXXXXX")"
trap 'rm -rf "$stage"' EXIT

mkdir -p "$stage/include" "$stage/src" "$stage/fonts"
for h in feld.h fontdef.h filters.h fftfilt.h gfft.h mbuffer.h complex.h misc.h globals.h; do
  cp "$fl/include/$h" "$stage/include/"
done
cp "$fl/feld/feld.cxx" "$fl/filters/filters.cxx" "$fl/filters/fftfilt.cxx" "$fl/misc/misc.cxx" "$stage/src/"
cp "$fl"/feld/Feld*.cxx "$fl/feld/feldfonts.cxx" "$stage/fonts/"

srcs=("$stage"/src/*.cxx "$stage/fonts/feldfonts.cxx" "$here/fldigi_shim.cpp" "$here/hell_core.cpp")
flags=(-std=c++17 -O2 -I"$here/fldigi" -I"$here" -I"$stage/include")
quiet=(-w)   # fldigi's code is noisy; the shim builds clean with -Wall separately

if [[ -n "${CXX:-}" ]]; then
  "$CXX" "${flags[@]}" "${quiet[@]}" "${srcs[@]}" "$here/test/native_test.cpp" -o "$OUT/hell-native-test"
  echo "built $OUT/hell-native-test"
  exit 0
fi

em++ "${flags[@]}" "${quiet[@]}" "${srcs[@]}" "$here/hell_wasm.cpp" \
  -lembind \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createHell \
  -sENVIRONMENT=web,worker,node \
  -sALLOW_MEMORY_GROWTH=1 \
  -o "$OUT/hell.mjs"
ls -l "$OUT/hell.mjs" "$OUT/hell.wasm"
