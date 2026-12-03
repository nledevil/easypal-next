#!/usr/bin/env bash
# Builds FFTW 3.3.10 (double + float) for WebAssembly into wasm/deps/fftw.
# Needs an activated Emscripten SDK (source ~/emsdk/emsdk_env.sh).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
ver=3.3.10
sha256=56c932549852cddcfafdab3820b0200c7742675be92179e59e6215b340e26467
work="$here/deps/build"; prefix="$here/deps/fftw"
mkdir -p "$work"; cd "$work"
[ -f fftw-$ver.tar.gz ] || curl -fsSLO "https://www.fftw.org/fftw-$ver.tar.gz"
echo "$sha256  fftw-$ver.tar.gz" | shasum -a 256 -c -
rm -rf fftw-$ver && tar xzf fftw-$ver.tar.gz && cd fftw-$ver
for precision in "" "--enable-float"; do
  emconfigure ./configure --prefix="$prefix" --disable-fortran --disable-shared --enable-static \
    --disable-threads --disable-doc $precision CFLAGS="-O3" >/dev/null
  emmake make -j8 >/dev/null
  emmake make install >/dev/null
  emmake make distclean >/dev/null
done
ls -la "$prefix/lib"
