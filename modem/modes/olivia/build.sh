#!/usr/bin/env bash
# Builds olivia.mjs and olivia.wasm (fldigi's Olivia and Contestia modems for the web page) into
# $OUT with emcc.
#   source ~/emsdk/emsdk_env.sh
#   OUT=$PWD/modem/build-wasm bash modem/modes/olivia/build.sh
# With CXX=c++ (or clang++) instead, builds a native test program, olivia-native-test, into $OUT.
#
# The vendored fldigi files (../../../third_party/fldigi, unchanged) are copied into a staging
# folder first, headers apart from sources, so that the headers olivia.h and contestia.h include and
# this folder replaces (modem.h, sound.h...) come from fldigi/ here even if other modes vendor
# fldigi's own copies beside olivia.h. pj_mfsk-noise-wrap.patch is applied to the staging copy.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
fl="$root/third_party/fldigi/src"
OUT="${OUT:-$root/modem/build-wasm}"
mkdir -p "$OUT"
stage="$(mktemp -d "${TMPDIR:-/tmp}/olivia-build.XXXXXX")"
trap 'rm -rf "$stage"' EXIT

mkdir -p "$stage/include/jalocha" "$stage/src"
for h in olivia.h contestia.h complex.h gfft.h misc.h globals.h; do cp "$fl/include/$h" "$stage/include/"; done
cp "$fl"/include/jalocha/pj_*.h "$stage/include/jalocha/"
cp "$fl/olivia/olivia.cxx" "$fl/contestia/contestia.cxx" "$stage/src/"
# One fix to the staging copy of pj_mfsk.h (an out-of-bounds read; see the patch).
patch -s -d "$stage/include" -p1 < "$here/pj_mfsk-noise-wrap.patch"

srcs=("$stage/src/olivia.cxx" "$stage/src/contestia.cxx" "$here/fldigi_shim.cpp" "$here/olivia_core.cpp")
flags=(-std=c++17 -O2 -I"$here/fldigi" -I"$here" -I"$stage/include")
quiet=(-w)   # fldigi's code is noisy; the shim builds clean with -Wall separately

if [[ -n "${CXX:-}" ]]; then
  "$CXX" "${flags[@]}" "${quiet[@]}" "${srcs[@]}" "$here/test/native_test.cpp" -o "$OUT/olivia-native-test"
  echo "built $OUT/olivia-native-test"
  exit 0
fi

em++ "${flags[@]}" "${quiet[@]}" "${srcs[@]}" "$here/olivia_wasm.cpp" \
  -lembind \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createOlivia \
  -sENVIRONMENT=web,worker,node \
  -sALLOW_MEMORY_GROWTH=1 \
  -o "$OUT/olivia.mjs"
ls -l "$OUT/olivia.mjs" "$OUT/olivia.wasm"
