#!/usr/bin/env bash
# Builds OpenJPEG 2.5.4 (BSD-2-Clause, JPEG 2000 decoder) for WebAssembly into wasm/deps/openjpeg.
# EasyPal sends pictures as JPEG 2000, which browsers cannot display.
# Needs an activated Emscripten SDK (source ~/emsdk/emsdk_env.sh).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
ver=2.5.4
sha256=a695fbe19c0165f295a8531b1e4e855cd94d0875d2f88ec4b61080677e27188a  # same as Homebrew's formula
work="$here/deps/build"; prefix="$here/deps/openjpeg"
mkdir -p "$work"; cd "$work"
[ -f openjpeg-$ver.tar.gz ] || curl -fsSL -o openjpeg-$ver.tar.gz "https://github.com/uclouvain/openjpeg/archive/refs/tags/v$ver.tar.gz"
echo "$sha256  openjpeg-$ver.tar.gz" | shasum -a 256 -c -
rm -rf openjpeg-$ver build-openjpeg && tar xzf openjpeg-$ver.tar.gz
emcmake cmake -S openjpeg-$ver -B build-openjpeg -DCMAKE_BUILD_TYPE=Release \
  -DBUILD_SHARED_LIBS=OFF -DBUILD_STATIC_LIBS=ON -DBUILD_CODEC=OFF -DBUILD_THIRDPARTY=OFF \
  -DBUILD_TESTING=OFF -DBUILD_DOC=OFF -DOPJ_USE_THREAD=OFF \
  -DCMAKE_INSTALL_PREFIX="$prefix" >/dev/null
cmake --build build-openjpeg -j8 >/dev/null
cmake --install build-openjpeg >/dev/null
ls -la "$prefix/lib"
