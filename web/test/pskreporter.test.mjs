// PSK Reporter:  node web/test/pskreporter.test.mjs
// The IPFIX bytes for a known set of spots, field by field (set ids, lengths, padding, template
// records, the header's sequence numbers), splitting into packets, the 5-minute batching and the
// de-duplication, retry with backoff (a fake transport: nothing is ever sent), and the spots taken
// from FT8 decodes and from keyboard-mode text.
import {
  ENTERPRISE, T_RECEIVER, T_RECEIVER_ANT, T_SENDER, T_SENDER_NOSNR, INTERVAL_MS, REPEAT_MS, RETRY_MS, RETRY_MAX_MS, MAX_BYTES,
  encodeMessage, encodeMessages, templateSet, spotsFromFt8, CallSpotter, PskReporter, retryDelay, reportProblem, mapUrl,
} from '../pskreporter.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const hex = (a) => [...a].map((b) => b.toString(16).padStart(2, '0')).join(' ');
const same = (a, b, what) => { const ok = hex(a) === hex(b); check(ok, what); if (!ok) console.log(`      got  ${hex(a)}\n      want ${hex(b)}`); };

// Bytes written by hand, independently of the encoder.
const u16 = (v) => [v >> 8 & 255, v & 255];
const u32 = (v) => [v >>> 24 & 255, v >>> 16 & 255, v >>> 8 & 255, v & 255];
const str = (s) => [s.length, ...[...s].map((c) => c.charCodeAt(0))];
const EN = u32(ENTERPRISE);   // 00 00 76 8f
const ef = (id, len) => [...u16(id), ...u16(len), ...EN];

console.log('Templates');
{
  // The receiver options template, as PSK Reporter's developer page shows it:
  // 00 03 00 24 99 92 00 03 00 01 80 02 ff ff 00 00 76 8f 80 04 ff ff 00 00 76 8f 80 08 ff ff 00 00 76 8f 00 00
  const want = [0, 3, 0, 0x24, 0x99, 0x92, 0, 3, 0, 1, ...ef(0x8002, 0xffff), ...ef(0x8004, 0xffff), ...ef(0x8008, 0xffff), 0, 0];
  same(Uint8Array.from(templateSet(T_RECEIVER).a), want, 'receiver template: set 3, length 36 (2 bytes padding), 0x9992, 3 fields, scope count 1, enterprise 30351');
  const ant = templateSet(T_RECEIVER_ANT).a;
  same(Uint8Array.from(ant), [0, 3, ...u16(44), 0x99, 0x94, 0, 4, 0, 1, ...ef(0x8002, 0xffff), ...ef(0x8004, 0xffff), ...ef(0x8008, 0xffff), ...ef(0x8009, 0xffff), 0, 0], 'receiver template with antennaInformation: length 44');
  const snd = [0, 2, ...u16(60), 0x99, 0x93, 0, 7, ...ef(0x8001, 0xffff), ...ef(0x8005, 4), ...ef(0x8006, 1), ...ef(0x800a, 0xffff), ...ef(0x800b, 1), ...ef(0x8003, 0xffff), ...u16(150), ...u16(4)];
  same(Uint8Array.from(templateSet(T_SENDER).a), snd, 'sender template: set 2, length 60, 0x9993, 7 fields, flowStartSeconds (150) without enterprise number');
  const nosnr = [0, 2, ...u16(52), 0x99, 0x95, 0, 6, ...ef(0x8001, 0xffff), ...ef(0x8005, 4), ...ef(0x800a, 0xffff), ...ef(0x800b, 1), ...ef(0x8003, 0xffff), ...u16(150), ...u16(4)];
  same(Uint8Array.from(templateSet(T_SENDER_NOSNR).a), nosnr, 'sender template without sNR: length 52, 0x9995, 6 fields');
}

console.log('A message, field by field');
const receiver = { call: 'k1abc', locator: 'FN42', software: 'EasyPal Next test' };
const t0 = Date.UTC(2026, 11, 8, 12, 0, 0), s0 = t0 / 1000;
const spots = [
  { call: 'W1AW', locator: 'FN31', snr: -12, freqHz: 14075123, mode: 'FT8', timeMs: t0 - 15000 },
  { call: 'N0XYZ', locator: '', snr: 3, freqHz: 14075456, mode: 'FT8', timeMs: t0 - 15000 },
  { call: 'K1ABC/P', locator: '', snr: undefined, freqHz: 7070500, mode: 'PSK31', timeMs: t0 - 2000 },
];
{
  const msg = encodeMessage({ receiver, spots, sequence: 42, domainId: 0x12345678, exportSec: s0 });
  const rtpl = Array.from(templateSet(T_RECEIVER).a), stpl = Array.from(templateSet(T_SENDER).a), ntpl = Array.from(templateSet(T_SENDER_NOSNR).a);
  const rrec = [...str('K1ABC'), ...str('FN42'), ...str('EasyPal Next test')];             // 29 bytes
  const rset = [...u16(T_RECEIVER), ...u16(4 + 29 + 3), ...rrec, 0, 0, 0];                     // padded to 36
  const s1 = [...str('W1AW'), ...u32(14075123), 0xf4, ...str('FT8'), 1, ...str('FN31'), ...u32(s0 - 15)];   // -12 dB = 0xf4
  const s2 = [...str('N0XYZ'), ...u32(14075456), 3, ...str('FT8'), 1, 0, ...u32(s0 - 15)];                  // no grid: length 0
  const sset = [...u16(T_SENDER), ...u16(4 + s1.length + s2.length), ...s1, ...s2];
  const pad = (4 - ((4 + s1.length + s2.length) % 4)) % 4;
  sset.push(...new Array(pad).fill(0));
  sset.splice(2, 2, ...u16(sset.length));
  const n1 = [...str('K1ABC/P'), ...u32(7070500), ...str('PSK31'), 1, 0, ...u32(s0 - 2)];
  const nset = [...u16(T_SENDER_NOSNR), 0, 0, ...n1];
  while (nset.length % 4) nset.push(0);
  nset.splice(2, 2, ...u16(nset.length));
  const body = [...rtpl, ...stpl, ...ntpl, ...rset, ...sset, ...nset];
  const head = [...u16(10), ...u16(16 + body.length), ...u32(s0), ...u32(42), ...u32(0x12345678)];
  same(msg.subarray(0, 16), head, 'header: version 10, total length, export time, sequence 42, observation domain');
  same(msg, [...head, ...body], `whole message (${msg.length} bytes): templates, receiver record, SNR and no-SNR sender sets`);
  check(msg.length % 4 === 0, 'every set padded to 4 bytes');
  // Walk the sets by their own lengths: each starts where the last ended, and they fill the message.
  const dv = new DataView(msg.buffer);
  const ids = [];
  for (let o = 16; o < msg.length;) { ids.push(dv.getUint16(o)); const len = dv.getUint16(o + 2); check(len % 4 === 0 && len >= 4, `set ${dv.getUint16(o).toString(16)} length ${len}`); o += len; }
  check(hex(ids) === hex([3, 2, 2, T_RECEIVER, T_SENDER, T_SENDER_NOSNR]), 'set order: options template, 2 templates, receiver data, 2 sender data sets');
  const ant = encodeMessage({ receiver: { ...receiver, antenna: 'Dipole' }, spots: spots.slice(0, 1) });
  check(new DataView(ant.buffer).getUint16(16 + 4) === T_RECEIVER_ANT, 'an antenna selects the receiver template with antennaInformation');
  const test = encodeMessage({ receiver, spots: spots.slice(0, 1) });
  const testSet = encodeMessage({ receiver, spots: spots.slice(0, 1), test: true });
  const diff = [...test].map((b, i) => [b, testSet[i]]).filter(([a, b]) => a !== b);
  check(test.length === testSet.length && diff.length === 1 && diff[0][0] === 1 && diff[0][1] === 0x81, 'test data: only informationSource changes, 1 -> 0x81');
}

console.log('Splitting into packets');
{
  const many = Array.from({ length: 120 }, (_, i) => ({ call: `W${i % 10}A${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}`, locator: 'EM10', snr: -i % 30, freqHz: 14074000 + i * 20, mode: 'FT8', timeMs: t0 }));
  const { messages, sequence } = encodeMessages({ receiver, spots: many, sequence: 7, domainId: 1, exportSec: s0 });
  check(messages.length > 1, `120 spots in ${messages.length} messages`);
  check(messages.every((m) => m.bytes.length <= MAX_BYTES), `each at most ${MAX_BYTES} bytes (largest ${Math.max(...messages.map((m) => m.bytes.length))})`);
  check(messages.reduce((n, m) => n + m.count, 0) === 120, 'every spot sent once');
  let seq = 7, ok = true;
  for (const m of messages) { ok &&= new DataView(m.bytes.buffer).getUint32(8) === seq; seq += m.count + 1; }
  check(ok && sequence === seq, `sequence numbers count the data records before each message (RFC 7011): next ${sequence}`);
  check(messages.every((m) => new DataView(m.bytes.buffer).getUint16(16) === 3), 'every message carries the templates');
}

console.log('Batching, de-duplication, retry');
{
  let now = t0;
  const sent = [];
  let fail = 0;
  const transport = async (bytes) => { if (fail > 0) { fail--; throw new Error('network down'); } sent.push(bytes); };
  const r = new PskReporter({ transport, receiver: () => receiver, now: () => now, random: () => 0.5 });
  check(r.add(spots[0]) && r.add(spots[1]), 'two stations queued');
  check(!r.add({ ...spots[0], snr: -5 }), 'the same station, band and mode again: not queued twice');
  check([...r.pending.values()][0].snr === -5, '... the best SNR is kept');
  check(r.add({ ...spots[0], freqHz: 7074500 }), 'the same station on another band is another spot');
  check(r.add({ ...spots[0], mode: 'FT4', freqHz: 14080500 }), '... and in another mode');
  await r.tick();
  check(sent.length === 0, 'nothing sent before 5 minutes');
  now = t0 + INTERVAL_MS - 1; await r.tick();
  check(sent.length === 0, '... still nothing 1 ms before');
  now = t0 + INTERVAL_MS; await r.tick();
  check(sent.length === 1 && r.state().sent === 4, 'one message with the 4 spots at 5 minutes');
  check(new DataView(sent[0].buffer).getUint32(12) === r.domainId && r.domainId === Math.floor(0.5 * 0xffffffff), 'the session\'s observation domain id');
  check(!r.add(spots[0]), 'a station just reported is not queued again within the window');
  now += REPEAT_MS;
  check(r.add(spots[0]), '... but is after it');
  now = t0 + 2 * INTERVAL_MS; fail = 2;
  await r.tick();
  check(sent.length === 1 && r.failures === 1 && r.retryAt === now + RETRY_MS && r.outbox.length === 1, `a failure: kept, retry in ${RETRY_MS / 1000} s`);
  now += RETRY_MS - 1; await r.tick();
  check(sent.length === 1, '... not before');
  now += 1; await r.tick();
  check(r.failures === 2 && r.retryAt === now + 2 * RETRY_MS, '... failed again: the wait doubles');
  now += 2 * RETRY_MS; await r.tick();
  check(sent.length === 2 && r.failures === 0 && r.outbox.length === 0 && r.state().sent === 5, '... then sent');
  check(new DataView(sent[1].buffer).getUint32(8) === 5, 'the second message\'s sequence number follows the 5 records of the first');
  check(retryDelay(1) === RETRY_MS && retryDelay(3) === 4 * RETRY_MS && retryDelay(20) === RETRY_MAX_MS, 'backoff 30 s, 60 s, 120 s … up to 10 minutes');

  const none = new PskReporter({ transport: null, receiver: () => receiver, now: () => now });
  none.add(spots[0]);
  now += INTERVAL_MS; await none.tick();
  check(none.state().pending === 1 && !none.state().canSend, 'no transport (a browser): spots are kept, nothing sent');
  check(reportProblem({ call: 'K1ABC', grid: 'FN42', canSend: false }) === 'PSK Reporter needs the desktop app (UDP)', 'the page says it needs the desktop app');
  check(reportProblem({ call: '', grid: 'FN42', canSend: true }) === 'set your callsign' && reportProblem({ call: 'K1ABC', grid: 'X', canSend: true }) === 'set your grid square' && reportProblem({ call: 'K1ABC', grid: 'FN42ab', canSend: true }) === '', 'callsign and grid needed');
  check(mapUrl(' k1abc ') === 'https://pskreporter.info/pskmap.html?callsign=K1ABC', 'the map link');
}

console.log('Spots from FT8 decodes');
{
  const list = [
    { snr: -12, freq: 1234, msg: 'CQ W1AW FN31' },
    { snr: -3, freq: 800, msg: 'CQ DX N0XYZ EM10' },
    { snr: 0, freq: 2000, msg: 'W1AW K1ABC/P -05' },
    { snr: -20, freq: 1500, msg: 'K9XX N0XYZ R-07' },
    { snr: -8, freq: 600, msg: 'TNX BOB 73 GL' },
    { snr: -8, freq: 650, msg: 'K9XX <W1AW> RR73' },
    { snr: -18, freq: 700, msg: 'CQ W9ZZZ EN52', ap: true },
    { snr: 5, freq: 900, msg: 'N0XYZ K9XX RR73' },
  ];
  const got = spotsFromFt8(list, { mode: 'FT8', dialHz: 14074000, timeMs: t0, me: 'K9XX' });
  const desc = got.map((s) => `${s.call} ${s.locator || '-'} ${s.snr} ${s.freqHz}`).join(', ');
  check(desc === 'W1AW FN31 -12 14075234, N0XYZ EM10 -3 14074800, K1ABC/P - 0 14076000, N0XYZ - -20 14075500', `CQs and standard messages; not free text, hashed calls, AP decodes or me: ${desc}`);
  check(got.every((s) => s.mode === 'FT8' && s.timeMs === t0), 'mode and time');
  check(spotsFromFt8(list, { mode: 'FT8', dialHz: 0, timeMs: t0 }).length === 0, 'no dial frequency: no spots');
  // The setting promises FT8/FT4 (#29 D7): JT65 and JT9 share the decode handler but are never reported.
  check(spotsFromFt8(list, { mode: 'FT4', dialHz: 14080000, timeMs: t0, me: 'K9XX' }).length === got.length, 'FT4: the same spots');
  check(['JT65', 'JT9', 'JT65B', ''].every((mode) => spotsFromFt8(list, { mode, dialHz: 14076000, timeMs: t0, me: 'K9XX' }).length === 0), 'JT65, JT9 (or no mode): no spots');
}

console.log('Callsigns from keyboard text (fldigi\'s patterns)');
{
  const sp = new CallSpotter({ me: () => 'K9XX' });
  const feed = (text) => [...text].flatMap((c) => sp.feed(c));   // a character at a time, as decoded
  check(feed('cq cq cq de K1ABC K1ABC pse k\n').join() === 'K1ABC', '"CQ CQ CQ DE K1ABC K1ABC": K1ABC, once');
  check(feed('W1AW de N0XYZ ').join() === 'N0XYZ', '"W1AW de N0XYZ": the one after DE');
  check(feed('QRZ? W1AW ').join() === 'W1AW', '"QRZ? W1AW"');
  check(feed('CQ VE3/W1AW/P').join() === '' && feed(' ').join() === 'VE3/W1AW/P', 'reported once the call is complete');
  check(feed('de 599 ur rst 599 ').join() === '', 'not a report or a number');
  check(feed('cq de K9XX ').join() === '', 'not our own call');
  check(feed('de K1AB\bBC ').join() === 'K1ABC', 'backspace');
  check(feed('the decoder heard W1AW and N0XYZ ').join() === '', 'calls not after CQ, DE or QRZ are left alone');
}

console.log(failures ? `${failures} FAILED` : 'All passed');
process.exit(failures ? 1 : 0);
