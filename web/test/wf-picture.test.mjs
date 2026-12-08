// A picture in the waterfall (ops.js) and the TX picture's effects (picture-effects.js):
//   node web/test/wf-picture.test.mjs
import {
  SAMPLE_RATE, DRM_RMS, pictureGrid, wfLevel, wfPicturePlan, waterfallPicturePcm, WF_PIC_RANGE_DB,
} from '../ops.js';
import {
  plainFx, isPlain, colourPlain, geometryPlain, sharpenPlain, applyColour, colourTables, cropRect, orient, describeFx,
  sharpen, equalize,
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

console.log('Effects: hue, equalization, sharpen');
{
  const fx = (o) => ({ ...plainFx(), ...o });
  const px = (r, g, b) => new Uint8ClampedArray([r, g, b, 200]);
  // A 16 x 12 picture of pseudo-random colours with a gradient, alpha varying.
  const W = 16, H = 12;
  const photo = new Uint8ClampedArray(W * H * 4);
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) >>> 24;
  for (let i = 0; i < W * H; i++) photo.set([rnd(), (i * 3) & 255, rnd() >> 1, 100 + (i % 100)], i * 4);
  const sane = (d) => d.every((v) => Number.isInteger(v) && v >= 0 && v <= 255);
  const sameAlpha = (a, b) => a.every((v, i) => i % 4 !== 3 || v === b[i]);
  check(isPlain(fx({ hue: 0, equalize: false, sharpen: 0 })) && colourPlain(fx({ hue: 360 })), 'hue 0 (or 360), no equalization, sharpen 0: plain');
  check(!colourPlain(fx({ hue: 30 })) && !colourPlain(fx({ equalize: true })) && colourPlain(fx({ sharpen: 50 }))
    && !sharpenPlain(fx({ sharpen: 50 })) && !isPlain(fx({ sharpen: 50 })), 'hue and equalization are colour changes; sharpen is its own');
  // Neutral settings: byte-identical.
  const id1 = Uint8ClampedArray.from(photo);
  applyColour(id1, fx({ hue: 0, equalize: false }));
  sharpen(id1, W, H, 0);
  check(eq(id1, photo), 'neutral hue, equalization and sharpen: the bytes unchanged');

  // Hue.
  check(eq(applyColour(px(255, 0, 0), fx({ hue: 120 })), [0, 255, 0, 200]), 'hue +120: red becomes green');
  check(eq(applyColour(px(255, 0, 0), fx({ hue: -120 })), [0, 0, 255, 200]), 'hue -120: red becomes blue');
  check(eq(applyColour(px(0, 255, 0), fx({ hue: 120 })), [0, 0, 255, 200]), 'hue +120: green becomes blue');
  check(eq(applyColour(px(255, 0, 0), fx({ hue: 180 })), [0, 255, 255, 200]) && eq(applyColour(px(255, 0, 0), fx({ hue: -180 })), [0, 255, 255, 200]),
    'hue ±180: red becomes cyan');
  check(eq(applyColour(px(200, 120, 40), fx({ hue: 60 })), [120, 200, 40, 200]), 'hue +60: orange turns yellow-green, value and saturation kept');
  check(eq(applyColour(px(90, 90, 90), fx({ hue: 77 })), [90, 90, 90, 200]), 'hue: greys stay grey');
  const round = applyColour(applyColour(Uint8ClampedArray.from(photo), fx({ hue: 100 })), fx({ hue: -100 }));
  check(round.every((v, i) => Math.abs(v - photo[i]) <= 2) && sameAlpha(round, photo), 'hue +100 then -100: back within rounding, alpha kept');
  check(sane(applyColour(Uint8ClampedArray.from(photo), fx({ hue: 33 }))), 'hue: whole numbers 0..255');

  // Equalization: a low-contrast grey ramp spans 0..255, keeping its order.
  const ramp = new Uint8ClampedArray(41 * 4);
  for (let i = 0; i <= 40; i++) ramp.set([100 + i, 100 + i, 100 + i, 255], i * 4);
  equalize(ramp);
  const rv = Array.from({ length: 41 }, (_, i) => ramp[i * 4]);
  check(rv[0] === 0 && rv[40] === 255 && rv.every((v, i) => i === 0 || v > rv[i - 1]) && rv.every((v, i) => ramp[i * 4 + 1] === v && ramp[i * 4 + 2] === v),
    `equalization: a 100..140 grey ramp spans ${rv[0]}..${rv[40]}, still rising and grey`);
  check(Math.abs(rv[20] - 128) <= 4, `equalization: the ramp's middle lands mid-grey (${rv[20]})`);
  // Hue kept: a dim low-contrast picture of reds and blues.
  const dim = new Uint8ClampedArray(8 * 4);
  for (let i = 0; i < 8; i++) dim.set(i % 2 ? [40 + i * 4, 20 + i * 2, 20 + i * 2, 255] : [20 + i, 20 + i, 50 + i * 3, 255], i * 4);
  const hueOf = (r, g, b) => { const v = Math.max(r, g, b), c = v - Math.min(r, g, b); return !c ? -1 : v === r ? ((g - b) / c + 6) % 6 : v === g ? (b - r) / c + 2 : (r - g) / c + 4; };
  const dim2 = applyColour(Uint8ClampedArray.from(dim), fx({ equalize: true }));
  let worst = 0;
  for (let i = 0; i < 8; i++) {
    const a = hueOf(dim[i * 4], dim[i * 4 + 1], dim[i * 4 + 2]), b = hueOf(dim2[i * 4], dim2[i * 4 + 1], dim2[i * 4 + 2]);
    if (b < 0) continue;   // the darkest goes to black, which has no hue
    worst = Math.max(worst, Math.min(Math.abs(a - b), 6 - Math.abs(a - b)) * 60);
  }
  const lumas = (d) => Array.from({ length: d.length / 4 }, (_, i) => 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]);
  const l2 = lumas(dim2);
  check(worst < 6 && dim2.filter((v, i) => i % 4 === 0 && v > 0).length >= 7, `equalization keeps each colour's hue (worst ${worst.toFixed(1)}°)`);
  check(Math.max(...l2) - Math.min(...l2) > 200, `equalization: a dim picture now spans ${Math.min(...l2).toFixed(0)}..${Math.max(...l2).toFixed(0)} in lightness`);
  const bright = equalize(new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 255, 10, 10, 10, 255, 250, 250, 250, 255]));
  check(sane(bright), `equalization: colours that would pass white are held in range (${Array.from(bright).join(' ')})`);
  check(eq(equalize(new Uint8ClampedArray([70, 80, 90, 255, 70, 80, 90, 9])), [70, 80, 90, 255, 70, 80, 90, 9]), 'equalization: one flat colour is left alone');
  const eqPhoto = applyColour(Uint8ClampedArray.from(photo), fx({ equalize: true }));
  check(sane(eqPhoto) && sameAlpha(eqPhoto, photo), 'equalization: whole numbers 0..255, alpha kept');

  // Sharpen: a flat area stays, an edge gets steeper.
  const edge = (w, h) => {
    const d = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d.set(x < w / 2 ? [80, 80, 80, 255] : [160, 160, 160, 255], (y * w + x) * 4);
    return d;
  };
  const e = sharpen(edge(8, 4), 8, 4, 50);
  const rowv = Array.from({ length: 8 }, (_, x) => e[(1 * 8 + x) * 4]);
  check(eq(rowv.slice(0, 3), [80, 80, 80]) && eq(rowv.slice(5), [160, 160, 160]), `sharpen: flat areas unchanged (${rowv.join(' ')})`);
  check(rowv[3] < 80 && rowv[4] > 160, `sharpen 50: the edge overshoots both ways, more contrast (${rowv[3]} | ${rowv[4]})`);
  const e100 = sharpen(edge(8, 4), 8, 4, 100);
  check(e100[3 * 4] < rowv[3] && e100[4 * 4] > rowv[4], 'sharpen 100 more than 50');
  const flat = new Uint8ClampedArray(6 * 5 * 4).fill(123);
  check(eq(sharpen(Uint8ClampedArray.from(flat), 6, 5, 100), flat), 'sharpen: a flat picture is unchanged');
  const sp = sharpen(Uint8ClampedArray.from(photo), W, H, 100);
  check(sane(sp) && sameAlpha(sp, photo) && !eq(sp, photo), 'sharpen 100 on a busy picture: whole numbers 0..255, alpha kept');
  check(eq(sharpen(new Uint8ClampedArray([9, 8, 7, 6]), 1, 1, 100), [9, 8, 7, 6]), 'sharpen: a 1x1 picture');
  check(sane(sharpen(applyColour(Uint8ClampedArray.from(photo), fx({ hue: -45, equalize: true, contrast: 30 })), W, H, 70)), 'all three with other effects: in range');
  check(describeFx(fx({ hue: -30, equalize: true, sharpen: 40 })) === 'hue -30°, equalized, sharpen 40', 'described');
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
