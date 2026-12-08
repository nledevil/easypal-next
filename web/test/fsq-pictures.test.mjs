// FSQ and IFKP pictures, the '$' answer and the sounder:  node web/test/fsq-pictures.test.mjs [--long] [path/to/fsq.mjs]
// Checks the helpers (fldigi's picture sizes and header letters in each mode, the '$' answer's
// text, the sounder's timing and its wait for a clear channel on a fake clock), then, if the modem
// has been built (modem/build-wasm/fsq.mjs, or the path given): pictures through fldigi's FSQ and
// IFKP picture code (modes/fsq/fsq-core.js, as the worker runs it) at every FSQ speed (fldigi
// sends them at 3 baud whatever the speed) and every IFKP speed, with white noise at 20 dB S/N in
// 2500 Hz, fed to the receiver in 100 ms blocks: the airtime against pictureAirtime, the picture
// whole, the rows the page gets as they come (PictureFeed) adding up to it, and its PSNR; IFKP
// avatars ("pic%A") received as avatars; an FSQ picture for another station not received (as
// fldigi), and one for allcall received; then fldigi's '$' answer through its parser, with a heard
// list on a fixed clock, against fldigi's format. --long: more sizes. Nothing is played: the
// sounder's "transmissions" are counted by a fake.
import { existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { FsqModem } from '../modes/fsq/fsq-core.js';
import { pictureSizes, pictureLetter, pictureHeader, pictureAirtime, AVATAR, isIfkp } from '../modes/fsq/fsq-modes.js';
import { autoReply, answerable, heardAnswer, gather, Sounder, SOUNDER_CHOICES } from '../modes/fsq/fsqcall.js';
import { psnr, greyThor } from '../modes/keyboard/pictures-core.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

console.log('Picture sizes and headers (fldigi\'s)');
{
  const f = pictureSizes('fsq-4.5'), i = pictureSizes('ifkp-1.0');
  check(f.map((p) => `${p.w}x${p.h}${p.colour ? 'c' : ''}${p.grey ? 'g' : ''}`).join() === '160x120c,320x240c,640x480cg,240x300cg,120x150cg',
    'FSQ: 160x120 and 320x240 in colour only, 640x480, 240x300 and 120x150 either way, no 59x74 (fsq-pic.cxx)');
  check(i.length === 6 && i.every((p) => p.colour && p.grey) && i[0].w === 59, 'IFKP: THOR\'s six sizes, either way (ifkp-pic.cxx)');
  check(pictureHeader({ w: 320, h: 240, color: true }, 'fsq-3', 'k1abc') === 'k1abc% L' && pictureHeader({ w: 640, h: 480, color: false }, 'fsq-6') === 'allcall% F'
    && pictureHeader({ w: 120, h: 150, color: false }, 'fsq-2', 'w1aw') === 'w1aw% m', 'FSQ headers as fldigi\'s Xmt button makes them ("call% L", F for 640x480 grey, m)');
  check(pictureLetter({ w: 160, h: 120, color: false }, 'fsq-3') === '' && pictureLetter({ w: 59, h: 74, color: true }, 'fsq-3') === '', 'FSQ: no grey 160x120, no 59x74');
  check(pictureHeader({ w: 320, h: 240, color: true }, 'ifkp-1.0') === ' pic%L' && pictureHeader({ w: 640, h: 480, color: false }, 'ifkp-0.5') === ' pic%F'
    && pictureHeader({ w: 59, h: 74, color: false }, 'ifkp-2.0') === ' pic%t' && pictureHeader(AVATAR, 'ifkp-1.0') === '\npic%A', 'IFKP headers (" pic%L", F, t; an avatar "\\npic%A")');
  const a = pictureAirtime({ w: 320, h: 240, color: true }, 'fsq-4.5');
  check(a > 200 && a < 206 && a === pictureAirtime({ w: 320, h: 240, color: true }, 'fsq-2'), `FSQ 320x240 colour: ${a.toFixed(1)} s, the same at every speed (sent at 3 baud)`);
  const b = pictureAirtime({ w: 320, h: 240, color: true }, 'ifkp-1.0'), g = pictureAirtime({ w: 320, h: 240, color: false }, 'ifkp-1.0');
  check(Math.abs(b - g - 2 * 76800 * 8 / 16000) < 0.6 && b > pictureAirtime({ w: 320, h: 240, color: true }, 'ifkp-2.0'), `IFKP 320x240: ${b.toFixed(1)} s colour, grey a third of the picture's time; a faster header at 2.0`);
}

console.log('The $ answer (fldigi\'s heard list)');
{
  check(heardAnswer('k1abc', ['k1abc,12:34,-3 db', 'w1aw,12:30,5 db']) === 'k1abc Heard:\nk1abc, 12:34, -3 db\nw1aw, 12:30, 5 db', 'parse_dollar: "call Heard:", then fldigi\'s list a line each, a space after each comma');
  check(heardAnswer('k1abc', []) === 'k1abc Heard:\n', 'an empty list: the line alone');
  const r = 'k1abc Heard:\nk1abc, 12:34, -3 db';
  check(autoReply({ trigger: '$', reply: r, forUs: true }) === null && autoReply({ trigger: '$', reply: r, answer: true }) === null, 'off by default, and not with "Answer ? @ #" alone');
  check(autoReply({ trigger: '$', reply: r, heard: true, answer: false }) === r, 'with "$" on: answered with fldigi\'s text');
  check(autoReply({ trigger: '?', reply: 'k1abc snr=1 db', heard: true, answer: false }) === null && autoReply({ trigger: '?', reply: 'k1abc snr=1 db', answer: true }) === 'k1abc snr=1 db', 'each switch its own: "$" doesn\'t answer ?, "Answer ? @ #" does');
  check(answerable('$') && answerable('?') && !answerable('&') && !answerable('^'), 'the page can answer ? @ # $ and nothing else');
}

console.log('The sounder (fake clock)');
{
  let t = 1000, busy = false, tx = false;
  const sent = [];
  const s = new Sounder({ now: () => t, busy: () => busy, transmitting: () => tx, send: () => sent.push(t) });
  // Looks once a second, as the page does, up to and including `until`: what it did, and when.
  const until = (end) => { const out = []; for (; t <= end; t++) { const d = s.tick(); if (d) out.push(`${t}:${d}`); } t = end; return out.join(); };
  check(!s.on && until(2000) === '' && sent.length === 0, 'off by default: nothing in 1000 s');
  check(SOUNDER_CHOICES.join() === '0,60,600,1800,3600', 'fldigi\'s choices: off, 1, 10, 30, 60 minutes');
  s.start(60);
  check(s.on && until(2004) === '' && until(2005) === '2005:sounded', 'started at 2000: the first 5 s later');
  check(until(2130) === '2065:sounded,2125:sounded', 'then every interval (60 s)');
  busy = true;
  check(until(2185) === '2185:busy' && sent.length === 3, 'the squelch open when due (2185): no sounding');
  check(until(2215) === '2195:busy,2205:busy,2215:busy', 'and a look every 10 s while the channel stays busy');
  busy = false;
  check(until(2225) === '2225:sounded' && sent.at(-1) === 2225, 'the channel clear: it sounds at the next look');
  tx = true;
  check(until(2285) === '2285:tx' && sent.length === 4, 'we\'re transmitting when due: skipped');
  tx = false;
  check(until(2345) === '2345:sounded', 'the next a whole interval after');
  s.stop();
  check(!s.on && until(6000) === '' && sent.length === 5, `Stop: none after (${sent.length} sounded in all)`);
  s.start(42);
  check(!s.on && until(7000) === '', 'an interval fldigi doesn\'t offer: off');
  s.start(3600);
  check(until(7004) === '' && until(14205) === '7005:sounded,10605:sounded,14205:sounded', 'every hour: 5 s after starting, then each hour');
}

// ---------------------------------------------------------------- through the modem
function testPicture(w, h) {
  const rgb = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = 3 * (y * w + x);
      const d = Math.hypot(x - w / 2, y - h / 2) / (Math.min(w, h) / 3);
      const disc = Math.max(0, Math.min(1, 2 - 2 * d));
      rgb[i] = Math.round(40 + 200 * x / (w - 1));
      rgb[i + 1] = Math.round(255 * y / (h - 1) * (1 - disc) + 230 * disc);
      rgb[i + 2] = Math.round(60 + 140 * disc);
    }
  return rgb;
}
const greyed = (rgb) => {
  const out = new Uint8Array(rgb.length);
  for (let i = 0; i < rgb.length; i += 3) out[i] = out[i + 1] = out[i + 2] = greyThor(rgb[i], rgb[i + 1], rgb[i + 2]);
  return out;
};
let seed = 7;
const gauss = () => {
  const u = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) + 1) / 0x80000001;
  return Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
};

// Sent by K1ABC (to `to`, FSQ), noised at snr dB in 2500 Hz after 1 s of noise, received by N0XYZ
// in 100 ms blocks; the picture as the page paints it, row by row.
function roundTrip(modem, { submode, rgb, w, h, color, avatar = false, to = 'n0xyz', snr = 20, hz = 1500 }) {
  modem.configure({ submode, myCall: 'k1abc', squelch: true, squelchLevel: isIfkp(submode) ? 25 : 20 });
  const samples = modem.pictureStart({ rgb, w, h, color, hz, to, avatar });
  const parts = [];
  for (let p; (p = modem.picturePull(48000)).length;) parts.push(p);
  modem.pictureEnd();
  const n = parts.reduce((k, p) => k + p.length, 0);
  const sig = new Float32Array(n);
  parts.reduce((at, p) => { for (let k = 0; k < p.length; k++) sig[at + k] = 0.25 * p[k] / 32768; return at + p.length; }, 0);
  let pw = 0;
  for (const v of sig) pw += v * v;
  pw /= sig.length || 1;
  const sigma = Math.sqrt(pw / 10 ** (snr / 10) * 24000 / 2500);
  modem.configure({ myCall: 'n0xyz' });
  modem.reset();
  modem.setFrequency(hz);
  const page = new Uint8Array(w * h * 3);
  let text = '', last = null, updates = 0;
  const events = [];
  const block = new Float32Array(4800);
  for (let i = 0; i < n + 3 * 48000; i += 4800) {
    for (let k = 0; k < 4800; k++) { const j = i + k - 48000; block[k] = (j >= 0 && j < n ? sig[j] : 0) + sigma * gauss(); }
    const r = modem.push(block);
    text += r.text;
    events.push(...r.events);
    if (r.pic) { updates++; last = r.pic; if (r.pic.w === w) page.set(r.pic.rgb, r.pic.from * w * 3); }
  }
  return { samples, seconds: n / 48000, text, events, last, page, updates };
}

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const LONG = args.includes('--long');
const path = args.find((a) => !a.startsWith('--')) || join(here, '../../modem/build-wasm/fsq.mjs');
if (!existsSync(path)) {
  console.log(`(no ${path}: the modem's part skipped; build it with modem/modes/fsq/build.sh)`);
} else {
  const { default: createFsq } = await import(pathToFileURL(path).href);
  const modem = new FsqModem(await createFsq());
  const pics = new Map();
  const pictureOf = (w, h) => pics.get(`${w}x${h}`) || pics.set(`${w}x${h}`, testPicture(w, h)).get(`${w}x${h}`);
  const table = [];

  // [submode, w, h, colour, least PSNR]
  const cases = [
    ['fsq-2', 120, 150, true, 24], ['fsq-3', 120, 150, false, 24], ['fsq-4.5', 160, 120, true, 24], ['fsq-6', 120, 150, true, 24],
    ['fsq-4.5', 120, 150, false, 24],
    ['ifkp-0.5', 59, 74, true, 18], ['ifkp-0.5', 120, 150, false, 18], ['ifkp-1.0', 120, 150, true, 18], ['ifkp-1.0', 160, 120, false, 18],
    ['ifkp-2.0', 59, 74, false, 18], ['ifkp-2.0', 120, 150, true, 18],
    ...(LONG ? [['fsq-3', 240, 300, true, 24], ['fsq-6', 320, 240, true, 24], ['fsq-2', 240, 300, false, 24], ['ifkp-1.0', 320, 240, true, 18],
      ['ifkp-2.0', 240, 300, false, 18], ['ifkp-0.5', 160, 120, true, 18]] : []),
  ];
  console.log(`Pictures through fldigi's FSQ and IFKP, 20 dB S/N${LONG ? ' (long)' : ''}`);
  for (const [sub, w, h, color, min] of cases) {
    const t0 = performance.now();
    const rgb = pictureOf(w, h);
    const want = color ? rgb : greyed(rgb);
    seed = 7 + table.length;
    const r = roundTrip(modem, { submode: sub, rgb, w, h, color });
    const air = pictureAirtime({ w, h, color }, sub, { myCall: 'k1abc', to: 'n0xyz' });
    const p = r.last;
    const got = p && modem.r.pictureRows(0);
    const q = got && got.length === want.length ? psnr(want, got) : 0;
    table.push([`${sub} ${w}x${h} ${color ? 'colour' : 'grey'}`, q]);
    const name = `${sub} ${w}x${h} ${color ? 'colour' : 'grey'}`;
    check(Math.abs(r.samples / 48000 - air) < 0.01 && Math.abs(r.seconds - air) < 0.05, `${name}: ${air.toFixed(1)} s on the air, as pictureAirtime says (${(r.samples / 48000).toFixed(2)} s)`);
    check(p && p.done && !p.cut && !p.avatar && p.w === w && p.h === h && p.color === color && p.rows === h,
      `    received whole: ${p ? `${p.w}x${p.h} ${p.color ? 'colour' : 'grey'}, ${p.rows} rows${p.done ? '' : ', not done'}` : 'nothing'}`);
    check(got && r.page.every((v, k) => v === got[k]) && r.updates > 2, `    drawn as it came (${r.updates} updates), adding up to the picture`);
    check(q >= min, `    PSNR ${q.toFixed(1)} dB (at least ${min}) [${((performance.now() - t0) / 1000).toFixed(1)} s]`);
  }

  console.log('IFKP avatars, 20 dB S/N');
  for (const sub of ['ifkp-0.5', 'ifkp-1.0', 'ifkp-2.0']) {
    seed = 99 + table.length;
    const rgb = pictureOf(59, 74);
    const r = roundTrip(modem, { submode: sub, rgb, ...AVATAR });
    const p = r.last;
    const got = p && modem.r.pictureRows(0);
    const q = got && got.length === rgb.length ? psnr(rgb, got) : 0;
    table.push([`${sub} avatar`, q]);
    const air = pictureAirtime(AVATAR, sub, { myCall: 'k1abc' });
    check(Math.abs(r.samples / 48000 - air) < 0.01, `${sub}: our avatar ${air.toFixed(1)} s on the air, as pictureAirtime says`);
    check(p && p.avatar && p.done && p.w === 59 && p.h === 74 && p.color && q >= 18, `    received as an avatar, whole, PSNR ${q.toFixed(1)} dB`);
  }
  modem.configure({ submode: 'fsq-3' });
  check(modem.pictureStart({ rgb: pictureOf(59, 74), ...AVATAR, hz: 1500 }) === 0 && modem.pictureStart({ rgb: pictureOf(160, 120), w: 160, h: 120, color: false }) === 0
    && modem.pictureStart({ rgb: pictureOf(59, 74), w: 59, h: 74, color: true }) === 0, 'FSQ: no avatars, no grey 160x120, no 59x74 (none sent)');
  modem.pictureEnd();

  console.log('Whom an FSQ picture is for');
  {
    seed = 500;
    const rgb = pictureOf(120, 150);
    const other = roundTrip(modem, { submode: 'fsq-4.5', rgb, w: 120, h: 150, color: false, to: 'w1aw' });
    const before = modem.r.picture().serial;
    check(!other.last && /k1abc:..w1aw% m/.test(other.text), 'for W1AW: the over printed, no picture (fldigi\'s parser opens its window only for us or allcall)');
    const all = roundTrip(modem, { submode: 'fsq-4.5', rgb, w: 120, h: 150, color: false, to: 'allcall' });
    check(all.last?.done && modem.r.picture().serial === before + 1 && psnr(greyed(rgb), modem.r.pictureRows(0)) >= 24, 'for allcall: received');
    const dir = gather(all.events, all.text, 'n0xyz').directed;
    check(dir.length === 1 && dir[0].from === 'k1abc' && dir[0].trigger === '%', `the parser says who sent it: ${dir[0]?.from} (${dir[0]?.trigger})`);
  }

  console.log('The $ answer through fldigi\'s parser');
  {
    // 12:30 W1AW is heard, then at 12:34 K1ABC asks N0XYZ who it has heard.
    const send = (from, text, clock) => {
      modem.setClock(clock);
      modem.configure({ submode: 'fsq-4.5', myCall: from });
      return modem.encode(text, 1500).pcm;
    };
    const hear = (pcm, clock) => {
      modem.setClock(clock);
      modem.configure({ myCall: 'n0xyz' });
      modem.reset();
      const ev = [];
      let text = '';
      const f = Float32Array.from(pcm, (v) => 0.25 * v / 32768);
      const all = new Float32Array(f.length + 3 * 48000);
      all.set(f, 24000);
      for (let i = 0; i < all.length; i += 4800) { const r = modem.push(all.subarray(i, i + 4800)); ev.push(...r.events); text += r.text; }
      return gather(ev, text, 'n0xyz');
    };
    const T = Date.UTC(2026, 11, 8, 12, 30, 10) / 1000;
    modem.clearHeard();
    hear(send('w1aw', 'cqcqcq hello', T), T + 5);
    const g = hear(send('k1abc', 'n0xyz$', T + 240), T + 245);
    const d = g.directed[0];
    const list = modem.heardList(false);
    check(list.length === 2 && /^k1abc,12:34,-?\d+ db$/.test(list[0]) && /^w1aw,12:30,-?\d+ db$/.test(list[1]), `fldigi's heard list, newest first: ${JSON.stringify(list)}`);
    check(d?.trigger === '$' && d.reply === heardAnswer('k1abc', list), `fldigi's answer: ${JSON.stringify(d?.reply)}`);
    check(/^k1abc Heard:\nk1abc, 12:34, -?\d+ db\nw1aw, 12:30, -?\d+ db$/.test(d?.reply || ''), '    in fldigi\'s format: the asker first (it was just heard), each line "call, HH:MM, s/n"');
    check(autoReply({ ...d, heard: false, answer: true }) === null && autoReply({ ...d, heard: true }) === d.reply, '    sent only with "$" on');
    hear(send('w1aw', 'cqcqcq again', T + 300), T + 301);
    check(modem.heardList(false)[0].startsWith('w1aw,12:35,') && modem.heardList(false).length === 2, 'a station heard again moves to the top, once');
    modem.clearHeard();
    check(modem.heardList(false).length === 0 && modem.heardList(true).length === 0, 'cleared (the page\'s Clear)');
    modem.setClock(0);
  }

  console.log('\nPSNR');
  for (const [name, q] of table) console.log(`  ${name.padEnd(28)} ${q.toFixed(1)} dB`);
  modem.delete();
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
