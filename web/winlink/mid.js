// Winlink message IDs (MIDs) as wl2k-go v1.0.2 makes them (fbb/mid.go): the first 12 characters of the standard
// base32 encoding of MD5("<time>-<callsign>"), where <time> is Go's time.Time String() form
// ("2006-01-02 15:04:05.999999999 -0700 MST"). We format the time in UTC; Pat uses local time and Go adds its
// monotonic clock reading, so no two programs make the same MID for the same moment, which is the point.
// WebCrypto has no MD5, so it is here (RFC 1321).

export const MAX_MID_LENGTH = 12;

const K = new Uint32Array(64).map((_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32));
const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];

/** MD5 digest (16 bytes) of a Uint8Array. */
export function md5(bytes) {
  const n = bytes.length;
  const padded = new Uint8Array(((n + 8) >> 6) * 64 + 64);
  padded.set(bytes);
  padded[n] = 0x80;
  const bitLen = n * 8;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, bitLen >>> 0, true);
  dv.setUint32(padded.length - 4, Math.floor(bitLen / 2 ** 32), true);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const M = new Uint32Array(16);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) M[i] = dv.getUint32(off + i * 4, true);
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f, g;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) & 15; }
      else { f = c ^ (b | ~d); g = (7 * i) & 15; }
      const tmp = d;
      d = c;
      c = b;
      const x = (a + f + K[i] + M[g]) >>> 0;
      const s = S[(i >> 4) * 4 + (i & 3)];
      b = (b + ((x << s) | (x >>> (32 - s)))) >>> 0;
      a = tmp;
    }
    a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0;
  }
  const out = new Uint8Array(16);
  const ov = new DataView(out.buffer);
  [a0, b0, c0, d0].forEach((w, i) => ov.setUint32(i * 4, w, true));
  return out;
}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
/** Standard base32 (RFC 4648, with padding), as Go's base32.StdEncoding. */
export function base32(bytes) {
  let out = '';
  let buf = 0;
  let bits = 0;
  for (const b of bytes) {
    buf = (buf << 8) | b;
    bits += 8;
    while (bits >= 5) { out += B32[(buf >>> (bits - 5)) & 31]; bits -= 5; }
    buf &= (1 << bits) - 1;
  }
  if (bits > 0) out += B32[(buf << (5 - bits)) & 31];
  while (out.length % 8) out += '=';
  return out;
}

/** Go's time.Time.String() for a Date, in UTC: "2026-12-08 12:00:00.5 +0000 UTC" (fraction only if non-zero). */
export function goTimeString(date) {
  const p = (v, w = 2) => String(v).padStart(w, '0');
  const ms = date.getUTCMilliseconds();
  const frac = ms ? `.${p(ms, 3)}`.replace(/0+$/, '') : '';
  return `${p(date.getUTCFullYear(), 4)}-${p(date.getUTCMonth() + 1)}-${p(date.getUTCDate())} ` +
    `${p(date.getUTCHours())}:${p(date.getUTCMinutes())}:${p(date.getUTCSeconds())}${frac} +0000 UTC`;
}

/** The MID for a given payload string (wl2k-go hashes "<time>-<callsign>"). */
export function midFromPayload(payload) {
  return base32(md5(new TextEncoder().encode(payload))).slice(0, MAX_MID_LENGTH);
}

/** A new MID for a message from `callsign` made at `date` (default now). */
export function generateMid(callsign, date = new Date()) {
  return midFromPayload(`${goTimeString(date)}-${callsign}`);
}

/** True if `mid` is a valid MID for B2F: 1 to 12 characters with no spaces or control characters. */
export function isValidMid(mid) {
  return typeof mid === 'string' && mid.length > 0 && mid.length <= MAX_MID_LENGTH && /^[\x21-\x7e]+$/.test(mid);
}
