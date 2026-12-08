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
//             vhf            JT65: WSJT-X's VHF features, {avg, deep, ap, clear} (each true/false), or
//                            null/false for none (the default: decodes are as without it). With it, one
//                            more pass at nfqso +- ntol as WSJT-X's VHF decoder (jt65_dec.c, "the VHF
//                            pass"): message averaging (avg), deep search (deep), a priori decoding (ap);
//                            clear empties the average first. The average is kept in the module, period
//                            to period: utc then says which period this is (minutes; averaging takes
//                            the same odd/even ones), qsoProgress the QSO's state for AP (WSJT-X's
//                            nQSOProgress: 0 calling CQ, Tx6; 1..5 the next message is Tx1..Tx5).
//       Each decode: snr (dB in 2500 Hz), dt (s, 0 = started 1 s into the minute), freq (Hz, the
//       sync tone, the lowest one), drift (Hz), msg as WSJT-X prints it, sync, flip (JT65: -1 for
//       an OOO message, 0 for a shorthand one); from the VHF pass also ft (1 Reed-Solomon, 2 deep
//       search, 1 + 4 x the AP type with AP), qual (deep search's quality) and nsum (periods
//       averaged; 1 a single one). HF-pass decodes have ft 0, nsum 0.
//   m.context65({myCall, hisCall, hisGrid, calls})  the calls deep search and AP use; calls: [[call,
//       grid], ...] (grid may be ''), standing in for WSJT-X's CALL3.TXT.
//   m.clearAvg65()           empties the average (WSJT-X's "Clear Avg")
//   m.avgInfo65() -> {saved, nsum}   periods saved for averaging, and how many the last average took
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
    const v = o.vhf ? 1 | (o.vhf.avg ? 2 : 0) | (o.vhf.deep ? 4 : 0) | (o.vhf.ap ? 8 : 0) | (o.vhf.clear ? 16 : 0) : 0;
    const count = fn === 65 ? _jt_decode65(...args, o.shorthand ? 1 : 0, o.submode | 0, v, o.utc | 0, o.qsoProgress | 0, pOut, JT_MAXOUT)
      : _jt_decode9(...args, pOut, JT_MAXOUT);
    const out = [];
    for (let i = 0; i < count; i++) {
      const p = pOut + i * size;
      out.push({
        snr: HEAP32[p >> 2], dt: Math.round(HEAPF32[(p + 4) >> 2] * 10) / 10, freq: Math.round(HEAPF32[(p + 8) >> 2]),
        drift: HEAP32[(p + 12) >> 2], sync: HEAPF32[(p + 16) >> 2], flip: HEAP32[(p + 20) >> 2],
        msg: UTF8ToString(p + 24, 28).trim(),
        ft: HEAP32[(p + 52) >> 2], qual: HEAP32[(p + 56) >> 2], nsum: HEAP32[(p + 60) >> 2],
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
Module.context65 = ({ myCall = '', hisCall = '', hisGrid = '', calls = [] } = {}) => {
  const list = calls.map(([c, g]) => `${c} ${g || ''}`).join('\n');
  const strs = [myCall, hisCall, hisGrid, list].map((t) => {
    const n = lengthBytesUTF8(String(t)) + 1, p = _malloc(n);
    stringToUTF8(String(t), p, n);
    return p;
  });
  try { _jt_context65(...strs); } finally { strs.forEach((p) => _free(p)); }
};
Module.clearAvg65 = () => _jt_clear_avg65();
Module.avgInfo65 = () => {
  const p = _malloc(8);
  try { _jt_avg_info65(p); return { saved: HEAP32[p >> 2], nsum: HEAP32[(p + 4) >> 2] }; } finally { _free(p); }
};
Module.encode65 = (message) => jtEncode(_jt_gen65, message, 126);
Module.encode9 = (message) => jtEncode(_jt_gen9, message, 85);
