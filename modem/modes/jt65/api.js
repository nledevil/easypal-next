// The JavaScript API of jt65.mjs (linked in with --post-js; jt_wasm.c has the C side).
//
//   const m = await createJt65();
//   m.decode65(audio, opts)   one minute of JT65 -> [{snr, dt, freq, drift, msg, sync, flip}]
//   m.decode9(audio, opts)    one minute of JT9-1 -> the same
//       audio: 12 kHz mono Float32Array from the start of the minute (the decoders take 52 s; zeros
//              make up anything shorter). Not changed: a copy is decoded.
//       opts: {nfa, nfb}     the band searched, Hz (200-2900 by default)
//             {nfqso, ntol}  the RX frequency and its tolerance (JT9 tries it first, harder; JT65's
//                            shorthand messages are looked for there). 0: none.
//             depth          1 fast, 2 normal, 3 deep (WSJT-X's Fast / Normal / Deep)
//             shorthand      JT65: WSJT-X's "Sh": decode OOO messages and the shorthand RO, RRR, 73
//             submode        JT65: 0 JT65A (default), 1 JT65B, 2 JT65C (WSJT-X's nsubmode: tones
//                            2.69, 5.38 or 10.77 Hz apart)
//       Each decode: snr (dB in 2500 Hz), dt (s, 0 = started 1 s into the minute), freq (Hz, the
//       sync tone, the lowest one), drift (Hz), msg as WSJT-X prints it, sync, flip (JT65: -1 for
//       an OOO message, 0 for a shorthand one).
//   m.encode65(message) -> {tones: Int32Array(126), sent, itype} or null
//       tones: 0 is the sync tone, 2-65 data, each 11025/4096 Hz above it (B: twice that, C: four
//       times; the tones are the same for all three; shorthand messages: 0 and 20, 30 or 40); sent: the message as it will be decoded; itype: WSJT-X's message type
//       (1 standard, 2-5 with a prefix or suffix, 6 free text, 7 shorthand RO/RRR/73).
//   m.encode9(message) -> {tones: Int32Array(85), sent, itype} or null (tones 0 sync, 1-8 data,
//       12000/6912 Hz apart).

const JT_RATE = 12000;
const JT_NPTS = 52 * JT_RATE;
const JT_MAXOUT = 50;

function jtDecode(fn, audio, opts, shorthand) {
  const o = { nfa: 200, nfb: 2900, nfqso: 0, ntol: 50, depth: 3, submode: 0, ...opts };
  const n = Math.min(audio.length, JT_NPTS);
  const pAudio = _malloc(JT_NPTS * 4);
  const size = _jt_decode_size();
  const pOut = _malloc(size * JT_MAXOUT);
  try {
    HEAPF32.fill(0, pAudio >> 2, (pAudio >> 2) + JT_NPTS);
    HEAPF32.set(audio.subarray(0, n), pAudio >> 2);
    const args = [pAudio, JT_NPTS, o.nfa | 0, o.nfb | 0, Math.round(o.nfqso || 0), o.ntol | 0, o.depth | 0];
    const count = fn === 65 ? _jt_decode65(...args, o.shorthand ? 1 : 0, o.submode | 0, pOut, JT_MAXOUT) : _jt_decode9(...args, pOut, JT_MAXOUT);
    const out = [];
    for (let i = 0; i < count; i++) {
      const p = pOut + i * size;
      out.push({
        snr: HEAP32[p >> 2], dt: Math.round(HEAPF32[(p + 4) >> 2] * 10) / 10, freq: Math.round(HEAPF32[(p + 8) >> 2]),
        drift: HEAP32[(p + 12) >> 2], sync: HEAPF32[(p + 16) >> 2], flip: HEAP32[(p + 20) >> 2],
        msg: UTF8ToString(p + 24, 28).trim(),
      });
    }
    return out;
  } finally {
    _free(pAudio);
    _free(pOut);
  }
}

function jtEncode(fn, message, nsym) {
  const text = String(message).toUpperCase().trim().replace(/\s+/g, ' ').slice(0, 22);
  const pMsg = _malloc(32), pTones = _malloc(nsym * 4), pSent = _malloc(32);
  try {
    stringToUTF8(text, pMsg, 32);
    const itype = fn(pMsg, pTones, pSent);
    if (itype < 1) return null;
    return { tones: HEAP32.slice(pTones >> 2, (pTones >> 2) + nsym), sent: UTF8ToString(pSent, 28).trim(), itype };
  } finally {
    _free(pMsg); _free(pTones); _free(pSent);
  }
}

Module.decode65 = (audio, opts = {}) => jtDecode(65, audio, opts);
Module.decode9 = (audio, opts = {}) => jtDecode(9, audio, opts);
Module.encode65 = (message) => jtEncode(_jt_gen65, message, 126);
Module.encode9 = (message) => jtEncode(_jt_gen9, message, 85);
