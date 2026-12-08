#!/usr/bin/env bash
# Builds fsq.mjs and fsq.wasm (fldigi's FSQ and IFKP modems for the web page) into $OUT with emcc.
#   source ~/emsdk/emsdk_env.sh
#   OUT=$PWD/modem/build-wasm bash modem/modes/fsq/build.sh
# With CXX=c++ (or clang++) instead, builds a native test program, fsq-native-test, into $OUT.
#
# The vendored fldigi files (../../../third_party/fldigi, unchanged) are copied into a staging
# folder first, headers apart from sources, so that the headers fsq.h and ifkp.h include and this
# folder replaces (modem.h, trx.h, picture.h...) come from fldigi/ here even if other modes vendor
# fldigi's own copies beside fsq.h. fsq-pic.cxx, bitmaps.cxx and ifkp-pic.cxx (pictures, the S/N
# meter's bitmaps) are not vendored: fsq.cxx and ifkp.cxx include them into themselves, and find
# the stand-ins in fldigi/ here.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
fl="$root/third_party/fldigi/src"
OUT="${OUT:-$root/modem/build-wasm}"
mkdir -p "$OUT"
stage="$(mktemp -d "${TMPDIR:-/tmp}/fsq-build.XXXXXX")"
trap 'rm -rf "$stage"' EXIT

mkdir -p "$stage/include" "$stage/src"
for h in fsq.h ifkp.h crc8.h filters.h gfft.h complex.h misc.h globals.h; do
  cp "$fl/include/$h" "$stage/include/"
done
cp "$fl/fsq/fsq.cxx" "$fl/fsq/fsq_varicode.cxx" "$fl/ifkp/ifkp.cxx" "$fl/ifkp/ifkp_varicode.cxx" \
   "$fl/filters/filters.cxx" "$fl/misc/misc.cxx" "$stage/src/"

# fsq_varicode.cxx and ifkp_varicode.cxx are included into fsq.cxx and ifkp.cxx, not built alone.
srcs=("$stage/src/fsq.cxx" "$stage/src/ifkp.cxx" "$stage/src/filters.cxx" "$stage/src/misc.cxx"
      "$here/fldigi_shim.cpp" "$here/fsq_core.cpp")
flags=(-std=c++17 -O2 -I"$here/fldigi" -I"$here" -I"$stage/include")
quiet=(-w)   # fldigi's code is noisy; the shim builds clean with -Wall separately

if [[ -n "${CXX:-}" ]]; then
  "$CXX" "${flags[@]}" "${quiet[@]}" "${srcs[@]}" "$here/test/native_test.cpp" -o "$OUT/fsq-native-test"
  echo "built $OUT/fsq-native-test"
  exit 0
fi

em++ "${flags[@]}" "${quiet[@]}" "${srcs[@]}" "$here/fsq_wasm.cpp" \
  -lembind \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createFsq \
  -sENVIRONMENT=web,worker,node \
  -sALLOW_MEMORY_GROWTH=1 \
  -o "$OUT/fsq.mjs"
ls -l "$OUT/fsq.mjs" "$OUT/fsq.wasm"
