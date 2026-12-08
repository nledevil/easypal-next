#!/usr/bin/env bash
# Builds jt65.mjs + jt65.wasm: JT65 (A, B and C) and JT9-1, decoders and encoders, for the browser.
# The decoders are C ports of WSJT-X's Fortran (jt65_dec.c, jt9_dec.c, packjt.c here; the Fortran
# stays vendored unchanged in ../../../third_party/wsjtx/lib as their reference); WSJT-X's C is
# compiled unchanged: the soft Reed-Solomon decoder and Phil Karn's codec (lib/ftrsd), igray.c, and
# wsprd's Fano decoder and convolutional encoder (lib/wsprd/fano.c, tab.c), which JT9 shares.
# Plain emcc; needs an activated Emscripten SDK (source ~/emsdk/emsdk_env.sh) and single-precision
# FFTW for wasm (libfftw3f.a, from modem/wasm/build-fftw.sh).
#   OUT=$PWD/modem/build-wasm bash modem/modes/jt65/build.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
lib="$root/third_party/wsjtx/lib"
fftw="$root/modem/wasm/deps/fftw"
out="${OUT:-$root/modem/build-wasm}"
[ -f "$fftw/lib/libfftw3f.a" ] || { echo "no $fftw/lib/libfftw3f.a: run modem/wasm/build-fftw.sh first" >&2; exit 1; }
mkdir -p "$out"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT

# WSJT-X's C, unchanged. ftrsdap.c makes a new Reed-Solomon codec on every call and never frees
# it: its init_rs_int is renamed to jt_init_rs_once (jt65_dec.c), which makes one and keeps it.
# The ftrsd codec files are built for int symbols (BIGSYM), as WSJT-X's CMakeLists does.
emcc -O3 -w -I"$lib/ftrsd" -Dinit_rs_int=jt_init_rs_once -c "$lib/ftrsd/ftrsdap.c" -o "$tmp/ftrsdap.o"
for f in init_rs encode_rs decode_rs; do emcc -O3 -w -DBIGSYM=1 -I"$lib/ftrsd" -c "$lib/ftrsd/$f.c" -o "$tmp/$f.o"; done
emcc -O3 -w -c "$lib/igray.c" -o "$tmp/igray.o"
emcc -O3 -w -I"$lib/wsprd" -c "$lib/wsprd/fano.c" -o "$tmp/fano.o"
emcc -O3 -w -c "$lib/wsprd/tab.c" -o "$tmp/tab.o"

emcc -O3 -std=gnu11 -Wall -Wno-unused-but-set-variable \
  -I"$here" -I"$lib/wsprd" -I"$fftw/include" \
  "$here/jt65_dec.c" "$here/jt9_dec.c" "$here/packjt.c" "$here/jt_fft.c" "$here/jt_wasm.c" \
  "$tmp"/*.o "$fftw/lib/libfftw3f.a" \
  --post-js "$here/api.js" \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createJt65 \
  -sENVIRONMENT=web,worker,node \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=64MB -sSTACK_SIZE=1MB \
  -sEXPORTED_FUNCTIONS=_malloc,_free,_jt_decode65,_jt_context65,_jt_clear_avg65,_jt_avg_info65,_jt_decode9,_jt_gen65,_jt_gen9,_jt_decode_size \
  -sEXPORTED_RUNTIME_METHODS=HEAPF32,HEAP32,UTF8ToString,stringToUTF8,lengthBytesUTF8 \
  -o "$out/jt65.mjs"
ls -l "$out/jt65.mjs" "$out/jt65.wasm"
