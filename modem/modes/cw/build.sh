#!/usr/bin/env bash
# Builds cw.mjs + cw.wasm (fldigi's CW modem, see cw_wasm.cpp) into $OUT with emcc.
#   source ~/emsdk/emsdk_env.sh
#   OUT=$PWD/modem/build-wasm bash modem/modes/cw/build.sh
#
# fldigi's files are compiled unchanged from third_party/fldigi. They are copied into a scratch
# folder first, flat, with only the files this mode vendors: a header's #include "x.h" looks in its
# own folder before the include path, so if fldigi's own modem.h (or another header the shim
# replaces) were vendored beside cw.h by another mode, it would win over the stand-in in shim/.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
fl="$root/third_party/fldigi/src"
OUT="${OUT:-$root/modem/build-wasm}"
mkdir -p "$OUT"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT

for f in cw/cw.cxx cw/morse.cxx filters/filters.cxx \
         include/cw.h include/morse.h include/filters.h include/fftfilt.h include/gfft.h \
         include/complex.h include/mbuffer.h include/misc.h; do
  cp "$fl/$f" "$stage/"
done

# fldigi's code predates some of clang's warnings; they are about its style, not bugs here.
quiet="-Wno-deprecated-declarations -Wno-unused-value -Wno-format-security -Wno-deprecated-register -Wno-literal-conversion -Wno-implicit-const-int-float-conversion"

emcc -O2 -std=c++17 $quiet -DNDEBUG \
  -I"$here/shim" -I"$stage" \
  "$here/cw_wasm.cpp" "$here/shim/fldigi_shim.cpp" \
  "$stage/cw.cxx" "$stage/morse.cxx" "$stage/filters.cxx" \
  -lembind \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createCw \
  -sENVIRONMENT=web,worker,node -sALLOW_MEMORY_GROWTH=1 \
  -o "$OUT/cw.mjs"
ls -l "$OUT/cw.mjs" "$OUT/cw.wasm"
