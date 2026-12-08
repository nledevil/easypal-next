// Weather fax and NAVTEX as the worker uses them, and the Node test too: fldigi's wefax.cxx and
// navtex.cxx compiled to WebAssembly (../../wasm/wefax.mjs, built by modem/modes/wefax/build.sh),
// fed at 48 kHz (resampled to their 11025 Hz inside). Receive only: both are broadcasts.
//
// Weather fax (HF FAX, WEFAX): a picture sent a line at a time by frequency modulation, 1500 Hz
// black to 2300 Hz white around a 1900 Hz centre (±400 Hz). A transmission starts with the APT
// start tone (the signal switched black/white 300 times a second for IOC 576, 675 for IOC 288),
// then 30 s of phasing lines (black with a white pulse at the line's start) that set where a line
// begins, then the picture, then the APT stop tone (450 a second). fldigi starts and stops by
// these; its pictures are 1809 pixels wide at IOC 576 (π x 576) and 904 at IOC 288, 120 lines a
// minute (60, 90 and 240 also heard).
//
// NAVTEX: SITOR-B (CCIR 476), 100 baud FSK with 170 Hz shift, each character sent twice, 280 ms
// apart, so a burst of noise costs one copy only. Messages run from "ZCZC B1B2B3B4" to "NNNN":
// B1 the station's letter, B2 the kind of message, B3B4 its number. 518 kHz in English, 490 kHz
// in local languages, 4209.5 kHz on HF.

// ---------------------------------------------------------------- weather fax
export const FAX_CENTER = 1900;      // Hz, the carrier: 1500 Hz black, 2300 Hz white
export const FAX_SHIFT = 800;        // Hz, black to white (±400 Hz)
export const FAX_BLACK = FAX_CENTER - FAX_SHIFT / 2;
export const FAX_WHITE = FAX_CENTER + FAX_SHIFT / 2;
export const IOCS = [576, 288];
export const LPMS = [120, 60, 90, 240];   // fldigi's choices, the usual first
export const APT_START = { 576: 300, 288: 675 };   // Hz, black/white switches a second
export const APT_STOP = 450;
// Pixels a line, as fldigi has them: the index of cooperation x π.
export const faxWidth = (ioc) => Math.floor((Number(ioc) === 288 ? 288 : 576) * Math.PI);
// fldigi's input filters: narrow, medium, wide.
export const FAX_FILTERS = ['Narrow', 'Medium', 'Wide'];
export const FAX_STATES = {
  'APT start': 'waiting for a fax (APT start tone)',
  'Rx  Phasing': 'phasing: finding the start of each line',
  'Rx  Image': 'receiving a picture',
  'APT stop': 'picture ended (APT stop tone)',
};
export const faxStateText = (s) => FAX_STATES[s] || s.trim().replace(/\s+/g, ' ');
export const faxReceiving = (s) => s === 'Rx  Image' || s === 'Rx  Phasing';
// Pictures fldigi ends by itself under this many rows are not kept, unless an APT tone ended them
// (fldigi's "ok", "ok2", "apt", "apt2", and "aptstop" where our own check heard the stop tone
// fldigi missed): after a fax, noise can pass fldigi's test for a picture for a few dozen rows,
// ended when the line-to-line correlation drops ("nocorr"). With the APT check on (the default)
// such a picture is not started at all (modem/modes/wefax/apt_guard.h). Save still keeps anything
// on screen.
export const MIN_KEEP_ROWS = 100;
export const keepFax = ({ extra, height }) => /^(ok2?|apt2?|aptstop)$/.test(extra) || height >= MIN_KEEP_ROWS;

// The file name, as fldigi's (wefax_YYYYMMDD_HHMMSS_<dial Hz>_<what>.png), in UTC: what is the
// station's name when we know it, otherwise fldigi's reason for saving ("ok", "max", "gui"...).
export function faxFileName({ time = Date.now(), dialHz = 0, station = '', extra = 'ok' } = {}) {
  const iso = new Date(time).toISOString();   // 2026-12-08T12:34:56.789Z
  const stamp = `${iso.slice(0, 10).replace(/-/g, '')}_${iso.slice(11, 19).replace(/:/g, '')}`;
  const what = String(station).trim().replace(/[^A-Za-z0-9.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || extra || 'gui';
  return `wefax_${stamp}_${Math.max(0, Math.round(Number(dialHz) || 0))}_${what}.png`;
}

// The frequency to set the dial to (USB) for a fax station: the published frequency less the
// 1.9 kHz carrier, as fldigi and most lists assume.
export const faxDial = (assignedHz) => Math.round(assignedHz - FAX_CENTER);

// ---------------------------------------------------------------- a grey PNG
// fldigi saves its pictures as PNG with its notes (slant, LPM, carrier…) as text chunks: the same
// here, 8-bit grey, deflated by the platform's CompressionStream.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes, crc = 0xffffffff) {
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return crc;
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  v.setUint32(8 + data.length, (crc32(out.subarray(4, 8 + data.length)) ^ 0xffffffff) >>> 0);
  return out;
}

async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new globalThis.CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// pixels: width x height bytes, a row after another. text: { keyword: value } (Latin-1).
export async function greyPng(pixels, width, height, text = {}) {
  const raw = new Uint8Array((width + 1) * height);   // each row: filter 0, then its bytes
  for (let y = 0; y < height; y++) raw.set(pixels.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  const head = new Uint8Array(13);
  const hv = new DataView(head.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  head.set([8, 0, 0, 0, 0], 8);   // 8 bits, grey, deflate, no filter choice, not interlaced
  const latin1 = (s) => Uint8Array.from(String(s), (c) => { const n = c.charCodeAt(0); return n < 256 ? n : 63; });
  const texts = Object.entries(text).map(([k, val]) => {
    const key = latin1(k.slice(0, 79)), body = latin1(val);
    const d = new Uint8Array(key.length + 1 + body.length);
    d.set(key);
    d.set(body, key.length + 1);
    return chunk('tEXt', d);
  });
  const parts = [Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), ...texts,
    chunk('IDAT', await deflate(raw)), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

// ---------------------------------------------------------------- the fax receiver
// module: from createWefax(). push() decodes a block and says what changed:
//   { state, metric, snr, carrier, rows: { epoch, width, from, height, pixels } | null,
//     saved: [{ extra, comments, width, height, pixels }] }
// rows: the picture's rows from `from` to its height (rows before from are as last sent); a new
// epoch means a new picture: start again.
export class FaxModem {
  constructor(module) {
    this.m = module;
    this.rx = new module.Wefax();
    this.cfg = {};
    this.sentEpoch = -1;
    this.sentHeight = 0;
  }
  configure(cfg) {
    this.cfg = { ...this.cfg, ...cfg };
    this.rx.configure(this.cfg);
  }
  setDial(hz) { this.rx.setDial(Number(hz) || 0); }
  push(samples) {
    this.rx.push(samples);
    return { ...this.stats(), rows: this.changes(), saved: this.rx.takeSaved() };
  }
  stats() {
    return { state: this.rx.state(), metric: this.rx.metric(), snr: this.rx.snr(), carrier: this.rx.carrier(),
      manual: this.rx.manual(), center: this.rx.center(), height: this.rx.height(), guard: this.guard() };
  }
  // What our own checks beside fldigi's did and hear (modem/modes/wefax/apt_guard.h): pictures
  // ended at an APT stop tone fldigi missed, APT start tones it missed, pictures it started on
  // noise after a fax and that were turned back; whether a new picture now needs an APT start
  // tone or phasing lines; the tones' share of the signal (0..1). null with an older module.
  guard() { return typeof this.rx.guard === 'function' ? this.rx.guard() : null; }
  // The rows to show: all of a new picture, else from the first changed (fldigi's slant and
  // centre redraw what is already there).
  changes(force = false) {
    const epoch = this.rx.epoch(), height = this.rx.height(), width = this.rx.width();
    let from;
    if (force || epoch !== this.sentEpoch) from = 0;
    else from = Math.min(this.rx.dirtyFrom(), this.sentHeight);
    if (!force && epoch === this.sentEpoch && from >= height && height === this.sentHeight) return null;
    this.sentEpoch = epoch;
    this.sentHeight = height;
    return { epoch, width, from, height, pixels: this.rx.rows(from) };
  }
  skipApt() { this.rx.skipApt(); }
  skipPhasing() { this.rx.skipPhasing(); }
  abort() { this.rx.abort(); }
  setManual(on) { this.rx.setManual(!!on); }
  setCenter(px) { this.rx.setCenter(Math.round(px)); }
  center() { return this.rx.center(); }
  saveNow() { return this.rx.saveNow(); }
  reset() { this.rx.reset(); this.sentEpoch = -1; }
  delete() { this.rx.delete(); }
}

// ---------------------------------------------------------------- NAVTEX
export const NAVTEX_CENTER = 1000;   // Hz, fldigi's: mark 85 Hz above, space 85 Hz below
export const NAVTEX_SHIFT = 170;
export const NAVTEX_BAUD = 100;
// Where to listen, with the dial 1 kHz below so the signal sits at 1000 Hz (USB).
export const NAVTEX_FREQS = [
  { khz: 518, what: 'international NAVTEX, in English' },
  { khz: 490, what: 'national NAVTEX, in local languages' },
  { khz: 4209.5, what: 'HF NAVTEX' },
];
export const navtexDial = (khz, audioHz = NAVTEX_CENTER) => Math.round(khz * 1000 - audioHz);

// B2, the kind of message, as fldigi names them.
export const NAVTEX_SUBJECTS = {
  A: 'Navigational warning', B: 'Meteorological warning', C: 'Ice report',
  D: 'Search & rescue information, pirate warnings', E: 'Meteorological forecast', F: 'Pilot service message',
  G: 'AIS message', H: 'LORAN message', I: 'Not used', J: 'SATNAV messages', K: 'Other electronic navaid messages',
  L: 'Navigational warnings', T: 'Test transmissions (UK only)', V: 'Notice to fishermen (U.S. only)',
  W: 'Environmental (U.S. only)', X: 'Special services - allocation by IMO NAVTEX Panel',
  Y: 'Special services - allocation by IMO NAVTEX Panel', Z: 'No message on hand',
};
export const navtexSubject = (b2) => NAVTEX_SUBJECTS[b2] || 'Invalid navtex subject';
export const NAVTEX_STATES = { SYNC_SETUP: 'looking for a signal', SYNC: 'synchronising', READ_DATA: 'reading' };

// The header as fldigi's log has it: "B1 station, B2 kind, B3B4 number".
export function navtexHeader({ origin, subject, number }) {
  return {
    id: number >= 0 ? `${origin}${subject}${String(number).padStart(2, '0')}` : '',
    station: origin,
    kind: subject,
    kindName: navtexSubject(subject),
    number: number >= 0 ? String(number).padStart(2, '0') : '',
  };
}

// fldigi ends a message at the next ZCZC even when its own header was lost, so the scraps decoded
// from the phasing before a message become "[Lost header]:SU:[Lost trailer]". Those are left out
// of the list (they are still in the text): a message without a header needs a few words.
export function worthListing({ number, text }) {
  if (number >= 0) return true;
  const body = String(text).replace(/\[Lost (header|trailer)\]:?/g, '').replace(/[^A-Za-z0-9]/g, '');
  return body.length >= 12;
}

// The receiver's band on the waterfall, centred on the signal: space - 1 baud to mark + 1 baud.
export function navtexBand(hz) {
  const low = hz - NAVTEX_SHIFT / 2 - NAVTEX_BAUD / 2;
  return { low, high: hz + NAVTEX_SHIFT / 2 + NAVTEX_BAUD / 2, mark: hz + NAVTEX_SHIFT / 2, space: hz - NAVTEX_SHIFT / 2 };
}
export const clampNavtexFreq = (hz) => Math.round(Math.min(2800, Math.max(300, Number(hz) || NAVTEX_CENTER)));

const latin1 = new TextDecoder('latin1');

// module: from createWefax(). push() decodes a block:
//   { text, messages: [{ origin, subject, number, text }], state, metric, snr, freq }
export class NavtexModem {
  constructor(module) {
    this.m = module;
    this.rx = new module.Navtex();
  }
  configure(cfg) { this.rx.configure(cfg); }
  setFrequency(hz) { this.rx.setFrequency(clampNavtexFreq(hz)); }
  push(samples) {
    const text = latin1.decode(this.rx.push(samples));
    return { text, messages: this.rx.takeMessages().filter(worthListing), ...this.stats() };
  }
  stats() {
    return { state: this.rx.state(), metric: this.rx.metric(), snr: this.rx.snr(), freq: this.rx.frequency(), guard: this.guard() };
  }
  // What our AFC check beside fldigi's hears (modem/modes/wefax/navtex_afc.h): whether it has a
  // NAVTEX signal's two tones (locked), their middle (Hz), how far the weaker stands out of the
  // noise, and how often it retuned. null with an older module.
  guard() { return typeof this.rx.guard === 'function' ? this.rx.guard() : null; }
  reset() { this.rx.reset(); }
  delete() { this.rx.delete(); }
}
