// A picture in the waterfall (ops.js) and the TX picture's effects (picture-effects.js):
//   node web/test/wf-picture.test.mjs
import {
  SAMPLE_RATE, DRM_RMS, pictureGrid, wfLevel, wfPicturePlan, waterfallPicturePcm, WF_PIC_RANGE_DB,
} from '../ops.js';
import {
  plainFx, isPlain, colourPlain, geometryPlain, applyColour, colourTables, cropRect, orient, describeFx,
} from '../picture-effects.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const eq = (a, b) => JSON.stringify(Array.from(a)) === JSON.stringify(Array.from(b));

// An in-place radix-2 FFT (re, im: Float64Array of a power-of-2 length).
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}
// Power spectrum of pcm[from, from + n) with a Hann window. -> Float64Array of n/2 bins
function spectrum(pcm, from, n) {
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = (pcm[from + i] / 32768) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  fft(re, im);
  const p = new Float64Array(n / 2);
  for (let k = 0; k < n / 2; k++) p[k] = re[k] * re[k] + im[k] * im[k];
  return p;
}
const db = (p) => 10 * Math.log10(p + 1e-30);

// A picture with one pixel per cell: { rgba, width, height }, from brightness(x, y) 0..1.
function greyPicture(width, height, brightness) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = Math.round(brightness(x, y) * 255);
      rgba.set([v, v, v, 255], (y * width + x) * 4);
    }
  }
  return { rgba, width, height };
}

console.log('Picture to a grid of grey levels');
{
  // 4x2 picture, 2x1 grid: each cell averages 4 pixels; colour weighs as luminance.
  const rgba = new Uint8ClampedArray([
    255, 255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 255, 255, 0, 0, 255,
    0, 0, 0, 255, 0, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255,
  ]);
  const g = pictureGrid(rgba, 4, 2, 2, 1);
  check(g.width === 2 && g.height === 1, '2 x 1 grid');
  check(near(g.data[0], 0.5, 1e-6) && near(g.data[1], 0.299, 1e-3), `cell averages: ${g.data[0].toFixed(3)} (half white), ${g.data[1].toFixed(3)} (red)`);
  const up = pictureGrid(new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255]), 2, 1, 4, 2);
  check(eq(up.data, [0, 0, 1, 1, 0, 0, 1, 1]), 'a grid finer than the picture takes the nearest pixel');
  check(wfLevel(1) === 1 && wfLevel(0) === 0 && wfLevel(0.02) === 0, 'white full level, black off');
  check(near(20 * Math.log10(wfLevel(0.5)), -WF_PIC_RANGE_DB / 2, 1e-9), `mid-grey ${WF_PIC_RANGE_DB / 2} dB down (waterfalls show dB)`);
  check(wfLevel(0.25) < wfLevel(0.5) && wfLevel(0.5) < wfLevel(0.75), 'brighter is louder');
}

console.log('Plan');
{
  const p = wfPicturePlan({ widthHz: 1000, lines: 32, seconds: 3 });
  check(p.loHz === 1000 && p.hiHz === 2000 && p.cols === 51 && near(p.rowSeconds, 3 / 32, 1e-12), '1000 Hz centred on 1500: 1000-2000 Hz, 51 columns 20 Hz apart, 3 s / 32 lines');
  check(wfPicturePlan({ widthHz: 2500 }).cols === 126 && wfPicturePlan({ widthHz: 2500 }).loHz === 250, '2500 Hz: 250-2750 Hz, 126 columns');
  check(wfPicturePlan({ widthHz: 300 }).cols === 16, '300 Hz: 16 columns');
}

console.log('Synthesis, read back with an FFT row by row');
{
  // 51 columns (one per 20 Hz from 1000 to 2000 Hz) by 6 lines. Line y has a white band 5
  // columns wide that moves right line by line, every line a mid-grey band at columns 40-47, the
  // rest black.
  const W = 51, H = 6, white = (y) => [y * 6 + 1, y * 6 + 6];
  const pic = greyPicture(W, H, (x, y) => {
    const [a, b] = white(y);
    if (x >= a && x < b) return 1;
    return x >= 40 && x < 48 ? 0.5 : 0;
  });
  const rowSeconds = 0.8, seconds = H * rowSeconds;
  const pcm = waterfallPicturePcm(pic.rgba, W, H, { widthHz: 1000, lines: H, seconds });
  const n = Math.round(rowSeconds * SAMPLE_RATE);
  check(pcm.length === H * n, `${H} lines of ${rowSeconds} s`);
  let peak = 0, sum = 0;
  for (const v of pcm) { peak = Math.max(peak, Math.abs(v)); sum += (v / 32768) ** 2; }
  const rms = Math.sqrt(sum / pcm.length);
  check(peak < 32767 && rms <= DRM_RMS + 1e-3, `nothing clipped (peak ${peak}), average no louder than a picture (RMS ${rms.toFixed(3)})`);

  const N = 32768, hzPerBin = SAMPLE_RATE / N;   // 1.5 Hz bins: the columns are resolved
  const bin = (hz) => Math.round(hz / hzPerBin);
  const colHz = (c) => 1000 + 20 * c;
  // Average power over the bins of columns [a, b) (the middle of the band, away from its edges).
  const bandDb = (p, a, b) => {
    let s = 0, k0 = bin(colHz(a) + 5), k1 = bin(colHz(b - 1) - 5);
    for (let k = k0; k <= k1; k++) s += p[k];
    return db(s / (k1 - k0 + 1));
  };
  let orderOk = true, levelsOk = true, blackOk = true, spanOk = true;
  const notes = [];
  for (let j = 0; j < H; j++) {
    const y = H - 1 - j;                              // the bottom line goes out first
    const p = spectrum(pcm, j * n + (n - N) / 2, N);  // the middle of the sent line
    const bands = Array.from({ length: H }, (_, yy) => bandDb(p, ...white(yy)));
    const loudest = bands.indexOf(Math.max(...bands));
    if (loudest !== y) orderOk = false;
    const w = bands[y], grey = bandDb(p, 40, 48);
    if (!near(w - grey, WF_PIC_RANGE_DB / 2, 1.5)) levelsOk = false;
    // Black: the white bands of the other lines, and 300-600 Hz below and above the picture.
    for (let yy = 0; yy < H; yy++) if (yy !== y && bands[yy] > w - 25) blackOk = false;
    const outside = Math.max(bandDb(p, -30, -15), bandDb(p, 65, 80));
    if (outside > w - 40) spanOk = false;
    notes.push(`${(w - grey).toFixed(1)}`);
  }
  check(orderOk, 'each line\'s white band is where the picture has it, bottom line first');
  check(levelsOk, `mid-grey ${WF_PIC_RANGE_DB / 2} dB below white, ±1.5 dB (per line: ${notes.join(', ')} dB)`);
  check(blackOk, 'black stays at least 25 dB below white');
  check(spanOk, 'nothing within 40 dB of white outside 1000-2000 Hz');
  // On EasyPal Next's own waterfall (AnalyserNode: 8192 points, Blackman window, a row every
  // frame), a picture of one steady grey draws steady columns: neighbours don't beat into stripes.
  const flat = greyPicture(40, 32, () => 0.7);
  const steady = waterfallPicturePcm(flat.rgba, 40, 32, { widthHz: 1000, lines: 32, seconds: 3 });
  const levels = [];
  for (let s = 8192; s <= steady.length - 4800; s += 800) {
    let re = 0, im = 0;
    const w = (2 * Math.PI * 1500) / SAMPLE_RATE;
    for (let i = 0; i < 8192; i++) {
      const win = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / 8192) + 0.08 * Math.cos((4 * Math.PI * i) / 8192);
      const v = steady[s - 8192 + i] * win;
      re += v * Math.cos(w * i); im += v * Math.sin(w * i);
    }
    levels.push(db(re * re + im * im));
  }
  const swing = Math.max(...levels) - Math.min(...levels);
  check(swing < 1, `a steady grey stays steady on our waterfall: ${swing.toFixed(2)} dB swing at 1500 Hz (10 Hz columns: 7 dB stripes)`);
  const blank = waterfallPicturePcm(new Uint8ClampedArray(8 * 4 * 4).fill(0).map((v, i) => (i % 4 === 3 ? 255 : 0)), 8, 4, { lines: 4, seconds: 1 });
  check(blank.every((v) => v === 0), 'a black picture is silence');
}

console.log('Effects: colour');
{
  const px = (r, g, b) => new Uint8ClampedArray([r, g, b, 200]);
  const fx = (o) => ({ ...plainFx(), ...o });
  check(isPlain(plainFx()) && colourPlain(plainFx()) && geometryPlain(plainFx()), 'the plain settings change nothing');
  check(eq(applyColour(px(10, 20, 30), plainFx()), [10, 20, 30, 200]), 'plain: pixel unchanged');
  check(eq(applyColour(px(0, 100, 250), fx({ brightness: 100 })), [255, 255, 255, 200]), 'brightness +100: white, alpha kept');
  check(eq(applyColour(px(100, 100, 100), fx({ brightness: -20 })), [49, 49, 49, 200]), 'brightness -20: 51 levels down');
  check(eq(applyColour(px(0, 128, 255), fx({ contrast: -100 })), [128, 128, 128, 200]), 'contrast -100: flat mid-grey');
  const c = applyColour(px(100, 128, 160), fx({ contrast: 50 }));
  check(c[0] < 100 && c[2] > 160 && near(c[1], 128, 1), `contrast +50 spreads from mid-grey (${c[0]}, ${c[1]}, ${c[2]})`);
  check(eq(applyColour(px(64, 0, 255), fx({ gamma: 2 })), [128, 0, 255, 200]), 'gamma 2 lifts the mid-tones, keeps black and white');
  check(eq(applyColour(px(0, 100, 255), fx({ invert: true })), [255, 155, 0, 200]), 'invert');
  const grey = applyColour(px(255, 0, 0), fx({ grey: true }));
  check(grey[0] === 76 && grey[1] === 76 && grey[2] === 76, `greyscale: red becomes its luminance (${grey[0]})`);
  check(eq(applyColour(px(255, 0, 0), fx({ saturation: -100 })), grey), 'saturation -100 is greyscale');
  const sat = applyColour(px(150, 100, 100), fx({ saturation: 100 }));
  check(sat[0] > 150 && sat[1] < 100, `saturation +100: colours further from grey (${sat[0]}, ${sat[1]}, ${sat[2]})`);
  check(eq(applyColour(px(100, 100, 100), fx({ red: 50, blue: -50 })), [164, 100, 36, 200]), 'colour balance: red up, blue down, green kept');
  const t = colourTables(fx({ brightness: 10, contrast: 10, gamma: 1.4 }));
  check(t.every((tab) => tab.every((v, i) => i === 0 || v >= tab[i - 1])), 'brightness, contrast and gamma together keep the order of levels');
}

console.log('Effects: rotate, flip, crop');
{
  // 3 x 2, pixels numbered 1..6 in their red byte:  1 2 3 / 4 5 6
  const img = new Uint8ClampedArray(3 * 2 * 4);
  for (let i = 0; i < 6; i++) img.set([i + 1, 0, 0, 255], i * 4);
  const reds = (o) => Array.from({ length: o.width * o.height }, (_, i) => o.data[i * 4]);
  const turn = (deg, more = {}) => orient(img, 3, 2, { rotate: deg, ...more });
  check(turn(0).data === img, 'nothing to do: the same pixels back');
  const r90 = turn(90);
  check(r90.width === 2 && r90.height === 3 && eq(reds(r90), [4, 1, 5, 2, 6, 3]), '90° clockwise: 2 x 3, the left column on top');
  check(eq(reds(turn(180)), [6, 5, 4, 3, 2, 1]), '180°');
  check(eq(reds(turn(270)), [3, 6, 2, 5, 1, 4]), '270° (90° anticlockwise)');
  check(eq(reds(turn(0, { flipH: true })), [3, 2, 1, 6, 5, 4]), 'mirror left-right');
  check(eq(reds(turn(0, { flipV: true })), [4, 5, 6, 1, 2, 3]), 'upside down');
  check(eq(reds(turn(90, { flipH: true })), [1, 4, 2, 5, 3, 6]), 'turn, then mirror');
  const back = orient(r90.data, 2, 3, { rotate: 270 });
  check(back.width === 3 && eq(back.data, img), '90° then 270°: back as it was');
  check(eq(Object.values(cropRect(640, 480, { left: 10, top: 25, right: 10, bottom: 0 })), [64, 120, 512, 360]), 'crop 10 % each side, 25 % off the top');
  check(eq(Object.values(cropRect(100, 50, { left: 80, right: 80 })), [45, 0, 10, 50]), 'crop at most 45 % a side');
  check(eq(Object.values(cropRect(2, 2, null)), [0, 0, 2, 2]), 'no crop: the whole picture');
  check(!geometryPlain({ ...plainFx(), rotate: 90 }) && geometryPlain({ ...plainFx(), rotate: 360 }) && colourPlain({ ...plainFx(), flipH: true }),
    'geometry and colour are told apart');
  check(describeFx(plainFx()) === '' && describeFx({ ...plainFx(), contrast: 20, grey: true, rotate: 90, crop: { left: 5 } }) === 'contrast +20, greyscale, turned 90°, cropped',
    'a short description of what is on');
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
