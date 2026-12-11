// Winlink message layer (B2F messages, LZHUF, Pat's gzip, MIDs, proposals):  node web/test/winlink-b2f.test.mjs
// Known vectors come from wl2k-go v1.0.2 (commit 1d59b0a): lzhuf/lzhuf_test.go's samples and testdata files,
// fbb/header_test.go and message_test.go, fbb/proposal_test.go and wl2k_test.go's proposal checksum.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import {
  compress, decompress, crc16, LzhufError,
  gzip, gunzip, setGzipBackend, gzipBackendName, gzipAvailable, GzipError, MAX_MESSAGE_BYTES, MAX_COMPRESSED_BYTES,
  proposalSizeProblem,
  md5, base32, goTimeString, midFromPayload, generateMid, isValidMid,
  Message, Header, B2fError, parseAddress, formatAddress, parseDate, formatDate, qEncode, decodeHeaderText,
  bytesToByteString, textToBody,
  buildSid, parseSid, sidHas, chooseProposalCode, createProposal, proposalForMessage, proposalData, proposalMessage,
  formatProposal, parseProposal, proposalChecksum, formatProposalBlock, parseProposalBlock, answerProposals,
  formatProposalAnswer, parseProposalAnswer, encodeTransfer, decodeTransfer, PROPOSAL, ANSWER,
} from '../winlink/index.js';

const data = join(dirname(fileURLToPath(import.meta.url)), 'data', 'winlink');
let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const enc = (s) => new TextEncoder().encode(s);
const hex = (b) => Buffer.from(b).toString('hex');
const same = (a, b) => a.length === b.length && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const throws = (fn, cls) => { try { fn(); return false; } catch (e) { return e instanceof cls; } };
const rejects = async (p, cls) => { try { await p; return false; } catch (e) { return e instanceof cls; } };
// A small deterministic pseudo-random generator for binary test data.
const prng = (seed) => () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) & 0xff;

console.log('LZHUF (byte-exact with wl2k-go)');
{
  // wl2k-go lzhuf_test.go samples 0-3: plain text -> B2 bytes (CRC16, int32 length, bit stream).
  const samples = [
    ['\n', '0e8f01000000cb00'],
    ['foo', 'b64703000000f97ef100'],
    ['The quick brown fox jumps over the lazy dog\r\nThe quick brown fox jumps over the lazy dog',
      '762558000000f07d3e3acfe80fd7dff7c2f77fbf607fab7f2ba04b7f6c0fcff3ff55602c3bba802303df8f68302d3f0aff3cce5bf22c'],
    ['bar', 'c7ef03000000f77b7fc0'],
  ];
  for (const [plain, want] of samples) {
    const c = compress(enc(plain));
    check(hex(c) === want, `compress ${JSON.stringify(plain.slice(0, 20))} -> ${want.slice(0, 24)}…`);
    check(same(decompress(Buffer.from(want, 'hex')), enc(plain)), `decompress ${want.slice(0, 24)}…`);
  }
  // wl2k-go testdata: decompress gives back the original file (by its SHA-256), and compressing that gives the
  // same .lzh byte for byte. e.txt is 100 kB, enough to make the Huffman tree rebuild itself many times.
  for (const [file, plainSha] of [['gettysburg.txt.lzh', '40878db5ff73f384fc64e02bac26a80371fb4fe83acac5ebe390a54280582aee'],
    ['e.txt.lzh', 'b2fdec07c4f495548588e2c178bb9d1dbdb76ba8190ea633dc96722cac77cb2c']]) {
    const lzh = new Uint8Array(readFileSync(join(data, file)));
    const plain = decompress(lzh);
    check(sha256(plain) === plainSha, `${file}: decompresses to wl2k-go's original (${plain.length} bytes)`);
    check(same(compress(plain), lzh), `${file}: compresses back byte for byte (${lzh.length} bytes)`);
  }
  // Round trips.
  const r = prng(7);
  const cases = { empty: new Uint8Array(0), 'one byte': Uint8Array.of(0), 'all zero 70 kB': new Uint8Array(70000),
    'random 40 kB': Uint8Array.from({ length: 40000 }, r), 'short text': enc('Hi from N0XYZ\r\n'),
    'all 256 byte values': Uint8Array.from({ length: 256 }, (_, i) => i) };
  for (const [name, plain] of Object.entries(cases)) {
    const c = compress(plain);
    check(same(decompress(c), plain), `round trip: ${name} (${plain.length} -> ${c.length} bytes)`);
  }
  check(hex(compress(new Uint8Array(0))).slice(4) === '00000000' && compress(new Uint8Array(0)).length === 6, 'empty input: 6 bytes, the smallest valid LZHUF');
  const noCrc = compress(enc('foo'), { crc: false });
  check(hex(noCrc) === '03000000f97ef100' && same(decompress(noCrc, { crc: false }), enc('foo')), 'without the CRC (plain FBB B1 framing)');

  console.log('CRC16');
  check(crc16(Buffer.from('01000000cb00', 'hex')) === 0x8f0e, 'CRC of the "\\n" sample is 0x8F0E (wl2k-go vector)');
  check(crc16(Buffer.from('03000000f97ef100', 'hex')) === 0x47b6, 'CRC of the "foo" sample is 0x47B6 (wl2k-go vector)');
  check(crc16(enc('123456789')) === 0x31c3, 'CRC-16/XMODEM check value 0x31C3 for "123456789"');

  console.log('LZHUF corrupt input');
  const good = Buffer.from(samples[2][1], 'hex');
  const bad = (f) => { const b = new Uint8Array(good); f(b); return b; };
  check(throws(() => decompress(bad((b) => { b[0] = 1; })), LzhufError), 'wrong CRC rejected (wl2k-go TestB2ReaderInvalidChecksum)');
  check(throws(() => decompress(bad((b) => { b[20] ^= 0x40; })), LzhufError), 'a flipped data bit rejected');
  check(throws(() => decompress(good.subarray(0, 10)), LzhufError), 'cut short rejected (wl2k-go TestReaderUnexpectedEOF)');
  check(throws(() => decompress(good.subarray(0, good.length - 1)), LzhufError), 'last byte missing rejected');
  check(throws(() => decompress(Uint8Array.of(0)), LzhufError), 'header cut short rejected (TestReaderInvalidHeader)');
  check(throws(() => decompress(bad((b) => { b[2] += 1; })), LzhufError), 'length header too big rejected');
  check(throws(() => decompress(bad((b) => { b[5] = 0x80; })), LzhufError), 'negative length rejected');
  check(throws(() => decompress(bad((b) => { b[4] = 0x7f; })), LzhufError), 'implausible length (127 MiB) rejected without allocating it');
  const junk = Uint8Array.from({ length: 300 }, prng(3));
  junk[2] = 200; junk[3] = 0; junk[4] = 0; junk[5] = 0;
  check(throws(() => decompress(junk), LzhufError), 'random bytes rejected');
}

console.log('Gzip (Pat\'s experiment) wrapper');
{
  check(gzipBackendName() === 'streams' && gzipAvailable(), `backend: ${gzipBackendName()} (CompressionStream/DecompressionStream)`);
  const plain = enc('Mid: TESTMID00001\r\nBody: 5\r\n\r\nHello'.repeat(20));
  const gz = await gzip(plain);
  check(gz[0] === 0x1f && gz[1] === 0x8b && same(await gunzip(gz), plain), 'gzip round trip (CompressionStream/DecompressionStream)');
  check(same(zlib.gunzipSync(gz), plain), 'Node zlib reads what the wrapper writes');
  check(same(await gunzip(new Uint8Array(zlib.gzipSync(plain, { level: 9 }))), plain), 'the wrapper reads what Node zlib writes');
  // A stream framed as Go's compress/gzip frames it at BestCompression (Pat): no name, mtime 0, XFL 2, OS 255.
  const deflated = zlib.deflateRawSync(plain, { level: 9 });
  const trailer = Buffer.alloc(8);
  trailer.writeUInt32LE(zlib.crc32(plain), 0);
  trailer.writeUInt32LE(plain.length, 4);
  const goStyle = new Uint8Array(Buffer.concat([Buffer.from('1f8b08000000000002ff', 'hex'), deflated, trailer]));
  check(same(await gunzip(goStyle), plain), 'reads a stream with Go\'s gzip header (XFL 2, OS 255)');
  // A forced backend (tests) gets the output limit too.
  let seenMax = 0;
  setGzipBackend({ name: 'zlib', gzip: async (b) => new Uint8Array(zlib.gzipSync(b, { level: 9 })), gunzip: async (b, max) => { seenMax = max; return new Uint8Array(zlib.gunzipSync(b, { maxOutputLength: max })); } });
  check(same(await gunzip(gz, { maxBytes: 5000 }), plain) && seenMax === 5000 && same(zlib.gunzipSync(await gzip(plain)), plain), 'a forced backend reads and writes the same format, and is given the limit');
  setGzipBackend(null);
  // No CompressionStream/DecompressionStream (issue #25 E7): no gzip at all, rather than a fallback that can't load
  // in a page; the session then leaves G out of its SID (winlink-session.test.mjs).
  {
    const { CompressionStream: CS, DecompressionStream: DS } = globalThis;
    delete globalThis.CompressionStream; delete globalThis.DecompressionStream;
    try {
      check(!gzipAvailable() && gzipBackendName() === null, 'without the streams: gzipAvailable() is false');
      check(await rejects(gzip(plain), GzipError) && await rejects(gunzip(gz), GzipError), 'without the streams: gzip/gunzip throw GzipError (no node:zlib import)');
    } finally { globalThis.CompressionStream = CS; globalThis.DecompressionStream = DS; }
    check(gzipAvailable(), 'streams back: gzip available again');
  }
  // Bounded inflate (issue #25 E2): a gzip bomb stops at the limit. 2048 copies of one full-flushed deflate segment
  // of 1 MiB of zeros make a ~2 MB stream that would inflate to 2 GiB; with a 1 MiB limit it must stop at once.
  {
    const seg = zlib.deflateRawSync(new Uint8Array(1 << 20), { level: 9, finishFlush: zlib.constants.Z_FULL_FLUSH });
    const parts = [Buffer.from('1f8b08000000000002ff', 'hex')];
    for (let i = 0; i < 2048; i++) parts.push(seg);
    parts.push(Buffer.from([3, 0]), Buffer.alloc(8)); // final empty block; a trailer we never reach
    const bomb = new Uint8Array(Buffer.concat(parts));
    const t0 = Date.now();
    let err = null;
    try { await gunzip(bomb, { maxBytes: 1 << 20 }); } catch (e) { err = e; }
    const ms = Date.now() - t0;
    check(err instanceof GzipError && /more than 1048576 bytes/.test(err.message) && ms < 5000, `gzip bomb (${bomb.length} bytes -> 2 GiB): stopped at the 1 MiB limit (${ms} ms, ${err?.message})`);
    const small = await gzip(plain);
    check(await rejects(gunzip(small, { maxBytes: plain.length - 1 }), GzipError) && same(await gunzip(small, { maxBytes: plain.length }), plain), 'the limit is exact: one byte over fails, the exact size passes');
  }
  // Corrupt gzip.
  const badCrc = new Uint8Array(goStyle); badCrc[badCrc.length - 6] ^= 1;
  check(await rejects(gunzip(badCrc), GzipError), 'wrong CRC32 rejected');
  check(await rejects(gunzip(goStyle.subarray(0, goStyle.length - 4)), GzipError), 'cut short rejected');
  check(await rejects(gunzip(enc('not gzip at all, just text')), GzipError), 'not gzip rejected');
  const badData = new Uint8Array(goStyle); for (let i = 10; i < 20; i++) badData[i] = 0xff;
  check(await rejects(gunzip(badData), GzipError), 'garbled deflate data rejected');
}

console.log('MIDs');
{
  check(hex(md5(enc(''))) === 'd41d8cd98f00b204e9800998ecf8427e' && hex(md5(enc('abc'))) === '900150983cd24fb0d6963f7d28e17f72' &&
    hex(md5(enc('a'.repeat(1000)))) === createHash('md5').update('a'.repeat(1000)).digest('hex'), 'MD5 (RFC 1321 vectors, and a 1000-byte one)');
  check(base32(enc('foobar')) === 'MZXW6YTBOI======' && base32(enc('f')) === 'MY======', 'base32 (RFC 4648 vectors)');
  const t = new Date(Date.UTC(2026, 11, 8, 12, 0, 0));
  check(goTimeString(t) === '2026-12-08 12:00:00 +0000 UTC' && goTimeString(new Date(Date.UTC(2026, 0, 2, 3, 4, 5, 120))) === '2026-01-02 03:04:05.12 +0000 UTC',
    'Go time.String() format');
  const want = createHash('md5').update('2026-12-08 12:00:00 +0000 UTC-N0XYZ').digest();
  const wantMid = base32(want).slice(0, 12);
  check(generateMid('N0XYZ', t) === wantMid && midFromPayload('2026-12-08 12:00:00 +0000 UTC-N0XYZ') === wantMid, `MID = base32(md5("<time>-<call>"))[:12] (${wantMid})`);
  const mids = new Set(Array.from({ length: 50 }, (_, i) => generateMid('K1ABC', new Date(t.getTime() + i))));
  check([...mids].every((m) => /^[A-Z2-7]{12}$/.test(m)) && mids.size === 50, '12 base32 characters, a new one each millisecond');
  check(isValidMid('TJKYEIMMHSRB') && !isValidMid('') && !isValidMid('THIRTEENCHARS') && !isValidMid('A B'), 'MID validity');
}

console.log('Messages');
{
  // wl2k-go header_test.go vectors.
  const m0 = new Message();
  m0.setSubject('Test æøå abc');
  check(m0.header.get('Subject') === '=?ISO-8859-1?q?Test_=E6=F8=E5_abc?=', 'subject Q-encoded in ISO-8859-1 (TestSubjectEncode)');
  m0.setSubject('Test 123 foo bar');
  check(m0.header.get('Subject') === 'Test 123 foo bar', 'ASCII subject left alone');
  m0.setSubject('Hello, æøå');
  check(m0.subject() === 'Hello, æøå', 'subject round trip (TestSubjectRoundtrip)');
  m0.header.set('Subject', 'test \xe6\xf8\xe5');
  check(m0.subject() === 'test æøå', 'raw ISO-8859-1 subject read as Latin-1 (RMS Express)');
  m0.header.set('Subject', '=?utf-8?q?=C2=A1Hola,_se=C3=B1or!?=');
  check(m0.subject() === '¡Hola, señor!', 'Q-encoded UTF-8 subject (TestSubjectDecode)');
  check(decodeHeaderText('=?UTF-8?B?w6bDuMOl?= =?ISO-8859-1?q?_abc?=') === 'æøå abc', 'B-encoded words, white space between words dropped');
  check(decodeHeaderText(bytesToByteString(enc('æøå.txt'))) === 'æøå.txt', 'raw UTF-8 header bytes read as UTF-8');

  // Addresses (wl2k-go TestAddressFromString, with test calls).
  const a = (s) => formatAddress(parseAddress(s));
  check(a('N0XYZ') === 'N0XYZ' && a('n0xyz') === 'N0XYZ' && a('n0xyz@winlink.org') === 'N0XYZ' && a('N0XYZ@WINLINK.org') === 'N0XYZ' &&
    a('foo@bar.baz') === 'SMTP:foo@bar.baz' && parseAddress('foo@bar.baz').proto === 'SMTP', 'addresses (TestAddressFromString)');

  // Dates (TestParseDate).
  const want = Date.UTC(2016, 11, 30, 1, 0, 0);
  const forms = ['2016/12/30 01:00', '2016.12.30 01:00', '2016-12-30 01:00', '20161230010000', 'Fri, 30 Dec 2016 01:00:00 -0000', 'Fri, 30 Dec 2016 01:00:00 GMT'];
  check(forms.every((f) => parseDate(f).getTime() === want), 'all of wl2k-go\'s date layouts');
  check(parseDate('30 Dec 16 02:00 +0100').getTime() === want && parseDate('') === null, 'two-digit year with a zone offset; empty date allowed');
  check(throws(() => parseDate('2016/13/30 01:00'), B2fError) && throws(() => parseDate('2016/02/30 01:00'), B2fError) && throws(() => parseDate('yesterday'), B2fError), 'bad dates rejected');
  check(formatDate(new Date(want)) === '2016/12/30 01:00', 'date written as YYYY/MM/DD HH:MM UTC');

  // Build a message and check every byte.
  const msg = Message.create({ from: 'n0xyz', date: new Date(Date.UTC(2026, 11, 8, 19, 5)), mid: 'TESTMID00001' });
  msg.addTo('K1ABC', 'w1aw@winlink.org');
  msg.addCc('someone@example.com');
  msg.setSubject('Test from the field');
  msg.setBody('Line one\nLine two æ\r\n\nlast');
  msg.addFile('a.bin', Uint8Array.of(0, 1, 2, 13, 10, 255));
  msg.addFile('å.txt', enc('x'));
  const wire = 'Mid: TESTMID00001\r\nBody: 30\r\nCc: SMTP:someone@example.com\r\nContent-Transfer-Encoding: 8bit\r\n' +
    'Content-Type: text/plain; charset=ISO-8859-1\r\nDate: 2026/12/08 19:05\r\nFile: 6 a.bin\r\nFile: 1 =?ISO-8859-1?q?=E5.txt?=\r\n' +
    'From: N0XYZ\r\nMbo: n0xyz\r\nSubject: Test from the field\r\nTo: K1ABC\r\nTo: W1AW\r\nType: Private\r\n\r\n' +
    'Line one\r\nLine two \xe6\r\n\r\nlast\r\n\r\n\x00\x01\x02\r\n\xff\r\nx\r\n';
  const bytes = msg.toBytes();
  check(bytesToByteString(bytes) === wire, 'wire format: Mid first, keys sorted, ISO-8859-1 CRLF body, attachments');
  const back = Message.parse(bytes);
  check(back.mid === 'TESTMID00001' && back.subject() === 'Test from the field' && back.bodyText() === 'Line one\r\nLine two æ\r\n\r\nlast\r\n' &&
    back.to.map(formatAddress).join() === 'K1ABC,W1AW' && back.cc[0].proto === 'SMTP' && back.from.addr === 'N0XYZ' && back.type === 'Private' &&
    back.date.getTime() === Date.UTC(2026, 11, 8, 19, 5), 'parses back: headers, addresses, body text, date');
  check(back.files.length === 2 && back.files[0].name === 'a.bin' && same(back.files[0].data, Uint8Array.of(0, 1, 2, 13, 10, 255)) &&
    back.files[1].name === 'å.txt' && same(back.files[1].data, enc('x')), 'attachments: names (one Q-encoded) and bytes');
  check(same(back.toBytes(), bytes), 'parse then build gives the same bytes');
  check(msg.validate() === true, 'valid message passes validate()');

  // wl2k-go message_test.go cases.
  const ws = Message.parse(new Uint8Array([...enc('\r\n\r\n\t '), ...bytes]));
  check(ws.header.toByteString() === back.header.toByteString(), 'white space before the header is skipped (TestReadMessageWithWhitespaceBeforeHeader)');
  check(throws(() => Message.parse(enc('')), B2fError) && throws(() => Message.parse(enc('\r\n\r\nfoobar')), B2fError), 'empty and headerless messages rejected (TestEmptyMessageReadError)');
  const ea = Message.create({ from: 'N0XYZ', mid: 'TESTMID00002', date: new Date(want) });
  ea.addFile('foo.txt', null);
  const eaBack = Message.parse(ea.toBytes());
  check(bytesToByteString(ea.toBytes()).includes('File: 0 foo.txt') && eaBack.files.length === 1 && eaBack.files[0].data.length === 0 &&
    eaBack.files[0].name === 'foo.txt' && eaBack.bodyText() === '', 'empty attachment round trip (TestEmptyAttachment)');
  for (const [i, v] of [null, '0 æøå.txt', '0 \xe6\xf8\xe5.txt'].entries()) {
    const fm = Message.create({ from: 'N0XYZ', mid: 'TESTMID00003', date: new Date(want) });
    fm.addFile('æøå.txt', new Uint8Array(0));
    if (i === 0) check(fm.header.get('File') === '0 =?ISO-8859-1?q?=E6=F8=E5.txt?=', 'non-ASCII file name encoded as ASCII (TestEncodeNonASCIIFileNames)');
    else fm.header.set('File', i === 1 ? bytesToByteString(enc(v)) : v);
    check(Message.parse(fm.toBytes()).files[0].name === 'æøå.txt', `file name decoded, sample ${i} (TestDecodeNonASCIIFileNames)`);
  }
  check(bytesToByteString(textToBody('a\nb\n')) === 'a\r\nb\r\n' && bytesToByteString(textToBody('')) === '' &&
    textToBody('x'.repeat(2000)).length === 2000 + 6 && bytesToByteString(textToBody('€')) === '?\r\n', 'body lines: CRLF, cut at 998 bytes, non-Latin-1 as ?');
  // Issue #25 E3: the cut is made in the final Latin-1 bytes, so a character at byte 998 is never split.
  check(bytesToByteString(textToBody(`${'a'.repeat(997)}é`)) === `${'a'.repeat(997)}é\r\n`, 'body: 997 ASCII + é at the 998-byte cut stays é (one line)');
  check(bytesToByteString(textToBody(`${'a'.repeat(997)}éü`)) === `${'a'.repeat(997)}é\r\nü\r\n`, 'body: a Latin-1 line over 998 bytes is cut between characters');
  check(bytesToByteString(textToBody('é'.repeat(1000))) === `${'é'.repeat(998)}\r\néé\r\n`, 'body: 1000 é are 1000 Latin-1 bytes, cut at 998');

  // Validation.
  const v = (f) => { const m = Message.create({ from: 'N0XYZ', mid: 'TESTMID00004' }); m.addTo('K1ABC'); m.setSubject('s'); m.setBody('b'); f(m); try { m.validate(); return ''; } catch (e) { return e.field; } };
  check(v(() => {}) === '' && v((m) => m.header.del('To')) === 'To/Cc' && v((m) => m.header.set('Mid', 'X'.repeat(13))) === 'MID' &&
    v((m) => m.header.set('Subject', '')) === 'Subject' && v((m) => m.setBody('')) === 'Body' && v((m) => m.header.set('From', '')) === 'From',
  'validate() names the field at fault');

  console.log('Message corrupt input');
  const cut = (n) => bytes.subarray(0, bytes.length - n);
  check(throws(() => Message.parse(cut(5)), B2fError), 'attachment cut short rejected');
  const s = wire.replace('Body: 30', 'Body: 29');
  check(throws(() => Message.parse(Uint8Array.from(s, (c) => c.charCodeAt(0))), B2fError), 'wrong body size (section does not end in CRLF) rejected');
  const s2 = wire.replace('Body: 30', 'Body: x');
  check(throws(() => Message.parse(Uint8Array.from(s2, (c) => c.charCodeAt(0))), B2fError), 'non-numeric Body header rejected');
  const s3 = wire.replace('File: 6 a.bin', 'File: a.bin');
  check(throws(() => Message.parse(Uint8Array.from(s3, (c) => c.charCodeAt(0))), B2fError), 'malformed File header rejected');
  const s4 = wire.replace('Date: 2026/12/08 19:05', 'Date: soon');
  check(throws(() => Message.parse(Uint8Array.from(s4, (c) => c.charCodeAt(0))), B2fError), 'unreadable date rejected');
  check(throws(() => Message.parse(enc('Mid: X\r\nno colon here\r\n\r\n')), B2fError), 'header line without a colon rejected');
  check(throws(() => Message.parse(enc('Mid: X\r\nBody: 0\r\n')), B2fError), 'header without its empty line rejected');
  check(throws(() => new Message().toBytes(), B2fError), 'a message without a MID is not written');
  const h = new Header();
  h.add('content-type', 'x'); h.add('CONTENT-TYPE', 'y');
  check(h.values('Content-Type').join() === 'x,y' && h.keys()[0] === 'Content-Type', 'header keys canonical (content-type -> Content-Type)');
}

console.log('Proposals');
{
  // wl2k-go proposal_test.go and wl2k_test.go: "FC EM TJKYEIMMHSRB 527 123 0" then "F> 3b".
  const line = 'FC EM TJKYEIMMHSRB 527 123 0';
  const p = parseProposal(line);
  check(p.code === 'C' && p.msgType === 'EM' && p.mid === 'TJKYEIMMHSRB' && p.size === 527 && p.compressedSize === 123 && p.offset === 0, 'parses wl2k-go\'s proposal vector');
  check(proposalChecksum([line]) === 0x3b, 'its checksum is 0x3B (wl2k-go session test)');
  check(parseProposalBlock([';PM: K1ABC TJKYEIMMHSRB 123 someone@example.com', line, 'F> 3b']).length === 1, 'block with comment line and lower-case checksum accepted');
  check(formatProposal(p) === line && formatProposalBlock([p]).join('|') === `${line}|F> 3B`, 'formats the same line, checksum in upper-case hex');
  check(throws(() => parseProposalBlock([line, 'F> 3C']), B2fError), 'wrong checksum rejected');
  check(throws(() => parseProposalBlock([line]), B2fError), 'block without F> rejected');
  check(throws(() => parseProposalBlock([line, 'XX nonsense', 'F> 3b']), B2fError), 'unknown line in a block rejected');
  const d = parseProposal('FD EM ABCDEFGHIJKL 1000 400 0');
  check(d.code === 'D' && d.size === 1000 && d.compressedSize === 400, 'parses a gzip (FD) proposal');
  check(parseProposal('FB P K1ABC W1AW 12345 200').supported === false, 'old FBB B proposals recognised but unsupported');
  for (const badLine of ['FC', 'FC EM MID 1 2', 'FC EM MID 1 2 0 9', 'FC XX MID 1 2 0', 'FC EM MID one 2 0', 'FE EM MID 1 2 0', 'GC EM MID 1 2 0',
    `FC EM MID ${'9'.repeat(400)} 2 0`, 'FC EM MID 1 9007199254740993 0', 'FC EM MID -1 2 0', 'FC EM MID 1e9 2 0']) {
    check(throws(() => parseProposal(badLine), B2fError), `malformed proposal rejected: "${badLine}"`);
  }
  // Issue #25 E2: sizes over the limits are deferred before anyone is asked (no allocation, no read).
  const huge = parseProposal(`FC EM HUGEMSG00001 ${MAX_MESSAGE_BYTES + 1} 400 0`);
  const hugeC = parseProposal(`FD EM HUGEMSG00002 1000 ${MAX_COMPRESSED_BYTES + 1} 0`);
  const atLimit = parseProposal(`FC EM LIMITMSG0001 ${MAX_MESSAGE_BYTES} ${MAX_COMPRESSED_BYTES} 0`);
  check(proposalSizeProblem(huge) && proposalSizeProblem(hugeC) && !proposalSizeProblem(atLimit) && !proposalSizeProblem(p), 'proposalSizeProblem: over the limits, not at them');
  check(formatProposalAnswer(answerProposals([huge, hugeC, atLimit], () => ANSWER.accept)) === 'FS ==+', 'answers: a size or compressed size over the limit is deferred');
  check(proposalSizeProblem({ size: Infinity, compressedSize: 1 }) === 'bad size' && proposalSizeProblem({ size: 1.5, compressedSize: 1 }) === 'bad size', 'proposalSizeProblem: non-integers refused');
  // Answers.
  check(formatProposalAnswer(answerProposals([p, p, parseProposal('FB P K1ABC W1AW 12345 200'), d])) === 'FS +==+', 'answers: duplicate MID and unsupported type deferred');
  check(formatProposalAnswer(answerProposals([p, d], (q) => (q.mid === p.mid ? ANSWER.reject : ANSWER.accept))) === 'FS -+', 'answers from a handler');
  const ans = parseProposalAnswer('FS Y-HA1234', 4);
  check(ans.map((x) => x.answer).join('') === '+-=+' && ans[3].offset === 1234 && ans[0].offset === 0, 'parses other stations\' answer letters and an offset');
  check(throws(() => parseProposalAnswer('FS ++', 1), B2fError) && throws(() => parseProposalAnswer('FS ?', 1), B2fError) && throws(() => parseProposalAnswer('FS A+', 2), B2fError), 'bad answers rejected');
}

console.log('SID and the choice of compression');
{
  check(buildSid('EasyPalNext', '0.1') === '[EasyPalNext-0.1-B2FHMG$]' && buildSid('EasyPalNext', '0.1', { gzip: false }) === '[EasyPalNext-0.1-B2FHM$]',
    'our SID: G before the $ when gzip is on (as Pat)');
  const cms = '[WL2K-2.8.4.8-B2FWIHJM$]';
  const pat = '[PAT-0.16.0-B2FHMG$]';
  check(parseSid(cms) === 'B2FWIHJM$' && sidHas(parseSid(cms), 'B2') && !sidHas(parseSid(cms), 'G'), 'parses a CMS SID: B2F, no gzip');
  check(chooseProposalCode(pat) === 'D' && chooseProposalCode(cms) === 'C', 'Pat (G) gets gzip, an LZHUF-only station gets LZHUF');
  check(chooseProposalCode(pat, { gzip: false }) === 'C', 'gzip switched off here: LZHUF even to Pat');
  check(chooseProposalCode('[RMS Express-1.7.10.0-B2FHM$]') === 'C' && chooseProposalCode('B2FHMG$') === 'D', 'works on a whole line or the codes alone');
  check(throws(() => parseSid('[nonsense]'), B2fError), 'bad SID rejected');
}

console.log('A message through a proposal and the link, both compressions');
{
  const msg = Message.create({ from: 'N0XYZ', date: new Date(Date.UTC(2026, 11, 8, 20, 0)), mid: 'TESTMID00005' });
  msg.addTo('K1ABC');
  msg.setSubject('Weather report æ');
  msg.setBody('Wind 10 kt\nVisibility good\n'.repeat(30));
  msg.addFile('pic.bin', Uint8Array.from({ length: 900 }, prng(11)));
  const raw = msg.toBytes();
  for (const [remote, wantCode] of [['[PAT-0.16.0-B2FHMG$]', 'D'], ['[WL2K-5.0-B2FWIHJM$]', 'C']]) {
    const code = chooseProposalCode(remote);
    const prop = await proposalForMessage(msg, code);
    check(prop.code === wantCode && prop.size === raw.length && prop.title === 'Weather report æ', `${wantCode}: proposal for ${remote}`);
    const block = formatProposalBlock([prop]);
    const got = parseProposalBlock(block)[0];
    check(block[0].startsWith(`F${wantCode} EM TESTMID00005 ${raw.length} ${prop.compressedSize} 0`), `${wantCode}: ${block[0]}`);
    const wireBytes = encodeTransfer(prop);
    const blocks = Math.ceil(prop.compressedSize / 125);
    check(wireBytes.length === 2 + wireBytes[1] + blocks * 2 + prop.compressedSize + 2, `${wantCode}: framed in ${blocks} STX blocks of up to 125 bytes`);
    const rx = decodeTransfer(wireBytes, got);
    check(rx.consumed === wireBytes.length && rx.title === 'Weather report æ' && rx.offset === 0, `${wantCode}: title (Q-encoded UTF-8 on the link) and offset`);
    const m2 = await proposalMessage({ ...got, compressedData: rx.compressedData });
    check(same(m2.toBytes(), raw) && m2.files[0].data.length === 900, `${wantCode}: the message arrives byte for byte`);
  }
  // A D proposal is accepted even if we did not offer gzip ourselves (as wl2k-go).
  check(answerProposals([parseProposal('FD EM ABCDEFGHIJKL 1000 400 0')])[0] === ANSWER.accept, 'an incoming D proposal is accepted');
  // The LZHUF data framed for C is what wl2k-go's lzhuf would produce.
  const c = await createProposal({ mid: 'X', title: '', data: enc('foo'), code: PROPOSAL.lzhuf });
  check(hex(c.compressedData) === 'b64703000000f97ef100' && c.title === 'No title', 'C proposal data is wl2k-go\'s LZHUF, empty title becomes "No title"');
  const dz = await createProposal({ mid: 'X', title: 't', data: enc('foo'), code: PROPOSAL.gzip });
  check(dz.compressedData[0] === 0x1f && dz.compressedData[1] === 0x8b && same(await proposalData(dz), enc('foo')), 'D proposal data is a plain gzip stream');
  check(await rejects(createProposal({ mid: 'X', data: enc('x'), code: 'B' }), B2fError), 'no proposals of other types');
  check(await rejects(proposalData({ ...dz, code: 'C' }), LzhufError), 'gzip data proposed as C (LZHUF) is rejected, not misread');
  check(await rejects(proposalData({ ...c, code: 'D' }), GzipError), 'LZHUF data proposed as D (gzip) is rejected');
  check(await rejects(proposalData({ ...c, size: 4 }), B2fError), 'size different from the proposal rejected');
  // Inflation is bounded by the proposal's own size: gzip stops at it, LZHUF refuses a length header past it.
  const bigData = enc('0123456789'.repeat(1000));
  const dBig = await createProposal({ mid: 'X', title: 't', data: bigData, code: PROPOSAL.gzip });
  const cBig = await createProposal({ mid: 'X', title: 't', data: bigData, code: PROPOSAL.lzhuf });
  check(await rejects(proposalData({ ...dBig, size: 100 }), GzipError), 'D: data that inflates past the proposed size stops there (GzipError)');
  check(await rejects(proposalData({ ...cBig, size: 100 }), LzhufError), 'C: an LZHUF length header past the proposed size is refused');

  console.log('Transfer framing corrupt input');
  const prop = await createProposal({ mid: 'TESTMID00006', title: 'T', data: Uint8Array.from({ length: 600 }, prng(5)) });
  const w = encodeTransfer(prop);
  const meta = { compressedSize: prop.compressedSize, offset: 0 };
  const mod = (f) => { const b = new Uint8Array(w); f(b); return b; };
  check(throws(() => decodeTransfer(mod((b) => { b[b.length - 1] ^= 1; }), meta), B2fError), 'bad EOT checksum rejected');
  check(throws(() => decodeTransfer(mod((b) => { b[20] ^= 1; }), meta), B2fError), 'a changed data byte fails the checksum');
  check(throws(() => decodeTransfer(mod((b) => { b[1] += 1; }), meta), B2fError), 'header length mismatch rejected');
  check(throws(() => decodeTransfer(w, { compressedSize: prop.compressedSize + 1, offset: 0 }), B2fError), 'length mismatch after EOT rejected');
  check(throws(() => decodeTransfer(w, { compressedSize: 10, offset: 0 }), B2fError), 'more data than proposed rejected');
  check(throws(() => decodeTransfer(w.subarray(0, w.length - 3), meta), B2fError), 'cut short rejected');
  check(throws(() => decodeTransfer(mod((b) => { b[0] = 9; }), meta), B2fError), 'wrong first byte rejected');
  check(throws(() => decodeTransfer(w, { compressedSize: prop.compressedSize, offset: 5 }), B2fError), 'unexpected offset rejected');
  try { decodeTransfer(enc('*** Message not found\r'), meta); check(false, 'CMS error line'); } catch (e) { check(/Got error from CMS: \*\* Message not found/.test(e.message), 'a CMS "***" error line is reported'); }
  const big = await createProposal({ mid: 'Y', title: 'big', data: Uint8Array.from({ length: 3000 }, prng(9)) });
  const w256 = encodeTransfer(big, { blockSize: 256 });
  check(w256[2 + w256[1]] === 2 && w256[2 + w256[1] + 1] === 0 && same(decodeTransfer(w256, big).compressedData, big.compressedData), 'an STX length of 0 means 256 bytes');
  const long = qEncode('utf-8', 'ø'.repeat(40));
  check(long.split(' ').every((wd) => wd.length <= 75 && /^=\?utf-8\?q\?.*\?=$/.test(wd)) && decodeHeaderText(long) === 'ø'.repeat(40), 'a long UTF-8 title splits into encoded words of at most 75 characters');
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
