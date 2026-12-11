// The JavaScript API of wspr.mjs (linked in with --post-js; wspr_wasm.c has the C side).
//
//   const m = await createWspr();
//   m.decode(audio, {dialHz, depth, time})   one 2-minute slot -> [{utc, snr, dt, freqMHz, audioHz, drift, msg, call, grid, dbm, sync}]
//       audio: 12 kHz mono, Float32Array (-1..1) or Int16Array, from the slot's start (the even
//              minute); wsprd takes the first 114 s, and zeros make up anything shorter.
//       dialHz: the radio's dial (USB), so freqMHz is the signal's own frequency; 0 if not known.
//       depth: 1 fast (wsprd -qB), 2 normal (-C 500 -o 4), 3 deep (normal plus -d), as WSJT-X's
//              Fast, Normal and Deep.
//       time: the slot's start (ms since 1970), for wsprd's file name and the utc field ("hhmm").
//       Each decode: snr in dB in 2500 Hz, dt in s, freqMHz as wsprd prints it (6 decimals),
//       audioHz the audio frequency, drift in Hz over the transmission, msg as wsprd prints it,
//       and from it call ("<...>" when a hashed call isn't known yet), grid (4 or 6 characters,
//       '' in a type 2 message) and dbm.
//   m.encode(message)  -> Uint8Array(162) of channel symbols 0-3, or null if it can't be sent.
//       "K1ABC FN42 37" (type 1), "PJ4/K1ABC 37" (type 2), "<K1ABC> FN42AB 37" (type 3).
//       The symbols are decoded again by wsprd's own decoder before they are returned: a message
//       that wouldn't arrive as it was given (a call type 2 can't carry) gives null.
//   m.encodedAs()      -> what the last encode()'s symbols decode to ('' if nothing): why it refused.

const WSPR_DIR = '/wspr';
const WSPR_NPOINTS = 114 * 12000;
const WSPR_DEPTH_ARGS = { 1: ['-qB'], 2: ['-C', '500', '-o', '4'], 3: ['-C', '500', '-o', '4', '-d'] };

function wsprPrepare() {
  try { FS.mkdir(WSPR_DIR); } catch { /* there already */ }
}

// wsprd reads 16-bit samples; scale the audio so the noise sits well above the 16-bit steps and
// well below clipping (its own processing normalises the level, so the scale doesn't matter).
function wsprInt16(audio) {
  const out = new Int16Array(WSPR_NPOINTS);
  const n = Math.min(audio.length, WSPR_NPOINTS);
  if (audio instanceof Int16Array) { out.set(audio.subarray(0, n)); return out; }
  let sum = 0;
  for (let i = 0; i < n; i++) sum += audio[i] * audio[i];
  const rms = Math.sqrt(sum / Math.max(1, n));
  const k = rms > 0 ? 2000 / rms : 0;
  for (let i = 0; i < n; i++) out[i] = Math.max(-32767, Math.min(32767, Math.round(audio[i] * k)));
  return out;
}

// One line of wspr_spots.txt:  date time sync snr dt freq  message(2 or 3 words)  drift cycles jitter
function wsprParse(line, dialHz) {
  const t = line.trim().split(/\s+/);
  if (t.length < 11) return null;
  const words = t.slice(6, t.length - 3);
  const msg = words.join(' ');
  let call = words[0], grid = '', dbm = Number(words[words.length - 1]);
  if (words.length === 3) grid = words[1];
  const freqMHz = Number(t[5]);
  return {
    utc: t[1], sync: Number(t[2]) / 10, snr: Number(t[3]), dt: Number(t[4]),
    freqMHz, audioHz: Math.round(freqMHz * 1e6 - dialHz),
    drift: Number(t[t.length - 3]), msg, call, grid, dbm,
  };
}

Module.decode = function (audio, { dialHz = 0, depth = 2, time = Date.now() } = {}) {
  wsprPrepare();
  const d = new Date(time).toISOString();   // 2026-12-07T18:02:00.000Z -> 261207_1802
  const stamp = `${d.slice(2, 4)}${d.slice(5, 7)}${d.slice(8, 10)}_${d.slice(11, 13)}${d.slice(14, 16)}`;
  const path = `${WSPR_DIR}/${stamp}.wav`;
  const pcm = wsprInt16(audio);
  const file = new Uint8Array(44 + pcm.byteLength);   // wsprd skips a 44-byte header unread
  file.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), 44);
  FS.writeFile(path, file);
  const args = ['-f', (dialHz / 1e6).toFixed(6), ...(WSPR_DEPTH_ARGS[depth] || WSPR_DEPTH_ARGS[2])];
  let rc;
  try {
    rc = ccall('wspr_run', 'number', ['string', 'string', 'string'], [WSPR_DIR, path, args.join('\n')]);
  } finally {
    FS.unlink(path);
    try { FS.unlink(`${WSPR_DIR}/ALL_WSPR.TXT`); } catch { /* not written */ }   // wsprd appends to it forever
  }
  if (rc !== 0) throw new Error(`wsprd failed (${rc})`);
  const text = FS.readFile(`${WSPR_DIR}/wspr_spots.txt`, { encoding: 'utf8' });
  return text.split('\n').map((l) => wsprParse(l, dialHz)).filter(Boolean);
};

Module.encode = function (message) {
  const out = _malloc(162);
  try {
    const ok = ccall('wspr_encode', 'number', ['string', 'number'], [message, out]);
    return ok ? HEAPU8.slice(out, out + 162) : null;
  } finally {
    _free(out);
  }
};

Module.encodedAs = function () {
  return ccall('wspr_encode_check', 'string', [], []).trim().replace(/\s+/g, ' ');
};
