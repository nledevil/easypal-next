// The SSTV mode's helpers: QSSTV's mode table, airtime, picture names, the log entry, the
// association of a picture with the FSK ID sent after it, and the modem (QSSTV's SSTV code built to
// WebAssembly, modem/modes/sstv) as the worker drives it. No DOM, so the tests run in Node.

export const SAMPLE_RATE = 48000;

// QSSTV's table (src/sstv/sstvparam.cpp, SSTVTable): index (QSSTV's esstvMode), short name, name,
// seconds of picture (without leader, VIS and FSK ID), pixels per line, lines, VIS code.
// test/sstv.test.mjs checks it against the built modem. One change, made in the modem too
// (modem/modes/sstv/sstv_core.cpp): MR175's VIS code is MMSSTV's 0x4C23, where QSSTV has MR140's.
export const MODES = [
  [0, 'M1', 'Martin 1', 114.297, 320, 256, 0xAC], [1, 'M2', 'Martin 2', 58.064, 320, 256, 0x28],
  [2, 'S1', 'Scottie 1', 109.6325, 320, 256, 0x3C], [3, 'S2', 'Scottie 2', 71.0945, 320, 256, 0xB8],
  [4, 'SDX', 'Scottie DX', 268.8938, 320, 256, 0xCC],
  [5, 'SC2-60', 'SC2 60', 61.5435, 320, 256, 0xBB], [6, 'SC2-120', 'SC2 120', 121.7425, 320, 256, 0x3F],
  [7, 'SC2-180', 'SC2 180', 182.0385, 320, 256, 0xB7],
  [8, 'R24', 'Robot 24', 24.0015, 160, 120, 0x84], [9, 'R36', 'Robot 36', 36.002, 320, 240, 0x88],
  [10, 'R72', 'Robot 72', 72.005, 320, 240, 0x0C],
  [11, 'P3', 'P3', 203.0642, 640, 496, 0x71], [12, 'P5', 'P5', 304.596, 640, 496, 0x72], [13, 'P7', 'P7', 406.128, 640, 496, 0xF3],
  [14, 'BW8', 'B/W 8', 8.028, 160, 120, 0x82], [15, 'BW12', 'B/W 12', 12.001, 160, 120, 0x86],
  [16, 'PD50', 'PD50', 49.6877, 320, 256, 0xDD], [17, 'PD90', 'PD90', 89.995, 320, 256, 0x63],
  [18, 'PD120', 'PD120', 126.1115, 640, 496, 0x5F], [19, 'PD160', 'PD160', 160.8942, 512, 400, 0xE2],
  [20, 'PD180', 'PD180', 187.0645, 640, 496, 0x60], [21, 'PD240', 'PD240', 248.017, 640, 496, 0xE1],
  [22, 'PD290', 'PD290', 288.702, 800, 616, 0xDE],
  [23, 'MP73', 'MP73', 72.9642, 320, 256, 0x2523], [24, 'MP115', 'MP115', 115.464, 320, 256, 0x2923],
  [25, 'MP140', 'MP140', 139.528, 320, 256, 0x2A23], [26, 'MP175', 'MP175', 175.373, 320, 256, 0x2C23],
  [27, 'MR73', 'MR73', 73.298, 320, 256, 0x4523], [28, 'MR90', 'MR90', 90.195, 320, 256, 0x4623],
  [29, 'MR115', 'MR115', 115.285, 320, 256, 0x4923], [30, 'MR140', 'MR140', 140.374, 320, 256, 0x4a23],
  [31, 'MR175', 'MR175', 175.192, 320, 256, 0x4c23],
  [32, 'ML180', 'ML180', 180.2085, 640, 496, 0x8523], [33, 'ML240', 'ML240', 239.7328, 640, 496, 0x8623],
  [34, 'ML280', 'ML280', 280.406, 640, 496, 0x8923], [35, 'ML320', 'ML320', 320.091, 640, 496, 0x8A23],
  [36, 'FAX480', 'FAX480', 133.633, 512, 500, 0x00],
  [37, 'AVT24', 'AVT24', 22.5016, 128, 120, 0xc0], [38, 'AVT90', 'AVT90', 90.0045, 320, 240, 0x44], [39, 'AVT94', 'AVT94', 93.75, 320, 200, 0x48],
  [40, 'MP73-N', 'MP73-Narrow', 72.9665, 320, 256, 0x5C256D], [41, 'MP110-N', 'MP110-Narrow', 109.832, 320, 256, 0x44456D],
  [42, 'MP140-N', 'MP140-Narrow', 139.53, 320, 256, 0x40556D], [43, 'MC110-N', 'MC110-Narrow', 109.703, 320, 256, 0x05456D],
  [44, 'MC140-N', 'MC140-Narrow', 140.426, 320, 256, 0x01556D], [45, 'MC180-N', 'MC180-Narrow', 180.363, 320, 256, 0x0D656D],
].map(([index, short, name, seconds, width, height, vis]) => ({ index, short, name, seconds, width, height, vis }));

export const modeByShort = (s) => MODES.find((m) => m.short === s) || null;
export const modeByIndex = (i) => MODES[i] || null;

// The modes we send, grouped as the drop-down shows them. Not sent: MMSSTV's MC110-N, MC140-N and
// MC180-N (QSSTV builds them as wide modes, so they would go out with the wrong tones and VIS, and
// its receiver doesn't give back what its transmitter sends); they are received as QSSTV does.
// AVT is sent by the modem's own code (QSSTV's AVT transmitter sends no header and puts the
// colours out of place): as QSSTV's receiver reads it, not checked against another AVT program.
export const TX_GROUPS = [
  ['Martin', ['M1', 'M2']],
  ['Scottie', ['S1', 'S2', 'SDX']],
  ['Robot', ['R36', 'R72', 'R24']],
  ['PD', ['PD50', 'PD90', 'PD120', 'PD160', 'PD180', 'PD240', 'PD290']],
  ['Wraase SC2', ['SC2-60', 'SC2-120', 'SC2-180']],
  ['Pasokon', ['P3', 'P5', 'P7']],
  ['MMSSTV', ['MP73', 'MP115', 'MP140', 'MP175', 'MR73', 'MR90', 'MR115', 'MR140', 'MR175', 'ML180', 'ML240', 'ML280', 'ML320']],
  ['MMSSTV narrow', ['MP73-N', 'MP110-N', 'MP140-N']],
  ['AVT', ['AVT24', 'AVT90', 'AVT94']],
  ['Black and white', ['BW8', 'BW12', 'FAX480']],
];
export const TX_MODES = TX_GROUPS.flatMap(([, list]) => list);
// Sent since 2026-12-08 (before, received only, or not at all).
export const NEW_TX_MODES = ['MR175', 'MP73-N', 'MP110-N', 'MP140-N', 'AVT24', 'AVT90', 'AVT94', 'FAX480'];
export const isGrey = (short) => /^BW|^FAX/.test(short);
export const isNarrow = (short) => /-N$/.test(short);

// The receiver's mode list: auto (VIS and sync), or one mode only.
export const RX_MODES = TX_MODES.concat(['MC110-N', 'MC140-N', 'MC180-N']);

// Seconds on the air, as QSSTV sends it (sstvtx.cpp): 1.41 s of leader tones, the VIS code (10
// bits of 30 ms, 18 for MMSSTV's 16-bit codes; the narrow modes' 0.3 s of 1900 Hz, 0.1 s of 2100
// Hz and 25 bits of 22 ms), the picture, and the FSK ID if there is a call (0.522 s, then 6 bits of
// 22 ms for each character and 3 more). FAX480 has 5.002 s of 1500/2300 Hz phasing tones in place
// of the leader and VIS; AVT has its 32-word header (5.3108 s) after the VIS.
export function airtime(short, call = '') {
  const m = modeByShort(short);
  if (!m) return 0;
  let t;
  if (short === 'FAX480') t = 1220 * 2 * 0.00205;
  else if (isNarrow(short)) t = 1.41 + 0.3 + 0.1 + 25 * 0.022;
  else t = 1.41 + ((m.vis & 0xff) === 0x23 ? 18 : 10) * 0.03;
  if (/^AVT/.test(short)) t += 5.3108;
  t += m.seconds;
  if (call) t += 0.522 + (call.length + 3) * 0.022 * 6;
  return t;
}

// '14:05Z', 'M1_20261208_1405Z.png'
export function pictureName(short, time = Date.now()) {
  const iso = new Date(time).toISOString();
  return `${short.replace(/[^A-Za-z0-9-]/g, '')}_${iso.slice(0, 10).replace(/-/g, '')}_${iso.slice(11, 16).replace(':', '')}Z.png`;
}

// A callsign as the FSK ID gives it, or '' if it isn't one.
export function cleanCall(s) {
  const c = String(s || '').trim().toUpperCase();
  return /^[A-Z0-9/]{3,12}$/.test(c) && /[0-9]/.test(c) && /[A-Z]/.test(c) ? c : '';
}

// SSTV contacts aren't logged picture by picture (QSSTV has a Log QSO button for that): this is the
// QSO, with RSV reports (595: readability, signal, video), ADIF MODE SSTV.
export function qsoEntry({ call, rstSent = '595', rstRcvd = '595', timeOn, now = Date.now(), dialHz = 0, mode = '', opName = '' }) {
  const callsign = String(call || '').trim().toUpperCase();
  return {
    dir: 'qso', kind: 'sstv', adifMode: 'SSTV',
    callsign, rstSent: String(rstSent).trim(), rstRcvd: String(rstRcvd).trim(),
    time: now, timeOn: timeOn && timeOn <= now ? timeOn : now,
    name: [opName, mode, `sent ${rstSent}`, `received ${rstRcvd}`].filter(Boolean).join(', '),
    ...(opName ? { opName } : {}),
    mode,
    freqHz: dialHz ? Math.round(dialHz) : null,
  };
}

// The FSK ID (the sender's callsign) comes just after the picture, so a picture that has ended is
// held a few seconds for it before it is saved. A new picture starting lets it go at once.
export class PictureCatch {
  constructor({ holdMs = 4000 } = {}) { this.holdMs = holdMs; this.held = []; }
  // A picture ended: { mode, width, height, lines, rgba }.
  add(pic, now) { this.held.push({ ...pic, call: '', until: now + this.holdMs }); }
  // An FSK ID decoded: the pictures held get it.
  call(c, now) {
    const call = cleanCall(c);
    if (!call) return;
    for (const p of this.held) if (!p.call && now <= p.until) p.call = call;
  }
  // -> the pictures to save now (all of them with flush).
  take(now, flush = false) {
    const out = this.held.filter((p) => flush || p.call || now >= p.until);
    this.held = this.held.filter((p) => !out.includes(p));
    return out;
  }
}

// The modem: the WebAssembly module (sstv.mjs) at 48 kHz, as the worker uses it.
export class SstvModem {
  constructor(m) {
    this.m = m;
    this.s = new m.Sstv();
  }
  modes() { return this.m.modes(); }
  // cfg: { sensitivity 0-3 (QSSTV's Low, Normal, High, DX), autoSlant, minCompletion %, mode: short name or 'auto' }
  configure(cfg = {}) {
    const m = modeByShort(cfg.mode);
    this.s.configure({ sensitivity: cfg.sensitivity ?? 1, autoSlant: cfg.autoSlant ?? true, minCompletion: cfg.minCompletion ?? 25, mode: m ? m.index : -1 });
  }
  reset() { this.s.reset(); }
  // samples: Float32Array at 48 kHz. -> { busy, mode (short name or ''), width, height, lines,
  //   started, rowsFrom, rowsTo, rows (RGBA Uint8Array or null), done: [{ mode, width, height,
  //   lines, rgba }], aborted, call, vis (short name or ''), quality, level (dBFS) }
  push(samples) {
    const r = this.s.push(samples);
    const name = (i) => (i >= 0 ? modeByIndex(i)?.short || '' : '');
    return { ...r, mode: name(r.mode), vis: name(r.vis), done: r.done.map((d) => ({ ...d, mode: name(d.mode) })) };
  }
  // rgba of the mode's size (another size is scaled to it). -> Int16Array, 48 kHz, peak `peak`.
  encode(short, rgba, width, height, call = '', peak = 0.247) {
    const m = modeByShort(short);
    if (!m || !TX_MODES.includes(short)) throw new Error(`Can't send ${short}`);
    const f = this.s.encode(m.index, rgba, width, height, call, peak);
    const pcm = new Int16Array(f.length);
    for (let i = 0; i < f.length; i++) pcm[i] = Math.round(f[i] * 32767);
    return pcm;
  }
}
