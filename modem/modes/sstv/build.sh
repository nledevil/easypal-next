#!/usr/bin/env bash
# Builds sstv.mjs and sstv.wasm (QSSTV's analog SSTV modem for the web page) into $OUT with emcc.
#   source ~/emsdk/emsdk_env.sh
#   OUT=$PWD/modem/build-wasm bash modem/modes/sstv/build.sh
# With CXX=c++ (or clang++) instead, builds a native test program, sstv-native-test, into $OUT.
#
# QSSTV's SSTV code (../../../third_party/qsstv/src/sstv and the filters it uses in src/dsp) is
# compiled unchanged, without Qt: the headers in qt/ stand in for the few Qt classes it uses
# (QString, QList, QObject's connect, QApplication::postEvent), those in qsstv/ for QSSTV's GUI,
# settings, sound card and logging, and sstv_shim.cpp defines what they declare (the signals moc
# would have written, the dispatcher's events, the synthesizer's output). QSSTV's own
# dsp/synthes.cpp is not built: sstv_shim.cpp has the same synthesizer writing floats.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
q="$root/third_party/qsstv/src"
OUT="${OUT:-$root/modem/build-wasm}"
mkdir -p "$OUT"

srcs=(
  "$q/sstv/sstvparam.cpp" "$q/sstv/sstvrx.cpp" "$q/sstv/sstvtx.cpp" "$q/sstv/syncprocessor.cpp" "$q/sstv/visfskid.cpp"
  "$q/sstv/modes/modebase.cpp" "$q/sstv/modes/modegbr.cpp" "$q/sstv/modes/modegbr2.cpp" "$q/sstv/modes/modergb.cpp"
  "$q/sstv/modes/moderobot1.cpp" "$q/sstv/modes/moderobot2.cpp" "$q/sstv/modes/modepd.cpp" "$q/sstv/modes/modebw.cpp"
  "$q/sstv/modes/modeavt.cpp"
  "$q/dsp/filter.cpp" "$q/dsp/filters.cpp" "$q/dsp/filterparam.cpp" "$q/dsp/downsamplefilter.cpp"
  "$here/sstv_shim.cpp" "$here/sstv_core.cpp"
)
# The stand-ins come first, so that QSSTV's own headers of the same name (which need Qt) are not used.
flags=(-std=c++17 -O2 -DQT_NO_DEBUG -I"$here/qt" -I"$here/qsstv" -I"$here" -I"$q" -I"$q/sstv" -I"$q/sstv/modes" -I"$q/dsp")
quiet=(-w)   # QSSTV's code is noisy; the shim builds clean with -Wall separately

if [[ -n "${CXX:-}" ]]; then
  "$CXX" "${flags[@]}" "${quiet[@]}" "${srcs[@]}" "$here/test/native_test.cpp" -o "$OUT/sstv-native-test"
  echo "built $OUT/sstv-native-test"
  exit 0
fi

em++ "${flags[@]}" "${quiet[@]}" "${srcs[@]}" "$here/sstv_wasm.cpp" \
  -lembind \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createSstv \
  -sENVIRONMENT=web,worker,node \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=64MB \
  -o "$OUT/sstv.mjs"
ls -l "$OUT/sstv.mjs" "$OUT/sstv.wasm"
