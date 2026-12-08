// The repeater's picture beacon, the part with no browser APIs (web/test/repeater.test.mjs draws it
// in Node and sends it through the HamDRM modem): a small card with the repeater's callsign, the
// UTC time, how many files it offers and how to ask it, drawn into RGBA pixels with a built-in
// 5×7 font, so it looks the same everywhere and needs no canvas or fonts. It also puts a band with
// the callsign and time under a picture the user chose for the beacon.
//
// On the air the beacon picture is an ordinary JPEG 2000 file, "<stamp>-rptr-beacon.jp2", so any
// HamDRM station shows it as a picture. EasyPal Next stations also list it under the repeaters
// heard; a repeater does not keep another repeater's beacon pictures to offer.

export const CARD_WIDTH = 320, CARD_HEIGHT = 160;
export const BEACON_KB_MIN = 1, BEACON_KB_MAX = 8;
export const BEACON_KINDS = ['text', 'card', 'pictures'];
export const MAX_BEACON_PICTURES = 4;

const PIC_NAME = /^(?:\d{12}-)?rptr-beacon\.(?:jp2|jpg|png)$/i;
export const isBeaconPicture = (name) => PIC_NAME.test(name || '');
const two = (n) => String(n).padStart(2, '0');
export const beaconPictureName = (date) =>
  `${two(date.getUTCFullYear() % 100)}${two(date.getUTCMonth() + 1)}${two(date.getUTCDate())}` +
  `${two(date.getUTCHours())}${two(date.getUTCMinutes())}${two(date.getUTCSeconds())}-rptr-beacon.jp2`;

// The picture's size budget in bytes, from the setting in KB.
export const beaconBytes = (kb) => Math.round(Math.min(BEACON_KB_MAX, Math.max(BEACON_KB_MIN, Number(kb) || 3)) * 1024);

// ---------------------------------------------------------------- the font
// Each glyph is 7 rows of 5 pixels, the leftmost pixel in the high bit. Our own drawing.
const G = {
  A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], C: [14, 17, 16, 16, 16, 17, 14], D: [30, 17, 17, 17, 17, 17, 30],
  E: [31, 16, 16, 30, 16, 16, 31], F: [31, 16, 16, 30, 16, 16, 16], G: [14, 17, 16, 23, 17, 17, 15], H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14], J: [7, 2, 2, 2, 2, 18, 12], K: [17, 18, 20, 24, 20, 18, 17], L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17], N: [17, 17, 25, 21, 19, 17, 17], O: [14, 17, 17, 17, 17, 17, 14], P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13], R: [30, 17, 17, 30, 20, 18, 17], S: [15, 16, 16, 14, 1, 1, 30], T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14], V: [17, 17, 17, 17, 17, 10, 4], W: [17, 17, 17, 21, 21, 21, 10], X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4], Z: [31, 1, 2, 4, 8, 16, 31],
  0: [14, 17, 19, 21, 25, 17, 14], 1: [4, 12, 4, 4, 4, 4, 14], 2: [14, 17, 1, 2, 4, 8, 31], 3: [31, 2, 4, 2, 1, 17, 14],
  4: [2, 6, 10, 18, 31, 2, 2], 5: [31, 16, 30, 1, 1, 17, 14], 6: [6, 8, 16, 30, 17, 17, 14], 7: [31, 1, 2, 4, 8, 8, 8],
  8: [14, 17, 17, 14, 17, 17, 14], 9: [14, 17, 17, 15, 1, 2, 12],
  ' ': [0, 0, 0, 0, 0, 0, 0], ':': [0, 12, 12, 0, 12, 12, 0], '-': [0, 0, 0, 31, 0, 0, 0], '.': [0, 0, 0, 0, 0, 12, 12],
  ',': [0, 0, 0, 0, 12, 4, 8], '/': [1, 2, 2, 4, 8, 8, 16], '(': [2, 4, 8, 8, 8, 4, 2], ')': [8, 4, 2, 2, 2, 4, 8],
  '?': [14, 17, 1, 2, 4, 0, 4], '+': [0, 4, 4, 31, 4, 4, 0], '=': [0, 0, 31, 0, 31, 0, 0], '#': [10, 10, 31, 10, 31, 10, 10],
};
const glyph = (ch) => G[ch.toUpperCase()] || G['?'];
// Width of text at a scale: 6 pixels a character (5 and a gap), less the last gap.
export const textWidth = (text, scale) => Math.max(0, String(text).length * 6 * scale - scale);

const hex = (c) => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];

function fillRect(img, x0, y0, w, h, colour) {
  const [r, g, b] = hex(colour);
  for (let y = Math.max(0, y0); y < Math.min(img.height, y0 + h); y++) {
    for (let x = Math.max(0, x0); x < Math.min(img.width, x0 + w); x++) {
      const i = (y * img.width + x) * 4;
      img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = b; img.data[i + 3] = 255;
    }
  }
}

export function drawText(img, text, x, y, scale, colour) {
  for (const ch of String(text)) {
    const rows = glyph(ch);
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 5; c++) if (rows[r] & (16 >> c)) fillRect(img, x + c * scale, y + r * scale, scale, scale, colour);
    }
    x += 6 * scale;
  }
}

// The largest scale (up to max) at which text fits in width.
const fitScale = (text, width, max) => { let s = max; while (s > 1 && textWidth(text, s) > width) s--; return s; };
const centre = (img, text, y, scale, colour) => drawText(img, text, Math.max(0, Math.round((img.width - textWidth(text, scale)) / 2)), y, scale, colour);
const utcLine = (date) => `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 16)} UTC`;

// The card. -> { data: Uint8ClampedArray RGBA, width, height }
//   call: the repeater's callsign; date; files: how many it offers; state: on | paused
export function beaconCard({ call, date = new Date(), files = 0, state = 'on', width = CARD_WIDTH, height = CARD_HEIGHT }) {
  const img = { data: new Uint8ClampedArray(width * height * 4), width, height };
  const band = Math.round(height * 0.38);
  fillRect(img, 0, 0, width, height, '#f4f1e8');
  fillRect(img, 0, 0, width, band, '#0b3d91');
  fillRect(img, 0, band, width, 3, '#f0b400');
  const c = String(call || '?').toUpperCase();
  const big = fitScale(c, width - 16, Math.max(1, Math.floor((band - 8) / 7)));
  centre(img, c, Math.round((band - 7 * big) / 2), big, '#ffffff');
  const lines = [
    'EASYPAL REPEATER',
    utcLine(date),
    state === 'paused' ? 'PAUSED' : `${files} FILE${files === 1 ? '' : 'S'} OFFERED`,
    'ASK: INTERROGATE / DIR',
  ];
  const free = height - band - 6;
  const scale = fitScale('ASK: INTERROGATE / DIR', width - 8, Math.max(1, Math.floor(free / lines.length / 10)));
  const step = Math.floor(free / lines.length);
  lines.forEach((l, i) => centre(img, l, band + 6 + i * step + Math.round((step - 7 * scale) / 2), scale, i === 3 ? '#0b3d91' : '#222222'));
  return img;
}

// A band at the foot of a picture the user chose: "<call> REPEATER hh:mmZ". Changes rgba in place.
export function stampPicture({ data, width, height }, { call, date = new Date() }) {
  const img = { data, width, height };
  const text = `${String(call || '?').toUpperCase()} REPEATER ${date.toISOString().slice(11, 16)}Z`;
  const scale = fitScale(text, width - 8, 2);
  const h = 7 * scale + 6;
  fillRect(img, 0, height - h, width, h, '#0b3d91');
  centre(img, text, height - h + 3, scale, '#ffffff');
  return img;
}
