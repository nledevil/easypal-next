// LZHUF compression as Winlink's B2F protocol uses it (FBB "B2" format):
//   [CRC16, 2 bytes LE] [uncompressed length, int32 LE] [LZHUF bit stream]
// The CRC is CRC-16/XMODEM (poly 0x1021) over the length and the bit stream, with two zero bytes fed in at the end.
//
// Ported to JavaScript from wl2k-go's lzhuf package (github.com/la5nta/wl2k-go, tag v1.0.2, commit 1d59b0a,
// lzhuf/{lzhuf,writer,reader,crc}.go), Copyright 2016 Martin Hebnes Pedersen (LA5NTA), MIT licence (see
// web/winlink/VENDORED.md). wl2k-go's port is itself based on lzhuf.c from JNOS 2 (LZSS by Haruhiko Okumura,
// adaptive Huffman coding by Haruyasu Yoshizaki, edited by Kenji Rikitake; "Use, distribute, and modify this program
// freely"). The port keeps wl2k-go's exact order of tree operations, so the output is byte-identical to wl2k-go's
// (checked against its test vectors in web/test/winlink-b2f.test.mjs).

export class LzhufError extends Error {
  constructor(message) { super(message); this.name = 'LzhufError'; }
}

const N = 2048; // ring buffer size
const F = 60; // lookahead buffer size
const THRESHOLD = 2;
const NIL = N; // leaf of the search tree
const N_CHAR = 256 - THRESHOLD + F; // kinds of characters
const T = N_CHAR * 2 - 1; // size of the Huffman table
const R = T - 1; // position of the root
const MAX_FREQ = 0x8000; // rebuild the tree when the root reaches this

const hex = (s) => Uint8Array.from(s.match(/../g), (h) => parseInt(h, 16));
// Encoding and decoding tables for the upper 6 bits of a match position (as in lzhuf.c).
const P_CODE = hex('0020304050586068707880889094989ca0a4a8acb0b4b8bcc0c2c4c6c8caccced0d2d4d6d8dadcdee0e2e4e6e8eaeceef0f1f2f3f4f5f6f7f8f9fafbfcfdfeff');
const P_LEN = hex('03040404050505050505050506060606060606060606060607070707070707070707070707070707070707070707070708080808080808080808080808080808');
const D_CODE = hex('0000000000000000000000000000000000000000000000000000000000000000' +
  '0101010101010101010101010101010102020202020202020202020202020202' +
  '0303030303030303030303030303030304040404040404040505050505050505' +
  '06060606060606060707070707070707080808080808080809090909090909090a0a0a0a0a0a0a0a0b0b0b0b0b0b0b0b' +
  '0c0c0c0c0d0d0d0d0e0e0e0e0f0f0f0f1010101011111111121212121313131314141414151515151616161617171717' +
  '181819191a1a1b1b1c1c1d1d1e1e1f1f20202121222223232424252526262727282829292a2a2b2b2c2c2d2d2e2e2f2f' +
  '303132333435363738393a3b3c3d3e3f');
const D_LEN = hex('03'.repeat(32) + '04'.repeat(48) + '05'.repeat(64) + '06'.repeat(48) + '07'.repeat(48) + '08'.repeat(16));

// CRC-16/XMODEM table (what wl2k-go's crc16tab holds).
const CRC_TAB = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
  let c = i << 8;
  for (let b = 0; b < 8; b++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  CRC_TAB[i] = c;
}
const crcStep = (sum, byte) => (((sum << 8) & 0xff00) ^ CRC_TAB[(sum >> 8) & 0xff] ^ byte) & 0xffff;

/** Winlink's B2 checksum of `bytes`: CRC-16/XMODEM-style update over the bytes and then two zero bytes. */
export function crc16(bytes) {
  let sum = 0;
  for (const b of bytes) sum = crcStep(sum, b);
  sum = crcStep(sum, 0);
  return crcStep(sum, 0);
}

// The shared LZSS search tree and adaptive Huffman tree (wl2k-go's `lzhuf` struct).
function newState() {
  const z = {
    freq: new Uint32Array(T + 1),
    prnt: new Int32Array(T + N_CHAR),
    son: new Int32Array(T),
    dad: new Int32Array(N + 1),
    lson: new Int32Array(N + 1),
    rson: new Int32Array(N + 257),
    textBuf: new Uint8Array(N + F - 1),
    matchLength: 0,
    matchPosition: 0,
  };
  for (let i = 0; i < N_CHAR; i++) {
    z.freq[i] = 1;
    z.son[i] = i + T;
    z.prnt[i + T] = i;
  }
  for (let i = 0, j = N_CHAR; j <= R; i += 2, j++) {
    z.freq[j] = z.freq[i] + z.freq[i + 1];
    z.son[j] = i;
    z.prnt[i] = j;
    z.prnt[i + 1] = j;
  }
  z.freq[T] = 0xffff;
  z.prnt[R] = 0;
  return z;
}

function initTree(z) {
  for (let i = N + 1; i <= N + 256; i++) z.rson[i] = NIL;
  for (let i = 0; i < N; i++) z.dad[i] = NIL;
}

function deleteNode(z, p) {
  if (z.dad[p] === NIL) return;
  let q;
  if (z.rson[p] === NIL) q = z.lson[p];
  else if (z.lson[p] === NIL) q = z.rson[p];
  else {
    q = z.lson[p];
    if (z.rson[q] !== NIL) {
      while (z.rson[q] !== NIL) q = z.rson[q];
      z.rson[z.dad[q]] = z.lson[q];
      z.dad[z.lson[q]] = z.dad[q];
      z.lson[q] = z.lson[p];
      z.dad[z.lson[p]] = q;
    }
    z.rson[q] = z.rson[p];
    z.dad[z.rson[p]] = q;
  }
  z.dad[q] = z.dad[p];
  if (z.rson[z.dad[p]] === p) z.rson[z.dad[p]] = q;
  else z.lson[z.dad[p]] = q;
  z.dad[p] = NIL;
}

function insertNode(z, r) {
  const buf = z.textBuf;
  let cmp = 1;
  let p = N + 1 + buf[r];
  let i;
  z.rson[r] = NIL;
  z.lson[r] = NIL;
  z.matchLength = 0;
  for (;;) {
    if (cmp >= 0) {
      if (z.rson[p] !== NIL) p = z.rson[p];
      else { z.rson[p] = r; z.dad[r] = p; return; }
    } else if (z.lson[p] !== NIL) p = z.lson[p];
    else { z.lson[p] = r; z.dad[r] = p; return; }
    for (i = 1; i < F; i++) {
      cmp = buf[r + i] - buf[p + i];
      if (cmp !== 0) break;
    }
    if (i > THRESHOLD) {
      if (i > z.matchLength) {
        z.matchPosition = ((r - p) & (N - 1)) - 1;
        z.matchLength = i;
        if (z.matchLength >= F) break;
      }
      if (i === z.matchLength) {
        const c = ((r - p) & (N - 1)) - 1;
        if (c < z.matchPosition) z.matchPosition = c;
      }
    }
  }
  z.dad[r] = z.dad[p];
  z.lson[r] = z.lson[p];
  z.rson[r] = z.rson[p];
  z.dad[z.lson[p]] = r;
  z.dad[z.rson[p]] = r;
  if (z.rson[z.dad[p]] === p) z.rson[z.dad[p]] = r;
  else z.lson[z.dad[p]] = r;
  z.dad[p] = NIL;
}

function reconst(z) {
  const { freq, son, prnt } = z;
  for (let i = 0, j = 0; i < T; i++) {
    if (son[i] >= T) {
      freq[j] = Math.floor((freq[i] + 1) / 2);
      son[j] = son[i];
      j++;
    }
  }
  for (let i = 0, j = N_CHAR; j < T; i += 2, j++) {
    freq[j] = freq[i] + freq[i + 1];
    const first = freq[j];
    let k = j;
    while (first < freq[k - 1]) k--;
    const last = j - k;
    freq.copyWithin(k + 1, k, k + last);
    freq[k] = first;
    son.copyWithin(k + 1, k, k + last);
    son[k] = i;
  }
  for (let i = 0; i < T; i++) {
    const k = son[i];
    if (k >= T) prnt[k] = i;
    else { prnt[k + 1] = i; prnt[k] = i; }
  }
}

function update(z, ch) {
  const { freq, son, prnt } = z;
  if (freq[R] === MAX_FREQ) reconst(z);
  let c = prnt[ch + T];
  for (;;) {
    freq[c]++;
    if (freq[c] <= freq[c + 1] || freq.length <= c + 2) {
      if ((c = prnt[c]) === 0) break;
      continue;
    }
    const k = freq[c];
    let l = c + 1;
    while (k > freq[l + 1]) l++;
    freq[c] = freq[l];
    freq[l] = k;

    const i = son[c];
    prnt[i] = l;
    if (i < T) prnt[i + 1] = l;
    const j = son[l];
    son[l] = i;
    prnt[j] = c;
    if (j < T) prnt[j + 1] = c;
    son[c] = j;

    if ((c = prnt[l]) === 0) break;
  }
}

// A growable byte buffer.
class Bytes {
  constructor(n = 256) { this.a = new Uint8Array(n); this.n = 0; }
  push(b) {
    if (this.n === this.a.length) { const a = new Uint8Array(this.a.length * 2); a.set(this.a); this.a = a; }
    this.a[this.n++] = b;
  }
  bytes() { return this.a.slice(0, this.n); }
}

/**
 * Compresses `data` (Uint8Array) exactly as wl2k-go's lzhuf.NewWriter does.
 * With `crc` (the default, B2F's format) the CRC16 is put in front of the length header.
 */
export function compress(data, { crc = true } = {}) {
  data = toBytes(data);
  const z = newState();
  initTree(z);
  const buf = z.textBuf;
  const out = new Bytes(Math.max(64, data.length >> 1));
  let putbuf = 0; // only bits 0..15 are ever read (wl2k-go keeps a wider word, the upper bits never come back down)
  let putlen = 0;
  let len = 0;
  let r = N - F;
  let s = 0;
  let lastMatchLength = 0;
  let preFilled = false;
  for (let i = 0; i < r; i++) buf[i] = 0x20;

  const putCode = (l, c) => {
    putbuf = (putbuf | (c >>> putlen)) & 0xffff;
    putlen += l;
    if (putlen < 8) return;
    out.push(putbuf >>> 8);
    putlen -= 8;
    if (putlen >= 8) {
      out.push(putbuf & 0xff);
      putlen -= 8;
      const sh = l - putlen;
      putbuf = sh >= 16 ? 0 : (c << sh) & 0xffff;
    } else putbuf = (putbuf << 8) & 0xffff;
  };
  const encodeChar = (c) => {
    let i = 0;
    let j = 0;
    let k = z.prnt[c + T];
    for (;;) {
      i >>>= 1;
      j++;
      if (k & 1) i += 0x8000;
      if ((k = z.prnt[k]) === R) break;
    }
    putCode(j, i);
    update(z, c);
  };
  const encodePosition = (c) => {
    const i = c >>> 6;
    putCode(P_LEN[i], P_CODE[i] << 8);
    putCode(6, (c & 0x3f) << 10);
  };
  const encode = () => {
    if (len === 0) return;
    if (z.matchLength > len) z.matchLength = len;
    if (z.matchLength <= THRESHOLD) {
      z.matchLength = 1;
      encodeChar(buf[r]);
    } else {
      encodeChar(255 - THRESHOLD + z.matchLength);
      encodePosition(z.matchPosition);
    }
    lastMatchLength = z.matchLength;
  };
  const advance = (c) => {
    if (c !== undefined) {
      buf[s] = c;
      if (s < F - 1) buf[s + N] = c;
      len++;
    }
    insertNode(z, r);
    lastMatchLength--;
    if (lastMatchLength === 0) encode();
    deleteNode(z, s);
    s = (s + 1) & (N - 1);
    r = (r + 1) & (N - 1);
    len--;
  };

  let n = 0;
  while (!preFilled && n < data.length) { // fill the lookahead buffer
    buf[r + len] = data[n++];
    len++;
    insertNode(z, r - len);
    lastMatchLength = 1;
    preFilled = len === F;
  }
  while (n < data.length) advance(data[n++]);
  while (len > 0) advance(undefined);
  encode();
  if (putlen !== 0) out.push(putbuf >>> 8);

  const body = out.bytes();
  const size = data.length;
  const head = new Uint8Array(crc ? 6 : 4);
  const lenAt = crc ? 2 : 0;
  head[lenAt] = size & 0xff;
  head[lenAt + 1] = (size >>> 8) & 0xff;
  head[lenAt + 2] = (size >>> 16) & 0xff;
  head[lenAt + 3] = (size >>> 24) & 0xff;
  const result = new Uint8Array(head.length + body.length);
  result.set(head);
  result.set(body, head.length);
  if (crc) {
    const sum = crc16(result.subarray(2));
    result[0] = sum & 0xff;
    result[1] = sum >>> 8;
  }
  return result;
}

/**
 * Decompresses LZHUF data (B2F format with its CRC16 by default). Throws LzhufError if the data is cut short,
 * the length header doesn't match or the checksum is wrong (wl2k-go reports these as io.ErrUnexpectedEOF and
 * ErrChecksum). `maxSize` guards against a length header asking for more than any message could hold.
 */
export function decompress(input, { crc = true, maxSize = 64 << 20 } = {}) {
  input = toBytes(input);
  const headLen = crc ? 6 : 4;
  if (input.length < headLen) throw new LzhufError('lzhuf: header cut short');
  const lenAt = crc ? 2 : 0;
  const size = (input[lenAt] | (input[lenAt + 1] << 8) | (input[lenAt + 2] << 16) | (input[lenAt + 3] << 24));
  if (size < 0 || size > maxSize) throw new LzhufError(`lzhuf: implausible length header (${size})`);

  const z = newState();
  const buf = z.textBuf;
  for (let i = 0; i < N - F; i++) buf[i] = 0x20;
  let r = N - R; // as wl2k-go (lzhuf.c uses N - F; only relative positions are used, so either decodes the same)
  const out = new Uint8Array(size);
  let pos = 0;

  // MSB-first bit reader over the stream after the header.
  let at = headLen;
  let bitBuf = 0;
  let bits = 0;
  const readBits = (want) => {
    while (want > bits) {
      if (at >= input.length) throw new LzhufError('lzhuf: data cut short');
      bitBuf = ((bitBuf << 8) | input[at++]) & 0xffffff;
      bits += 8;
    }
    bits -= want;
    return (bitBuf >>> bits) & ((1 << want) - 1);
  };
  const decodeChar = () => {
    let c = z.son[R];
    while (c < T) c = z.son[c + readBits(1)];
    c -= T;
    update(z, c);
    return c;
  };
  const decodePosition = () => {
    let i = readBits(8);
    const c = D_CODE[i] << 6;
    for (let j = D_LEN[i] - 2; j > 0; j--) i = (i << 1) + readBits(1);
    return c | (i & 0x3f);
  };

  while (pos < size) {
    let c = decodeChar();
    if (c < 256) {
      out[pos++] = c;
      buf[r] = c;
      r = (r + 1) & (N - 1);
      continue;
    }
    const i = (r - decodePosition() - 1) & (N - 1);
    const j = c - 255 + THRESHOLD;
    if (pos + j > size) throw new LzhufError('lzhuf: data runs past the length header');
    for (let k = 0; k < j; k++) {
      c = buf[(i + k) & (N - 1)];
      out[pos++] = c;
      buf[r] = c;
      r = (r + 1) & (N - 1);
    }
  }
  if (crc) {
    // wl2k-go sums every byte it read after the CRC field; for a whole proposal that is the rest of the input.
    const sum = crc16(input.subarray(2));
    if (sum !== (input[0] | (input[1] << 8))) throw new LzhufError('lzhuf: invalid checksum');
  }
  return out;
}

function toBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (typeof data === 'string') return new TextEncoder().encode(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new TypeError('expected bytes');
}
