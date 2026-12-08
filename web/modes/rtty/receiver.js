// The RTTY modem as the worker uses it, and the Node test too: fldigi's RTTY compiled to
// WebAssembly (../../wasm/rtty.mjs, built by modem/modes/rtty/build.sh), fed and read at 48 kHz.
// The modem resamples to fldigi's 8 kHz inside (a 241-tap filter, by 6 each way).
export const SHIFTS = [85, 170, 425, 850];   // Hz
export const BAUDS = [45.45, 50];
export const PCM_SCALE = 29000;              // peak of the transmitted audio, as FT8's

export class RttyModem {
  // m: the module from createRtty(). Only one at a time: fldigi's settings are global.
  constructor(m) {
    this.m = m;
    this.r = new m.Rtty();
  }

  // { shift, baud, reverse, usos, afc, squelch, squelchLevel (0-100) }: any of them
  configure(cfg) { this.r.configure(cfg); }

  // The centre between mark (shift/2 above) and space (shift/2 below), Hz.
  setFrequency(hz) { this.r.setFrequency(hz); }

  // 48 kHz audio in; out: the text decoded from it, and where the receiver is now.
  push(samples) {
    const text = this.r.push(samples);
    return { text, freq: this.r.frequency(), metric: this.r.metric(), snr: this.r.snr() };
  }

  reset() { this.r.reset(); }

  // The text as RTTY centred on hz: { pcm: Int16Array at 48 kHz, echo: [{t (s), ch}] }, each
  // character with the time its audio ends. Uses the shift, speed, reverse and USOS configured.
  encode(text, hz) {
    const { pcm: f, echo } = this.r.encode(text, hz);
    const pcm = new Int16Array(f.length);
    for (let i = 0; i < f.length; i++) pcm[i] = Math.max(-1, Math.min(1, f[i])) * PCM_SCALE;
    return { pcm, echo: echo.map((e) => ({ t: e.sample / 48000, ch: e.ch })) };
  }

  delete() { this.r.delete(); }
}
