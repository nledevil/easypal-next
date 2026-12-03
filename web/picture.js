// Prepares a picture for transmission: scale it down and compress it to a target size.
// EasyPal's own format is JPEG 2000, which looks much better than JPEG at the small sizes
// that suit HF (a 640x480 picture at 8-15 KB). Other files are sent unchanged.

const PICTURE = /^image\/(jpeg|png|gif|bmp|webp|avif)$/;

// File name for the header: short, plain ASCII, with the right extension.
export function airName(fileName, ext) {
  const base = fileName.replace(/\.[^.]*$/, '').normalize('NFKD').replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '').slice(0, 20) || 'picture';
  return ext ? `${base}.${ext}` : base;
}

export function isPicture(file) {
  return PICTURE.test(file.type);
}

// opts: { format: 'jp2'|'jpeg'|'raw', maxSide (0 = keep), targetKb }
// encodeJp2(rgba, w, h, maxBytes) -> Promise<Uint8Array>
// Returns { bytes: Uint8Array, name, width, height, previewBlob }
export async function preparePicture(file, opts, encodeJp2) {
  if (opts.format === 'raw' || !isPicture(file)) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const ext = (file.name.match(/\.([A-Za-z0-9]{1,5})$/) || [])[1]?.toLowerCase() || '';
    return { bytes, name: airName(file.name, ext), width: 0, height: 0, previewBlob: isPicture(file) ? file : null };
  }

  const bmp = await createImageBitmap(file);
  const scale = opts.maxSide > 0 ? Math.min(1, opts.maxSide / Math.max(bmp.width, bmp.height)) : 1;
  const width = Math.max(1, Math.round(bmp.width * scale));
  const height = Math.max(1, Math.round(bmp.height * scale));
  const canvas = new OffscreenCanvas(width, height);
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff';   // transparent PNGs: flatten onto white
  g.fillRect(0, 0, width, height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, width, height);
  bmp.close();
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
