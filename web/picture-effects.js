// Effects and colour adjustment for a picture to transmit (EasyPal's "Color Adjust" and "Effects"
// on the TX picture): brightness, contrast, saturation, gamma, colour balance, hue, equalization,
// greyscale, invert, sharpen, rotate, flip and crop. Applied in picture.js before the picture is compressed. Pure: works on
// RGBA bytes, so the tests run in Node.
//   fx: {
//     brightness, contrast, saturation   -100..100 (0: unchanged)
//     gamma                              0.2..5 (1: unchanged; above 1 lightens the mid-tones)
//     red, green, blue                   -100..100: colour balance, added to that channel
//     hue                                -180..180 degrees around the colour wheel (0: unchanged;
//                                        120 turns red to green)
//     equalize                           boolean: histogram equalization of the lightness, keeping
//                                        each pixel's hue
//     sharpen                            0..100: unsharp mask (3x3 blur), 100 adds twice the detail
//     grey, invert                       booleans
//     rotate                             0, 90, 180 or 270 degrees clockwise
//     flipH, flipV                       booleans (mirror left-right, upside down)
//     crop: { left, top, right, bottom } % of the width or height taken off that side, 0..45
//   }

export const FX_PLAIN = Object.freeze({
  brightness: 0, contrast: 0, saturation: 0, gamma: 1, red: 0, green: 0, blue: 0,
  hue: 0, equalize: false, sharpen: 0, grey: false, invert: false, rotate: 0, flipH: false, flipV: false,
  crop: Object.freeze({ left: 0, top: 0, right: 0, bottom: 0 }),
});

export const plainFx = () => ({ ...FX_PLAIN, crop: { ...FX_PLAIN.crop } });

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// Colour changes (everything but sharpen and geometry) do nothing?
export function colourPlain(fx) {
  return !fx || (!fx.brightness && !fx.contrast && !fx.saturation && (fx.gamma ?? 1) === 1
    && !fx.red && !fx.green && !fx.blue && !fx.grey && !fx.invert && !(fx.hue % 360) && !fx.equalize);
}
// Sharpen does nothing?
export const sharpenPlain = (fx) => !fx || !(fx.sharpen > 0);
// Rotate, flip and crop do nothing?
export function geometryPlain(fx) {
  const c = fx?.crop || {};
  return !fx || (!(fx.rotate % 360) && !fx.flipH && !fx.flipV && !c.left && !c.top && !c.right && !c.bottom);
}
export const isPlain = (fx) => colourPlain(fx) && sharpenPlain(fx) && geometryPlain(fx);

// One lookup table per channel: balance, then brightness, contrast (about mid-grey), gamma, invert.
export function colourTables(fx) {
  const bright = (fx.brightness || 0) * 2.55;
  const c = clamp(fx.contrast || 0, -100, 100);
  const k = ((100 + c) / 100) ** 2;          // -100: flat grey, 0: unchanged, +100: 4x
  const inv = 1 / clamp(fx.gamma || 1, 0.05, 20);
  return [fx.red, fx.green, fx.blue].map((bal) => {
    const t = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) {
      let x = v + (bal || 0) * 1.28 + bright;
      x = (x - 127.5) * k + 127.5;
      x = 255 * (clamp(x, 0, 255) / 255) ** inv;
      if (fx.invert) x = 255 - x;
      t[v] = Math.round(x);
    }
    return t;
  });
}

const luma = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

// Histogram equalization of the lightness (luma), on RGBA bytes in place. Each pixel is scaled to
// its new lightness, keeping its hue; a colour that would go past white is moved towards grey of
// that lightness instead (same hue, less saturated). A picture of one flat lightness is left alone.
// -> data
export function equalize(data) {
  const n = data.length >> 2;
  const hist = new Float64Array(256);
  for (let i = 0; i < data.length; i += 4) hist[Math.round(luma(data[i], data[i + 1], data[i + 2]))]++;
  let lo = 0;
  while (lo < 255 && !hist[lo]) lo++;
  const first = hist[lo];
  if (first === n) return data;
  // map[y]: the new lightness of lightness y, the darkest at 0 and the lightest at 255.
  const map = new Float64Array(256);
  let cdf = 0;
  for (let y = 0; y < 256; y++) {
    cdf += hist[y];
    map[y] = y < lo ? 0 : ((cdf - first) / (n - first)) * 255;
  }
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const y = luma(r, g, b), to = map[Math.round(y)];
    if (y < 0.5) { data[i] = data[i + 1] = data[i + 2] = Math.round(to); continue; }
    const k = to / y;
    let r2 = r * k, g2 = g * k, b2 = b * k;
    const top = Math.max(r2, g2, b2);
    if (top > 255) {
      const t = (255 - to) / (top - to);
      r2 = to + (r2 - to) * t; g2 = to + (g2 - to) * t; b2 = to + (b2 - to) * t;
    }
    data[i] = Math.round(r2); data[i + 1] = Math.round(g2); data[i + 2] = Math.round(b2);
  }
  return data;
}

// Turn one colour's hue by turn sixths of the colour wheel (HSV: value and saturation kept).
// -> [r, g, b]
function turnHue(r, g, b, turn) {
  const v = Math.max(r, g, b), m = Math.min(r, g, b), c = v - m;
  if (!c) return [r, g, b];
  let h = v === r ? (g - b) / c : v === g ? (b - r) / c + 2 : (r - g) / c + 4;
  h = ((h + turn) % 6 + 6) % 6;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const s = Math.floor(h);
  const [r1, g1, b1] = s === 0 ? [c, x, 0] : s === 1 ? [x, c, 0] : s === 2 ? [0, c, x]
    : s === 3 ? [0, x, c] : s === 4 ? [x, 0, c] : [c, 0, x];
  return [Math.round(r1 + m), Math.round(g1 + m), Math.round(b1 + m)];
}

// Colour changes on RGBA bytes, in place (alpha untouched). Equalization acts first, then hue,
// saturation and greyscale, all on the picture's own colours, then the tables. -> data
export function applyColour(data, fx) {
  if (colourPlain(fx)) return data;
  if (fx.equalize) equalize(data);
  const turn = ((clamp(Number(fx.hue) || 0, -180, 180) / 60) % 6 + 6) % 6;
  const sat = fx.grey ? 0 : 1 + clamp(fx.saturation || 0, -100, 100) / 100;
  const [tr, tg, tb] = colourTables(fx);
  for (let i = 0; i < data.length; i += 4) {
    let r = data[i], g = data[i + 1], b = data[i + 2];
    if (turn) [r, g, b] = turnHue(r, g, b, turn);
    if (sat !== 1) {
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      r = clamp(Math.round(l + (r - l) * sat), 0, 255);
      g = clamp(Math.round(l + (g - l) * sat), 0, 255);
      b = clamp(Math.round(l + (b - l) * sat), 0, 255);
    }
    data[i] = tr[r]; data[i + 1] = tg[g]; data[i + 2] = tb[b];
  }
  return data;
}

// Unsharp mask on RGBA bytes, in place (alpha untouched): each channel gets amount/50 times its
// difference from a 3x3 blur (weights 1 2 1, edges repeated) added, so a flat area is unchanged and
// an edge gets steeper. amount 0..100. -> data
export function sharpen(data, width, height, amount) {
  const k = clamp(Number(amount) || 0, 0, 100) / 50;
  if (!k || width < 1 || height < 1) return data;
  const src = Uint8ClampedArray.from(data);
  const row = width * 4;
  for (let y = 0; y < height; y++) {
    const up = (y > 0 ? y - 1 : y) * row, mid = y * row, down = (y < height - 1 ? y + 1 : y) * row;
    for (let x = 0; x < width; x++) {
      const l = (x > 0 ? x - 1 : x) * 4, c = x * 4, r = (x < width - 1 ? x + 1 : x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const sum = src[up + l + ch] + 2 * src[up + c + ch] + src[up + r + ch]
          + 2 * src[mid + l + ch] + 4 * src[mid + c + ch] + 2 * src[mid + r + ch]
          + src[down + l + ch] + 2 * src[down + c + ch] + src[down + r + ch];
        const v = src[mid + c + ch];
        const diff = 16 * v - sum;
        if (diff) data[mid + c + ch] = Math.round(v + (k * diff) / 16);
      }
    }
  }
  return data;
}

// The part of a width x height picture that the crop keeps, in whole pixels (at least 1x1).
// -> { x, y, width, height }
export function cropRect(width, height, crop) {
  const pct = (v) => clamp(Number(v) || 0, 0, 45) / 100;
  const x = Math.round(width * pct(crop?.left)), y = Math.round(height * pct(crop?.top));
  const x2 = Math.max(x + 1, Math.round(width * (1 - pct(crop?.right))));
  const y2 = Math.max(y + 1, Math.round(height * (1 - pct(crop?.bottom))));
  return { x, y, width: Math.min(width, x2) - x, height: Math.min(height, y2) - y };
}

// Rotate (clockwise, in quarter turns), then flip. -> { data, width, height } (new arrays; the
// input is returned as it is when there is nothing to do)
export function orient(data, width, height, fx) {
  const turns = ((Math.round((fx?.rotate || 0) / 90) % 4) + 4) % 4;
  if (!turns && !fx?.flipH && !fx?.flipV) return { data, width, height };
  const w = turns % 2 ? height : width, h = turns % 2 ? width : height;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // (x, y) in the output, flipped back, then turned back to the source pixel.
      const fx2 = fx.flipH ? w - 1 - x : x, fy2 = fx.flipV ? h - 1 - y : y;
      let sx, sy;
      if (turns === 0) { sx = fx2; sy = fy2; }
      else if (turns === 1) { sx = fy2; sy = height - 1 - fx2; }
      else if (turns === 2) { sx = width - 1 - fx2; sy = height - 1 - fy2; }
      else { sx = width - 1 - fy2; sy = fx2; }
      const s = (sy * width + sx) * 4, d = (y * w + x) * 4;
      out[d] = data[s]; out[d + 1] = data[s + 1]; out[d + 2] = data[s + 2]; out[d + 3] = data[s + 3];
    }
  }
  return { data: out, width: w, height: h };
}

// A short description of what is on, for the Transmit panel ("" when nothing).
export function describeFx(fx) {
  if (!fx || isPlain(fx)) return '';
  const parts = [];
  const num = (v, name) => { if (v) parts.push(`${name} ${v > 0 ? '+' : ''}${v}`); };
  num(fx.brightness, 'brightness'); num(fx.contrast, 'contrast'); num(fx.saturation, 'saturation');
  if ((fx.gamma ?? 1) !== 1) parts.push(`gamma ${fx.gamma}`);
  if (fx.red || fx.green || fx.blue) parts.push('colour balance');
  if (fx.hue % 360) parts.push(`hue ${fx.hue > 0 ? '+' : ''}${fx.hue}°`);
  if (fx.equalize) parts.push('equalized');
  if (fx.sharpen > 0) parts.push(`sharpen ${fx.sharpen}`);
  if (fx.grey) parts.push('greyscale');
  if (fx.invert) parts.push('inverted');
  if (fx.rotate % 360) parts.push(`turned ${fx.rotate}°`);
  if (fx.flipH) parts.push('mirrored');
  if (fx.flipV) parts.push('flipped');
  const c = fx.crop || {};
  if (c.left || c.top || c.right || c.bottom) parts.push('cropped');
  return parts.join(', ');
}
