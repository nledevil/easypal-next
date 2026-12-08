# Modems

The HamDRM modem used by EasyPal Next. It wraps QSSTV's DRM code (vendored, unmodified apart from marked fixes, in `../third_party/qsstv`) behind a small API: `include/hamdrm/modem.h`.

- **TX:** `hamdrm::encodeFile(data, name, params)` returns 48 kHz mono int16 audio. QSSTV's Dream-derived transmitter.
- **RX:** `hamdrm::Receiver` takes 48 kHz audio through `push()` and calls `onFile` for each completed file. QSSTV's receiver, based on PA0MBO's RXAMADRM. It uses global state, so only one `Receiver` can exist at a time.

## Build

```bash
brew install cmake fftw qt
cmake -S . -B build -DCMAKE_PREFIX_PATH=/opt/homebrew/opt/qt
cmake --build build -j8
```

## WebAssembly build

Needs Emscripten 5.0.5 (`~/emsdk`) and Qt 6.12.1 for WebAssembly (`~/Qt/6.12.1/wasm_singlethread`, installed with `aqt install-qt all_os wasm 6.12.1 wasm_singlethread`). The Emscripten version must match the one Qt was built with (`QT_EMCC_VERSION`).

```bash
source ~/emsdk/emsdk_env.sh
wasm/build-fftw.sh                       # once: FFTW 3.3.10 for wasm -> wasm/deps/fftw
wasm/build-openjpeg.sh                   # once: OpenJPEG 2.5.4 for wasm -> wasm/deps/openjpeg
cmake -S . -B build-wasm \
  -DCMAKE_TOOLCHAIN_FILE=$HOME/Qt/6.12.1/wasm_singlethread/lib/cmake/Qt6/qt.toolchain.cmake \
  -DQT_HOST_PATH=/opt/homebrew/opt/qt -DCMAKE_BUILD_TYPE=Release
cmake --build build-wasm -j8             # -> build-wasm/hamdrm.mjs + hamdrm.wasm
node wasm/test/roundtrip.mjs build-wasm/hamdrm.mjs picture.jpg native-tx.wav out/
```

The JS API is documented at the top of `wasm/hamdrm_wasm.cpp`. `hamdrm.wasm` is 8.1 MB, most of it Qt Core.

The web build also has `decodeJp2(bytes)` and `encodeJp2(rgba, width, height, maxBytes)` (`wasm/jp2.cpp`). They use OpenJPEG (BSD-2-Clause) to convert between JPEG 2000 and RGBA. The encoder makes a lossy (9/7 wavelet) .jp2 file just under `maxBytes`: the 640×480 BBC test card comes out at 7.9 KB for an 8 KB target, and other tools decode it. EasyPal sends pictures as JPEG 2000, which browsers can't display. Its output matches `opj_decompress` pixel for pixel. Non-strict mode is on, so a truncated file still decodes at lower quality: with a third of the BBC test card's bytes, the picture is recognisable.

## Test CLI

```bash
./build/hamdrm-cli encode picture.jpg tx.wav --mode B --qam 16 --bw 2500 --call N0CALL
./build/hamdrm-cli decode tx.wav received/
```

Set `HAMDRM_DEBUG=1` to print receiver state once a second, QSSTV's internal log lines, and decoder events.

`./build/hamdrm-bsr-test picture.jp2` runs the reliability tests in memory: BSR/FIX end to end (wipe part of a transmission, build a BSR, send it over the air, send a FIX, check the file is byte-identical), the BSR's mode code and segment size, a FIX in another mode, RS1–RS4 with part of the audio silenced (cut so the segments lost stay just under each level's limit; silencing a share of the audio costs a larger share of segments, so `RS_CUT=0.38` sets the cut and prints the segments received), and RS on 32 file lengths around block edges. `node wasm/test/bsr.mjs build-wasm/hamdrm.mjs picture.jp2` runs BSR/FIX and RS2 through the WebAssembly build.

## Hybrid mode

The picture goes to an FTP server, and only a short announcement goes over the air: a file named `de_<call>-<n>-<name>` whose body holds the server, login, password and directory, scrambled with EasyPal's fixed key (QSSTV's `hybridCrypt`). It always goes out in mode E, 4-QAM, long interleave, about 20 s.

- Sending: upload the file as `hybridFileName(call, n, name)` to `<directory>/HybridFiles1`, then `encodeHybrid(name, server, call)`.
- Receiving: `setHybridEnabled(true)` and `onHybridRequest`. The receiver calls it with the server and file to fetch. The app downloads the file, saves it at `localPath`, and calls `hybridDownloadFinished(true)`; `onFile` then delivers it like any other file.
- `parseHybridAnnouncement` only accepts a plausible host name and printable fields, because any bytes "decrypt" to something.
- `./build/hamdrm-hybrid-test picture.jp2` and `node wasm/test/hybrid.mjs build-wasm/hamdrm.mjs picture.jp2` test all of this in memory.
- QSSTV fix: `hybridCrypt::reverseString` wrote into an empty `QString` by index. Qt 5 grew the string, Qt 6 doesn't, so it crashed. It now reverses in place.

## Reed-Solomon, BSR and FIX

These are EasyPal's ways to get a whole file through a fading path. QSSTV made them compatible with EasyPal, and we use its code.

- **Reed-Solomon** (`TxParams::reedSolomon`, 1–4): the file is coded in 255-byte blocks and sent as `<name>.rs1`–`.rs4`; the original extension travels inside the coded data. Airtime goes up by 14/33/59/99%, and the file can be rebuilt from about 88/75/63/50% of its segments.
- **Timestamped names:** `stampedFileName()` puts EasyPal's UTC `yyMMddHHmmss-` in front of a name. The transport ID is a hash of the name, so the stamp keeps two stations' `photo.jp2` apart.
- **BSR** (bad segment report): `Receiver::incompleteFiles()` lists files received in part, and `makeBsr(transportId)` builds the `bsr.bin` that asks the sender for the missing segments (EasyPal's format, or QSSTV's compact one). A received BSR arrives through `onBsr`, already parsed. In EasyPal's format it carries the file name and the mode the file arrived in (5 digits: mode, bandwidth, protection, QAM, interleave), and both formats carry the body segment size.
- **FIX in another mode:** QSSTV cuts a file into segments that fit one packet of the mode (MSC bytes − 14). A FIX in another mode would therefore number different bytes. `TxParams::segmentSize` makes it use the segment size the BSR names, and a segment may then span packets. Tested: a file sent in B/16-QAM, completed by a FIX in E/4-QAM/2.3 kHz.
- **FIX:** `encodeFile(data, name, params, segments)` sends only the listed segments. Name and settings must be the same as the first send, so the transport ID matches and the receiver fills in its copy.

## How it is wired

- `shim/` holds stand-ins for QSSTV application headers (config, dispatcher, logbook, synth, sound). They sit ahead of QSSTV's headers on the include path, so the modem sources compile without QSSTV's GUI.
- `src/sinks.cpp` captures TX samples (QSSTV's `synthesizer::writeBuffer`) and turns the decoder's Qt events into callbacks.
- `src/modem.cpp` repeats QSSTV's `soundBase` capture and `drmRx::run()` steps without the GUI.

## Status (2026-12-03)

- Loopback is byte-identical for modes A/B/E, 4/16/64-QAM, and 2.3/2.5 kHz bandwidth.
- Fixed a Qt 6 bug in QSSTV's MOT header parser (`sourcedecoder.cpp`): a pointer went stale after `QByteArray::remove(0,n)`, so every received file name was empty.
- Real off-air recording decoded: SigIDWiki's EasyPal sample ([WinDRM page](https://www.sigidwiki.com/wiki/WinDRM), `Digitalsstv.mp3`, 14.236 MHz). Result: `150404195354-BBC-Test.jp2` from BBCT3ST, mode A / 2.5 kHz / 64-QAM / long interleave, all 199 segments, MER 24–30 dB. Native and wasm give identical bytes. The picture is JPEG 2000. macOS `sips` won't open it; OpenJPEG decodes it cleanly, and the web gallery now shows it.
- A second SigIDWiki sample (`2020-12-04T18_30_38Z_3729.8kHz.wav`, ["Digital SSTV?"](https://www.sigidwiki.com/wiki/Digital_SSTV%3F)) never locks. Its signal is about 3.1 kHz wide, wider than HamDRM's 2.5 kHz, so it is probably a different mode.
- Reed-Solomon works on a real transmission: the off-air sample turned out to be `.rs3` coded, and the file was rebuilt after 125 of its 199 segments (62%).
- Under white noise, a plain (non-RS) 15 KB JPEG 2000 in mode B/16-QAM decodes intact down to 1 dB SNR, measured over the full 0–24 kHz band (the in-channel SNR is much higher). At 0 dB, segments are lost and the file is incomplete.
- `Receiver::onProgress` reports the file being received: its name, the segments in so far and their total, and the file's first bytes up to the first missing segment. It uses a read-only `currentProgress()` added to QSSTV's `sourceDecoder`.
- BSR/FIX and RS1–RS4 pass the in-memory tests above, natively and in wasm. Three QSSTV fixes were needed:
  - The RS decoder (`reedsolomoncoder.cpp`) read the padding count as a signed char, so RS2/RS3 files came back up to 139 bytes too long; lengths that leave 1–6 bytes in the last block were also wrong.
  - QSSTV only tries a Reed-Solomon rebuild above 63% of the segments, so RS4 (which needs 50%) never got the chance. The threshold is now 50%.
  - A file only completed when a new segment arrived, so a one-segment `bsr.bin` was never delivered. A header now also triggers the check. QSSTV then rebuilt the BSR record and delivered it twice; `Receiver` drops a repeat within 60 s.
- Not yet tested: fading, hybrid, and EasyPal decoding our TX, RS or BSR.
- Depends on Qt Core and FFTW only. Gui, Widgets and Network were removed with small shims: `QApplication` maps to `QCoreApplication`, a file-extension `QImage` check stands in for the real one, and the FTP helper is replaced by the `onHybridRequest` callback.
- WebAssembly build works: its TX audio is bit-identical to native, it decodes native TX byte-for-byte, and it decodes at about 230× real time. Qt's wasm event dispatcher uses `window.setTimeout`, which a Web Worker lacks, so the browser build installs a manual dispatcher instead.
- Vendored QSSTV patches so far (all marked `easypal-next:`): the Qt 6 stale-pointer fix in the MOT header parser, one include swap in `sourcedecoder.cpp`, the read-only `sourceDecoder::currentProgress()`, the three RS/BSR fixes above, the FIX segment-size override (`fixSegmentSize`, in `MOTSlideShow.cpp`), the hybrid string-reversal fix, text files (`.txt`, `.chat`: EasyPal's text messages) delivered as received files and not only as a "display text" event (test: `node wasm/test/text.mjs build-wasm/hamdrm.mjs`), and the Numerical Recipes routines (`nrutil`, `ludcmp`, `lubksb`) replaced by `drmrx/matinv.cpp`. They could not be redistributed. The new code decodes every test signal (5 modes clean and with noise, plus the off-air sample) byte-identically, with MER within 0.05 dB. A singular matrix used to exit the program; now it gives a zero inverse, and the receiver keeps running.

## The other modes' modems

Each mode that needs a native modem (fldigi's PSK, RTTY, CW, MFSK, Olivia and Contestia, THOR and DominoEX, MT63, Hell; WSJT-X's WSPR) has its own folder, `modes/<id>/`, with a small C/C++ shim over the vendored code (`../third_party/fldigi`, `../third_party/wsjtx`) and a `build.sh` that builds `<id>.mjs` and `<id>.wasm` with plain `emcc` (no Qt) into `$OUT`:

```bash
source ~/emsdk/emsdk_env.sh
OUT=$PWD/build-wasm bash modes/<id>/build.sh   # -> build-wasm/<id>.mjs + <id>.wasm
```

They go into `build-wasm/` beside hamdrm, so the dev server (`web/serve.mjs`) serves them at `/wasm/<id>.mjs`, and `scripts/deploy-web.sh` and CI ship every `.mjs` and `.wasm` found there. Vendored files are copied in unchanged, at their original paths; anything a mode needs changed lives in its own `modes/<id>/` folder instead. If a modem needs FFTW, use the one `wasm/build-fftw.sh` builds.

### PSK (`modes/psk/`)

fldigi 4.2.13's PSK modem (`src/psk/psk.cxx` and what it needs, vendored unchanged: see `../third_party/fldigi/VENDORED.md`) built into `psk.mjs` + `psk.wasm` (100 KB). The shim replaces the rest of fldigi:

- `shim/`: headers that stand in for fldigi's: `modem.h` (the base class, with only what PSK uses), `fldigi_shim.h` (the settings `progdefaults` and `progStatus` with fldigi's defaults, and the GUI calls such as `put_rx_char`, `put_Status1`, `get_tx_char`), `waterfall.h`, `viewpsk.h` (fldigi's multi-channel browser, a no-op), and empty `main.h`, `fl_digi.h`, `trx.h`, `configuration.h`, `status.h` and so on that include it.
- `psk_shim.cpp`: their definitions. The modem base class follows `src/trx/modem.cxx` (frequency, TX frequency and lock, the quality average); `ModulateXmtr` collects the samples. The waterfall is only its spectrum: an 8192-point FFT at 8 kHz each 512 samples, read as 1 Hz bins as fldigi's `processFFT` does, which `pskeval` reads to find a signal after a click.
- `psk_engine.cpp`: a receiver (`PskReceiver`) and the encoder (`psk_encode`) at 48 kHz. The modem runs at 8 kHz as in fldigi; the engine resamples by 6 both ways with a 241-tap windowed-sinc FIR (cut-off 3.5 kHz) and hands the receiver 512-sample blocks, as fldigi's sound loop does. fldigi's modems share their frequency (`modem::frequency` is static), so encoding saves and restores the receiver's. `PskTxStream` is the streaming transmitter: one modem kept across pieces, so phase and timing run on; `add(text, min, finish)` sends the text, then fldigi's idle (phase reversals) up to `min` samples, and with `finish` the postamble. Its upsampler is causal and carries its history between pieces.
- `psk_wasm.cpp`: the Embind API (`Receiver`, `encode`, `TxStream`), documented at its top.

`node web/test/psk.test.mjs` tests it from the page's side.

### RTTY (`modes/rtty/`)

RTTY: fldigi 4.2.13's `src/rtty/rtty.cxx` with the filters it uses (`fftfilt`, `filters`, `gfft.h`, `misc.h`, `complex.h`, `globals.h`, `rtty.h`), unchanged. `build.sh` copies them into a staging folder first, headers apart from sources, so the headers `rtty.h` includes and the shim replaces come from the shim even if other modes vendor fldigi's own beside `rtty.h`.
- `fldigi/*.h`: one-line stand-ins for the fldigi headers rtty.cxx includes and that aren't vendored, all pointing at `fldigi_shim.h`; `fldigi/modem.h` is fldigi's `modem` base class cut down to what rtty.cxx uses.
- `fldigi_shim.h`, `fldigi_shim.cpp`: what those headers declared: `progdefaults` and `progStatus` (only the settings rtty.cxx reads, with fldigi's defaults), the GUI calls (`put_rx_char` and `put_echo_char` collect the text, `put_Status2` the s/n, the scopes do nothing), the base class (`ModulateXmtr` collects the audio, `get_tx_char` reads the text to send), and the waterfall's `powerDensity()` that the signal metric, squelch and signal search use (fldigi's own sums: an 8192-point FFT of the 8 kHz audio every 512 samples). The hardware keyers (FSK on a serial line, flrig, nanoIO, Navigator, WinKeyer), the multi-channel viewer and the SYNOP weather decoder are left out.
- `rtty_core.cpp`: the receiver and transmitter at 48 kHz: a 241-tap windowed-sinc filter takes the page's 48 kHz to fldigi's 8 kHz and back (by 6), the receiver runs fldigi's `rx_process` on 512-sample blocks, and each transmission is a fresh `rtty` object (so it starts in letters, and the receiver is left alone). For streaming, `txStart(hz)` keeps one `rtty` object and `txAdd(text, min, finish)` adds text, idles with LTRS up to `min` samples, and ends with the postamble on `finish`; each call also returns the sample each character starts at. `rtty_wasm.cpp` binds it for JavaScript (`createRtty()`, API at the top of the file). One modem at a time: fldigi's settings are globals.
- `test/native_test.cpp`: the same round trip natively, for working on the shim: `CXX=c++ OUT=/tmp/rtty bash modes/rtty/build.sh && /tmp/rtty/rtty-native-test [offset Hz] [noise sigma]`. The wasm round trip is `node ../web/test/rtty.test.mjs`.

### MFSK (`modes/mfsk/`)

fldigi 4.2.13's MFSK modem (`src/mfsk/mfsk.cxx`, with `interleave.cxx`, `mfskvaricode.cxx` (IZ8BLY's varicode), `viterbi.cxx`, `filters.cxx` and `misc.cxx`), vendored unchanged, built into `mfsk.mjs` + `mfsk.wasm` (100 KB). One tone at a time out of 16 (8 in MFSK31, 32 in MFSK4 and MFSK8), each symbol 4 bits (3, 5) of a rate-1/2, K=7 convolutional code, diagonally interleaved; the receiver is a sliding DFT on the tone bins with a soft-decision Viterbi decoder, finds the symbol timing itself, and fldigi's AFC steers by the phase of repeated tones. Every fldigi submode: MFSK4, 8, 11, 16, 22, 31, 32, 64, 128, 64L and 128L (MFSK11 and MFSK22 run at 11025 Hz, the rest at 8 kHz).

- **Shim** (as Olivia's; `build.sh` stages the vendored files the same way): `fldigi/*.h` and `fldigi/FL/*.H`, one-line stand-ins for the fldigi and FLTK headers mfsk.h and mfsk.cxx include, and `fldigi/modem.h`, fldigi's `modem` base class cut down to what mfsk.cxx uses (with `ModulateXmtr`'s soft start and stop, `progdefaults.softMFSK`, on as in fldigi); `fldigi_shim.h`, `fldigi_shim.cpp`: `progdefaults` and `progStatus` (AFC time constant 32, squelch, AFC), the GUI calls (`put_rx_char` collects the text, the status bar's "s/n" is read back), PSKmail's s/n report off, `MilliSleep` a no-op.
- **MFSK pictures left out:** mfsk.cxx includes `mfsk-pic.cxx`; `fldigi/mfsk-pic.cxx` stands in for it, with the picture windows, buttons and buffers mfsk.cxx touches inert. The core never passes ENQ (0x05, fldigi's picture start) to the transmitter. A picture header received in the text ("Pic:WxH;") still puts the receiver in its picture state for the picture's length, as fldigi does, but nothing is shown.
- `mfsk_core.cpp`: the receiver and transmitter at 48 kHz, resampled by `Resampler`, a polyphase windowed sinc for any pair of rates (the same filter as RTTY's and Olivia's, 241 taps at 48 kHz, cut off at half the lower rate; causal, 2.5 ms late), so 8 kHz and 11025 Hz share one path. The receiver runs fldigi's `rx_process` on 512-sample blocks; `setFrequency()` also restarts the AFC, as a click on fldigi's waterfall. Each transmission is a modem object of its own, so the receiver is left alone: `encode()` for a whole text, or `txStart()`/`txAdd()`/`txEnd()` for the page's streamed overs (one transmitter from preamble to flush, fldigi's idle while the typist is behind), each byte's start given as the sample where its first symbol starts. fldigi's soft stop only lines up with whole 4-bit symbols, so MFSK4 and MFSK8 would end at full strength and MFSK31 sends a symbol or two after it: the last 10 ms are faded so the end doesn't click. `mfsk_wasm.cpp` binds it (`createMfsk()`, API at the top of the file); text goes in and out as bytes (UTF-8, as fldigi). One modem at a time: fldigi's settings are globals.
- **Frequency:** fldigi's frequency for MFSK is the middle of the tones: `sendsymbol()` puts tone k at frequency - bandwidth / 2 + k * spacing, bandwidth being (tones - 1) * spacing, and the receiver's mixer does the same. The page's waterfall mark covers tones * spacing from half a spacing below the lowest tone.
- **Tuning:** the receiver must be within about half a tone spacing (7.8 Hz in MFSK16); fldigi's AFC corrects an error under a quarter of a spacing at a time, once the decoder's metric is over the squelch level, and overshoots and wanders by a Hz or two in MFSK16 before settling.
- `test/native_test.cpp`: the round trip natively: `CXX=c++ OUT=/tmp/mfsk bash modes/mfsk/build.sh && /tmp/mfsk/mfsk-native-test [submode] [snr dB] [offset Hz]`. The wasm round trip is `node ../web/test/mfsk.test.mjs`. With white noise, the S/N in 2500 Hz and the squelch off, a line came through (one run each, in 3 dB steps) down to about -15 dB in MFSK4 and MFSK11, -12 dB in MFSK8, -9 dB in MFSK16 and MFSK22, -6 dB in MFSK32 and +3 dB in MFSK128 (which spreads its power over 2000 Hz). The page's side is `web/modes/mfsk/` (the MFSK mode, on the keyboard modes' shared panel).

### Olivia and Contestia (`modes/olivia/`)

fldigi 4.2.13's Olivia and Contestia modems (`src/olivia/olivia.cxx`, `src/contestia/contestia.cxx`) and the MFSK engine both run on, Pawel Jalocha's `src/include/jalocha/pj_mfsk.h` and its headers, vendored unchanged, built into one module, `olivia.mjs` + `olivia.wasm` (200 KB). Both modes send a few characters at a time as a block of tones (64 for Olivia, 32 for Contestia), each character spread over the whole block by a Walsh code and scrambled, so a block survives noise and fading that wipe out several of its tones. Contestia is the same on 6-bit characters (capitals, figures and punctuation; CR for a new line) and half-length blocks: twice as fast, a few dB less sensitive. `tones` (4 to 64) sets the bits a tone and `bandwidth` (125 to 2000 Hz) the speed: 8/250 sends 1.5 characters a second, 32/1000 2.4.

- **Shim** (as RTTY's; `build.sh` stages the vendored files the same way): `fldigi/*.h`, one-line stand-ins for the fldigi headers the modems include, and `fldigi/modem.h`, fldigi's `modem` base class cut down to what they use; `fldigi_shim.h`, `fldigi_shim.cpp`: `progdefaults` (fldigi's Olivia and Contestia defaults: tuning margin 8, integration 4 blocks, 8-bit characters, start and stop tones on), `progStatus` (the squelch), the GUI calls (`put_rx_char` and `put_echo_char` collect the text, the status bar's "s/n" and "f/o" are read back), a no-op lock and `REQ`, fldigi's mode table reduced to the short names (empty), and the waterfall's `Pwr()` the s/n figure reads (fldigi's sums: an 8192-point FFT of the 8 kHz audio every 512 samples).
- **One fix** (`pj_mfsk-noise-wrap.patch`, applied to the staging copy, never to the vendored file): when the receiver works out the S/N it reads the noise one row past the current block phase, which past the last phase is outside the buffer. A signal whose timing put its best phase half a block before the last never printed: every Contestia 4/250, 8/500 and 16/1000 transmission heard from its start, in testing. The fix wraps round to the first row, and leaves the other 63 phases as fldigi has them.
- `olivia_core.cpp`: the receiver and transmitter at 48 kHz (the same 241-tap resampler as RTTY's, by 6 each way; the receiver runs fldigi's `rx_process` on 512-sample blocks). Each transmission is a modem object of its own, so the receiver is left alone: `encode()` for a whole text, or `txStart()`/`txAdd()`/`txEnd()` for the page's streamed overs, one transmitter from start to end fed a piece at a time (fldigi's null characters while the typist is behind; a causal version of the interpolator, as RTTY's, so the pieces join seamlessly), each byte's start given as the sample where the block carrying it begins. `olivia_wasm.cpp` binds it (`createOlivia()`, API at the top of the file); text goes in and out as bytes (Olivia carries 8 bits, so UTF-8 works, as in fldigi). One modem at a time: fldigi's settings are globals.
- **The delay:** the receiver prints a block about four blocks after hearing it (its synchronizer integrates over them), so the end of a transmission appears some seconds after the signal stops (8 s at 8/250), or at once on `flush()`, which fldigi does when it starts to transmit.
- **Frequency:** `setFrequency()` takes fldigi's frequency for the mode, about the middle of the tones; the receiver finds the signal within 4 tone spacings either way by itself (125 Hz at 8/250 and 32/1000) and reports the offset.
- `test/native_test.cpp`: the round trip natively: `CXX=c++ OUT=/tmp/olivia bash modes/olivia/build.sh && /tmp/olivia/olivia-native-test [olivia|contestia] [tones] [bandwidth] [snr dB] [offset Hz]`. The wasm round trip is `node ../web/test/olivia.test.mjs`: every common setting of both modes at -3 dB S/N and 60% of the tuning margin off frequency, then how far below the noise 8/250 and 32/1000 copy. With white noise, the S/N in 2500 Hz, squelch on at fldigi's level 5 and the signal 75 Hz off, a whole line came through in at least five runs out of six down to -16 dB at 8/250 and -17 dB at 32/1000 (one dB lower with the squelch off); Contestia 8/250 to about -12 dB, 4/250 to about -5 dB (-8 dB with the squelch off: Contestia's squelch never goes below an S/N of 3). The page's side is `web/modes/olivia/` (the Olivia mode, on the keyboard modes' shared panel).

### THOR and DominoEX (`modes/thor/`)

fldigi 4.2.13's THOR and DominoEX modems (`src/thor/thor.cxx`, `thorvaricode.cxx`, `src/dominoex/dominoex.cxx`, `dominovar.cxx`, and the `mfskvaricode`, `interleave`, `viterbi`, `filters` and `fftfilt` they use), vendored unchanged, built into one module, `thor.mjs` + `thor.wasm` (about 155 KB). Both send IFK+ (incremental frequency keying) on 18 tones with fldigi's varicodes; THOR adds a convolutional code (K=7, K=15 for 25x4, 50x1, 50x2 and 100), an interleaver and soft decoding, and both send secondary (idle) text while the typist is behind. The settings run at 8000, 11025 or 16000 Hz (THOR 56).

- **Shim** (as Olivia's; `build.sh` stages the vendored files the same way): `fldigi/*.h` stand-ins, `fldigi/modem.h` cut down to what the two modems use, and `fldigi_shim.h`/`.cpp`: `progdefaults` with fldigi's THOR and DominoEX defaults (soft decoding, preamble, filter on, FEC off), `progStatus` (the squelch), the GUI calls (`put_rx_char`, `put_sec_char` and `put_echo_char` collect the text, the status bar's s/n and the FEC error rate are read back), `get_tx_char` from a queue that records the sample where each byte starts, and `ModulateXmtr` with fldigi's 100 ms soft start and stop. THOR pictures (`thor-pic.cxx`) are left out: `fldigi/thor-pic.cxx` stubs what `thor.cxx` calls (no picture window, no avatar).
- `thor_core.cpp`: the receiver and transmitter at 48 kHz, through a rational polyphase windowed-sinc resampler (Blackman, cut-off 0.45 of the modem's rate up to 3.8 kHz, ±3 ms, flushed with silence at the end) both ways, so all three rates work. Each transmission is a modem object of its own: `encode()` for a whole text, or `txStart()`/`txAdd()`/`txEnd()` for streamed overs, fldigi's idle while the queue is empty and the start sample of each byte for the echo. `thor_wasm.cpp` binds it (`createThor()`, config keys `mode`, `reverse`, `squelch`, `squelchLevel`, `fec`, `secText`).
- **Frequency:** `setFrequency()` takes fldigi's frequency, the middle of the 18 tones; the waterfall mark spans the 18 tone spacings.
- **Acquisition:** DominoEX's receiver garbles the first character or two of an over while it finds the symbol timing; a native harness at the modem's own rate, without the resampler, does the same, so it is fldigi's behaviour.
- `test/native_test.cpp`: the round trip natively: `CXX=c++ OUT=/tmp/thor bash modes/thor/build.sh && /tmp/thor/thor-native-test [submode] [snr dB] [offset Hz]` (environment: `FEC`, `STREAM`, `SQL`, `NOISE` for the metric on noise). The wasm round trip is `node ../web/test/thor.test.mjs`. The page's side is `web/modes/thor/`.

### MT63 (`modes/mt63/`)

fldigi 4.2.13's MT63 modem (`src/mt63/mt63.cxx`) and Pawel Jalocha's MT63 transmitter and receiver under it (`src/mt63/mt63base.cxx`, `src/mt63/dsp.cxx`, with the symbol shape `symbol.dat` and interleave patterns `mt63intl.dat` they include), vendored unchanged, built into `mt63.mjs` + `mt63.wasm` (110 KB). MT63 sends a character a symbol on 64 carriers, Walsh-coded across all of them and interleaved over the next 32 or 64 symbols; fldigi's six modes are 500, 1000 and 2000 Hz (5, 10, 20 characters a second), each with short (S) or long (L) interleave.

- **Shim** (as Olivia's; `build.sh` stages the vendored files the same way): `fldigi/*.h`, one-line stand-ins for the fldigi headers the modem includes, and `fldigi/modem.h`, fldigi's `modem` base class cut down to what `mt63.cxx` uses; `fldigi_shim.h`, `fldigi_shim.cpp`: `progdefaults` (fldigi's MT63 defaults: 8-bit characters on, long integration off, both start tones for 4 s, neither "at 500 Hz" nor "centred at 1500"), `progStatus` (the squelch), the GUI calls (`put_rx_char` collects the text, the status bar's "s/n" and "f/o" are read back, FLTK's `Fl::awake` does nothing), a no-op lock, and the waterfall's cursor (`wf->Carrier()`, where `mt63::init()` puts the modem). `get_tx_char` notes how much audio was out as each byte is taken: MT63 takes one a symbol, so that is where its first symbol starts.
- `mt63_core.cpp`: the receiver and transmitter at 48 kHz (the same 241-tap resampler as RTTY's and Olivia's, by 6 each way; the receiver runs fldigi's `rx_process` on 512-sample blocks). The frequency is fldigi's: the middle of the band, the lowest carrier bandwidth / 2 below it. Each transmission is a modem object of its own, so the receiver is left alone (fldigi's modems share `modem::frequency`, which `init()` moves; it is put back): `encode()` for a whole text, or `txStart()`/`txAdd()`/`txEnd()` for the page's streamed overs, one transmitter from start to end fed a piece at a time (fldigi's nulls while the typist is behind, the interleave flushed and the jamming symbol at the end; a causal interpolator, as RTTY's, so the pieces join seamlessly), each byte's start given as the sample where its first symbol begins. `mt63_wasm.cpp` binds it (`createMt63()`, API at the top of the file); text goes in and out as bytes. One modem at a time: fldigi's settings are globals.
- **Squelch and metric:** fldigi compares the decoder's FEC S/N (a ratio, clamped to 99.9, also its metric) with the squelch slider. On white noise it reads 5.4–5.8 at MT63-1000 and 3–3.5 at 500 and 2000, so fldigi's default level, 5, lets noise print at 1000; the page starts at 7. A signal at 10 dB S/N reads 40–60.
- `test/native_test.cpp`: the round trip natively: `CXX=c++ OUT=/tmp/mt63 bash modes/mt63/build.sh && /tmp/mt63/mt63-native-test [500|1000|2000] [S|L] [snr dB] [offset Hz]` (`STREAM=1` sends it in pieces). The wasm round trip is `node ../web/test/mt63.test.mjs`: all six modes at -3 dB S/N in 2500 Hz (2000 Hz at 0 dB) half the receiver's reach off frequency, how far below the noise they copy (500L to -8 dB, 1000L to -5, 2000L to -2, squelch at 7), 8-bit and 7-bit text, long integration, a streamed over decoding back exactly, the squelch on noise and flushing. The page's side is `web/modes/mt63/`.

### Hell (`modes/hell/`)

fldigi 4.2.13's Hellschreiber modem (`src/feld/feld.cxx`) with its 15 fonts (`src/feld/feldfonts.cxx`, which includes `Feld7x7-14.cxx` … `FeldWide-14.cxx`), and the `filters` and `fftfilt` it uses, vendored unchanged, built into `hell.mjs` + `hell.wasm` (140 KB). One modem, seven modes: Feld Hell, Slow Hell, Hell X5, Hell X9 (a tone keyed on and off, 14 pixels a column, 245, 30.6, 1225 and 2205 pixels a second) and FSK Hell-245, FSK Hell-105 and Hell 80 (two tones). The receiver doesn't decode: it paints columns of grey pixels, as fldigi's Hell raster shows them.

- **Shim** (as THOR's; `build.sh` stages the vendored files the same way, the fonts beside `feldfonts.cxx`): `fldigi/*.h` and `fldigi/FL/*.H`, one-line stand-ins for the fldigi and FLTK headers `feld.cxx` includes; `fldigi/modem.h`, the `modem` base class cut down to what `feld.cxx` uses; `fldigi_shim.h`, `fldigi_shim.cpp`: `progdefaults` with fldigi's Hell settings and defaults (receive height 20, width 2, AGC medium, font "hell", transmit width 1, medium pulses, no idle dots), `progStatus` (the squelch, off), the waterfall's cursor, a no-op lock, and the GUI: `put_rx_data` (the raster's input) collects the columns, the receive-filter slider is a plain value. fldigi queues GUI calls with `REQ(...)`; here `REQ` calls a function at once (`put_rx_data`) and drops a widget's method (the raster's marquee setting).
- `hell_core.cpp`: the receiver and transmitter at 48 kHz, through THOR's windowed-sinc resampler (by 6 each way, flushed at the end). `HellModem` subclasses fldigi's `feld` for what the core reads (the AGC level, the column height, the pixel rate, the mode's default filter) and for one thing: fldigi builds the receive filter from the slider (`HELL_BW`, at 0.5 x the bandwidth either side) the first time `rx_process` finds the slider differs from the mode's default, which `restart()` had built at twice that width; `refilter()` has it build the slider's filter at once, so the filter is always the one the page sets (by default fldigi's default for the mode). Each transmission is a modem of its own; the columns its own receiver paints of what it sends (fldigi's TX display) and the shared `modem::frequency` its `init()` moves are put back, so the receiver is left alone. `encode()` for a whole text, `txStart()`/`txAdd()`/`txEnd()` for the page's streamed overs (three dots, then the text, two blank columns a call, or a dot, while waiting; three dots and a space at the end), each byte's start the sample where its first column begins. `glyph(font, c)` gives a character's columns as `get_font_data` sends them, for the page's echo and airtime. `hell_wasm.cpp` binds it (`createHell()`, API at the top of the file).
- **Metric:** fldigi's is 1000 x the average amplitude in the filter, clamped to 100, a level and not a S/N; the squelch compares it. The page's busy wait compares the level with its own noise floor instead.
- `test/native_test.cpp`: the round trip natively, printed as a picture: `CXX=c++ OUT=/tmp/hell bash modes/hell/build.sh && /tmp/hell/hell-native-test [feld|slow|x5|x9|fsk245|fsk105|hell80] [snr dB] [offset Hz] [text]` (`STREAM=1` sends it in pieces). The wasm round trip is `node ../web/test/hell.test.mjs`: every mode through noise off frequency, read by matching the columns against the font's pixels. The page's side is `web/modes/hell/`.

### WSPR (`modes/wspr/`)

WSJT-X's WSPR decoder `wsprd` and the encoder from its `wsprsim` (`get_wspr_channel_symbols`), vendored unchanged in `../third_party/wsjtx/lib/wsprd` (WSJT-X develop, b4f9a43; see its `VENDORED.md`). `build.sh` builds `wspr.mjs` + `wspr.wasm` (about 650 KB, mostly single-precision FFTW, `libfftw3f.a`, which `wasm/build-fftw.sh` already builds beside the double one).

- **How wsprd is driven:** `wsprd.c` is compiled with `-Dmain=wsprd_main`, and `wspr_wasm.c` calls that `main()` with WSJT-X's arguments on a `.wav` written to Emscripten's in-memory file system, then `api.js` reads back the `wspr_spots.txt` it writes. Calling wsprd's internal functions instead would mean copying its 850-line `main()`, which holds the decoding passes, signal subtraction, OSD and sanity checks, into the wrapper; running it as is keeps all of that exactly as WSJT-X runs it, for a 2.7 MB in-memory file per slot. Its hash table file stays in the same folder, so hashed calls (type 3 messages) carry over between slots. `getopt` is reset before each run; wsprd's 735 KB array on the stack needs `-sSTACK_SIZE=8MB`.
- **OSD:** wsprd's `-o` (ordered-statistics decoding, used by WSJT-X's Normal and Deep) calls `osdwspr`, which is Fortran. `osdwspr.c` is a line-by-line C port, with Numerical Recipes' `indexx` (not redistributable) replaced by a stable insertion sort.
- **API** (`api.js`, linked with `--post-js`): `decode(audio12k, {dialHz, depth, time})` → `[{utc, snr, dt, freqMHz, audioHz, drift, msg, call, grid, dbm, sync}]`, depth 1/2/3 being WSJT-X's Fast (`-qB`), Normal (`-C 500 -o 4`) and Deep (plus `-d`); `encode(message)` → the 162 channel symbols (0–3), or null. The page's side is `web/modes/wspr/`.
- **Tested** (`node web/test/wspr.test.mjs`): a beacon encoded here, sent at 48 kHz with 2 Hz of drift at −20 dB SNR (white noise, 2500 Hz), decimated and decoded: call, grid, power, frequency to 1 Hz, SNR, DT and drift come back; a compound call's type 2 then type 3. In other runs it decoded down to −30 dB (Normal and Deep; Fast to −27). Each slot takes 0.1–0.5 s in Node on a Mac with one signal in white noise; a busy band will take longer.
