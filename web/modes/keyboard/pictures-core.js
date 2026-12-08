// Pictures in the keyboard modes, as fldigi sends them in MFSK and THOR: the parts with no page, so
// the workers and the Node test (test/kbd-pictures.test.mjs) use them too. The modems (fldigi's
// mfsk.cxx and thor.cxx, WebAssembly) receive a picture into a buffer and send one as a whole
// over; this file has the sizes fldigi offers, the airtime, the picture's bytes from a canvas, the
// sender's call from the text heard, and PictureFeed, which turns the modem's buffer into rows for
// the page as they come.

// fldigi's sizes. THOR sends only these (its size choice, in this order: the index is THOR's); MFSK
// sends a picture at any size up to 4095 x 4095, and fldigi offers it whatever size the file is:
// here MFSK offers the same list.
export const PICTURE_SIZES = [
  { w: 59, h: 74 }, { w: 120, h: 150 }, { w: 240, h: 300 }, { w: 160, h: 120 }, { w: 320, h: 240 }, { w: 640, h: 480 },
];
export const sizeLabel = ({ w, h }) => `${w}×${h}`;
export const sizeIndex = (w, h) => PICTURE_SIZES.findIndex((s) => s.w === w && s.h === h);

// MFSK's picture speeds: samples a pixel at 8000 Hz (fldigi's X1, X2, X4 button).
export const MFSK_SPEEDS = [{ spp: 8, label: 'X1' }, { spp: 4, label: 'X2' }, { spp: 2, label: 'X4' }];

// The picture on a canvas (RGBA, as getImageData gives it) as fldigi's modems take it: three bytes a
// pixel, red, green, blue.
export function rgbOf(rgba) {
  const n = rgba.length / 4;
  const out = new Uint8Array(n * 3);
  for (let i = 0; i < n; i++) {
    out[3 * i] = rgba[4 * i];
    out[3 * i + 1] = rgba[4 * i + 1];
    out[3 * i + 2] = rgba[4 * i + 2];
  }
  return out;
}

// Grey as each modem sends it: MFSK's (31 R + 61 G + 8 B) / 100, THOR's 0.3 R + 0.6 G + 0.1 B.
export const greyMfsk = (r, g, b) => Math.floor((31 * r + 61 * g + 8 * b) / 100);
export const greyThor = (r, g, b) => Math.floor(0.3 * r + 0.6 * g + 0.1 * b);

// A picture's file name in the gallery: the mode, the date and the time (UTC), as SSTV's.
export function pictureName(mode, time = Date.now()) {
  const iso = new Date(time).toISOString();
  return `${String(mode).replace(/[^A-Za-z0-9-]/g, '')}_${iso.slice(0, 10).replace(/-/g, '')}_${iso.slice(11, 19).replace(/:/g, '')}Z.png`;
}

// Who sent a picture, from the text heard before it: the last callsign after "de" (K1ABC de
// N0XYZ: N0XYZ), else the call given (the Call box's), else ''.
const CALL = /^(?:[A-Z0-9]{1,4}\/)?(?:[A-Z]{1,2}|[0-9][A-Z]{1,2}|[A-Z][0-9][A-Z]?)[0-9][A-Z]{1,4}(?:\/[A-Z0-9]{1,4})?$/;
export function senderCall(text, fallback = '') {
  const words = String(text).toUpperCase().split(/[^A-Z0-9/]+/);
  for (let i = words.length - 2; i >= 0; i--)
    if (words[i] === 'DE' && CALL.test(words[i + 1])) return words[i + 1];
  return CALL.test(String(fallback).toUpperCase()) ? String(fallback).toUpperCase() : '';
}

// The picture the modem is receiving, as rows for the page. After each push, update() says what
// changed, or null: { serial (a new number, a new picture), w, h, color, avatar, from, rows, rgb
// (Uint8Array: rows from..rows-1, three bytes a pixel; the last may be partly there and comes
// again), active, done (received to its end), cut (the receiver was reset first) }.
export class PictureFeed {
  // r: the modem (wasm) with picture() and pictureRows(from)
  constructor(r) { this.r = r; this.serial = 0; this.rows = 0; this.key = ''; }
  update() {
    const p = this.r.picture();
    if (!p.serial) return null;
    if (p.serial !== this.serial) { this.serial = p.serial; this.rows = 0; this.key = ''; }
    const key = `${p.rows}|${p.active}|${p.done}|${p.cut}`;
    if (key === this.key) return null;
    this.key = key;
    const from = Math.max(0, this.rows - 1);
    const rgb = p.rows > from ? this.r.pictureRows(from) : new Uint8Array(0);
    this.rows = p.rows;
    return { serial: p.serial, w: p.w, h: p.h, color: p.color, avatar: !!p.avatar, from, rows: p.rows, rgb, active: p.active, done: p.done, cut: p.cut };
  }
}

// The PSNR (dB) of a picture received against the one sent (both RGB bytes), over the first
// `bytes` (all by default): the test's measure.
export function psnr(a, b, bytes = Math.min(a.length, b.length)) {
  let se = 0;
  for (let i = 0; i < bytes; i++) se += (a[i] - b[i]) ** 2;
  const mse = se / bytes;
  return mse ? 10 * Math.log10(255 * 255 / mse) : Infinity;
}

// ---------------------------------------------------------------- avatars (THOR)
// fldigi's THOR stations exchange a small picture of themselves, 59 x 74 in colour, sent after
// "pic%A" (thor.cxx). fldigi keeps the ones received in its avatars folder as <call>.png (a left
// click on its avatar box saves the one shown under the Call box's call) and shows the one for the
// call in its Call box. Here they are kept in the browser, by call, as they come.
export const AVATAR_SIZE = { w: 59, h: 74 };

// The call an avatar is kept under: upper case, without a portable prefix or suffix (fldigi drops
// what follows the last "/"; here the part that is the callsign is kept, so VE3/K1ABC is K1ABC).
const BASE_CALL = /^(?:[A-Z]{1,2}|[0-9][A-Z]{1,2}|[A-Z][0-9][A-Z]?)[0-9][A-Z]{1,4}$/;
export function avatarCall(call) {
  const parts = String(call || '').toUpperCase().replace(/[^A-Z0-9/]/g, '').split('/').filter(Boolean);
  return parts.find((p) => BASE_CALL.test(p)) || parts.sort((a, b) => b.length - a.length)[0] || '';
}

// The avatars received, by call, in a Storage (localStorage, or any object with getItem and
// setItem): { [call]: { url (the picture, a PNG data URL as the page makes it), time, mode } }.
// The newest `keep` are kept; if the storage is full, older ones go until it fits.
export class AvatarStore {
  constructor(storage, { key = 'easypal-next.avatars', keep = 40 } = {}) { this.storage = storage; this.key = key; this.keep = keep; }
  all() {
    try { return JSON.parse(this.storage?.getItem(this.key)) || {}; } catch { return {}; }
  }
  get(call) { return this.all()[avatarCall(call)] || null; }
  // Returns the call it was kept under, or '' if none (no call, or it could not be stored).
  put(call, url, { time = Date.now(), mode = '' } = {}) {
    const c = avatarCall(call);
    if (!c || !url || !this.storage) return '';
    const all = this.all();
    all[c] = { url, time, mode };
    let calls = Object.keys(all).sort((a, b) => all[b].time - all[a].time).slice(0, this.keep);
    for (;;) {
      try {
        this.storage.setItem(this.key, JSON.stringify(Object.fromEntries(calls.map((k) => [k, all[k]]))));
        return c;
      } catch {
        if (calls.length <= 1) return '';
        calls = calls.slice(0, -1);   // full: drop the oldest and try again
      }
    }
  }
  remove(call) {
    const all = this.all();
    delete all[avatarCall(call)];
    try { this.storage.setItem(this.key, JSON.stringify(all)); } catch { /* as it was */ }
  }
}
