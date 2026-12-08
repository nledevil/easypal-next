// Pictures in MFSK and THOR:  node web/test/kbd-pictures.test.mjs [path/to/mfsk.mjs] [path/to/thor.mjs]
// Checks the helpers (fldigi's sizes and headers, the airtime, who sent it, the file name), then,
// if the modems have been built (modem/build-wasm/mfsk.mjs and thor.mjs, or the paths given),
// sends a small picture through fldigi's MFSK and THOR picture code (modes/mfsk/mfsk-core.js and
// modes/thor/thor-core.js, as the workers run them), adds white noise at a moderate S/N, decodes it
// in 100 ms blocks and compares the pixels (PSNR); and that the rows the page gets as they come
// (PictureFeed) add up to the picture. Without a build that part is skipped (CI's web tests run
// before the modems are built; its build job runs this file again with them).
import { existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { PICTURE_SIZES, sizeIndex, rgbOf, greyMfsk, greyThor, pictureName, senderCall, psnr } from '../modes/keyboard/pictures-core.js';
import { MfskModem, PICTURE_SUBMODES as MFSK_PICS, pictureHeader as mfskHeader, pictureAirtime as mfskAirtime, canSendPicture as mfskCan } from '../modes/mfsk/mfsk-core.js';
import { ThorModem, PICTURE_SUBMODES as THOR_PICS, pictureHeader as thorHeader, pictureAirtime as thorAirtime, canSendPicture as thorCan } from '../modes/thor/thor-core.js';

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
function roundTrip(modem, { rgb, w, h, color, spp, snr, hz = 1500 }) {
  const samples = modem.pictureStart({ rgb, w, h, color, spp, hz });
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
const mfskPath = process.argv[2] || join(here, '../../modem/build-wasm/mfsk.mjs');
const thorPath = process.argv[3] || join(here, '../../modem/build-wasm/thor.mjs');

if (!existsSync(mfskPath)) {
  console.log(`MFSK pictures through the modem: skipped (no ${mfskPath}; build it with modem/modes/mfsk/build.sh)`);
} else {
  console.log('MFSK pictures through fldigi\'s modem, at S/N 20 dB in 2500 Hz');
  const modem = new MfskModem(await (await import(pathToFileURL(mfskPath).href)).default());
  for (const sub of ['MFSK8', 'MFSK16', 'MFSK32', 'MFSK64', 'MFSK128', 'MFSK64L']) {
    modem.configure({ submode: sub });
    check(modem.canPicture() === MFSK_PICS.includes(sub), `${sub}: fldigi ${MFSK_PICS.includes(sub) ? 'sends' : 'sends no'} pictures (CAP_IMG)`);
  }
  modem.configure({ submode: 'MFSK8' });
  check(modem.pictureStart({ rgb: testPicture(59, 74), w: 59, h: 74 }) === 0, 'MFSK8: no picture over');
  const W = 59, H = 74, rgb = testPicture(W, H);
  for (const [sub, color, spp, min] of [['MFSK16', true, 8, 24], ['MFSK16', false, 8, 26], ['MFSK32', true, 4, 20]]) {
    modem.configure({ submode: sub, squelch: true, squelchLevel: 20 });
    const r = roundTrip(modem, { rgb, w: W, h: H, color, spp, snr: 20 });
    const want = color ? rgb : greyed(rgb, greyMfsk);
    const db = psnr(r.page, want);
    const what = `${sub} ${W}x${H} ${color ? 'colour' : 'grey'} X${8 / spp}`;
    check(Math.abs(r.seconds - mfskAirtime({ w: W, h: H, color, spp }, sub)) < 1, `${what}: ${r.seconds.toFixed(1)} s on the air, as pictureAirtime says (${mfskAirtime({ w: W, h: H, color, spp }, sub).toFixed(1)} s)`);
    check(r.text.includes(mfskHeader({ w: W, h: H, color, spp }).trim()), `${what}: the header prints: ${JSON.stringify(r.text.trim())}`);
    check(r.last && r.last.done && !r.last.cut && r.last.w === W && r.last.h === H && r.last.rows === H && r.last.color === color, `${what}: received whole, ${color ? 'in colour' : 'grey'}`);
    check(r.updates > 5 && r.firstRowsAt < r.seconds * 0.5, `${what}: drawn as it comes (${r.updates} updates, the first rows after ${r.firstRowsAt?.toFixed(1)} s)`);
    check(db >= min, `${what}: PSNR ${db.toFixed(1)} dB (at least ${min})`);
  }
}

if (!existsSync(thorPath)) {
  console.log(`THOR pictures through the modem: skipped (no ${thorPath}; build it with modem/modes/thor/build.sh)`);
} else {
  console.log('THOR pictures through fldigi\'s modem, at S/N 20 dB in 2500 Hz');
  const modem = new ThorModem(await (await import(pathToFileURL(thorPath).href)).default());
  for (const sub of ['thor-8', 'thor-11', 'thor-16', 'thor-22', 'thor-25', 'thor-32', 'thor-44', 'thor-56', 'dominoex-16']) {
    modem.configure({ submode: sub });
    check(modem.canPicture() === THOR_PICS.includes(sub), `${sub}: ${THOR_PICS.includes(sub) ? 'sends' : 'sends no'} pictures`);
  }
  modem.configure({ submode: 'thor-16' });
  check(modem.pictureStart({ rgb: testPicture(100, 100), w: 100, h: 100 }) === 0, 'THOR: only fldigi\'s sizes');
  const W = 59, H = 74, rgb = testPicture(W, H);
  for (const [sub, color, min] of [['thor-16', true, 24], ['thor-16', false, 26], ['thor-22', true, 22], ['thor-44', false, 22]]) {
    modem.configure({ submode: sub, squelch: true, squelchLevel: 30 });
    const r = roundTrip(modem, { rgb, w: W, h: H, color, snr: 20 });
    const want = color ? rgb : greyed(rgb, greyThor);
    const db = psnr(r.page, want);
    const what = `${sub} ${W}x${H} ${color ? 'colour' : 'grey'}`;
    check(Math.abs(r.seconds - thorAirtime({ w: W, h: H, color }, sub)) < 1, `${what}: ${r.seconds.toFixed(1)} s on the air, as pictureAirtime says (${thorAirtime({ w: W, h: H, color }, sub).toFixed(1)} s)`);
    check(r.text.includes(thorHeader({ w: W, h: H, color }).trim()), `${what}: the header prints: ${JSON.stringify(r.text.trim().slice(0, 30))}`);
    check(r.last && r.last.done && !r.last.cut && r.last.w === W && r.last.h === H && r.last.rows === H && r.last.color === color, `${what}: received whole, ${color ? 'in colour' : 'grey'}`);
    check(r.updates > 3, `${what}: drawn as it comes (${r.updates} updates)`);
    check(db >= min, `${what}: PSNR ${db.toFixed(1)} dB (at least ${min}), lined up on the sync tone`);
  }
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
