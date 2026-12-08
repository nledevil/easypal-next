# EasyPal Next — plan

EasyPal (last release 07-Oct-2014) is a Windows-only Delphi app for sending pictures and files over HF radio using HamDRM, a digital mode adapted from Digital Radio Mondiale. Its developer has died and the program is unmaintained. This project rebuilds it and stays compatible on the air with stations still running EasyPal.

**Direction (decided 2026-12-03):** a **multi-mode web app** that runs in any modern browser using the computer's sound card. It has one shell (waterfall, audio, PTT/CAT, log, settings) with the digital modes as plugins. **EasyPal comes first**, then the other modes in phases (see "Multi-mode roadmap"). Desktop builds come later, as the same web app in a thin native wrapper.

## What the original is made of

| File | What it is | Rebuild approach |
|---|---|---|
| `EasyPal.exe` | Delphi 7-era GUI: screens, file handling, BSR, chat, repeater, FTP, forms | Rewrite. Use `reference/forms/*.dfm` and `reference/event-handlers.txt` as the feature spec |
| `run.dll` | Really `hamdrm.dll` (Francesco Lanza HB9TLK), the OFDM modem, derived from Dream | Replace with the HamDRM code from QSSTV (GPL-3) |
| `rscoder.dll` | Reed-Solomon file protection (RS1–RS4) | Reimplement; the format must match EasyPal's on the air |
| `inpout32.dll` | Raw parallel/serial port I/O for PTT | Drop. Use serial RTS/DTR, CAT (Hamlib), or VOX |
| `c16/c32/zip/unzip/ftps/iview.exe` | Helper tools | Replace with libraries (zlib/libzip, libcurl, Qt image I/O) |

The `run.dll` exports are the modem API that the GUI was written against. Mirror them in the new modem layer: `SetParams/GetParams`, `SetFileTX`, `ControlTX/ControlRX`, `GetState`, `GetSNR`, `GetSpectrum`, `GetFAC/GetMSC`, `SendBSR/GetBSR`, `SetPTT`, `SetCall`, audio-device enumeration, and others.

## Stack

- **Modems:** C/C++ compiled to WebAssembly with Emscripten. Each mode runs in a Web Worker behind one interface: audio in → decodes and events out; message or file in → audio out. The same code also builds natively, for the CLI tests and the desktop wrapper.
- **Web shell:** TypeScript. Web Audio (`getUserMedia` with echo cancellation, noise suppression and auto-gain off; AudioWorklet for capture and playback), a canvas waterfall, IndexedDB/OPFS for received files and the log.
- **PTT/CAT:** VOX everywhere, plus Web Serial (Chrome/Edge) for RTS/DTR and CAT. Hamlib does not run in a browser, so either common radios get their own CAT code or an optional local helper bridges to rigctld.
- **Companion server (small, optional):** FTP relay for hybrid mode, UDP relay for PSK Reporter spots, and a time reference for the slotted modes.
- **Desktop later:** the web app inside a native wrapper (for example Tauri) that adds native FTP, serial and audio-device selection.
- **Licence: GPL-3.0.** The QSSTV, fldigi and WSJT-X code is GPL-3, and ft8_lib is MIT.

Modem sources to evaluate: upstream https://github.com/ON4QZ/QSSTV, the Qt 6 fork https://github.com/tomtastic/QSSTV and the macOS fork https://github.com/MarioKlebsch/QSSTV-macos.

## Feature inventory (from the recovered menus and forms)

**Core (MVP)**
- Setup: callsign, soundcard in/out, PTT (serial RTS/DTR, CAT, VOX)
- TX modes: quick presets A/B/E with 2.4 kHz bandwidth, HI/LO, QAM 4/16/64, interleave 12/24
- Picture TX/RX with downsize options, progressive RX display, actual-size view
- Reed-Solomon encode levels RS1–RS4
- BSR (bad segment report): automatic mode, send BSR, fix/repair from replies
- Repeat header, "wait TX while QRM", tag RX files with callsign/time/mode
- Waterfall, SNR, spectrum, level meters
- RX/TX file folders, replay last RX, session and station logs, tune, CW ID

**Phase 2**
- ~~Text messages, chat, add text overlay to TX pictures~~ (done)
- ~~Forms: Default, ICS-213 (three variants), MARS~~ (done 2026-12-05; file format read from EasyPal.exe, still to check against a real EasyPal)
- Waterfall text (done); picture in waterfall, effects and colour adjust (done 2026-12-07, below); print, scanner capture (TWAIN)
- Languages: EN, ZH, DA, NL, FR, DE, IT, JA, PL, PT, RU, ES, user-defined (original files are in `reference/original-files/sd/.../misc/Language.*`)

**Hybrid mode (required; built right after the MVP)**

How it works: the sender uploads the encoded file to an FTP server, and only a short HamDRM transmission goes over the air. That transmission carries the file name plus the server host, login, password and directory, all encrypted. The receiving station decodes it, downloads the file from the server, and treats it as a normal received file. A full picture then takes seconds of airtime instead of minutes.

- Server layout (from the QSSTV docs): root-level directories `HybridFiles1/`, plus `RxOkNotifications1/` and `OnlineCallsigns1/` for QSSTV extras. EasyPal itself only used `HybridFiles1`. The binary confirms `/HybridFiles1/` and `cd /HybridFiles1`.
- Original EasyPal options to reproduce: Hybrid on/off, "User Defined Server", "TX with received server", "Do NOT upload Hybrid pics to my site", "Ignore Hybrid pics in normal mode", "Upload direct to FTP. No TX", accept/reject incoming hybrid files, the `\Hybrid\` receive folder and purge-on-shutdown. Handlers: `Hybrid1Click`, `hybridPics1Click`, `RejectHybrid1Click`.
- **The default server is gone.** EasyPal used Erik's own server (vk4aes.com), which was switched off after he died. The new app must ship with no hard-coded server: users configure their own, such as a qsl.net callsign account (`ftp.qsl.net`) or a club server. We could optionally run a community server.
- **Interop:** because the server details travel inside the transmission, old EasyPal and QSSTV stations can fetch our hybrid files from any server, and we can fetch theirs. The encryption and header format must match bit-for-bit. Take it from QSSTV's source, which made BSR and hybrid compatible with EasyPal, and verify it against a real EasyPal hybrid recording.
- **Security:** the over-the-air "encryption" is obfuscation, and anyone running the software can recover the credentials. Recommend a dedicated, low-privilege, upload-only FTP account and say so in the UI.
- **Protocol constraint:** old stations only speak plain FTP. Keep plain FTP for compatibility, and consider an optional HTTPS/SFTP transport later, used only when both stations run EasyPal Next.

**Phase 3 (network and repeater; the old web endpoints need verifying because they may be gone)**
- Digital repeater mode: interrogate, directories, remote control, beacon. EasyPal does not allow repeater and hybrid modes at the same time.
- FTP auto-upload of received pictures, ONAIR status, banned callsigns
- Webcam picture TX, email via repeater, weather maps (the original used Australian state maps)

## Multi-mode roadmap

| Phase | Modes | Source | Notes |
|---|---|---|---|
| 1 | EasyPal / HamDRM | QSSTV (vendored) | In progress |
| 2 | FT8, FT4 | ft8ts (GPL-3, TS port of WSJT-X 3.0.1), vendored | FT8 built (2026-12-06), FT4 built (2026-12-07), see below |
| 3 | CW, RTTY, PSK31/63, Olivia, Contestia, MFSK, THOR | fldigi modems (C++, GPL-3) | Same shim approach as QSSTV; PSK, RTTY, CW, Olivia, Contestia, MFSK, THOR, DominoEX and MT63 built (2026-12-07), see below |
| 4 | WSPR | WSJT-X `wsprd` (C, GPL-3) | Built (2026-12-07), with WSPRnet upload and band hopping, see below |
| 5 | Rest of fldigi (Hell, FSQ, IFKP, NAVTEX, WEFAX…), analog SSTV (QSSTV), JT65/JT9 | fldigi, QSSTV, WSJT-X | JT65/JT9 are Fortran and need porting; low use today |

**Shell and modes split (2026-12-06):** the page is now a shell (`web/app.js`, `audio.js`, `transmit.js`, `log.js`, `gallery.js`, `station.js`) with EasyPal as the first mode in `web/modes/easypal/`, behind a small set of hooks (see `web/README.md`). Done with FT8: a mode switcher in the header, and each mode's panels shown only while it is active (`data-mode`). Splitting `ops.js` done (2026-12-07): the shell keeps tones, Morse, the channel monitor and the waterfall maths in `web/ops.js`, the log's records and export (`bandOf`, `loggable`, `toAdif`, `toCsv`) moved to `web/log-format.js` (`ops.js` still re-exports `bandOf`), and EasyPal's helpers moved to `web/modes/easypal/messages-format.js` (text messages), `hybrid-format.js` (hybrid names and announced servers) and `fix-mode.js` (BSR/FIX mode); tests in `test/ops.test.mjs`, `log-format.test.mjs` and `easypal-ops.test.mjs`.

**FT8 decoder chosen (2026-12-06): ft8ts.** Both candidates were run on ft8_lib's 60 test recordings that come with WSJT-X decodes (1,289 messages):

| Decoder | WSJT-X decodes found | Not in WSJT-X's list | Time per 15 s slot (Node, Mac) |
|---|---|---|---|
| ft8_lib (C) | 869 (67.4%) | 90 | 0.01 s |
| ft8ts, depth 1 | 1,077 (83.6%) | 126 | 0.32 s |
| ft8ts, depth 2 | 1,140 (88.4%) | 198 | 0.39 s |
| ft8ts, depth 3 | 1,157 (89.8%) | 250 | 0.60 s |

The decodes missing from WSJT-X's list are all well-formed messages (CQs, reports, grids), many found by both decoders, so they are stations the reference missed rather than false decodes. ft8ts finds about a third more than ft8_lib. It is pure TypeScript (no WebAssembly build), runs in a worker, and is GPL-3 like this project. Its risk: one author, version 0.0.18. Speed on a phone is still to check; depth 3 is the obvious choice wherever it keeps up with the 15 s cycle.

**FT8 mode: built** (2026-12-06, `web/modes/ft8/`). ft8ts is vendored unchanged in `third_party/ft8ts/` (source) and `web/modes/ft8/vendor/ft8ts.js` (its build). Done:
- live decoding of every 15 s period in a worker (depth 1–3, a7 decoding across periods, hashed calls), with the band activity list: CQs, calls to us, our own transmissions;
- the QSO sequence as WSJT-X does it (Tx1–Tx6, auto sequence, RR73 repeated if they missed it, a 10-transmission limit), answering a CQ or a call with a click, or calling CQ, in the 1st or 2nd period;
- transmitting on the clock: keyed so the audio starts 0.5 s into the period, encoded at that moment so a reply carries the last decode;
- a check of every message before it goes out: ft8ts cuts what FT8 can't carry without complaint (free text over 13 characters, a report after a non-standard call), so the page decodes the message once and warns;
- the clock: the median DT of the stations heard says how far off this computer's clock is, and one click corrects it;
- QSOs in the station log, and in the ADIF with grid, reports, time on and off, band, and MY_GRIDSQUARE (new setting: grid square);
- decoding a recording, period by period.

Tested: `node web/test/ft8.test.mjs` (slots, messages, both QSO sequences, ft8ts at 48 kHz, and the worker's receiver on a simulated clock with late, jittery audio blocks), and in Chromium with simulated audio in real time: three stations decoded at DT −0.1 to +0.1, and a full QSO answering a CQ, through to the log, with the page's audio sent to a silent output. Still to do: an on-air test with a real radio; speed on a phone at depth 3; PSK Reporter spots. Done 2026-12-07: a waterfall click sets the TX frequency, with TX and the station worked marked on the waterfall (a shell hook any mode can use: `setWaterfallMarks`, `waterfallClick`), and a "Not listening" note while the sound card is closed.

**FT4 mode: built** (2026-12-07). The same panel, controller and worker as FT8, with the protocol switched (`PROTOCOLS` in `slots.js`): 7.5 s periods, 5.04 s transmissions of 48 ms symbols, decoded 6.2 s into each period (the decoder's 6.048 s window), joining at most 0.7 s late. Settings are shared with FT8, as in WSJT-X. ADIF: MODE MFSK, SUBMODE FT4. ft8ts reads FT4's ramp-up symbol as DT +0.05 s, small enough to leave. Tested: `node web/test/ft8.test.mjs` (the FT4 clock, three stations at 48 kHz, the worker switched to FT4 on a simulated clock, a recording in 7.5 s pieces) and in Chromium in real time: a full QSO answering a CQ, each reply in the very next period (decodes about 270 ms), logged as "FT4 QSO with K1ABC". A hidden browser pane slowed a decode to 8 s, so a background tab can miss replies: worth a note in the page if it shows up on air. Still to do: an on-air test.

**Other modes' modems (2026-12-07):** each mode with a native modem has `modem/modes/<id>/` (a shim and `build.sh`, plain emcc, no Qt) and builds `<id>.mjs` + `<id>.wasm` into `modem/build-wasm` beside hamdrm, which the dev server, `scripts/deploy-web.sh` and CI serve and ship. fldigi 4.2.13 (commit e7c3ab3) is vendored unchanged in `third_party/fldigi/`, WSJT-X's wsprd (develop, b4f9a43) in `third_party/wsjtx/`; each mode's replacements for their GUI and globals live in its own folder. Still to do: an on-air test of each mode against fldigi and WSJT-X. Done 2026-12-07: the shared keyboard panel, streaming TX for PSK and RTTY, and their tours (below).

**WSPR mode: built** (2026-12-07, `web/modes/wspr/`, `modem/modes/wspr/`). WSJT-X's own `wsprd` decoder and `wsprsim` encoder are compiled to WebAssembly: wsprd's `main()` runs on a slot written to Emscripten's in-memory files, with WSJT-X's Fast, Normal and Deep options, and a C port of its Fortran OSD decoder (`indexx.f90`, Numerical Recipes, is not used). Each 2-minute slot is decoded in a worker 114.5 s in and listed as WSJT-X does, with distance and bearing from our grid. The beacon goes out 1 s into about TX % of slots (WSJT-X's random schedule, or Tx Next), including type 2/3 messages for compound calls, and is logged (not in the ADIF). Tested: `node web/test/wspr.test.mjs` (a beacon at −20 dB with drift decoded exactly through the page's own signal path) and, in Chromium, a live decode from a generated microphone signal and a full timed transmission to a silent output. Still to do: on-air tests. Done 2026-12-07: WSPRnet upload and band hopping (below).

**PSK31/PSK63 mode: built** (2026-12-07). A PSK tab runs fldigi's PSK modem (`modem/modes/psk`, about 100 KB) in a worker, resampling 48↔8 kHz in the shim: PSK31, PSK63 and PSK125 with fldigi's waterfall-click search, AFC, squelch, and S/N and IMD readings. Received callsigns can be clicked into the QSO box, and a type-ahead TX box sends with fldigi's preamble and postamble (Send/Stop, CQ and "CALL de MYCALL" macros, Split); QSOs log as ADIF MODE PSK, SUBMODE PSK31/PSK63/PSK125. Tested: `web/test/psk.test.mjs` decodes the modem's own audio back at 48 kHz through the worker's code, PSK31 down to −8 dB SNR, AFC pulling in from 4–7 Hz off. Still to do: an on-air test against fldigi; the click search needs a signal about 10 dB over the noise (fldigi's threshold).

**RTTY mode: built** (2026-12-07). fldigi's RTTY modem (`modem/modes/rtty`, 190 KB) behind a shim that replaces fldigi's modem base class, globals, waterfall measurements and GUI. The panel decodes where the waterfall is clicked with fldigi's AFC, squelch and default decoder (shift 85/170/425/850 Hz, 45.45 or 50 baud, reverse, USOS), makes callsigns clickable, sends from a type-ahead TX box with CQ and "call de me" macros (echoed as each character goes out), and logs QSOs as ADIF MODE RTTY. Tested: `node web/test/rtty.test.mjs` (round trips at 48 kHz through noise, AFC 30 Hz off, every shift and speed, reverse, USOS, squelch, echo timing and airtime), and in Chromium with simulated audio. Still to do: an on-air test. Done 2026-12-07: the busy-channel message names each mode's signal, and every mode has Send now (below).

**CW mode: built** (2026-12-07). fldigi's CW modem (`cw.cxx`, `morse.cxx`, `filters.cxx`; `modem/modes/cw/`, 72 KB). The page decodes at the clicked frequency with fldigi's FIR or matched filter, speed tracking (WPM heard) and squelch, and sends typed-ahead text with fldigi's keyer through the new `sendAudio({ more })`, with CQ and "call DE me" macros, click-to-copy callsigns and Log QSO (ADIF MODE CW, RST 599). `ops.js`'s Morse table is now fldigi's, prosigns included, checked against the keyer (`+` now keys KN, as in fldigi). Tested: `node web/test/cw.test.mjs` (12/20/30 WPM 40 Hz off frequency, word for word at 20 dB and all words at 3 dB SNR in 2.5 kHz, 20→30 and 30→15 WPM mid-transmission, Farnsworth timing, key shape, squelch) and in Chromium with a generated CQ, a type-ahead transmission and a logged QSO. Still to do: an on-air test; the tracking follows speed changes up to about 2×, and like fldigi it prints Farnsworth's letter gaps as spaces.

**Shell, every mode (2026-12-07).** The wait for a clear channel names the mode's own signal (a mode's `signalName`: "hearing a PSK signal", not "HamDRM"), and every mode shows a Wait pill with Send now while it holds a transmission (`txStatusElement()` in `ui.js`). Wait while busy, CW ID and waterfall text moved to Station setup, shared by every mode. Modes can give the waterfall a hover hint and a help line (`waterfallHint`, `waterfallHelp`). With more tabs than fit, the header shows the modes as a drop-down (`#mode-select`, `fitHeader()` in `app.js`), and the guide has a section on waiting for a clear channel.

**Keyboard panel (2026-12-07, `web/modes/keyboard/`).** PSK, RTTY, CW and Olivia share one panel (`panel.js`, `text.js`, `stream.js`): received text with clickable callsigns, the QSO box and Log QSO, macros, Send that turns into End during an over, Stop (which puts unsent text back in the box), the timed red echo of what has gone out, and the tour. Each mode supplies only its controls row, its worker, an encoder and its log fields; `web/README.md` "Adding a keyboard mode" says how. PSK and RTTY now stream as CW does, through the existing `sendAudio({ more })`: typing joins an over already on the air, gaps are filled with fldigi's own idle (PSK phase reversals, RTTY LTRS), and the postamble goes out after the box has been idle a few seconds or when End is pressed. The streaming lives in the shims (`PskTxStream`, `RttyCore::txStart/txAdd`), with fldigi and `transmit.js` unchanged; Node tests decode a streamed over, sent in pieces, back to the full text.

**WSPRnet and band hopping (2026-12-07, `web/modes/wspr/wsprnet.js`, `hopping.js`).** "Upload spots" (off by default) posts each slot's decodes to wsprnet.org as WSJT-X does, one form POST per spot, or a `wsprstat` when nothing was heard. wsprnet.org sends no CORS headers, so the POST goes in `no-cors` mode straight from the browser (never through easypal.org); the page says "sent", not "accepted". Uploads that can't leave are retried with backoff for up to an hour. Band hopping follows WSJT-X's coordinated schedule and its 2-hour TX tables, with an optional tune-up after each hop; it needs CAT to change bands.

**Olivia and Contestia (2026-12-07, `modem/modes/olivia`, `web/modes/olivia/`).** fldigi's Olivia and Contestia modems run as wasm, with fldigi's files vendored unchanged plus a build-time patch (`pj_mfsk-noise-wrap.patch`, ours only) for an out-of-bounds noise read in `pj_mfsk.h` that silenced Contestia 4/250, 8/500 and 16/1000. The page mode "Olivia" is a keyboard panel with one drop-down for every Olivia and Contestia submode, plus frequency, reverse and squelch. Transmissions stream, and like RTTY it waits for a clear channel. Approximate decode thresholds: Olivia 8/250 −16 dB, 32/1000 −17 dB, Contestia 8/250 about −12 dB. QSOs log as ADIF OLIVIA with SUBMODE (e.g. OLIVIA 8/250), or CONTESTI (ADIF's name for Contestia). Still to do: an on-air test against fldigi.

**Waterfall alignment (2026-12-07).** The scale's labels sit under their own frequencies (they had been spread as text, up to 20 px off). A mark's `hz` is its left edge: PSK and RTTY now centre their boxes on the signal, and FT8/FT4's start half a tone spacing below the frequency (the lowest tone), so each box covers the signal's energy.

**MFSK (2026-12-07, `modem/modes/mfsk`, `web/modes/mfsk/`).** fldigi 4.2.13's MFSK modem (`mfsk.cxx`, vendored unchanged; MFSK pictures left out behind an inert stand-in for `mfsk-pic.cxx`) runs as wasm, with one polyphase resampler for fldigi's 8 kHz and 11025 Hz rates. The MFSK tab, on the keyboard panel after RTTY, offers every fldigi submode (MFSK16 by default; MFSK4 to 128, 64L, 128L), reverse, AFC and squelch. The frequency is fldigi's, the middle of the tones. The squelch defaults to 20, not fldigi's 5, because noise alone reads up to about 18; MFSK31 needs about 50. QSOs log as ADIF MFSK with SUBMODE MFSK16 and so on. Tested: round trips through noise, the tone positions, AFC pull-in, and a streamed over decoded back exactly. Still to do: an on-air check against fldigi, and perhaps a click-to-snap search, since MFSK16 must be tuned within about 8 Hz.

**THOR and DominoEX (2026-12-07, `modem/modes/thor`, `web/modes/thor/`).** fldigi's THOR and DominoEX modems (vendored unchanged; THOR pictures stubbed out) run as wasm behind a resampler for their 8, 11.025 and 16 kHz rates. The THOR tab offers every THOR and DominoEX submode in one grouped drop-down, with a squelch level per family, DominoEX's FEC option, and the other station's idle text. Streamed overs send fldigi's idle (our callsign) while the box is empty. QSOs log as ADIF THOR with its submode (THOR-M … THOR100; THOR 25, 32, 44 and 56 have none) or DOMINO with the speed (DOM-M … DOM88), checked against ADIF 3.1.6. DominoEX garbles the first character or two of an over while it locks on, as fldigi does. Still to do: an on-air test.

**MT63 (2026-12-07, `modem/modes/mt63`, `web/modes/mt63/`).** fldigi's MT63 (`mt63.cxx`, Pawel Jalocha's `mt63base.cxx` and `dsp.cxx`, vendored unchanged) runs as wasm, as the keyboard mode of ARES and emergency nets. It offers fldigi's six settings (500, 1000 and 2000 Hz, short or long interleave; 1000L by default), 8-bit characters, long receive integration and squelch (default 7, not fldigi's 5, which prints junk on noise at MT63-1000). The frequency is fldigi's, the middle of the band, so 1000L at 1500 Hz fills 1000 to 2000 Hz. Overs stream with fldigi's 4 s of start tones and log as ADIF MT63. Tested: 500L copies to −8 dB S/N in 2500 Hz, 1000L to −5 and 2000L to −2, and a streamed over decodes back exactly. Still to do: controls for fldigi's start-tone options, and an on-air test against fldigi or an NBEMS net.

**Picture in the waterfall, effects and colour (2026-12-07, EasyPal mode).** **WF pic** (EasyPal's "Show Pic in Waterfall") paints the TX picture, or another file, in grey on every waterfall tuned to us (`ops.js` `waterfallPicturePcm`), 300–2500 Hz wide around 1500 Hz, 24–64 lines over 3–20 s. Its columns are 20 Hz apart: at 10 Hz they beat into 0.1 s stripes on our own waterfall, which the existing waterfall text still does. An option sends it 0.5 s ahead of each HamDRM picture (EasyPal's "Send in WFall as picture"). **Effects…** over the TX preview (EasyPal's Color Adjust and Effects) has brightness, contrast, saturation, gamma, RGB balance, greyscale, invert, quarter turns, mirror, flip and crop, with a live preview. They are applied before compression (`picture.js` `renderPicture`) and belong to that picture only, as in EasyPal. Tested: `web/test/wf-picture.test.mjs` reads the audio back with an FFT; in Chromium a WAV decoded with its effects, and the picture painted through a looped-back fake microphone. Not done: sharpen, equalization, hue.

**UI review against EasyPal and WSJT-X** (2026-12-07). Compared with EasyPal's main window (`reference/forms/TFORM1.dfm`) and with WSJT-X's main window as documented (not run side by side), ranked:
1. **Done 2026-12-07: everything used on the air on one screen.** Station setup, set once, is a dialog opened with "⚙ Setup" in the header or by clicking the callsign; a missing callsign or grid opens it at that field. EasyPal mode: Transmit sits beside Received under Receive (the Transmit button was about 900 px down at 1024×768, now 564 px), its button row comes straight after the picture, and the busy-channel, CW ID, waterfall text and BSR options fold under "Around each transmission". FT8/FT4: no Transmit panel; Tune sits beside Halt TX, the transmitter's status shows in the QSO box (a mode's `txStatusId`), the grid note has its own line with a Station setup button, the waterfall is 150 px, and Depth and "Decode a recording" moved to the bottom row, so the QSO box ends at 764 px at 1024×768.
2. **Done 2026-12-07: the dial and band.** The header shows the band with the CAT frequency ("20m · 14.074 MHz"). FT8/FT4 have a band list of WSJT-X's dials that tunes the radio by CAT (set commands for CI-V, Kenwood/Elecraft, new and old Yaesu, tested against the simulated radios and in Chromium against a simulated Icom), or without CAT records the dial set by hand for the log. Still to do: try it on real radios; setting the mode (USB-D) is left out on purpose.
3. **Done 2026-12-07: EasyPal's ">>Tx".** "send again" on a received picture or file puts it in the Transmit panel (a JPEG 2000 picture as its decoded preview, re-encoded with the current settings), and "Sent lately" under the file picker keeps thumbnails of the last 8 files sent in full (IndexedDB `recent` store, database version 4). Tested in Chromium: a self-test picture sent again in full to a silent output, then picked from Sent lately after a reload.
4. **Done 2026-12-07: TX settings line and saved setups.** Under the Transmit button one line sums up the settings ("JPEG 2000 · 640 px · 15 KB · B · 16-QAM · 2.5 kHz · Short · no RS", hybrid shown as such); the eight drop-downs fold under it (open state remembered), with Setups 1–3 (EasyPal's Save as Profile / Restore: the eight settings and text on/off, an optional short name, contents in the tooltip). Tested: `node web/test/setups.test.mjs`, and in Chromium saving, naming and loading slots (the drop-downs, the overlay box and the prepared transmission follow), at 1024×768 (one line, Transmit still at 564 px) and 375 px (no overflow).
5. **Done 2026-12-07: EasyPal's status lights.** IO, Time, Frame, FAC and MSC replace the Sync dot, green when good, amber when seen but failing (FAC/MSC checksum, silent input), red when the input clips, each with a tooltip giving its meaning and reading. The modem gained `Receiver::state()` (QSSTV's time/frame sync flags, `fac_valid`, `msc_valid`, and whether an MSC packet has been tried yet); IO is measured on the audio the worker feeds the receiver. Tested: `web/test/rx-lights.test.mjs` (all five green on a clean signal through the wasm receiver, grey on noise; also run in CI's build job), and in Chromium the self-test stepped them through to all green, then back to grey, with the Receive row on one line at 1024 px.
6. **Done 2026-12-07: FT8/FT4: mark stations already worked, from the station log.** A CQ in band activity is bold with a "new" tag if the station was never worked, tagged "new band" if worked only on other bands, grey if worked on this band, with a tooltip saying which; FT8 and FT4 QSOs count together, HamDRM pictures don't, and portable calls match their base call (`modes/ft8/worked.js`, an index built from the log once and grown by `onLogChange`). Tested: `node web/test/ft8.test.mjs` (portable calls, bands, a QSO with no dial) and in Chromium with CQs from generated FT8 audio and QSOs added to the log.
7. **Done 2026-12-07: waterfall levels and period lines.** Gain and Zero sliders (WSJT-X's Wide Graph) and an Auto checkbox that starts the colours at the band noise, saved, in the Receive row in every mode; FT8/FT4 slow the waterfall to two periods (a mode's `waterfallRowMs`) and mark each period's start with a line and its UTC time through `markWaterfallRow(label)` in audio.js. Tested in Chromium with a simulated input (noise, tones, an FT8-timed signal): the sliders change the picture, Auto holds it steady through a 20 dB change in input level, lines and labels scroll with the picture, and nothing overflows at 1024×768 or 375 px.
8. **Done 2026-12-07: the smaller WSJT-X features.**
   - **Editable Tx5 free text with the 13-character check.** Tx5 in the QSO box is a text field, as in WSJT-X: free text like "TNX 73 GL" goes out instead of the 73 and ends and logs the QSO the same way. It stays for that station, and a new QSO starts with the standard 73 (↺ or an empty field resets it). As it is typed, a count ("9/13") and a red warning show when free text is over 13 characters or has characters ft8ts can't carry (its FTALPH: A–Z, 0–9, space, + - . / ?), saying what goes out instead; standard messages have no limit (`modes/ft8/freetext.js`). Tested: `node web/test/freetext.test.mjs` (predictions checked against what ft8ts sends) and in Chromium through a whole QSO with generated audio that ended by sending "TNX 73 GL" and logging it.
   - **Confirm before logging.** "Confirm before logging" in the FT8/FT4 QSO box (WSJT-X's "Prompt me to log QSO", off by default) opens a Log QSO dialog when a QSO ends, with every field correctable: call, grid, time on and off in UTC, frequency, both reports, name and comment. OK logs the edited entry, Cancel logs nothing, and a QSO that ends while the dialog is open waits in a queue while transmitting and decoding go on. A Log QSO button logs the station in the DX box by hand through the same dialog. The ADIF gained QSO_DATE_OFF, NAME and COMMENT, with QSO_DATE taken from the time on (`modes/ft8/logentry.js`, `log-dialog.js`). Tested: `node web/test/logentry.test.mjs`, and in Chromium with a full simulated QSO to a silent output: the dialog filled in, a queued second QSO, the checks, OK, Cancel and Esc.
   - **The QSO so far, in the QSO box (WSJT-X's Rx Frequency pane).** A compact list at the top of the QSO box reads the QSO top to bottom (UTC, dB and message): everything we send (grey italic, as in band activity), every message to us (red), and everything the station we're working sends, also to others. Clicking a decode or Call CQ starts a new conversation below a dashed line with the earlier ones dimmed; the last 30 lines are kept, and switching FT8↔FT4 empties it (`modes/ft8/conversation.js`). The four QSO fields share one line at 1000 px and wider to keep Call CQ on screen at 1024×768. Tested: `node web/test/conversation.test.mjs` and in Chromium with decodes fed to the worker's handler and a real scheduled CQ.
   - All three were checked together in Chromium after merging, with no overflow at 1024×768 or 375 px. Still to do: try them on the air.

**Done 2026-12-07: help for users.** A user guide (`web/guide.html`), a guided tour of each mode from the Help menu, and tooltips on 73 controls that had none.

Prior art to learn from: OK1CDJ's FT8web (GPL-3, browser FT8/FT4 with a waterfall, beta June 2026) and e04's ft8js (MIT, ft8_lib compiled to WebAssembly).

## Milestones

1. **Modem spike: done for macOS** (2026-12-03, `modem/`). QSSTV's HamDRM builds as a library with a test CLI, and loopback is byte-identical across modes A/B/E, 4/16/64-QAM and 2.3/2.5 kHz. A Windows build is still to do.
2. **Modem in the browser: done** (2026-12-03, `web/`). The WebAssembly build's TX audio is bit-identical to native. The test page (self-test, encode → WAV → decode) passes in Chromium. Live sound-card use, Safari and Firefox are untested.
3. **Interop test:** decode a WAV recorded from real EasyPal, and have EasyPal (running under Wine/CrossOver or on a Windows PC) decode our TX WAV. Repeat for RS1–RS4 and BSR.
4. **Web MVP: mostly built** (2026-12-03, `web/`). Done:
   - station setup saved in the browser: callsign, audio in/out, TX level;
   - PTT: none, VOX, or serial RTS/DTR through Web Serial;
   - picture preparation as JPEG 2000 (EasyPal's format, OpenJPEG in wasm) or JPEG, at a target size, with exact airtime;
   - received gallery kept in IndexedDB;
   - live reception progress, with the JPEG 2000 picture filling in as segments arrive. Reed-Solomon coded files (`.rs1`–`.rs4`) show progress only, because their data is interleaved across the whole transmission;
   - CAT: PTT and frequency readout for Icom CI-V, Kenwood/Elecraft, and new and old Yaesu, tested against simulated radios;
   - Reed-Solomon TX (RS1–RS4), EasyPal-style timestamped names, and BSR/FIX: ask a sender for the missing segments of a partly received file, and answer such a request with only those segments.
   - operating aids: Tune (a 1500 Hz tone at a picture's average power), CW ID on demand or after every transmission, "wait while the channel is busy" (HamDRM sync, or the band 10 dB over the noise floor), and a station log in the browser with ADIF and CSV export;
   - text messages (EasyPal's Send Text, `.chat` files), shown as a conversation;
   - text on TX pictures (EasyPal's Add TX Text), from a template with callsign, UTC date and time, and frequency;
   - waterfall text (EasyPal's Waterfall Text), on demand or before each transmission;
   - forms (EasyPal's Send Form): Default, ICS 213, ICS 213 official, ICS 213 ARES and MARS, in EasyPal's `.frm` format;
   - offline use and installing (2026-12-05): a service worker saves the page and modem, which try the network first and fall back to the saved copy; a manifest and icons let the page be installed as an app;
   - a layout for phones and tablets (one column below 900 px, larger touch targets);
   - BSR mode (2026-12-05): EasyPal's "BSR Mode Automatic" is not automatic sending. Traced in EasyPal.exe, it picks the FIX's mode: Automatic uses the mode in the BSR (A/B/E, 2.2/2.4, LO/HI, 4/16/64 read from its mode code), and User Select uses the station's TX mode, but "FIX not permitted with higher QAM" makes it fall back to Automatic. Both are built, plus the segment size a FIX in another mode needs;
   - Replay RX (2026-12-06): the audio of the last reception is kept while listening and can be decoded again or saved as a WAV. EasyPal's "Replay Selected File" is the existing "Decode a recording";
   - "Repeat header" needs no work: QSSTV's encoder already sends the header segments in a run-in at the start and again every 50 segments.

   Still to do:
   - on-air test with a real radio and a PTT interface, including the busy check's margin on a real band;
   - a check on a real phone (iOS Safari and Android Chrome).
5. **Hybrid mode: built** (2026-12-03). Sending: the picture is uploaded to the station's FTP server as `de_<call>-<n>-<name>`, and a ~20 s announcement goes over the air in mode E. Receiving: the announcement is decoded, the picture fetched from the server it names, and an EasyPal-style "received" note left in `RxOkNotifications1`, which the sender lists to show who got it. The browser can't speak FTP, so `serve.mjs` relays it. Tested end to end against an in-memory FTP server. Still to do:
   - interop: a real EasyPal or QSSTV station fetching our upload, and us fetching theirs (the scrambling comes straight from QSSTV's code, but no real recording has been checked yet);
   - EasyPal's other hybrid options: "TX with received server" and "Ignore Hybrid pics in normal mode" are done (2026-12-04), and rejecting incoming pictures is the "Fetch pictures" switch. "Upload direct to FTP. No TX" (the "Upload my Web NOW" button) and "Do NOT upload Hybrid pics to my site" belong to the web-page auto-upload in Phase 3;
   - hosting: the relay must run next to the page, so a static web host is not enough. **Decided 2026-12-05: easypal.org will not run a hybrid relay or server** (it drew too much use when EasyPal's server ran there). The public page at https://easypal.org/app/ is static, so hybrid there needs another answer. Done 2026-12-05: a relay the user runs on their own computer (`easypal-relay.mjs`, downloaded from the page; easypal.org and localhost only, Private Network Access, DNS-rebinding check). Tested from a static host in Chrome. Still to test: from https://easypal.org itself, and in Safari and Firefox, which may block an HTTPS page from reaching http://127.0.0.1. Later, the desktop wrapper's native FTP.
6. Remaining EasyPal features (repeater), then multi-mode phases 2–5.
7. Desktop wrapper, packaging and signing.

## Reference material in this repo

- `reference/forms/` contains all 19 recovered Delphi form layouts as text DFM. `TFORM1.dfm` is the main window.
- `reference/event-handlers.txt` lists every UI event and the handler name it maps to.
- These two are extracted from EasyPal.exe, whose licence is unconfirmed. They stay on the maintainer's machine and are not in the public repo (gitignored, and removed from history on 2026-12-05). Run `reference/tools/dfm_extract.py` on an EasyPal install to recreate them.
- `reference/original-files/` holds the unpacked installer, which is kept out of git because the binaries are not ours to redistribute.
- `reference/tools/dfm_extract.py` is the DFM resource extractor (needs `pefile`).

## Notes

- **Licensing (open question).** EasyPal is reported to be MIT-licensed, but the source of that hasn't been recorded here yet. Save the licence text and where it came from in `reference/LICENSE-EasyPal.txt`. The 2014 binary contains no MIT text. Its About box credits the Dream DRM software (TU Darmstadt), then HB9TLK's HamDRM, and then says "This software is governed by the GNU General Public License (GPL)".
  - Either way the new app can be GPL-3, since MIT and GPL-2+ code can both go into a GPL-3 project. If EasyPal's own code is MIT, porting its logic (hybrid header, BSR, file handling) from the decompiled binary or any released source is fine with attribution.
  - The modem is GPL regardless, because HamDRM is derived from Dream.
  - The binary also bundles third-party pieces that any EasyPal licence does not cover: ImageEn (commercial Delphi imaging library; not needed, Qt replaces it), IrfanView (freeware, external), Info-ZIP, libpng and zlib.
- **Numerical Recipes code removed (2026-12-03):** QSSTV's receiver used `drmrx/ludcmp.cpp`, `lubksb.cpp` and `nrutil.cpp`. These are Numerical Recipes routines whose licence doesn't allow redistributing the source, so they aren't GPL-compatible. They are deleted, and `drmrx/matinv.cpp` (written from scratch: LU decomposition with partial pivoting) does the one matrix inversion they were used for. Decoded files are byte-identical before and after, and MER changes by under 0.05 dB. They were removed from all history on 2026-12-05, before the repo went public.
- Credit the original authors in About: Erik Sundstrup VK4AES (EasyPal; confirm credits before release), Francesco Lanza HB9TLK (HamDRM) and the Dream project. Third-party libraries: QSSTV (GPL-3), FFTW (GPL-2+), Qt (LGPL-3), and OpenJPEG (BSD-2-Clause), which decodes JPEG 2000 in the browser.
