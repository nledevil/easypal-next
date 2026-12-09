// Pictures in MFSK and THOR:  node web/test/kbd-pictures.test.mjs [--long] [path/to/mfsk.mjs] [path/to/thor.mjs]
// Checks the helpers (fldigi's sizes and headers, the airtime, who sent it, the file name, THOR
// avatars kept by call), then,
// if the modems have been built (modem/build-wasm/mfsk.mjs and thor.mjs, or the paths given),
// sends pictures (fldigi's 59x74, 120x150 and 320x240, colour and grey, in every submode that
// sends them, MFSK at X1, X2 and X4; --long: every combination) through fldigi's MFSK and THOR picture code (modes/mfsk/mfsk-core.js and
// modes/thor/thor-core.js, as the workers run them), adds white noise at a moderate S/N, decodes it
// in 100 ms blocks and compares the pixels (PSNR); and that the rows the page gets as they come
// (PictureFeed) add up to the picture; and THOR avatars (fldigi's "pic%A", 59x74 colour) sent and
// received as avatars in each submode (fldigi's MFSK has none). Without a build that part is skipped (CI's web tests run
// before the modems are built; its build job runs this file again with them).
import { existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { PICTURE_SIZES, sizeIndex, rgbOf, greyMfsk, greyThor, pictureName, senderCall, psnr, avatarCall, AvatarStore } from '../modes/keyboard/pictures-core.js';
import { MfskModem, PICTURE_SUBMODES as MFSK_PICS, pictureHeader as mfskHeader, pictureAirtime as mfskAirtime, canSendPicture as mfskCan } from '../modes/mfsk/mfsk-core.js';
import { ThorModem, AVATAR, AVATAR_HEADER, PICTURE_SUBMODES as THOR_PICS, pictureHeader as thorHeader, pictureAirtime as thorAirtime, canSendPicture as thorCan } from '../modes/thor/thor-core.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

console.log('Helpers');
{
  check(PICTURE_SIZES.length === 6 && sizeIndex(59, 74) === 0 && sizeIndex(640, 480) === 5 && sizeIndex(100, 100) === -1, 'fldigi\'s six sizes, in THOR\'s order');
  check(mfskHeader({ w: 320, h: 240, color: true }) === '\nSending Pic:320x240C;' && mfskHeader({ w: 59, h: 74, color: false, spp: 4 }) === '\nSending Pic:59x74p4;', 'MFSK headers as fldigi\'s (colour C, speed p4/p2)');
  check(thorHeader({ w: 320, h: 240, color: true }) === '\npic%L' && thorHeader({ w: 640, h: 480, color: false }) === '\npic%F' && thorHeader({ w: 59, h: 74, color: false }) === '\npic%t', 'THOR headers as fldigi\'s (L, F for 640x480 grey, t)');
  check(mfskCan('MFSK16') && mfskCan('MFSK128') && !mfskCan('MFSK8') && !mfskCan('MFSK64L'), 'MFSK pictures in MFSK16, 32, 64, 128');
  check(thorCan('thor-16') && thorCan('thor-56') && !thorCan('thor-25') && !thorCan('thor-4') && !thorCan('dominoex-16'), 'THOR pictures in THOR 11, 16, 22, 32, 44, 56 (not 25, not DominoEX)');
  const a = mfskAirtime({ w: 320, h: 240, color: true, spp: 8 }, 'MFSK16');
  check(a > 230 && a < 260 && Math.abs(mfskAirtime({ w: 320, h: 240, color: true, spp: 2 }, 'MFSK16') - (a - 230400 * 6 / 8000)) < 1, `MFSK16 320x240 colour: ${a.toFixed(0)} s at X1, a quarter of the picture's time at X4`);
  check(Math.abs(thorAirtime({ w: 320, h: 240, color: false }, 'thor-16') - thorAirtime({ w: 320, h: 240, color: true }, 'thor-16') + 2 * 76800 * 10 / 8000) < 0.5, 'THOR: grey a third of colour\'s picture time');
  check(senderCall('K1ABC de N0XYZ pse k\nSending Pic:') === 'N0XYZ' && senderCall('hello', 'w1aw') === 'W1AW' && senderCall('hi', '') === '', 'the sender: the call after DE, else the Call box');
  check(pictureName('MFSK16', Date.UTC(2026, 11, 8, 15, 4, 5)) === 'MFSK16_20261208_150405Z.png' && pictureName('THOR 16', 0).startsWith('THOR16_'), 'file names as SSTV\'s');
  check(rgbOf(Uint8ClampedArray.of(1, 2, 3, 255, 4, 5, 6, 0)).join() === '1,2,3,4,5,6', 'RGBA to RGB');
  check(greyMfsk(255, 255, 255) === 255 && greyThor(100, 0, 0) === 30, 'grey as each modem mixes it');
}

console.log('Avatars kept by call');
{
  check(avatarCall('k1abc') === 'K1ABC' && avatarCall('K1ABC/P') === 'K1ABC' && avatarCall('VE3/K1ABC') === 'K1ABC' && avatarCall('n0xyz/qrp') === 'N0XYZ' && avatarCall('') === '',
    'the call an avatar is kept under: upper case, without a prefix or suffix');
  // A Storage of our own (localStorage's getItem/setItem), with a size limit to fill.
  const storage = (limit = Infinity) => {
    const m = new Map();
    return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { if (v.length > limit) throw new Error('QuotaExceededError'); m.set(k, v); }, m };
  };
  const st = storage();
  const a = new AvatarStore(st);
  check(a.get('K1ABC') === null && Object.keys(a.all()).length === 0, 'none at first');
  check(a.put('k1abc/p', 'data:image/png;base64,AAA', { time: 1, mode: 'THOR 16' }) === 'K1ABC' && a.put('N0XYZ', 'data:image/png;base64,BBB', { time: 2 }) === 'N0XYZ', 'kept under each call');
  check(a.get('K1ABC')?.url.endsWith('AAA') && a.get('K1ABC/M').mode === 'THOR 16' && a.get('n0xyz').url.endsWith('BBB') && a.get('W1AW') === null, 'found by call, a portable call too; another call has none');
  a.put('K1ABC', 'data:image/png;base64,CCC', { time: 3 });
  check(new AvatarStore(st).get('K1ABC').url.endsWith('CCC') && Object.keys(new AvatarStore(st).all()).length === 2, 'a new one replaces the old; kept across a reload (the same storage)');
  check(a.put('', 'x') === '' && a.put('K1ABC', '') === '', 'no call, or no picture: not kept');
  a.remove('k1abc');
  check(a.get('K1ABC') === null && a.get('N0XYZ'), 'removed by call, the others stay');
  const few = new AvatarStore(storage(), { keep: 3 });
  ['K1ABC', 'N0XYZ', 'W1AW', 'K2ABC'].forEach((c, i) => few.put(c, `u${i}`, { time: i }));
  check(Object.keys(few.all()).sort().join() === 'K2ABC,N0XYZ,W1AW', 'the newest kept (oldest goes first)');
  const full = new AvatarStore(storage(130));
  ['K1ABC', 'N0XYZ', 'W1AW'].forEach((c, i) => full.put(c, 'x'.repeat(30), { time: i }));
  check(full.get('W1AW') && !full.get('K1ABC'), `storage full: older ones go to make room (${Object.keys(full.all()).join(', ')})`);
  check(new AvatarStore(storage(10)).put('K1ABC', 'x'.repeat(30)) === '', 'one that can\'t fit at all: not kept, says so');
  check(new AvatarStore(null).put('K1ABC', 'x') === '' && new AvatarStore({ getItem: () => '{oops' }).get('K1ABC') === null, 'no storage, or a damaged one: none');
}

// A test picture: smooth colour gradients and a soft disc (sharp edges blur in FM, any picture's).
function testPicture(w, h) {
  const rgb = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = 3 * (y * w + x);
      const d = Math.hypot(x - w / 2, y - h / 2) / (Math.min(w, h) / 3);
      const disc = Math.max(0, Math.min(1, 2 - 2 * d));
      rgb[i] = Math.round(255 * x / (w - 1));
      rgb[i + 1] = Math.round(255 * y / (h - 1) * (1 - disc) + 230 * disc);
      rgb[i + 2] = Math.round(60 + 140 * disc);
    }
  return rgb;
}
const greyed = (rgb, mix) => {
  const out = new Uint8Array(rgb.length);
  for (let i = 0; i < rgb.length; i += 3) out[i] = out[i + 1] = out[i + 2] = mix(rgb[i], rgb[i + 1], rgb[i + 2]);
  return out;
};

let seed = 11;
const gauss = () => {   // Box-Muller on a fixed LCG, so the test is the same every run
  const u = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) + 1) / 0x80000001;
  return Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
};

// The picture over at a quarter scale after 1 s of noise, then 3 s more, at this S/N (the signal's
// power against the noise's in 2500 Hz), fed to the receiver in 100 ms blocks; the picture's rows
// as the page gets them.
function roundTrip(modem, { rgb, w, h, color, spp, snr, hz = 1500, avatar = false, fldigiHeader = false }) {
  const samples = modem.pictureStart({ rgb, w, h, color, spp, hz, avatar, fldigiHeader });
  const parts = [];
  for (let p; (p = modem.picturePull(48000)).length;) parts.push(p);
  modem.pictureEnd();
  const pcm = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((at, p) => { pcm.set(p, at); return at + p.length; }, 0);
  const sig = Float32Array.from(pcm, (v) => 0.25 * v / 32768);
  let pw = 0;
  for (const v of sig) pw += v * v;
  pw /= sig.length || 1;
  const sigma = snr == null ? 0 : Math.sqrt(pw / 10 ** (snr / 10) * 24000 / 2500);
  const n = sig.length + 4 * 48000;
  modem.reset();
  modem.setFrequency(hz);
  const page = new Uint8Array(w * h * 3);   // the picture as the page paints it, row by row
  let text = '', last = null, updates = 0, firstRowsAt = null;
  const block = new Float32Array(4800);
  for (let i = 0; i < n; i += 4800) {
    for (let k = 0; k < 4800; k++) { const j = i + k - 48000; block[k] = (j >= 0 && j < sig.length ? sig[j] : 0) + sigma * gauss(); }
    const r = modem.push(block);
    text += r.text;
    if (r.pic) {
      updates++;
      last = r.pic;
      page.set(r.pic.rgb, r.pic.from * w * 3);
      if (firstRowsAt == null && r.pic.rows > 0) firstRowsAt = i / 48000;
    }
  }
  return { samples, seconds: pcm.length / 48000, text, last, page, updates, firstRowsAt };
}

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const LONG = args.includes('--long');
const paths = args.filter((a) => !a.startsWith('--'));
const mfskPath = paths[0] || join(here, '../../modem/build-wasm/mfsk.mjs');
const thorPath = paths[1] || join(here, '../../modem/build-wasm/thor.mjs');
const SNR = 20;
const pictures = new Map();   // the test pictures, by size
const pictureOf = (w, h) => pictures.get(`${w}x${h}`) || pictures.set(`${w}x${h}`, testPicture(w, h)).get(`${w}x${h}`);
const table = [];             // [case, PSNR] for the summary
const timed = (t0) => ((performance.now() - t0) / 1000).toFixed(1);

// The cases: [submode, w, h, colour, spp (MFSK), least PSNR]. The quick set covers every submode
// that sends pictures, fldigi's 59x74, 120x150 and 320x240, colour and grey, and MFSK's three
// speeds; --long runs every submode at every speed with each of those sizes in colour and grey.
const SIZES = [[59, 74], [120, 150], [320, 240]];
const MFSK_QUICK = [
  ['MFSK16', 59, 74, true, 8, 24], ['MFSK16', 59, 74, false, 8, 26], ['MFSK32', 59, 74, true, 4, 20],
  ['MFSK16', 120, 150, true, 8, 24], ['MFSK16', 320, 240, false, 4, 22],
  ['MFSK32', 320, 240, true, 8, 24], ['MFSK32', 120, 150, false, 2, 18],
  ['MFSK64', 120, 150, true, 8, 22], ['MFSK64', 320, 240, true, 4, 20], ['MFSK64', 120, 150, false, 2, 18],
  ['MFSK128', 320, 240, false, 8, 22], ['MFSK128', 120, 150, true, 4, 20], ['MFSK128', 320, 240, true, 2, 18],
];
const THOR_QUICK = [
  ['thor-16', 59, 74, true, 8, 20], ['thor-16', 59, 74, false, 8, 24], ['thor-22', 59, 74, true, 8, 20], ['thor-44', 59, 74, false, 8, 22],
  ['thor-11', 120, 150, false, 8, 22], ['thor-11', 320, 240, true, 8, 22],
  ['thor-16', 320, 240, true, 8, 22], ['thor-22', 120, 150, true, 8, 22], ['thor-22', 320, 240, false, 8, 22],
  ['thor-32', 120, 150, true, 8, 20], ['thor-32', 320, 240, false, 8, 20],
  ['thor-44', 320, 240, true, 8, 20], ['thor-56', 120, 150, false, 8, 20], ['thor-56', 320, 240, true, 8, 20],
];
const everything = (subs, speeds) => subs.flatMap((sub) => SIZES.flatMap(([w, h]) => [true, false].flatMap((color) =>
  speeds.map((spp) => [sub, w, h, color, spp, spp === 2 ? 16 : spp === 4 ? 18 : 20]))));

// One case: sent, noised, received; the airtime, the header, the picture whole, drawn as it
// comes, and its PSNR. grey: the modem's grey mix; header: its header; airtime: pictureAirtime.
function runCase(modem, [sub, w, h, color, spp, min], { grey, header, airtime, squelchLevel, speedName, retry }) {
  modem.configure({ submode: sub, squelch: true, squelchLevel });
  const rgb = pictureOf(w, h);
  const t0 = performance.now();
  // Each case its own noise, the same however many cases run. A THOR header lost in the noise
  // (see the squelch check below) starts no picture: then up to two more noise runs, said.
  let r, lost = 0;
  for (let run = 0; run < 3; run++) {
    seed = 11 + 1000 * run + table.length;
    r = roundTrip(modem, { rgb, w, h, color, spp, snr: SNR });
    if (r.last || !retry) break;
    lost++;
  }
  const want = color ? rgb : greyed(rgb, grey);
  const db = psnr(r.page, want);
  const what = `${sub} ${w}x${h} ${color ? 'colour' : 'grey'}${speedName ? ` ${speedName}` : ''}`;
  const air = airtime({ w, h, color, spp }, sub);
  if (lost) console.log(`  --   ${what}: the header was lost in ${lost} noise run${lost > 1 ? 's' : ''} before this one`);
  check(Math.abs(r.seconds - air) < 1, `${what}: ${r.seconds.toFixed(1)} s on the air, as pictureAirtime says (${air.toFixed(1)} s)`);
  check(r.text.includes(header({ w, h, color, spp }).trim()), `${what}: the header prints: ${JSON.stringify(r.text.trim().slice(0, 30))}`);
  check(r.last && r.last.done && !r.last.cut && r.last.w === w && r.last.h === h && r.last.rows === h && r.last.color === color,
    `${what}: received whole, ${color ? 'in colour' : 'grey'}${r.last ? ` (${r.last.rows} of ${h} rows${r.last.cut ? ', cut' : ''})` : ' (no picture)'}`);
  // Rows come while the over plays (a small, fast picture's after a header longer than itself;
  // THOR's once its sync tone's end is found).
  check(r.updates > 3 && r.firstRowsAt < r.seconds, `${what}: drawn as it comes (${r.updates} updates, the first rows after ${r.firstRowsAt?.toFixed(1)} of ${r.seconds.toFixed(1)} s)`);
  check(db >= min, `${what}: PSNR ${db.toFixed(1)} dB (at least ${min}) [${timed(t0)} s to run]`);
  table.push([what, db, lost]);
}

if (!existsSync(mfskPath)) {
  console.log(`MFSK pictures through the modem: skipped (no ${mfskPath}; build it with modem/modes/mfsk/build.sh)`);
} else {
  console.log(`MFSK pictures through fldigi's modem, at S/N ${SNR} dB in 2500 Hz${LONG ? ' (--long: every submode, size and speed)' : ''}`);
  const modem = new MfskModem(await (await import(pathToFileURL(mfskPath).href)).default());
  for (const sub of ['MFSK4', 'MFSK8', 'MFSK11', 'MFSK16', 'MFSK22', 'MFSK31', 'MFSK32', 'MFSK64', 'MFSK128', 'MFSK64L', 'MFSK128L']) {
    modem.configure({ submode: sub });
    check(modem.canPicture() === MFSK_PICS.includes(sub), `${sub}: fldigi ${MFSK_PICS.includes(sub) ? 'sends' : 'sends no'} pictures (CAP_IMG)`);
  }
  modem.configure({ submode: 'MFSK8' });
  check(modem.pictureStart({ rgb: testPicture(59, 74), w: 59, h: 74 }) === 0, 'MFSK8: no picture over');
  const t0 = performance.now();
  for (const c of LONG ? everything(MFSK_PICS, [8, 4, 2]) : MFSK_QUICK)
    runCase(modem, c, { grey: greyMfsk, header: mfskHeader, airtime: mfskAirtime, squelchLevel: 20, speedName: `X${8 / c[4]}` });
  console.log(`  (${timed(t0)} s)`);
}

if (!existsSync(thorPath)) {
  console.log(`THOR pictures through the modem: skipped (no ${thorPath}; build it with modem/modes/thor/build.sh)`);
} else {
  console.log(`THOR pictures through fldigi's modem, at S/N ${SNR} dB in 2500 Hz${LONG ? ' (--long: every submode and size)' : ''}`);
  const modem = new ThorModem(await (await import(pathToFileURL(thorPath).href)).default());
  for (const sub of ['thor-4', 'thor-5', 'thor-8', 'thor-11', 'thor-16', 'thor-22', 'thor-25', 'thor-32', 'thor-44', 'thor-56', 'dominoex-16']) {
    modem.configure({ submode: sub });
    check(modem.canPicture() === THOR_PICS.includes(sub), `${sub}: ${THOR_PICS.includes(sub) ? 'sends' : 'sends no'} pictures`);
  }
  modem.configure({ submode: 'thor-16' });
  check(modem.pictureStart({ rgb: testPicture(100, 100), w: 100, h: 100 }) === 0, 'THOR: only fldigi\'s sizes');
  const t0 = performance.now();
  for (const c of LONG ? everything(THOR_PICS, [8]) : THOR_QUICK)
    runCase(modem, c, { grey: greyThor, header: thorHeader, airtime: thorAirtime, squelchLevel: 30, retry: true });
  console.log(`  (${timed(t0)} s)`);
  // Picture headers at the panel's squelch (30), many noise runs. Two of fldigi's own behaviours
  // used to lose them: (1) its squelch drops what it hears until its signal metric (which rises
  // over about a second) passes the level, and THOR 32's header follows a short preamble; (2)
  // THOR 44 flushes only 4 idle characters after the header, so its last characters left the
  // decoder in the silence before the sync tone, where noise garbled them. Now our receiver
  // decodes under the squelch and lets a header through (fldigi_shim.cpp), and our over has idle
  // NULs before the header (THOR 32, 44, 56) and after it (THOR 44; HEADER_PADS). Before (fldigi's
  // squelch and over, 40 runs, 59 x 74 grey): THOR 32 33/40 at 20 dB, 28/40 at 10 dB; THOR 44
  // 21/40 and 14/40, 0/40 at 0 dB. fldigi's over still reaches our receiver; THOR 44's lost tail
  // can only be fixed by the sender, so that one is printed, not checked.
  {
    const N = LONG ? 40 : 10, SNRS = LONG ? [20, 10, 0] : [20, 5];
    const t1 = performance.now();
    const pictures = (sub, snr, fldigiHeader) => {
      modem.configure({ submode: sub, squelch: true, squelchLevel: 30 });
      let ok = 0;
      for (let s = 1; s <= N; s++) {
        seed = 7919 * s;
        if (roundTrip(modem, { rgb: pictureOf(59, 74), w: 59, h: 74, color: false, snr, fldigiHeader }).last?.done) ok++;
      }
      return ok;
    };
    for (const sub of ['thor-32', 'thor-44'])
      for (const snr of SNRS) {
        const ours = pictures(sub, snr, false), theirs = pictures(sub, snr, true);
        check(ours >= N - 1 && (sub === 'thor-44' || theirs >= N - 1),
          `${sub} 59x74 grey at ${snr} dB, squelch 30: ${ours}/${N} pictures from our over, ${theirs}/${N} from fldigi's (its header unpadded)`);
      }
    console.log(`  (${timed(t1)} s)`);
  }
  // The squelch still keeps noise out of the text, and lets a signal's text through.
  {
    modem.configure({ submode: 'thor-32', squelch: true, squelchLevel: 30 });
    modem.reset();
    let noise = '';
    seed = 3;
    const block = new Float32Array(4800);
    for (let i = 0; i < 50; i++) { for (let k = 0; k < 4800; k++) block[k] = 0.05 * gauss(); noise += modem.push(block).text; }
    modem.configure({ submode: 'thor-32', squelch: false });
    modem.reset();
    let open = '';
    for (let i = 0; i < 50; i++) { for (let k = 0; k < 4800; k++) block[k] = 0.05 * gauss(); open += modem.push(block).text; }
    check(noise.trim() === '' && open.trim().length > 5, `thor-32, 5 s of noise: nothing printed at squelch 30 (${JSON.stringify(noise)}), ${open.length} characters with the squelch off`);
    modem.configure({ submode: 'thor-32', squelch: true, squelchLevel: 30 });
    const { pcm } = modem.encode('K1ABC de N0XYZ pse k\n', 1500);
    modem.reset();
    let text = '';
    const sig = Float32Array.from(pcm, (v) => 0.25 * v / 32768);
    for (let i = 0; i < sig.length + 48000; i += 4800) {
      for (let k = 0; k < 4800; k++) block[k] = (sig[i + k] || 0) + 0.002 * gauss();
      text += modem.push(block).text;
    }
    check(text.includes('K1ABC de N0XYZ pse k'), `thor-32 text at squelch 30: ${JSON.stringify(text.trim())}`);
  }

  // Our avatar, as fldigi sends it ("pic%A", then 59 x 74 in colour): received as the other
  // station's avatar (avatar set), not as a picture, in each submode that sends pictures.
  console.log('THOR avatars (fldigi\'s "pic%A")');
  const face = pictureOf(59, 74);
  for (const sub of THOR_PICS) {
    modem.configure({ submode: sub, squelch: true, squelchLevel: 30 });
    let r, lost = 0;
    for (let run = 0; run < 3; run++) {
      seed = 500 + 1000 * run + THOR_PICS.indexOf(sub);
      r = roundTrip(modem, { rgb: face, w: 59, h: 74, color: true, snr: SNR, avatar: true });
      if (r.last) break;
      lost++;
    }
    const air = thorAirtime(AVATAR, sub), db = psnr(r.page, face);
    check(Math.abs(r.seconds - air) < 1 && r.text.includes(AVATAR_HEADER.trim()), `${sub} avatar: ${r.seconds.toFixed(1)} s (pictureAirtime ${air.toFixed(1)}), header ${r.text.includes(AVATAR_HEADER.trim()) ? 'heard' : 'missing'}${lost ? `, header lost in ${lost} run${lost > 1 ? 's' : ''} first` : ''}`);
    check(r.last?.avatar && r.last.done && r.last.w === 59 && r.last.h === 74 && r.last.color && db >= (sub === 'thor-11' ? 16 : 20),
      `${sub} avatar: received as their avatar, whole (${r.last?.rows} rows), PSNR ${db.toFixed(1)} dB`);
  }
  modem.configure({ submode: 'thor-16' });
  check(modem.pictureStart({ rgb: testPicture(120, 150), w: 120, h: 150, avatar: true }) === 0, 'an avatar is 59x74 only');
  modem.configure({ submode: 'thor-25' });
  check(modem.pictureStart({ rgb: face, w: 59, h: 74, avatar: true }) === 0, 'no avatar in THOR 25 (as no pictures)');
}

if (table.length) {
  console.log('PSNR by case');
  for (const [what, db, lost] of table) console.log(`  ${what.padEnd(32)} ${db.toFixed(1)} dB${lost ? ` (header lost in ${lost} run${lost > 1 ? 's' : ''} first)` : ''}`);
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
