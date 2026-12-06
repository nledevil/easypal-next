// Draws the app icons into web/icons/: a HamDRM signal as it looks on a spectrum display, a
// flat-topped block of carriers with brighter pilots, on the page's dark background.
//   node scripts/make-icons.mjs
// Writes icon.svg, icon-192.png, icon-512.png and icon-maskable-512.png (full-bleed, for Android).
// No dependencies: shapes are rasterised here, 4x4 supersampled, and written with zlib.
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'web', 'icons');
const BG = '#0e1117', CARRIER = '#4493f8', PILOT = '#7ee787', FLOOR = '#30363d';

// Everything in a 512 x 512 box.
function shapes(maskable) {
  const s = [];
  // Maskable icons get cropped to a circle of 80% of the box, so the drawing shrinks into it.
  const k = maskable ? 0.78 : 1, o = 256 * (1 - k);
  const rect = (x, y, w, h, fill, r = 0) => s.push({ x: o + x * k, y: o + y * k, w: w * k, h: h * k, r: r * k, fill });
  if (!maskable) s.push({ x: 0, y: 0, w: 512, h: 512, r: 96, fill: BG });
  else s.push({ x: 0, y: 0, w: 512, h: 512, r: 0, fill: BG });
  const base = 372;
  for (let x = 72; x < 440; x += 12) rect(x, base - 14 - ((x * 37) % 11), 6, 14 + ((x * 37) % 11), FLOOR, 2);   // noise floor
  const n = 21, x0 = 116, step = 14;
  for (let i = 0; i < n; i++) {
    const edge = Math.min(i, n - 1 - i);
    const h = edge === 0 ? 150 : edge === 1 ? 196 : 212 - ((i * 7) % 5) * 3;
    rect(x0 + i * step, base - h, 9, h, i % 5 === 2 ? PILOT : CARRIER, 3);
  }
  rect(72, base, 368, 6, CARRIER, 3);   // baseline
  return s;
}

function svg() {
  const body = shapes(false).map((r) => `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="${r.r}" fill="${r.fill}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${body}</svg>\n`;
}

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
function inRounded(px, py, r) {
  if (px < r.x || py < r.y || px >= r.x + r.w || py >= r.y + r.h) return false;
  const rr = Math.min(r.r, r.w / 2, r.h / 2);
  const cx = Math.min(Math.max(px, r.x + rr), r.x + r.w - rr), cy = Math.min(Math.max(py, r.y + rr), r.y + r.h - rr);
  return (px - cx) ** 2 + (py - cy) ** 2 <= rr * rr;
}

function png(size, maskable) {
  const list = shapes(maskable).map((r) => ({ ...r, c: rgb(r.fill) }));
  const SS = 4, scale = 512 / size;
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;   // filter: none
    for (let x = 0; x < size; x++) {
      let R = 0, G = 0, B = 0, A = 0;
      for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
        const px = (x + (sx + 0.5) / SS) * scale, py = (y + (sy + 0.5) / SS) * scale;
        let c = null;
        for (const r of list) if (inRounded(px, py, r)) c = r.c;   // last one on top
        if (c) { R += c[0]; G += c[1]; B += c[2]; A += 255; }
      }
      const n = SS * SS, i = y * (size * 4 + 1) + 1 + x * 4;
      // Colours are premultiplied by coverage while summing; undo that for straight alpha.
      const a = A / n;
      raw[i] = a ? Math.round(R / (A / 255)) : 0; raw[i + 1] = a ? Math.round(G / (A / 255)) : 0;
      raw[i + 2] = a ? Math.round(B / (A / 255)) : 0; raw[i + 3] = Math.round(a);
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;   // 8-bit RGBA
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'icon.svg'), svg());
writeFileSync(join(out, 'icon-192.png'), png(192, false));
writeFileSync(join(out, 'icon-512.png'), png(512, false));
writeFileSync(join(out, 'icon-maskable-512.png'), png(512, true));
console.log('icons written to', out);
