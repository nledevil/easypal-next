// EasyPal's repeater mode:  node web/test/repeater.test.mjs [hamdrm.mjs]
// The request and reply files, callsign lists, the files offered and their limits, the beacon's
// timing on a fake clock, repeater/hybrid exclusivity, and the repeater answering a simulated
// station. If the HamDRM modem has been built (modem/build-wasm/hamdrm.mjs, or the path given),
// the exchange interrogate -> directory -> get goes through its encoder and decoder at 48 kHz.
// Nothing is played: "sending" hands the audio to the other station's receiver. The picture beacon:
// the card drawn, picture or text chosen as set, its airtime limit and timing, and the card sent
// through the modem as a JPEG 2000 file and decoded back.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  encodeRequest, encodeStatus, encodeDirectory, parseRepeaterFile, isRepeaterName, parseCallList, callListed, refusal, addressedTo,
  baseCall, offeredFiles, keepForRepeater, beaconDue, beaconMinutes, exclusive, stampOf,
} from '../modes/easypal/repeater-format.js';
import { RepeaterCore } from '../modes/easypal/repeater-core.js';
import {
  beaconCard, stampPicture, beaconPictureName, isBeaconPicture, beaconBytes, textWidth, CARD_WIDTH, CARD_HEIGHT,
} from '../modes/easypal/repeater-card.js';
import { decodeMessage, isMessageFile } from '../modes/easypal/messages-format.js';
import { toAdif } from '../log-format.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const T0 = Date.UTC(2026, 11, 8, 12, 0, 5);
const date = new Date(T0);
const text = (b) => new TextDecoder().decode(b);

console.log('Request and reply files');
{
  check(stampOf(date) === '261208120005', `EasyPal's stamp ${stampOf(date)}`);
  const ping = encodeRequest({ cmd: 'ping', from: 'n0xyz', to: 'K1ABC', date });
  check(ping.name === '261208120005-rptr-ping.txt' && isRepeaterName(ping.name), `name ${ping.name}`);
  check(text(ping.bytes).startsWith('de N0XYZ\r\nRepeater request (interrogate) to K1ABC\r\nrptr: 1\r\n'), 'body: de line, a line for people, then the fields, CRLF');
  check(isMessageFile(ping.name) && decodeMessage(ping.bytes, 'N0XYZ').startsWith('Repeater request (interrogate) to K1ABC'), 'old EasyPal and QSSTV show it as a text message');
  let r = parseRepeaterFile(ping.name, ping.bytes);
  check(r.type === 'request' && r.cmd === 'ping' && r.from === 'N0XYZ' && r.to === 'K1ABC', 'interrogate parsed');
  const any = encodeRequest({ cmd: 'dir', from: 'N0XYZ', date });
  r = parseRepeaterFile(any.name, any.bytes);
  check(any.name.endsWith('-rptr-dir.txt') && r.cmd === 'dir' && r.to === '*', 'directory, to any repeater');
  const get = encodeRequest({ cmd: 'get', from: 'N0XYZ', to: 'K1ABC', file: '261208101010-photo.jp2', date });
  r = parseRepeaterFile(get.name, get.bytes);
  check(r.cmd === 'get' && r.file === '261208101010-photo.jp2', 'get names the file');
  const ctl = encodeRequest({ cmd: 'ctl', from: 'W1AW', to: 'K1ABC', control: 'beacon-off', date });
  r = parseRepeaterFile(ctl.name, ctl.bytes);
  check(r.cmd === 'ctl' && r.control === 'beacon-off', 'remote control');
  let threw = false;
  try { encodeRequest({ cmd: 'format', from: 'N0XYZ' }); } catch { threw = true; }
  check(threw, 'unknown command refused');

  const st = encodeStatus({ from: 'K1ABC', to: 'N0XYZ', files: 3, beaconMin: 30, mode: 'B/16-QAM/2.5 kHz', snr: 12.5, info: 'hi', date });
  r = parseRepeaterFile(st.name, st.bytes, 'K1ABC');
  check(st.name === '261208120005-rptr-status.txt' && r.type === 'status' && r.from === 'K1ABC' && r.to === 'N0XYZ' && r.files === 3 &&
    r.beaconMin === 30 && r.mode === 'B/16-QAM/2.5 kHz' && r.snr === 12.5 && r.info === 'hi' && r.state === 'on', 'status round trip');
  check(/^Repeater K1ABC is on: 3 files, beacon every 30 min\. For N0XYZ, heard at 12\.5 dB\. hi$/.test(r.text), `status for people: "${r.text}"`);
  r = parseRepeaterFile(encodeStatus({ from: 'K1ABC', date }).name, encodeStatus({ from: 'K1ABC', date }).bytes);
  check(r.to === '*' && r.beaconMin === 0 && r.snr === null, 'beacon: to everyone, beacon off');

  const files = [
    { name: '261208101010-photo.jp2', size: 15360, callsign: 'N0XYZ', time: Date.UTC(2026, 11, 8, 10, 10) },
    { name: 'a | b.txt', size: 12, callsign: '', time: Date.UTC(2026, 11, 7, 9, 0) },
  ];
  const dir = encodeDirectory({ from: 'K1ABC', to: 'N0XYZ', files, date });
  r = parseRepeaterFile(dir.name, dir.bytes);
  check(dir.name === '261208120005-repeaterdir.txt' && r.type === 'dir' && r.from === 'K1ABC' && r.to === 'N0XYZ', 'directory');
  check(r.files.length === 2 && r.files[0].name === files[0].name && r.files[0].size === 15360 && r.files[0].callsign === 'N0XYZ' && r.files[0].time === files[0].time,
    'directory lines: name, size, from, time');
  check(r.files[1].name === 'a _ b.txt' && r.files[1].callsign === '', 'a "|" in a name and an unknown sender');
  r = parseRepeaterFile('repeaterdir.txt', new TextEncoder().encode('Date: 08-Dec\r\n-----\r\nphoto.jpg 12K\r\n'), 'VK4XXX');
  check(r.type === 'dir' && r.foreign && r.from === 'VK4XXX' && r.text.includes('photo.jpg'), 'an old EasyPal directory: shown as text');
  check(parseRepeaterFile('notes.txt', ping.bytes) === null && parseRepeaterFile('261208120005-rptr-status.txt', new TextEncoder().encode('de X\r\nhello')) === null,
    'other files, and our names without our fields, are not ours');
  check(!isRepeaterName('Thu-03-Dec-2026-21-04-07-chat.chat') && !isRepeaterName('photo.jp2') && isRepeaterName('RepeaterDir.TXT'), 'names');
  check(toAdif([{ time: T0, dir: 'rx', kind: 'rptrreq', callsign: 'N0XYZ', name: 'directory' }, { time: T0, dir: 'tx', kind: 'rptrdir', name: 'x' }], { myCall: 'K1ABC' }) === '' ||
    !toAdif([{ time: T0, dir: 'rx', kind: 'rptrreq', callsign: 'N0XYZ', name: 'directory' }], { myCall: 'K1ABC' }).includes('<CALL'), 'repeater traffic is not an ADIF QSO');
}

console.log('Callsign lists');
{
  const list = parseCallList('k1abc, N0XYZ;  W1*\nVE3ZZZ/P');
  check(list.join(' ') === 'K1ABC N0XYZ W1* VE3ZZZ/P', 'parsed');
  check(callListed('K1ABC', list) && callListed('k1abc/p', list) && callListed('W1AW', list) && callListed('VE3ZZZ', list), 'exact, /P, wildcard, base call');
  check(!callListed('K1ABD', list) && !callListed('', list) && !callListed('KW1A', list), 'others not');
  check(baseCall('EA8/G4ABC/P') === 'G4ABC', 'base call');
  check(refusal('N0XYZ', { banned: 'N0XYZ' }) === 'banned' && refusal('N0XYZ', { allowed: 'K1*' }) === 'not on the allowed list' &&
    refusal('K1ZZ', { allowed: 'K1*' }) === null && refusal('N0XYZ', {}) === null && refusal('K1ZZ', { banned: 'K1ZZ', allowed: 'K1*' }) === 'banned', 'ban list, then allow list');
  check(addressedTo('', 'K1ABC') && addressedTo('*', 'K1ABC') && addressedTo('K1ABC', 'K1ABC/P') && !addressedTo('W1AW', 'K1ABC'), 'addressed to us');
}

console.log('Files offered, and their limits');
{
  const day = 86400000;
  const rec = (name, ageDays, kb, repeater = true) => ({ name, callsign: 'N0XYZ', time: T0 - ageDays * day, data: new Uint8Array(kb * 1024), repeater });
  const recs = [rec('old.jp2', 8, 10), rec('a.jp2', 1, 400), rec('b.jp2', 2, 400), rec('c.jp2', 3, 400), rec('gallery-only.jp2', 0, 1, false), rec('new.jp2', 0.1, 10)];
  let o = offeredFiles(recs, { maxAgeDays: 7, maxMB: 10, maxFiles: 30, now: T0 });
  check(o.map((f) => f.name).join(' ') === 'new.jp2 a.jp2 b.jp2 c.jp2', 'newest first, only the repeater\'s, younger than the age limit');
  check(o[0].size === 10240, 'size from the data');
  o = offeredFiles(recs, { maxAgeDays: 7, maxMB: 1, maxFiles: 30, now: T0 });
  check(o.map((f) => f.name).join(' ') === 'new.jp2 a.jp2 b.jp2', 'size limit: the newest that fit');
  o = offeredFiles(recs, { maxAgeDays: 7, maxMB: 10, maxFiles: 2, now: T0 });
  check(o.length === 2, 'file count limit');
  check(keepForRepeater('photo.jp2', 'N0XYZ', {}) && !keepForRepeater('photo.jp2', 'N0XYZ', { banned: 'N0XYZ' }) && !keepForRepeater('x-chat.chat', 'N0XYZ', {}) &&
    !keepForRepeater('bsr.bin', 'N0XYZ', {}) && !keepForRepeater('261208120005-repeaterdir.txt', 'K1ABC', {}) && keepForRepeater('notes.txt', 'N0XYZ', {}),
  'kept: files, not messages, BSRs, repeater traffic or banned stations\' files');
}

console.log('Beacon timing and hybrid');
{
  check(beaconMinutes(5) === 10 && beaconMinutes(90) === 60 && beaconMinutes('25') === 25 && beaconMinutes('x') === 30, 'interval kept to 10-60 min');
  check(!beaconDue({ now: T0 + 9 * 60000, lastAt: T0, minutes: 10, busy: false }) && beaconDue({ now: T0 + 10 * 60000, lastAt: T0, minutes: 10, busy: false }) &&
    !beaconDue({ now: T0 + 60 * 60000, lastAt: T0, minutes: 10, busy: true }), 'due after the interval, not while busy');
  let x = exclusive({ rptrOn: true }, { rptrOn: true, txHybrid: true });
  check(x && x.off.txHybrid === false && /Hybrid sending is off/.test(x.note), 'repeater on turns hybrid sending off, with a note');
  x = exclusive({ txHybrid: true }, { rptrOn: true, txHybrid: true });
  check(x && x.off.rptrOn === false && /repeater is off/.test(x.note), 'hybrid on turns the repeater off');
  check(exclusive({ rptrOn: true }, { rptrOn: true, txHybrid: false }) === null && exclusive({ rptrOn: false }, { rptrOn: false, txHybrid: true }) === null &&
    exclusive({ callsign: 'K1ABC' }, { rptrOn: true, txHybrid: true }) === null, 'otherwise nothing changes');
}

// ---------------------------------------------------------------- a simulated repeater
// A fake clock: sleep() moves it on at once.
function station({ call, settings = {}, files = [], encode, send, sleep, beaconPicture }) {
  const clock = { now: T0 };
  const s = {
    callsign: call, rptrOn: true, rptrMaxAgeDays: 7, rptrMaxMB: 10, rptrMaxFiles: 30, rptrMaxSeconds: 600,
    rptrBeacon: false, rptrBeaconMin: 30, rptrBanned: '', rptrAllowed: '', rptrControl: '', ...settings,
  };
  const logged = [], sent = [];
  let busy = false;
  const core = new RepeaterCore({
    settings: s, now: () => clock.now, sleep: sleep || (async (ms) => { clock.now += ms; }), random: () => 0.5,
    files: async () => files,
    encode: encode || (async (bytes, name) => ({ pcm: new Int16Array(bytes.length * 10), seconds: bytes.length / 100, transportId: 1, opts: {} })),
    send: async (item) => { sent.push(item); return send ? send(item) : true; },
    transmitting: () => false, busy: () => busy, modeName: () => 'B/16-QAM/2.5 kHz',
    save: (c) => Object.assign(s, c), log: (e) => logged.push(e), beaconPicture,
  });
  return { core, s, clock, logged, sent, setBusy: (b) => { busy = b; } };
}
const req = (o) => { const r = encodeRequest({ date, ...o }); return parseRepeaterFile(r.name, r.bytes); };
const reqFile = (name, kb) => ({ name, callsign: 'W1AW', time: T0 - 3600000, data: new Uint8Array(kb * 1024).map((_, i) => (i * 7) & 255), repeater: true });

console.log('The repeater (simulated)');
{
  const st = station({ call: 'K1ABC', files: [reqFile('261208110000-photo.jp2', 2)] });
  check(await st.core.onRequest(req({ cmd: 'ping', from: 'N0XYZ', to: 'K1ABC' }), { snr: 9 }) === 'queued', 'interrogate queued');
  await st.core.pump();
  let p = parseRepeaterFile(st.sent[0].fileName, st.sent[0].bytes);
  check(st.sent[0].kind === 'rptrstatus' && p.type === 'status' && p.to === 'N0XYZ' && p.files === 1 && p.snr === 9, 'answers with its status, the request\'s SNR and its file count');
  check(st.logged[0].dir === 'rx' && st.logged[0].kind === 'rptrreq' && st.logged[0].callsign === 'N0XYZ' && st.logged[0].name === 'interrogate', 'request logged');
  check(st.clock.now - T0 >= 1000 && st.clock.now - T0 <= 4000, 'answers after a short pause');
  await st.core.onRequest(req({ cmd: 'dir', from: 'N0XYZ' }));
  await st.core.pump();
  p = parseRepeaterFile(st.sent[1].fileName, st.sent[1].bytes);
  check(p.type === 'dir' && p.files.length === 1 && p.files[0].name === '261208110000-photo.jp2' && p.files[0].callsign === 'W1AW', 'directory to "any repeater"');
  await st.core.onRequest(req({ cmd: 'get', from: 'N0XYZ', to: 'K1ABC', file: '261208110000-PHOTO.jp2' }));
  await st.core.pump();
  check(st.sent[2].kind === 'rptrfile' && st.sent[2].fileName === '261208110000-photo.jp2' && st.sent[2].bytes.length === 2048, 'get: the file under its own name (name matched without case)');
  await st.core.onRequest(req({ cmd: 'get', from: 'N0XYZ', file: 'nope.jp2' }));
  await st.core.pump();
  p = parseRepeaterFile(st.sent[3].fileName, st.sent[3].bytes);
  check(p.type === 'status' && /Not in the directory: nope\.jp2/.test(p.info), 'a file it doesn\'t have: says so');
  st.s.rptrMaxSeconds = 5;   // the fake encoder: 100 bytes a second, so 2048 bytes is 20 s
  await st.core.onRequest(req({ cmd: 'get', from: 'N0XYZ', file: '261208110000-photo.jp2' }));
  await st.core.pump();
  p = parseRepeaterFile(st.sent[4].fileName, st.sent[4].bytes);
  check(p.type === 'status' && /over this repeater's 5 s limit/.test(p.info), 'over the airtime limit: a status instead');

  const n = st.sent.length;
  check(await st.core.onRequest(req({ cmd: 'ping', from: 'N0XYZ', to: 'W1AW' })) === 'for another repeater', 'a request for another repeater: ignored');
  check(await st.core.onRequest(req({ cmd: 'ping', from: 'K1ABC/P' })) === 'our own', 'our own: ignored');
  st.s.rptrBanned = 'N0XYZ';
  check(await st.core.onRequest(req({ cmd: 'dir', from: 'N0XYZ' })) === 'banned', 'banned station: not answered');
  check(st.logged.at(-1).note === 'not answered: banned', 'and logged as such');
  st.s.rptrBanned = ''; st.s.rptrAllowed = 'W1*';
  check(await st.core.onRequest(req({ cmd: 'dir', from: 'N0XYZ' })) === 'not on the allowed list' && await st.core.onRequest(req({ cmd: 'ping', from: 'W1AW' })) === 'queued', 'allow list');
  await st.core.pump();
  st.s.rptrAllowed = '';
  check(await st.core.onRequest(req({ cmd: 'ctl', from: 'N0XYZ', control: 'pause' })) === 'not a control station', 'remote control only from control stations');
  st.s.rptrControl = 'W1AW';
  check(await st.core.onRequest(req({ cmd: 'ctl', from: 'W1AW', control: 'pause' })) === 'queued' && st.core.paused, 'pause by remote control');
  await st.core.pump();
  check(await st.core.onRequest(req({ cmd: 'dir', from: 'N0XYZ' })) === 'paused by remote control', 'paused: requests not answered');
  await st.core.onRequest(req({ cmd: 'ctl', from: 'W1AW', control: 'resume' }));
  await st.core.onRequest(req({ cmd: 'ctl', from: 'W1AW', control: 'beacon-on' }));
  check(!st.core.paused && st.s.rptrBeacon, 'resume, beacon on');
  await st.core.pump();
  check(st.sent.length === n + 4, `answered only what it should (${st.sent.length - n} replies)`);
  st.s.rptrOn = false;
  check(await st.core.onRequest(req({ cmd: 'ping', from: 'N0XYZ' })) === 'off', 'repeater off: nothing answered');
  const sent = st.sent.length;
  st.core.tick();
  check(st.sent.length === sent && !st.core.queue.length, 'repeater off: no beacon');
}
{
  // Duplicate and too many requests.
  const st = station({ call: 'K1ABC', sleep: () => new Promise(() => {}) });   // the queue never moves
  await st.core.onRequest(req({ cmd: 'dir', from: 'N0XYZ' }));
  check(await st.core.onRequest(req({ cmd: 'dir', from: 'N0XYZ' })) === 'already waiting', 'the same request twice: answered once');
  for (const c of ['W1AW', 'K2AA', 'K3AA']) await st.core.onRequest(req({ cmd: 'dir', from: c }));
  check(await st.core.onRequest(req({ cmd: 'dir', from: 'K4AA' })) === 'too many requests waiting', 'queue limit');
}

console.log('Beacon (fake clock)');
{
  const st = station({ call: 'K1ABC', settings: { rptrBeacon: true, rptrBeaconMin: 15 } });
  st.core.restart();
  st.clock.now += 14 * 60000;
  check(!st.core.tick(), 'not before the interval');
  st.clock.now += 60000;
  st.setBusy(true);
  check(!st.core.tick(), 'due, but the channel is busy: waits');
  st.clock.now += 30000;
  st.setBusy(false);
  check(st.core.tick(), 'channel clear: beacon');
  await st.core.pump();
  const p = parseRepeaterFile(st.sent[0].fileName, st.sent[0].bytes);
  check(st.sent[0].kind === 'rptrbeacon' && p.type === 'status' && p.to === '*' && p.beaconMin === 15 && p.from === 'K1ABC', 'the beacon is its status, to everyone, with its call');
  check(!st.core.tick(), 'and not again straight away');
  st.clock.now += 15 * 60000;
  check(st.core.tick(), 'again one interval later');
  await st.core.pump();
  await st.core.onRequest(req({ cmd: 'ctl', from: 'W1AW', control: 'beacon-off' }));
  st.s.rptrControl = 'W1AW';
  await st.core.onRequest(req({ cmd: 'ctl', from: 'W1AW', control: 'beacon-off' }));
  await st.core.pump();
  st.clock.now += 120 * 60000;
  check(!st.s.rptrBeacon && !st.core.tick(), 'beacon off by remote control');
  const off = station({ call: 'K1ABC', settings: { rptrBeaconMin: 10 } });
  off.clock.now += 120 * 60000;
  check(!off.core.tick(), 'beacon off (the default): never');
}

console.log('Picture beacon: the card');
{
  const px = (img, x, y) => [...img.data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];
  const img = beaconCard({ call: 'k1abc', date, files: 12 });
  check(img.width === CARD_WIDTH && img.height === CARD_HEIGHT && img.data.length === 320 * 160 * 4, `a ${img.width}×${img.height} card`);
  check(px(img, 2, 2).join() === '11,61,145,255' && px(img, 2, 150).join() === '244,241,232,255', 'a blue band over a light card, opaque');
  let white = 0;
  for (let y = 0; y < 60; y++) for (let x = 0; x < 320; x++) if (px(img, x, y)[0] === 255) white++;
  check(white > 500, `the callsign drawn large in the band (${white} white pixels)`);
  const other = beaconCard({ call: 'K1ABC', date, files: 3 });
  check(img.data.some((v, i) => v !== other.data[i]), 'the file count shows on the card');
  check(beaconCard({ call: 'K1ABC', date, files: 12 }).data.every((v, i) => v === img.data[i]), 'the same card for the same status');
  check(textWidth('ASK: INTERROGATE / DIR', 2) <= 320 && beaconCard({ call: 'VE3ZZZ/MM', date, width: 320, height: 160 }).width === 320, 'its lines fit');
  const pic = { data: new Uint8ClampedArray(200 * 100 * 4).fill(200), width: 200, height: 100 };
  stampPicture(pic, { call: 'K1ABC', date });
  check(px(pic, 1, 99).join() === '11,61,145,255' && px(pic, 1, 2).join() === '200,200,200,200', 'a chosen picture gets a band with the call at its foot');
  check(beaconPictureName(date) === '261208120005-rptr-beacon.jp2' && isBeaconPicture(beaconPictureName(date)) && !isRepeaterName(beaconPictureName(date)),
    'named <stamp>-rptr-beacon.jp2: a picture, not one of the text files');
  check(!keepForRepeater(beaconPictureName(date), 'W1AW', {}) && keepForRepeater('261208120005-photo.jp2', 'W1AW', {}), 'another repeater\'s beacon picture is not kept to offer');
  check(beaconBytes(3) === 3072 && beaconBytes(0.2) === 1024 && beaconBytes(99) === 8192 && beaconBytes('x') === 3072, 'size budget 1-8 KB, 3 by default');
}

console.log('Picture beacon: picture or text (fake clock)');
{
  const asked = [];
  const fakePicture = (bytes = 3000) => async (info) => { asked.push(info); return { name: beaconPictureName(info.date), bytes: new Uint8Array(bytes).fill(7) }; };
  const beacon = async (st) => { st.clock.now += 31 * 60000; check(st.core.tick(), '  (beacon due)'); await st.core.pump(); return st.sent.at(-1); };

  let st = station({ call: 'K1ABC', settings: { rptrBeacon: true, rptrBeaconPic: 'text' }, beaconPicture: fakePicture() });
  let item = await beacon(st);
  check(item.kind === 'rptrbeacon' && item.fileName.endsWith('-rptr-status.txt') && !asked.length, 'set to text: the text status, no picture made');

  st = station({ call: 'K1ABC', settings: { rptrBeacon: true, rptrBeaconPic: 'card' }, files: [reqFile('261208110000-photo.jp2', 1)], beaconPicture: fakePicture() });
  item = await beacon(st);
  check(item.kind === 'rptrbeacon' && isBeaconPicture(item.fileName) && item.bytes.length === 3000 && item.logName === 'picture beacon' && !item.callsign,
    'set to a picture: the picture goes instead of the text, to everyone');
  check(asked.at(-1).kind === 'card' && asked.at(-1).call === 'K1ABC' && asked.at(-1).files === 1 && asked.at(-1).date instanceof Date && st.clock.now - asked.at(-1).date.getTime() <= 4000,
    'asked for the card with its call and the files it offers');
  check(st.sent.length === 1 && st.core.beaconNote === null, 'one transmission, not picture and text');

  st = station({ call: 'K1ABC', settings: { rptrBeacon: true, rptrBeaconPic: 'pictures' }, beaconPicture: async () => null });
  item = await beacon(st);
  check(item.fileName.endsWith('-rptr-status.txt') && st.core.beaconNote?.why === 'none', 'no pictures chosen: the text status, and why');
  st = station({ call: 'K1ABC', settings: { rptrBeacon: true, rptrBeaconPic: 'card' }, beaconPicture: async () => { throw new Error('no encoder'); } });
  item = await beacon(st);
  check(item.fileName.endsWith('-rptr-status.txt') && st.core.beaconNote?.why === 'failed' && st.core.beaconNote.error === 'no encoder', 'the picture fails: the text status, and why');
  st = station({ call: 'K1ABC', settings: { rptrBeacon: true, rptrBeaconPic: 'card' } });   // a station without a picture maker
  item = await beacon(st);
  check(item.fileName.endsWith('-rptr-status.txt'), 'no picture maker: the text status');

  // The airtime limit: the fake encoder sends 100 bytes a second, so 3000 bytes take 30 s.
  st = station({ call: 'K1ABC', settings: { rptrBeacon: true, rptrBeaconPic: 'card', rptrMaxSeconds: 20 }, beaconPicture: fakePicture(3000) });
  item = await beacon(st);
  check(item.fileName.endsWith('-rptr-status.txt') && st.core.beaconNote?.why === 'long' && st.core.beaconNote.seconds === 30 && st.core.beaconNote.limit === 20,
    'over the airtime limit: the text status instead, and why');
  st.s.rptrMaxSeconds = 30;
  item = await beacon(st);
  check(isBeaconPicture(item.fileName) && item.seconds === 30 && st.core.beaconNote === null, 'at the limit: the picture');

  // Interval, clear channel, pause and resume: as for the text beacon.
  st = station({ call: 'K1ABC', settings: { rptrBeacon: true, rptrBeaconPic: 'card', rptrBeaconMin: 20, rptrControl: 'W1AW' }, beaconPicture: fakePicture() });
  st.core.restart();
  st.clock.now += 19 * 60000;
  check(!st.core.tick(), 'picture beacon: not before the interval');
  st.clock.now += 60000;
  st.setBusy(true);
  check(!st.core.tick(), 'due, channel busy: waits');
  st.setBusy(false);
  check(st.core.tick(), 'channel clear: goes');
  await st.core.pump();
  check(isBeaconPicture(st.sent.at(-1).fileName), 'as a picture');
  const before = st.sent.length;
  await st.core.onRequest(req({ cmd: 'ctl', from: 'W1AW', control: 'pause' }));
  await st.core.pump();
  st.clock.now += 60 * 60000;
  check(!st.core.tick() && st.sent.length === before + 1, 'paused by remote control: no beacon (only the answer to the pause)');
  await st.core.onRequest(req({ cmd: 'ctl', from: 'W1AW', control: 'resume' }));
  await st.core.pump();
  check(st.core.tick(), 'resumed: the beacon again');
  await st.core.pump();
  check(isBeaconPicture(st.sent.at(-1).fileName), 'still a picture');
}

// ---------------------------------------------------------------- through the HamDRM modem
const here = dirname(fileURLToPath(import.meta.url));
const modPath = process.argv[2] || join(here, '../../modem/build-wasm/hamdrm.mjs');
if (!existsSync(modPath)) {
  console.log(`\nThe HamDRM modem is not built (${modPath}): skipping the exchange over the modem.`);
} else {
  console.log('Interrogate, directory and get through the HamDRM modem (48 kHz)');
  const { default: createHamdrm } = await import(pathToFileURL(modPath).href);
  const m = await createHamdrm();
  check(m.sampleRate === 48000, `modem at ${m.sampleRate} Hz`);
  const MODE = { mode: 1, qam: 1, bandwidth: 1, interleave: 1, protection: 0, reedSolomon: 0 };
  // Audio through a receiver, as the worker does: 0.1 s blocks, then 3 s of silence to flush.
  const hear = (pcm) => {
    const rx = new m.Receiver();
    const got = [];
    rx.setCallbacks((f) => got.push(f), () => {});
    const f = new Float32Array(pcm.length + 48000 * 3);
    for (let i = 0; i < pcm.length; i++) f[i] = pcm[i] / 32768;
    for (let i = 0; i < f.length; i += 4800) rx.push(f.slice(i, i + 4800));
    rx.delete();
    return got;
  };
  const airtime = { total: 0 };
  const encode = async (bytes, name, { text } = {}) => {
    const opts = { ...MODE, callsign: 'K1ABC', reedSolomon: text ? 0 : 1 };
    const { pcm, transportId } = m.encodeTx(bytes, name, opts);
    airtime.total += pcm.length / 48000;
    return { pcm, seconds: pcm.length / 48000, transportId, opts };
  };
  const picture = reqFile('261208110000-photo.jp2', 1);
  const atUser = [];   // files the user station decoded
  const rpt = station({ call: 'K1ABC', files: [picture], encode, send: (item) => { atUser.push(...hear(item.pcm)); return true; } });
  // The user station sends each request; the repeater hears it and answers.
  const ask = async (o) => {
    const r = encodeRequest({ from: 'N0XYZ', to: 'K1ABC', date: new Date(T0 + atUser.length * 1000), ...o });
    const { pcm } = m.encodeTx(r.bytes, r.name, { ...MODE, callsign: 'N0XYZ' });
    const heard = hear(pcm);
    const f = heard[0];
    const parsed = f && parseRepeaterFile(f.name, f.data, f.callsign);
    const done = parsed?.type === 'request' && await rpt.core.onRequest(parsed, { snr: 20 });
    await rpt.core.pump();
    return { heard, parsed, done, seconds: pcm.length / 48000 };
  };
  let a = await ask({ cmd: 'ping' });
  check(a.heard.length === 1 && a.heard[0].callsign === 'N0XYZ' && a.done === 'queued', `interrogate heard by the repeater, from ${a.heard[0]?.callsign} (${a.seconds.toFixed(1)} s on air)`);
  let p = atUser[0] && parseRepeaterFile(atUser[0].name, atUser[0].data, atUser[0].callsign);
  check(atUser[0]?.callsign === 'K1ABC' && p?.type === 'status' && p.to === 'N0XYZ' && p.files === 1, 'its status decoded by the user station');
  a = await ask({ cmd: 'dir' });
  p = atUser[1] && parseRepeaterFile(atUser[1].name, atUser[1].data, atUser[1].callsign);
  check(p?.type === 'dir' && p.files[0]?.name === picture.name && p.files[0].size === 1024, 'its directory decoded, listing the picture');
  a = await ask({ cmd: 'get', file: p.files[0].name });
  const f = atUser[2];
  check(f && f.name === picture.name && f.data.length === picture.data.length && f.data.every((b, i) => b === picture.data[i]) && f.callsign === 'K1ABC',
    `the file received byte-identical, from the repeater (in RS1; ${airtime.total.toFixed(1)} s of replies on air)`);
  check(rpt.sent.at(-1).transportId > 0 && rpt.sent.at(-1).opts.reedSolomon === 1, 'kept with its transport ID and mode, for a FIX');

  console.log('The picture beacon through the HamDRM modem');
  // As repeater.js makes it: the card, encoded to JPEG 2000 in the 3 KB budget.
  const beaconPicture = async (info) => {
    const img = beaconCard(info);
    return { name: beaconPictureName(info.date), bytes: m.encodeJp2(img.data, img.width, img.height, beaconBytes(3)) };
  };
  const heardPics = [];
  const bst = station({ call: 'K1ABC', settings: { rptrBeacon: true, rptrBeaconPic: 'card' }, files: [picture], encode, beaconPicture,
    send: (item) => { heardPics.push(...hear(item.pcm)); return true; } });
  bst.clock.now += 31 * 60000;
  bst.core.tick();
  await bst.core.pump();
  const sentPic = bst.sent.at(-1), got = heardPics[0];
  check(sentPic && isBeaconPicture(sentPic.fileName) && sentPic.bytes.length <= 3072 && sentPic.opts.reedSolomon === 0,
    `the card encoded to ${sentPic?.bytes.length} bytes of JPEG 2000, sent without Reed-Solomon (${sentPic?.seconds.toFixed(1)} s on air in B/16-QAM/2.5 kHz)`);
  check(sentPic.seconds < 45, 'a short transmission (under 45 s)');
  check(got && got.name === sentPic.fileName && got.callsign === 'K1ABC' && got.data.length === sentPic.bytes.length && got.data.every((b, i) => b === sentPic.bytes[i]),
    'decoded byte-identical by a listening station, from the repeater');
  const back = got && m.decodeJp2(got.data);
  check(back && back.width === CARD_WIDTH && back.height === CARD_HEIGHT, `and it is a ${back?.width}×${back?.height} picture`);
  if (back) {
    // The band's blue survives the compression.
    const i = (5 * back.width + 5) * 4;
    check(back.data[i + 2] > 110 && back.data[i] < 60, `the card's colours come through (${[...back.data.slice(i, i + 3)].join(',')})`);
  }
  check(!keepForRepeater(got.name, got.callsign, {}), 'a repeater hearing it does not keep it to offer');
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
