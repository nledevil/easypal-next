# Web app (modem test page for now)

Browser front end for the HamDRM modem. The modem (`../modem`, compiled to WebAssembly) runs in a Web Worker; the page provides live receive from the sound card with a waterfall, WAV decode, encode and playback, and a self-test.

## Run

```bash
# once: build the WebAssembly modem (see ../modem/README.md, "WebAssembly build")
node web/serve.mjs 8080        # then open http://localhost:8080/
```

`serve.mjs` serves this folder and maps `/wasm/*` to `../modem/build-wasm/`. Browsers allow microphone access on `localhost` without HTTPS. Any other host needs HTTPS.

## Files

- `hamdrm-worker.js`: loads `hamdrm.mjs` and runs the receiver and encoder off the main thread.
- `capture-worklet.js`: AudioWorklet that sends sound-card audio to the worker in 100 ms chunks, resampling to 48 kHz if needed.
- `app.js`, `index.html`, `style.css`: the test UI.

## Notes

- Capture switches off echo cancellation, noise suppression and auto-gain. Those filters are built for voice and would wreck a data signal.
- Tested so far in Chromium (the Claude desktop browser pane): self-test, encode → WAV → decode. Live sound-card RX/TX, Safari and Firefox are untested.
