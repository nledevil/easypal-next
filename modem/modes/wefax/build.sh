#!/usr/bin/env bash
# Builds wefax.mjs and wefax.wasm (fldigi's weather fax and NAVTEX receivers for the web page)
# into $OUT with emcc.
#   source ~/emsdk/emsdk_env.sh
#   OUT=$PWD/modem/build-wasm bash modem/modes/wefax/build.sh
# With CXX=c++ (or clang++) instead, builds a native test program, wefax-native-test, into $OUT.
#
# The vendored fldigi files (../../../third_party/fldigi, unchanged) are copied into a staging
# folder first, headers apart from sources, so that the headers wefax.h and navtex.h include and
# this folder replaces (modem.h, logbook.h...) come from fldigi/ here even if other modes vendor
# fldigi's own copies beside wefax.h. fldigi's fax windows (wefax-pic.cxx, wefax_map.cxx, FLTK)
# are not vendored: wefax_pic.cpp here stands in for them, declared in fldigi/wefax-pic.h.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
fl="$root/third_party/fldigi/src"
OUT="${OUT:-$root/modem/build-wasm}"
mkdir -p "$OUT"
stage="$(mktemp -d "${TMPDIR:-/tmp}/wefax-build.XXXXXX")"
trap 'rm -rf "$stage"' EXIT

mkdir -p "$stage/include" "$stage/src"
for h in wefax.h navtex.h filters.h fftfilt.h gfft.h mbuffer.h complex.h misc.h globals.h; do
  cp "$fl/include/$h" "$stage/include/"
done
cp "$fl/wefax/wefax.cxx" "$fl/navtex/navtex.cxx" "$fl/filters/filters.cxx" "$fl/filters/fftfilt.cxx" \
   "$fl/misc/misc.cxx" "$stage/src/"

srcs=("$stage"/src/*.cxx "$here/fldigi_shim.cpp" "$here/wefax_pic.cpp" "$here/apt_guard.cpp" "$here/navtex_afc.cpp" "$here/fax_core.cpp")
flags=(-std=c++17 -O2 -I"$here/fldigi" -I"$here" -I"$stage/include")
quiet=(-w ${EXTRA_FLAGS:-})   # fldigi's code is noisy; the shim builds clean with -Wall separately

if [[ -n "${CXX:-}" ]]; then
  "$CXX" "${flags[@]}" "${quiet[@]}" "${srcs[@]}" "$here/test/native_test.cpp" -o "$OUT/wefax-native-test"
  echo "built $OUT/wefax-native-test"
  exit 0
fi

em++ "${flags[@]}" "${quiet[@]}" "${srcs[@]}" "$here/fax_wasm.cpp" \
  -lembind \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createWefax \
  -sENVIRONMENT=web,worker,node \
  -sALLOW_MEMORY_GROWTH=1 \
  -o "$OUT/wefax.mjs"
ls -l "$OUT/wefax.mjs" "$OUT/wefax.wasm"
