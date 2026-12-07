# Web app

Browser front end for EasyPal Next. It has three modes, picked with the tabs in the header: **EasyPal** (HamDRM pictures and files; the modem, `../modem` compiled to WebAssembly, runs in a Web Worker), **FT8** and **FT4** (WSJT-X compatible, below). The shell's parts (receive, waterfall, Tune/ID, station setup, the log) are shared. What is used on the air fits on one screen: Receive across the top, then the mode's own panels (EasyPal: Transmit beside Received; FT8/FT4: band activity beside the QSO box). Station setup, set once, is a dialog opened with "⚙ Setup" in the header or by clicking the callsign.

**Help for users:** the **? Help** menu in the header has a guided tour of the mode shown (`tour.js`: a popover that highlights each part of the screen in turn; offered once to a new visitor with no callsign, and opened by a `?tour` or `?tour=ft8` link), the **user guide** (`guide.html`: setup, each mode, the log, offline use, troubleshooting), and About. Every control that isn't self-explanatory has a tooltip.

**FT8** (`modes/ft8/`):

- **Band activity:** every 15 s period is decoded about 13.9 s in, while the next one starts, so a reply goes out in the very next period. CQs are green, calls to you red, your own transmissions grey; "CQs and calls to me only" hides the rest. CQs are also marked from the station log, as WSJT-X does: bold with a "new" tag if the station was never worked, a dashed "new band" tag if it was worked but not on the band the dial is on, grey if already worked on this band (a tooltip on the row says which). FT8 and FT4 QSOs count together; HamDRM pictures don't. Calls are matched without portable prefixes and suffixes (VE3/K1ABC and K1ABC/P are K1ABC). The worked index (`worked.js`, pure) is built from the log once and grows as QSOs are logged (`onLogChange`), so a decode costs one lookup. Depth 1–3 as WSJT-X's Fast, Normal and Deep (depth 3 also looks for the stations of 30 s earlier with the messages they are likely to send next; such decodes are marked "?").
- **QSOs:** click a CQ, or a call to you, to answer it: the QSO box fills in (call, grid, the report from how you hear them) and TX turns on in the other period. Or press Call CQ. With "Auto sequence" (WSJT-X's Auto Seq) each decode from that station picks the next message: Tx1 grid, Tx2 report, Tx3 R-report, Tx4 RR73, Tx5 73, Tx6 CQ. Sending RR73 or 73 logs the QSO and turns TX off; if they repeat their report, RR73 goes again (logged once). A message sent 10 times with no answer stops. Halt TX stops at once.
- **Band:** the band list has WSJT-X's dial frequencies (FT8 14.074, FT4 14.080 MHz and so on, 160 m to 2 m). With radio control (CAT), picking one tunes the radio and reads the dial back; turning the radio's own dial moves the list with it, and a dial off the list shows as itself. Without CAT the page can't tune, so the pick records the dial you set by hand: it shows in the header (dashed) and goes into the log. A new band clears the band activity.
- **Transmit controls:** Call CQ, Enable TX, Halt TX and Tune are together in the QSO box, which also shows the transmitter's status (FT8 and FT4 have no Transmit panel). With no callsign or grid set, a note there opens Station setup at that field.
- **Listening:** the clock and period bar run from the computer's time even before receiving starts; until the sound card is open they are dimmed and the panel says "Not listening", with its own Start listening button.
- **Waterfall:** your TX frequency is marked in red and the station you're working in green, each as wide as the signal. Click the waterfall to move your TX there (WSJT-X's shift-click); the signal is kept between 200 Hz and 3 kHz. Hovering shows the frequency under the pointer in every mode.
- **On the clock:** the radio is keyed so the audio starts 0.5 s into the period (PTT lead counted), without waiting for a clear channel. Joining up to 1.5 s late is allowed.
- **What goes out:** FT8 carries 77 bits. A message with a non-standard call (more than three letters after the digit, like N0CALL, or a prefix like VE3/K1ABC) loses its report, and free text is cut to 13 characters. ft8ts does this without complaint, so the page decodes each message once and warns: "it goes out as …".
- **The clock:** FT8 needs it within about a second. The median DT of the stations heard shows how far off it is; "Correct from the stations heard" sets the clock correction (also editable).
- **Log:** QSOs go to the station log and the ADIF as MODE FT8 with grid, reports sent and received, time on and off, and band. Set your grid square under Station setup.
- **Decode a recording:** a WAV is decoded a period at a time from its start (WSJT-X saves one file per period).

**FT4** is the same panel and works the same way, faster: 7.5 s periods (the 1st at :00, :15, :30 and :45), 5.04 s transmissions, each period decoded 6.2 s in, joining at most 0.7 s late. The settings (TX audio, depth, auto sequence, clock correction) are shared with FT8, as in WSJT-X. Switching between FT8 and FT4 clears the band activity and the QSO. In ADIF an FT4 QSO is MODE MFSK, SUBMODE FT4, as WSJT-X logs it.

- **Receive:** live from the sound card with a waterfall, or from a recording. While a file arrives, a strip shows its progress. A JPEG 2000 picture fills in as segments arrive, decoded from the part received so far (the worker re-renders after each further 1.5 KB). If segments are lost, the partial picture stays on screen.
- **Replay RX** (EasyPal's button of that name): while listening, the page keeps the audio of the last reception (from 5 s before HamDRM sync to 5 s after it ends, up to 8 minutes) and can decode it again, for example after turning on hybrid or when a file came in damaged. "Save last RX as WAV" saves that audio, for a bug report or to decode elsewhere. Replayed files are marked "replayed" in the log and messages.
- **Gallery:** received files are kept in the browser (IndexedDB). JPEG 2000 pictures, EasyPal's format, are decoded to PNG for display. **send again** on a picture or file (EasyPal's ">>Tx") puts it in the Transmit panel, under its original name, to send on or back with the current settings; a JPEG 2000 picture goes as its decoded preview, so it is scaled, captioned and compressed like any picture.
- **Transmit:** a picture is scaled and compressed to a target size, as JPEG 2000 (the default) or JPEG. Other files are sent unchanged. The page shows the exact airtime and keys the radio. Names get EasyPal's UTC timestamp in front (`261203213439-photo.jp2`). **Sent lately**, under the file picker, has thumbnails of the last 8 pictures and files sent in full (kept in IndexedDB as picked, before scaling): click one to send it again, × to take it off. Error correction (Reed-Solomon RS1–RS4) adds airtime, but lets the receiver rebuild the file with up to half the segments lost. Under the Transmit button, one line sums up the settings (`JPEG 2000 · 640 px · 15 KB · B · 16-QAM · 2.5 kHz · Short · no RS`, from `modes/easypal/setups.js`); clicking it unfolds the eight drop-downs (open or closed is remembered). **Setups 1–3** under them are EasyPal's Save as Profile / Restore: "Save as…" keeps the eight settings and text on/off in a slot, with an optional short name, and a slot's button loads them (its tooltip lists what it holds; the one matching the current settings is highlighted). Hybrid and the callsign are not part of a setup.
- **Text on the picture** (EasyPal's "Add TX Text"): with "Add text to the picture" ticked, up to 4 lines are drawn onto the picture before it is compressed, so the preview shows what goes out. Fields: `{call}`, `{date}` and `{time}` (UTC), `{freq}` (when CAT reports it). Top or bottom, on a dark strip or outlined, four sizes, any colour. Long lines wrap; the size only comes down when the text would need more than 4 lines. If the template has `{time}` and the picture was prepared more than a minute before Transmit, it is redrawn first, and a `{freq}` template follows the dial. Not drawn on files sent unchanged.
- **Missing parts (BSR/FIX):** "Ask for missing parts" lists files received in part, and sends the sender a BSR (bad segment report) in the mode the file came in. When a BSR for one of our last 20 transmissions arrives, a card offers to send a FIX: the same file, only the missing segments. The FIX's mode is set under Transmit, as EasyPal's BSR menu does:
  - **The mode the BSR asks for** (EasyPal's "BSR Mode Automatic", the default) is the mode the other station received the file in.
  - **My TX mode** (EasyPal's "BSR Mode User Select") uses the current mode, unless its QAM is higher than the BSR's. A FIX that is not robust enough would fail where the original did, so in that case it goes in the BSR's mode, as EasyPal does, and the card says why.

  In another mode the FIX still cuts the file into the segments the BSR names, so segment numbers mean the same bytes.
- **Station setup** ("⚙ Setup" in the header, or click the callsign): callsign, grid square, audio in and out, TX level, PTT, radio control (CAT), and in EasyPal mode the hybrid server. Everything is saved in the browser (localStorage). Transmitting with no callsign opens it at the callsign.
- **Hybrid mode:** with "Hybrid" ticked, a picture is uploaded to your FTP server and only a ~20 s announcement goes over the air, in EasyPal's format. Pictures that other stations announce are fetched automatically, and a "received" note is left on their server; after you send, the page lists who received yours. Set the server under Station setup. As in EasyPal, you can also send through the server of the last hybrid picture you received ("TX with received server"), so a station without a server can answer in hybrid, and you can fetch announced pictures only while Hybrid is on for sending ("Ignore Hybrid pics in normal mode"). The login goes out over the air scrambled, not encrypted, as EasyPal did it: use an account made for this.
- **Operating aids** (EasyPal's TUNE and ID buttons and "Wait TX while QRM"):
  - **Tune** sends a steady 1500 Hz tone for 10 s at the same average power as a picture (HamDRM averages about −15 dBFS), so the radio's power meter shows what a picture will go out at. Set the TX level so the ALC doesn't act: the DRM signal's peaks are 13–15 dB above its average.
  - **ID** sends "DE <callsign>" in Morse (10–40 WPM, 1500 Hz, shaped edges). With "Send my callsign in Morse after each transmission" ticked, it follows every transmission after half a second, within the same key-up; the airtime shown includes it.
  - **WF text** (EasyPal's "Waterfall Text", fldigi's Video ID) draws text, the callsign unless you set other text, on every waterfall tuned to you: one row each 0.2 s, one column each 10 Hz, centred on 1500 Hz, so a callsign is about 600 Hz wide and 3–4 s long. The bottom row goes out first, so the text reads upright on waterfalls that scroll down. Columns use Schroeder phases, which keep the peaks low with many on at once, and the average level matches a picture. "Draw … in the waterfall before each transmission" puts it ahead of every transmission, half a second before the picture (a picture still decodes byte-identically after it).
  - **Wait while the channel is busy** (on by default, as EasyPal recommended): while listening, a transmission waits until the channel has been clear for 3 s. Busy means the modem has sync on a HamDRM signal, or the 300–2700 Hz band is 10 dB or more above the noise floor (a low percentile of the last 2 minutes, so it follows the band without a setting, and a station that has been sending for a minute still counts). The status says what was heard. "Send now" overrides it, and Stop cancels. When not listening, the channel isn't checked.
- **Messages:** EasyPal's "Send Text". A message goes out as a small file named like EasyPal's (`Thu-03-Dec-2026-21-04-07-chat.chat`, with seconds added so two messages in a minute stay apart), in the mode set under Transmit, without Reed-Solomon; the body is "de <call>" then the text, with CRLF line ends. Plain ASCII stays ASCII; other characters go as UTF-8. Received `.chat` and `.txt` files show as a conversation (UTF-8, or Windows-1252 as EasyPal writes it), and a `.txt` file also goes to the gallery as a file. Ctrl+Enter sends. A short message is about 23 s on air in mode B. Messages are kept in the station log, so clearing the log clears them too.
- **Forms:** EasyPal's "Send Form": Default, ICS 213, ICS 213 (official), ICS 213 (ARES) and MARS, laid out as labelled boxes (not EasyPal's scanned form pictures). A form goes out like a message, in the mode set under Transmit, as a file named like EasyPal's (`Sat-Dec-2026-22-41-11-ics213-ares.frm`, UTC); a receiving EasyPal opens a form window when the name contains the form's file name. The file format was read from EasyPal.exe: every box on its own CRLF line in a fixed order and, on all but the plain ICS 213, a line holding one marker byte (0xC0, 0xC1, …) after each box, so a box can hold several lines; text is Windows-1252, or UTF-8 when it doesn't fit. A received form opens read-only in the Forms panel and is kept in the gallery ("open form" shows it again). What you type is kept per form in the browser.
- **Station log:** every transmission and reception, kept in the browser (the last 5000), with time, station, file, SNR, frequency, mode and airtime. Export as CSV, or as ADIF for a logbook: the ADIF has only the other stations (pictures and files received, BSRs, and hybrid receipts from stations that fetched our picture), filed as MODE SSTV because ADIF has no HamDRM mode, with SNR as RST_RCVD. Files decoded from a recording are logged but kept out of the ADIF; self-test results aren't logged.
- **Works offline, installs as an app:** after one visit online, the page and the modem open without a network, for field days and for emergency nets when the internet is down. Everything works offline except hybrid mode, and an Offline pill shows in the header. Chrome and Edge show an Install app button. In Safari, use Share → Add to Dock (macOS) or Add to Home Screen (iOS). When online, the page always loads the latest version from the server.
- **Phones and tablets:** the page fits any width. Below 900 px it is one column, and below 560 px the setup fields stack, the waterfall is shorter and Transmit spans the width. On touch screens, buttons and fields are larger, and fields use 16 px text so iOS doesn't zoom in when one is tapped. Web Serial isn't available in mobile browsers, so on a phone PTT is VOX (or an interface that keys from the audio).
- **Radio control (CAT):** over the radio's USB or CI-V port, the page can key the transmitter, read the frequency and set it (FT8/FT4's band list). The frequency shows in the header with its band ("20m · 14.074 MHz") and is stored with each received file and QSO. Kenwood and Yaesu frequency sets use as many digits as the radio's own replies (the FTDX5000 and FT-950 use 8, not 9). The mode (USB, USB-D) is left as the radio has it. Supported: Icom CI-V (IC-7300, IC-705, IC-9700, IC-7610 and others with the PTT command), Kenwood and Elecraft (`TX;`, or `TX1;` for the TS-590/890/2000 rear or USB audio), newer Yaesu (FT-991, FT-710, FTDX10, FTDX101), and the older 5-byte Yaesu protocol (FT-817/818/857/897).

## Run

```bash
# once: build the WebAssembly modem (see ../modem/README.md, "WebAssembly build")
node web/serve.mjs 8080        # then open http://localhost:8080/
```

`serve.mjs` serves this folder, maps `/wasm/*` to `../modem/build-wasm/`, and runs the hybrid-mode FTP relay at `/hybrid/` (browsers can't speak FTP). The relay only answers pages from the same server.

On a static host such as easypal.org, run the relay on your own computer instead:

```bash
node easypal-relay.mjs          # downloaded from the page (Station setup → Hybrid mode), or: node web/local-relay.mjs
```

It listens on 127.0.0.1:8765 (the port is a setting) and answers only pages from easypal.org and localhost, with CORS. It also answers Chrome's Private Network Access check, so an HTTPS page can reach it. It refuses requests addressed to any other host name, which blocks DNS rebinding. The page tries its own server's relay first, then this one. `EASYPAL_RELAY_ORIGINS` adds other sites that may use it.

To try hybrid mode without a real server, run the test FTP server and point the relay at it (EasyPal always uses port 21; `HYBRID_FTP_PORT` overrides that, for testing only):

```bash
node web/test/ftp-server.mjs 2121 ham radio
HYBRID_FTP_PORT=2121 node web/serve.mjs 8080    # Station setup → Hybrid: server 127.0.0.1, login ham / radio
```

Browsers allow microphone access and Web Serial on `localhost` without HTTPS. Any other host needs HTTPS.

## Publish

The page is live at https://easypal.org/app/ as static files only. No hybrid relay runs there. For hybrid mode, users run the relay on their own computer, which the page offers as a download, `easypal-relay.mjs`.

Every push to `main` runs `.github/workflows/deploy.yml`:
1. It runs the web tests.
2. It builds the wasm modem (Emscripten, Qt for wasm, FFTW and OpenJPEG, all cached between runs) and runs the modem's text round trip.
3. It runs `scripts/deploy-web.sh`, which copies `*.html`, `*.css`, `*.js`, the manifest, `icons/` and `wasm/hamdrm.{mjs,wasm}` into `app/`. It stops if a module the page imports, or a file the service worker saves, is missing. Files that are no longer part of the page are deleted. The `.mjs` files here (the server, the relay and the FTP client) are not uploaded.
4. It checks that the live site serves the new files.

You can also start it from the Actions tab. The deploy key is the `EASYPAL_DEPLOY_KEY` secret. On the server, `rrsync` limits that key to the `app/` folder.

To publish by hand from a Mac that has the wasm build:

```bash
DRY_RUN=1 DEPLOY_SSH="ssh -i ~/.ssh/id_rsa_sandbox_prod" scripts/deploy-web.sh   # show what would change
DEPLOY_SSH="ssh -i ~/.ssh/id_rsa_sandbox_prod" scripts/deploy-web.sh
```

## Files

The page is a **shell** with the digital **modes** plugged in. The shell handles what every mode needs: sound card, waterfall, PTT and CAT, sending audio (with wait-while-busy, CW ID and waterfall text), the station log, received files and station setup. Each mode lives in `modes/<id>/` and default-exports an object of hooks the shell calls (`app.js` lists them): `init()`, `attachInput(port)` for live audio, `signalPresent()` for wait-while-busy, `txActive(on)`, and `logLabels`. A mode sends with `sendAudio()`, logs with `log()`, keeps files with `addToGallery()` and declares its settings with `addDefaults()`. One mode is active at a time (the header tabs; saved as `activeMode`): it gets the live audio and the transmitter, and the page shows the elements marked `data-mode="<id>"` (a space-separated list) and every element without one. Optional hooks `activate()` and `deactivate()` run on a switch; switching is off while transmitting. Each mode reports its state for the header pill with `showHeaderState({mode, ready, text})`.

The shell:

- `app.js`, `index.html`, `style.css`: the page, and start-up: it plugs in the modes, then About and offline/install.
- `ui.js`: small helpers (`$`, status lines, times, the header pill).
- `audio.js`: the audio context and output device, live input from the sound card (handed to the active mode), the waterfall, the channel monitor, and WAV and audio-file helpers.
- `transmit.js`: `sendAudio()`: PTT, wait while busy, CW ID and waterfall text around a transmission, logging it; also Tune, CW ID and waterfall text on their own. Buttons with class `needs-tx` are disabled during a transmission, and modes hear about it with `onTxChange()`.
- `log.js`: the station log, its exports, and the words for each kind of entry (`addLogLabels()`, from each mode).
- `gallery.js`: received files. Modes add files with `addToGallery()` and links on a file's card with `addGalleryLink()`.
- `station.js`: station setup: callsign, TX level, PTT and CAT.

The EasyPal mode (`modes/easypal/`):

- `index.js`: receive (live, from a recording, Replay RX, the progress strip, received files sorted into messages, forms and the gallery), picture preparation and transmit, the self-test, and the mode object.
- `defaults.js`: its settings. `modem.js`: the worker, its requests and the receiver's state. `hybrid.js`: hybrid mode and the FTP relay. `bsr.js`: BSR and FIX. `messages.js`: text messages. `forms-panel.js`: the Forms panel.
- `hamdrm-worker.js` (in `modes/easypal/`): loads `hamdrm.mjs` and runs the receiver, the modem encoder and the JPEG 2000 codec off the main thread. It ignores incoming audio while we transmit, so our own signal isn't decoded back through the radio's monitor.
- `rx-recorder.js` (in `modes/easypal/`): Replay RX's recorder, which the worker feeds with live audio only (not recordings, self-tests or replays). A "reception" with under 3 s of sync is dropped and the previous one kept, because noise, or sync left over from a self-test, can give a moment of false sync. `node web/test/rx-recorder.test.mjs` checks where receptions start and end, the pre-roll and tail, sync blips, the 8-minute cap and clipping; `node modem/wasm/test/replay.mjs modem/build-wasm/hamdrm.mjs` records a transmission between two stretches of noise through the real modem and decodes the recording again.
The FT8 and FT4 modes (`modes/ft8/`):

- `worked.js`: stations worked before, from the log, by band: the index and the status of a call (pure, tested in `test/ft8.test.mjs`).
- `index.js`: band activity, the QSO box, the transmit schedule, the clock check, decoding a recording, and the two mode objects (FT8 and FT4 share this controller; activating one sets the protocol).
- `ft8-worker.js`: the receiver. Live audio blocks are timed as they arrive: each gives an upper bound on when the first sample was heard, and the lowest recent one is kept (creeping up slowly to follow the sound card's clock, restarting after a gap). Each period is cut from a 40 s ring buffer by the corrected clock and decoded, except periods we transmitted in. It decodes the protocol its config names.
- `slots.js`: each protocol's timing and bandwidth (`PROTOCOLS`), the TX frequency from a waterfall click, periods, which one to transmit in, and the clock error from DTs. `qso.js`: parsing messages, Tx1–Tx6, and the QSO sequence. `signal.js`: FT8 or FT4 audio from text, decoding, and what a message really says on the air. `defaults.js`: its settings.
- `vendor/ft8ts.js`: ft8ts, unchanged (see `../third_party/ft8ts/VENDORED.md`).
- `node web/test/ft8.test.mjs`: slots, messages, both QSO sequences (answering a CQ, calling CQ, a missed RR73), messages FT8 can't carry, ft8ts decoding three stations at 48 kHz in FT8 and in FT4, and the worker on a simulated clock fed audio blocks 20–80 ms late, in FT8 and then switched to FT4.

- `capture-worklet.js`: AudioWorklet that sends sound-card audio to the worker in 100 ms chunks, resampling to 48 kHz if needed.
- `settings.js`: station settings in localStorage. Inputs with `data-setting="key"` are bound to them.
- `ptt.js`: the radio connection. PTT methods are none, VOX, a CAT command, and the RTS or DTR line of a serial port, all through Web Serial (a USB interface or the radio's own USB port). Lines are dropped as soon as a port opens, because many systems raise them on open, which would key some radios. PTT is also released when the page closes. With CAT on, it reads the frequency every 2 s; `tuneTo()` sets it, or without CAT records a dial picked by hand (`dialHz`).
- `local-relay.mjs`: the relay on your own computer, for the page on easypal.org. `scripts/bundle-relay.mjs` joins it, `hybrid-relay.mjs` and `ftp-client.mjs` into the single `easypal-relay.mjs` that the deploy uploads, and `serve.mjs` serves it the same way. `test/hybrid-relay.test.mjs` checks which sites it answers, the preflight and Private Network Access headers, and the DNS-rebinding refusal.
- `hybrid-relay.mjs`, `ftp-client.mjs`: the FTP relay `serve.mjs` runs for hybrid mode (upload, download, the "received" notes, and listing them), and a small passive-mode FTP client. Like curl, it connects data channels to the control host, ignoring the address in a PASV reply, which is often a private one behind NAT.
- `test/hybrid-relay.test.mjs`, `test/ftp-server.mjs`: relay tests against an in-memory FTP server (EPSV, and PASV-only with a private address), and over HTTP (another site's page and non-JSON posts are refused).
- `cat.js`: the CAT protocols and `CatLink`, which sends one command at a time and matches replies. CI-V's echo of our own frames is skipped, and frequencies an Icom announces by itself (CI-V transceive) are picked up. `setFrequency()` tunes and reads the dial back. `node web/test/cat.test.mjs` sets frequencies on every protocol, including a band the radio lacks and 2 m on an Icom that has it. No browser APIs apart from streams, so it runs in Node.
- `test/cat.test.mjs`: `node web/test/cat.test.mjs` tests every protocol against `test/fake-radio.js`, a pretend radio behind a pretend serial port: frequency, PTT, queued commands, replies split across reads, stray bytes, a wrong CI-V address, and a radio that stops answering.
- `picture.js`: scaling, the text overlay (template fields, word wrap, fitting) and compression. `node web/test/picture.test.mjs` tests the template, wrapping and fitting with a pretend font, and the names sent over the air (accents dropped: `Ünïcödé.jpg` → `Unicode.jp2`; they used to become `U_ni_co_de`). JPEG 2000 uses OpenJPEG's rate control. For JPEG, the browser's encoder has no size target, so it searches for the highest quality that fits.
- `store.js`: IndexedDB stores for received files, the last 20 files sent (kept to answer a BSR) and the station log. If another tab still runs an older version of the page, it holds the database at the old version and the upgrade waits; the header then says to close that tab (Chrome doesn't always fire `blocked` for a background tab, so the notice also shows if opening takes over 3 s). Newer versions close their connection when another tab asks to upgrade.
- `sw.js`, `manifest.webmanifest`, `icons/`: the offline copy and installing. The service worker tries the network first and falls back to its saved copy, and it leaves the hybrid relay alone. `node web/test/pwa.test.mjs` checks that its file list covers everything the page loads (a file missing from it would break the page offline without anyone noticing), and checks the manifest's icons and sizes. `scripts/make-icons.mjs` draws the icons.
- `forms.js`: the five EasyPal forms (boxes, order, file names) and their `.frm` files, both ways. `node web/test/forms.test.mjs` checks a Default form byte for byte against what EasyPal writes, an EasyPal-written ICS 213 (ARES) file with a padded heading and Windows-1252 text, the plain ICS 213's marker-free layout, every form round trip (full and empty), and text in Windows-1252 and UTF-8.
- `ops.js`: Tune tone, Morse, waterfall text synthesis, the channel monitor for "wait while busy", the log's ADIF and CSV export, text messages (file name, encoding, decoding), and reading a hybrid announcement (the sender's callsign from the file name, and its server in the form of our own server setting). No browser APIs, so `node web/test/ops.test.mjs` tests it in Node: tone level and frequency, Morse timing (PARIS) and keying decoded back, busy and clear decisions with a rising noise floor and a long steady signal, band power, the ADIF fields and lengths, waterfall text (rows in the right order and frequencies, level, no clicks, peaks in range), message names, bodies and character sets, and hybrid file names and announced servers.

## Notes

- Capture switches off echo cancellation, noise suppression and auto-gain. Those filters are built for voice and would wreck a data signal.
- Choosing the output device needs `AudioContext.setSinkId` (Chrome and Edge). Other browsers play to the system default output, and the page says so.
- Web Serial PTT needs Chrome or Edge on a desktop OS.
- **Tested** in Chromium (the Claude desktop browser pane):
  - self-test (JPEG 2000);
  - picture preparation in each format, size and mode;
  - our own TX decoded back;
  - the off-air EasyPal recording;
  - settings and gallery surviving a reload;
  - PTT error handling with no port;
  - the picture filling in during reception, progress-only display for Reed-Solomon files, and a lossy recording that never completes;
  - hybrid mode against the test FTP server: server test, preparing a hybrid send (20.8 s announcement), decoding the announcement, fetching the picture byte-identical, the "received" note, announcements ignored with hybrid receive off or, with "only while Hybrid is on", while sending normally; and a reply sent with the received server: uploaded to the other station's server and directory, its announcement naming that server (decoded and fetched back), and a clear message when no hybrid picture has been received yet;
  - CAT in the page against the pretend Icom: frequency in the header and in the gallery, PTT test, a changed CI-V address, a dial change announced by the radio;
  - Tune, ID and the automatic CW ID (a 24.0 s picture went out as 31.8 s with the ID), with the speakers disconnected and a generated signal in place of the microphone: a 1200 Hz tone held Tune back ("a signal 46 dB over the noise"), it keyed 3.4 s after the tone stopped, Stop while waiting and "Send now" work, a stopped transmission isn't logged;
  - waterfall text: the page's own waterfall and a spectrogram of the audio it sent both read "N0CALL/P" upright; ahead of a picture, the total airtime adds up;
  - text on the picture: the preview, every option, a long line wrapping, and the text in the picture decoded from the transmission;
  - messages: sending (Ctrl+Enter, the button, 23.2 s on air), the audio decoded back as a message with UTF-8 intact and kept out of the gallery, the conversation surviving a reload;
  - the station log surviving a reload, its CSV and ADIF exports, self-test results kept out, a decoded recording marked and kept out of the ADIF;
  - an older tab holding the database: the upgrade waited until it closed, then the gallery and log loaded;
  - audio input problems explained: no input connected (as on a Mac mini with no microphone), input blocked, and a saved input that is unplugged (it listens on the default one and keeps the saved choice for later);
  - forms: an ICS 213 (ARES) form sent (20.8 s on air, mode B), its audio decoded back as a form with every box intact including a three-line message, shown read-only and kept in the gallery, logged, "Back to my form" and "open form"; the form layout at phone width;
  - the layout at phone (375 px), tablet (768 px) and desktop (1280 px) widths, with every panel and option shown: nothing wider than the screen;
  - RS2 picture preparation and decode; a damaged recording listed for a BSR (105 of 132 segments); a BSR recording turned into a FIX card for a stored transmission (27 segments, 26.8 s on air).
  - Replay RX, with a transmission sent into the page's worker as live audio just after a self-test: 34.2 s kept for 23.2 s on air (the self-test's leftover sync didn't start a false recording), the button showing the length, the replay decoding the message again and logging it as "replayed", and a replay refused while a reception was still being recorded.
- **Not tested yet:** messages and forms to and from real EasyPal and QSSTV (the name pattern comes from strings in the EasyPal binary), the busy check on a real band (the 10 dB margin may need tuning), the tune tone and CW ID through a real radio, hybrid with a real FTP server and with real EasyPal/QSSTV stations, real radio TX audio, serial and CAT PTT on hardware, live sound-card RX on the air, Safari and Firefox, and a real phone (the layout was checked with Chromium's device emulation).
