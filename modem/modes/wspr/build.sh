#!/usr/bin/env bash
# Builds wspr.mjs + wspr.wasm: WSJT-X's WSPR decoder (wsprd) and encoder (wsprsim's
# get_wspr_channel_symbols) for the browser, from ../../../third_party/wsjtx/lib/wsprd (unchanged)
# and this folder's wrapper. Plain emcc; needs an activated Emscripten SDK
# (source ~/emsdk/emsdk_env.sh) and single-precision FFTW for wasm (libfftw3f.a), which
# modem/wasm/build-fftw.sh builds beside the double-precision one HamDRM uses.
#   OUT=$PWD/modem/build-wasm bash modem/modes/wspr/build.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
src="$root/third_party/wsjtx/lib/wsprd"
fftw="$root/modem/wasm/deps/fftw"
out="${OUT:-$root/modem/build-wasm}"
[ -f "$fftw/lib/libfftw3f.a" ] || { echo "no $fftw/lib/libfftw3f.a: run modem/wasm/build-fftw.sh first" >&2; exit 1; }
mkdir -p "$out"

# As WSJT-X's lib/wsprd/Makefile: -O3 -ffast-math. wsprd.c's main() becomes wsprd_main, which
# wspr_wasm.c calls. Its warnings are WSJT-X's, not ours, so they are quietened.
emcc -O3 -ffast-math -std=gnu11 \
  -Wno-unused-result -Wno-unused-but-set-variable -Wno-unused-variable -Wno-missing-braces \
  -Wno-format-overflow -Wno-string-plus-int -Wno-implicit-function-declaration \
  -I"$src" -I"$fftw/include" \
  -Dmain=wsprd_main "$src/wsprd.c" \
  "$src/wsprd_utils.c" "$src/wsprsim_utils.c" "$src/fano.c" "$src/jelinek.c" "$src/nhash.c" "$src/tab.c" \
  "$here/osdwspr.c" "$here/wspr_wasm.c" \
  "$fftw/lib/libfftw3f.a" \
  --post-js "$here/api.js" \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createWspr \
  -sENVIRONMENT=web,worker,node \
  -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=8MB \
  -sINVOKE_RUN=0 -sFORCE_FILESYSTEM=1 \
  -sEXPORTED_FUNCTIONS=_malloc,_free,_wspr_run,_wspr_encode,_wspr_encode_check \
  -sEXPORTED_RUNTIME_METHODS=FS,ccall,HEAPU8 \
  -o "$out/wspr.mjs"
ls -l "$out/wspr.mjs" "$out/wspr.wasm"
