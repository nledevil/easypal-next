# WSJT-X, vendored (WSPR decoder and encoder)

WSJT-X by Joe Taylor K1JT, Steven Franke K9AN and the WSJT Development Group, GPL-3.0 (see COPYING).

- Source: https://git.code.sf.net/p/wsjt/wsjtx, branch develop, commit b4f9a43 (2025-02-04)
- Here, unchanged, at their original paths: from `lib/wsprd/`
  - `wsprd.c` (the decoder, with its `main()`), `wsprd_utils.c`, `wsprd_utils.h`
  - `wsprsim_utils.c`, `wsprsim_utils.h` (the encoder: `get_wspr_channel_symbols`)
  - `fano.c`, `fano.h` (Fano sequential decoder, Phil Karn KA9Q), `jelinek.c`, `jelinek.h` (stack decoder)
  - `nhash.c`, `nhash.h` (Bob Jenkins' hash, for hashed callsigns), `tab.c` (parity table)
  - `metric_tables.c` (included by `wsprd.c`)
  - `osdwspr.f90` (the ordered-statistics decoder, Fortran): kept as the reference for its C port,
    `modem/modes/wspr/osdwspr.c`; it is not compiled.
- Not taken: WSJT-X's GUI, `wsprsim.c` (a command-line tool), `mettab.c` (unused by `wsprd.c`),
  `fftw3.h` (FFTW's own header is used), and `lib/indexx.f90` (Numerical Recipes; the C port of
  `osdwspr` sorts with its own code instead).

Unchanged; the wasm wrapper is in `modem/modes/wspr/`: `build.sh` compiles `wsprd.c` with
`-Dmain=wsprd_main`, and `wspr_wasm.c` runs it on a file in Emscripten's in-memory file system
(see the comments there and `modem/README.md`).

To update: copy the files above from a newer WSJT-X, then
`OUT=$PWD/modem/build-wasm bash modem/modes/wspr/build.sh && node web/test/wspr.test.mjs`.
