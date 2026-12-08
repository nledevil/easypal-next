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

## JT65 and JT9 (added 2026-12-08)

The same WSJT-X commit (b4f9a43), unchanged, at their original paths in `lib/`:

- C, compiled as they are: `ftrsd/` (`ftrsdap.c`, the Franke–Taylor soft-decision Reed–Solomon
  decoder, and Phil Karn's `decode_rs.c`, `encode_rs.c`, `init_rs.c`, `int.h`, `rs2.h`), and
  `igray.c` (Gray code). `wrapkarn.c` is kept as the reference for the encoder wrapper, which is
  ported (it is short and calls Karn's code with WSJT-X's parameters).
- Fortran, not compiled: the reference for the C port in `modem/modes/jt65/`.
  - JT65: `jt65_decode.f90`, `jt65_mod.f90`, `symspec65`, `sync65`, `xcor`, `slope`, `peakup`,
    `pctile`, `flat65`, `setup65`, `decode65a`, `decode65b`, `filbig`, `fil6521`, `afc65b`,
    `fchisq65`, `ccf2`, `twkfreq65`, `smo121`, `extract`, `demod64a`, `chkhist`, `interleave63`,
    `graycode65`, `graycode`, `subtract65`, `sh65`, `sh65snr`, `gen65`, `jt65sim`.
  - JT9: `jt9_decode.f90`, `sync9`, `jt9sync`, `symspec`, `nuttal_window`, `softsym`, `downsam9`,
    `peakdt9`, `getlags`, `afc9`, `fchisq`, `twkfreq`, `symspec2`, `chkss2`, `interleave9`,
    `jt9fano`, `fano232`, `conv232`, `gen9`, `entail`, `encode232`, `constants`, `jt9sim`.
  - Messages: `packjt.f90`, `pfx.f90`, `grid2deg`, `deg2grid`, `fmtmsg`, `chkmsg`, `db`, and
    `decoder.f90` (how WSJT-X calls the JT65 and JT9 decoders: depth, passes, thresholds).
- JT9's convolutional code is the one WSPR uses: `wsprd/fano.c` (already vendored) decodes and
  encodes it, with the metric table `jt9fano.f90` builds.
- Build-time only: `ftrsdap.c` is compiled with `-Dinit_rs_int=jt_init_rs_once` so that the
  Reed–Solomon tables are made once, not on every call (the original allocates them per call and
  frees them only on exit). `jt_init_rs_once` (in `modem/modes/jt65/jt65_dec.c`) calls the real
  `init_rs_int` once; `init_rs.c`'s definition takes 5 arguments where `rs2.h` declares 6.

To update: copy the files above from a newer WSJT-X, compare the Fortran with the previous copy,
carry any change into the C port, then `OUT=$PWD/modem/build-wasm bash modem/modes/jt65/build.sh
&& node web/test/jt65.test.mjs`.

## JT65's VHF features (added 2026-12-08)

The same commit (b4f9a43), unchanged, in `lib/`: `hint65.f90` (the deep search),
`lorentzian.f90` and `fchisq0.f90` (the width of the signal, for B's and C's smoothing). Fortran,
not compiled: the reference for their C port in `modem/modes/jt65/jt65_dec.c`, which also ports
the VHF parts of files already here (`jt65_decode.f90`'s `avg65` and its VHF path, `sync65.f90`'s
VHF mode, `decode65a.f90`'s smoothing loop, `extract.f90`'s a priori passes).
