// Prepares a picture for transmission: scale it down and compress it to a target size.
// EasyPal's own format is JPEG 2000, which looks much better than JPEG at the small sizes
// that suit HF (a 640x480 picture at 8-15 KB). Other files are sent unchanged.
import { cropRect, applyColour, sharpen, orient, isPlain } from './picture-effects.js';

const PICTURE = /^image\/(jpeg|png|gif|bmp|webp|avif)$/;

// File name for the header: short, plain ASCII, with the right extension.
export function airName(fileName, ext) {
  const base = fileName.replace(/\.[^.]*$/, '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '').slice(0, 20) || 'picture';
  return ext ? `${base}.${ext}` : base;
}

export function isPicture(file) {
  return PICTURE.test(file.type);
}

// ---------------------------------------------------------------- text on the picture
// EasyPal's "Add TX Text": a line or two drawn onto the picture before it is compressed.
// Template fields: {call}, {date} (UTC, 2026-12-03), {time} (UTC, 21:34Z), {freq} (14.233 MHz, if
// the radio reports it). -> lines to draw, empty ones dropped.
export function expandTemplate(template, { call = '', date = new Date(), freqHz = 0 } = {}) {
  const iso = date.toISOString();
  const values = {
    call, date: iso.slice(0, 10), time: iso.slice(11, 16) + 'Z',
    freq: freqHz ? `${(freqHz / 1e6).toFixed(3)} MHz` : '',
  };
  return template.replace(/\{(\w+)\}/g, (m, k) => (k in values ? values[k] : m))
    .split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 4);
}

// Font size that fits every line in maxWidth: start from wanted px and scale down.
// measure(text, px) -> width in px.
export function fitFontPx(lines, maxWidth, wantedPx, measure, minPx = 8) {
  let px = wantedPx;
  for (const line of lines) {
    const w = measure(line, px);
    if (w > maxWidth) px = Math.min(px, Math.floor((px * maxWidth) / w));
  }
  return Math.max(minPx, px);
}

// Word-wrap lines to maxWidth at px. -> wrapped lines (a single word wider than maxWidth stays whole).
export function wrapLines(lines, maxWidth, px, measure) {
  const out = [];
  for (const line of lines) {
    let cur = '';
    for (const word of line.split(' ')) {
      const next = cur ? `${cur} ${word}` : word;
      if (cur && measure(next, px) > maxWidth) { out.push(cur); cur = word; } else cur = next;
    }
    if (cur) out.push(cur);
  }
  return out;
}

// Long text wraps first; if it still takes more than maxLines, or one word is too wide, the size
// comes down. -> { lines, px }
export function layoutText(lines, maxWidth, wantedPx, measure, maxLines = 4) {
  let px = wantedPx, wrapped = wrapLines(lines, maxWidth, px, measure);
  while (wrapped.length > maxLines && px > 8) {
    px = Math.max(8, Math.floor(px * 0.9));
    wrapped = wrapLines(lines, maxWidth, px, measure);
  }
  if (wrapped.length > maxLines) wrapped = wrapped.slice(0, maxLines);
  return { lines: wrapped, px: fitFontPx(wrapped, maxWidth, px, measure) };
}

// overlay: { lines, position: 'top'|'bottom', color, style: 'band'|'outline', sizePct }
export function drawOverlay(g, width, height, overlay) {
  if (!overlay?.lines?.length) return;
  const font = (px) => `bold ${px}px system-ui, -apple-system, "Segoe UI", Arial, sans-serif`;
  const pad = Math.max(2, Math.round(width * 0.02));
  const measure = (t, px) => { g.font = font(px); return g.measureText(t).width; };
  const { lines, px } = layoutText(overlay.lines, width - 2 * pad, Math.max(8, Math.round((height * overlay.sizePct) / 100)), measure);
  const lineH = Math.round(px * 1.2);
  const block = lineH * lines.length + pad;
  const top = overlay.position === 'top' ? 0 : height - block;
  g.save();
  g.font = font(px);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  if (overlay.style === 'band') {
    g.fillStyle = 'rgba(0, 0, 0, 0.55)';
    g.fillRect(0, top, width, block);
  }
  lines.forEach((line, i) => {
    const y = top + pad / 2 + lineH * (i + 0.5);
    if (overlay.style !== 'band') {
      // An outline in the opposite shade keeps the text readable on any picture.
      g.lineJoin = 'round';
      g.lineWidth = Math.max(2, px / 8);
      g.strokeStyle = isLight(overlay.color) ? '#000' : '#fff';
      g.strokeText(line, width / 2, y);
    }
    g.fillStyle = overlay.color;
    g.fillText(line, width / 2, y);
  });
  g.restore();
}

function isLight(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  if (!m) return true;
  const [r, gr, b] = m.slice(1).map((h) => parseInt(h, 16));
  return 0.299 * r + 0.587 * gr + 0.114 * b > 140;
}

// The picture as it will be sent, on a canvas: cropped, scaled so its longer side is at most
// maxSide (0: keep), effects and colour adjustment applied (picture-effects.js), then the text.
// Also draws the effects dialog's live preview (with a small maxSide).
//   source: an ImageBitmap (or anything drawImage takes, with width and height)
//   opts: { maxSide, effects?, overlay? }   -> OffscreenCanvas
export function renderPicture(source, { maxSide = 0, effects = null, overlay = null } = {}) {
  const src = effects ? cropRect(source.width, source.height, effects.crop) : { x: 0, y: 0, width: source.width, height: source.height };
  const scale = maxSide > 0 ? Math.min(1, maxSide / Math.max(src.width, src.height)) : 1;
  let width = Math.max(1, Math.round(src.width * scale));
  let height = Math.max(1, Math.round(src.height * scale));
  let canvas = new OffscreenCanvas(width, height);
  let g = canvas.getContext('2d');
  g.fillStyle = '#fff';   // transparent PNGs: flatten onto white
  g.fillRect(0, 0, width, height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(source, src.x, src.y, src.width, src.height, 0, 0, width, height);
  if (effects && !isPlain(effects)) {
    const img = g.getImageData(0, 0, width, height);
    applyColour(img.data, effects);
    sharpen(img.data, width, height, effects.sharpen);
    const o = orient(img.data, width, height, effects);
    if (o.width !== width) {
      ({ width, height } = o);
      canvas = new OffscreenCanvas(width, height);
      g = canvas.getContext('2d');
    }
    g.putImageData(new ImageData(o.data, width, height), 0, 0);
  }
  drawOverlay(g, width, height, overlay);
  return canvas;
}

// opts: { format: 'jp2'|'jpeg'|'raw', maxSide (0 = keep), targetKb, overlay? (see drawOverlay),
//         effects? (picture-effects.js; null: none) }
// encodeJp2(rgba, w, h, maxBytes) -> Promise<Uint8Array>
// Returns { bytes: Uint8Array, name, width, height, previewBlob }
export async function preparePicture(file, opts, encodeJp2) {
  if (opts.format === 'raw' || !isPicture(file)) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const ext = (file.name.match(/\.([A-Za-z0-9]{1,5})$/) || [])[1]?.toLowerCase() || '';
    return { bytes, name: airName(file.name, ext), width: 0, height: 0, previewBlob: isPicture(file) ? file : null };
  }

  const bmp = await createImageBitmap(file);
  const canvas = renderPicture(bmp, opts);
  bmp.close();
  const { width, height } = canvas;
  const g = canvas.getContext('2d');
  const maxBytes = Math.max(1, opts.targetKb) * 1024;

  if (opts.format === 'jp2') {
    const rgba = g.getImageData(0, 0, width, height).data;
    const bytes = await encodeJp2(rgba, width, height, maxBytes);
    // Preview what the far end will see: the browser can't show JPEG 2000, so show the scaled
    // picture. (The receiving gallery decodes the real thing.)
    const previewBlob = await canvas.convertToBlob({ type: 'image/png' });
    return { bytes, name: airName(file.name, 'jp2'), width, height, previewBlob };
  }

  // JPEG: the browser's encoder has no size target, so search for the best quality that fits.
  let lo = 0.05, hi = 0.95, best = null;
  for (let i = 0; i < 7; i++) {
    const q = (lo + hi) / 2;
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: q });
    if (blob.size <= maxBytes) { best = blob; lo = q; } else { hi = q; }
  }
  best ??= await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.05 });
  return { bytes: new Uint8Array(await best.arrayBuffer()), name: airName(file.name, 'jpg'), width, height, previewBlob: best };
}
