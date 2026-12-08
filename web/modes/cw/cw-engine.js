// What the CW worker does with fldigi's modem, apart from the messages: kept apart from
// cw-worker.js so the tests (test/cw.test.mjs) run the very same code in Node, with the module
// loaded from modem/build-wasm.
//   m: the loaded module (await createCw() from cw.mjs)
import { DRM_RMS } from '../../ops.js';

// The keyer's level: a sine with the same RMS as a HamDRM picture (ops.js DRM_RMS), as the shell's
// Tune and CW ID use, so the radio's power meter reads the same in every mode.
export const CW_AMP = DRM_RMS * Math.SQRT2;

export function createEngine(m) {
  const rx = new m.Receiver();
  let config = {};
  let txOn = false;
  return {
    // 48 kHz audio in; the characters decoded meanwhile out ('' if none).
    push(block) { return txOn ? '' : rx.push(block); },
    // { freq, bandwidth, matched, wpm, track, squelch, squelchOn }: any of them.
    configure(c) { config = { ...config, ...c }; rx.configure(config); },
    // { wpm (heard), metric (0-100), level (0-1), freq, bandwidth }
    state: () => rx.state(),
    reset() { rx.reset(); },
    // While we transmit the receiver hears only us: it ignores the audio, and starts afresh after.
    txActive(on) { txOn = on; if (!on) rx.reset(); },
    // Text (prosigns already as fldigi's characters, ops.js prosignChars) -> Int16Array, 48 kHz.
    encode(text, { wpm = 20, farnsworth = 0, hz = 700, amp = CW_AMP } = {}) {
      const f = m.encode(text, { wpm, farnsworth, hz });
      const pcm = new Int16Array(f.length);
      for (let i = 0; i < f.length; i++) pcm[i] = Math.max(-32767, Math.min(32767, Math.round(f[i] * amp * 32767)));
      return pcm;
    },
  };
}
