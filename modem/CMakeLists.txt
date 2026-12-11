cmake_minimum_required(VERSION 3.21)
project(hamdrm_modem LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC ON)

find_package(Qt6 REQUIRED COMPONENTS Core)
if(EMSCRIPTEN)
  # FFTW built for WebAssembly by wasm/build-fftw.sh
  set(FFTW_WASM_PREFIX "${CMAKE_CURRENT_SOURCE_DIR}/wasm/deps/fftw" CACHE PATH "FFTW built for wasm")
  add_library(fftw_wasm INTERFACE)
  target_include_directories(fftw_wasm INTERFACE "${FFTW_WASM_PREFIX}/include")
  target_link_libraries(fftw_wasm INTERFACE "${FFTW_WASM_PREFIX}/lib/libfftw3.a" "${FFTW_WASM_PREFIX}/lib/libfftw3f.a")
  set(HAMDRM_FFTW fftw_wasm)
  # OpenJPEG built for WebAssembly by wasm/build-openjpeg.sh (JPEG 2000 pictures for the web gallery)
  set(OPENJPEG_WASM_PREFIX "${CMAKE_CURRENT_SOURCE_DIR}/wasm/deps/openjpeg" CACHE PATH "OpenJPEG built for wasm")
  add_library(openjpeg_wasm INTERFACE)
  target_include_directories(openjpeg_wasm INTERFACE "${OPENJPEG_WASM_PREFIX}/include/openjpeg-2.5")
  target_link_libraries(openjpeg_wasm INTERFACE "${OPENJPEG_WASM_PREFIX}/lib/libopenjp2.a")
else()
  find_package(PkgConfig REQUIRED)
  pkg_check_modules(FFTW3 REQUIRED IMPORTED_TARGET fftw3 fftw3f)
  set(HAMDRM_FFTW PkgConfig::FFTW3)
endif()

# QSSTV source tree that the HamDRM modem is taken from (GPL-3).
set(QSSTV_SRC "${CMAKE_CURRENT_SOURCE_DIR}/../third_party/qsstv/src" CACHE PATH "QSSTV src directory")

# --- TX: Dream-derived transmitter -------------------------------------------
file(GLOB_RECURSE QSSTV_TX_COMMON "${QSSTV_SRC}/drmtx/common/*.cpp")
set(QSSTV_TX
  ${QSSTV_TX_COMMON}
  ${QSSTV_SRC}/drmtx/drmtransmitter.cpp
  ${QSSTV_SRC}/drmtx/drmparams.cpp
)

# --- RX: PA0MBO RXAMADRM-derived receiver ------------------------------------
file(GLOB QSSTV_RX "${QSSTV_SRC}/drmrx/*.cpp")
# GUI frames and the GUI-coupled wrapper are replaced by our own front end.
list(FILTER QSSTV_RX EXCLUDE REGEX "(drmrx|drmconstellationframe|drmpsdframe|drmstatusframe|fixform)\\.cpp$")

# --- Shared helpers ----------------------------------------------------------
set(QSSTV_UTIL
  ${QSSTV_SRC}/utils/reedsolomoncoder.cpp
  ${QSSTV_SRC}/utils/rs.cpp
  ${QSSTV_SRC}/utils/hybridcrypt.cpp
  ${QSSTV_SRC}/dsp/filter.cpp
  ${QSSTV_SRC}/dsp/filters.cpp
  ${QSSTV_SRC}/dsp/filterparam.cpp
  ${QSSTV_SRC}/dsp/downsamplefilter.cpp
)

add_library(hamdrm STATIC
  ${QSSTV_TX} ${QSSTV_RX} ${QSSTV_UTIL}
  src/globals.cpp
  src/sinks.cpp
  src/modem.cpp
  src/qsstv_extracted.cpp
  src/ftpstub.cpp
  shim/ftpfunctions.h
  include/hamdrm/modem.h
)

# sourcedecoder.cpp used QImage via Qt Gui headers it no longer gets.
set_source_files_properties(${QSSTV_SRC}/drmrx/sourcedecoder.cpp PROPERTIES
  COMPILE_OPTIONS "-include;${CMAKE_CURRENT_SOURCE_DIR}/shim/QImage")
# Received file names from the air are reduced to a safe name where QSSTV joins them to the
# receive directory (shim/rxpath.h).
set_source_files_properties(${QSSTV_SRC}/drmrx/sourcedecoder.cpp ${QSSTV_SRC}/utils/reedsolomoncoder.cpp
  PROPERTIES COMPILE_DEFINITIONS HAMDRM_SAFE_RX_JOIN)

# Shims come first so they take precedence over QSSTV's GUI-coupled headers.
target_include_directories(hamdrm
  PUBLIC  include
  PRIVATE shim src
          ${QSSTV_SRC}
          ${QSSTV_SRC}/drmtx ${QSSTV_SRC}/drmtx/common
          ${QSSTV_SRC}/drmrx
          ${QSSTV_SRC}/dispatch ${QSSTV_SRC}/logbook ${QSSTV_SRC}/config
          ${QSSTV_SRC}/utils
          ${QSSTV_SRC}/dsp
)
target_compile_definitions(hamdrm PRIVATE QT_NO_DEBUG_OUTPUT)
target_compile_options(hamdrm PRIVATE -w)   # upstream code is noisy; keep our own code warning-clean separately
target_link_libraries(hamdrm PUBLIC Qt6::Core ${HAMDRM_FFTW})

if(EMSCRIPTEN)
  # ES module exposing createHamdrm(); see wasm/hamdrm_wasm.cpp for the JS API.
  add_executable(hamdrm-web wasm/hamdrm_wasm.cpp wasm/jp2.cpp)
  target_link_libraries(hamdrm-web PRIVATE hamdrm openjpeg_wasm)
  set_target_properties(hamdrm-web PROPERTIES OUTPUT_NAME hamdrm SUFFIX ".mjs")
  target_link_options(hamdrm-web PRIVATE
    -lembind
    -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createHamdrm
    -sENVIRONMENT=web,worker,node
    -sALLOW_MEMORY_GROWTH=1
    -sINVOKE_RUN=0)
else()
  add_executable(hamdrm-cli tools/hamdrm_cli.cpp)
  target_link_libraries(hamdrm-cli PRIVATE hamdrm)
  target_compile_options(hamdrm-cli PRIVATE -Wall -Wextra)
  add_executable(hamdrm-bsr-test tools/bsr_fix_test.cpp)
  target_link_libraries(hamdrm-bsr-test PRIVATE hamdrm)
  target_compile_options(hamdrm-bsr-test PRIVATE -Wall -Wextra)
  add_executable(hamdrm-hybrid-test tools/hybrid_test.cpp)
  target_link_libraries(hamdrm-hybrid-test PRIVATE hamdrm)
  target_compile_options(hamdrm-hybrid-test PRIVATE -Wall -Wextra)
endif()
