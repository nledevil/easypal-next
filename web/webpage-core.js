// The station's web page of received pictures (EasyPal's "Allow FTP Auto-Upload of your received
// pictures" and "Upload my Web NOW"), without the page: which pictures go up, their names on the
// server and the index.html that shows them. webpage.js uploads them; test/webpage.test.mjs checks them.
// Our own simple page, not EasyPal's (which uploaded Image1..ImageN for the station's own HTML).

// Every picture of ours on the server starts with this: the relay prunes only these (hybrid-relay.mjs).
export const WEB_PREFIX = 'epn-';
const IMAGE_EXT = /\.(jpe?g|png|gif|bmp|webp)$/i;

// Text into HTML: element content and attribute values alike.
export const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const isHybridPicture = (rec) => !!rec.hybrid || /^\.?de_/.test(rec.name || '');

// A picture a browser can show: an image file, or a JPEG 2000 picture with its PNG preview.
export const webShowable = (rec) => !!rec.preview || IMAGE_EXT.test(rec.name || '');

// The newest `keep` pictures to put on the page, newest first. Self-test pictures never go up;
// hybrid ones (fetched from someone's FTP server) not with skipHybrid ("Do NOT upload Hybrid pics").
export function pickPictures(records, { keep = 10, skipHybrid = false } = {}) {
  return records
    .filter((r) => webShowable(r) && r.source !== 'selftest' && !(skipHybrid && isHybridPicture(r)))
    .sort((a, b) => b.time - a.time)
    .slice(0, Math.max(1, Math.min(50, Math.round(keep) || 10)));
}

const stamp = (t) => new Date(t).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');

// The relay takes requests of up to 4 MB (hybrid-relay.mjs MAX_BODY), and a picture goes in it
// as base64 in JSON: 4 bytes for every 3, plus the server, login and name. A picture of up to
// PICTURE_BUDGET bytes (about 2.95 MB) always fits, with 64 KB to spare for the rest.
export const RELAY_LIMIT = 4 * 1024 * 1024;
export const base64Length = (bytes) => 4 * Math.ceil(bytes / 3);
export const PICTURE_BUDGET = Math.floor((RELAY_LIMIT - 64 * 1024) / 4) * 3;
export const fitsRelay = (bytes, budget = PICTURE_BUDGET) => bytes <= budget;

// The bytes that go up for a record: the PNG preview of a JPEG 2000 picture, else the file.
const sizeOf = (b) => (b == null ? 0 : b.size ?? b.byteLength ?? b.length ?? 0);
export const pictureSize = (rec) => sizeOf(rec.preview || rec.data);

// width × height scaled so the long side is at most maxSide (never enlarged), aspect kept.
export function scaledSize(width, height, maxSide) {
  const k = Math.min(1, maxSide / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

// The JPEG encodings to try, best first, for a picture too big to go up as it is: its own size
// (a weather fax stays readable), then the long side capped at 1600, 1200 and 800 px, each at
// quality 0.85, 0.7 and 0.55.
export const FIT_SIDES = [1600, 1200, 800];
export const FIT_QUALITIES = [0.85, 0.7, 0.55];
export function fitLadder(width, height, { sides = FIT_SIDES, qualities = FIT_QUALITIES } = {}) {
  const steps = [];
  const seen = new Set();
  for (const side of [Math.max(width, height), ...sides]) {
    const size = scaledSize(width, height, side);
    const key = `${size.width}x${size.height}`;
    if (seen.has(key)) continue;
    seen.add(key);
    for (const quality of qualities) steps.push({ ...size, type: 'image/jpeg', quality });
  }
  return steps;
}

const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

// Makes a picture fit the relay. Pure: encode(step) -> Promise<Blob or bytes> does the
// canvas work (webpage.js). A picture that fits goes up unchanged ({ blob: null }): PNG stays
// PNG. Otherwise the first step of fitLadder whose JPEG fits; when the best quality at a size
// is more than twice the budget, the lower qualities there are skipped. Throws, saying why,
// when even the smallest does not fit.
export async function fitPicture({ size, width, height }, encode, { budget = PICTURE_BUDGET, ...ladder } = {}) {
  if (fitsRelay(size, budget)) return { blob: null, step: null };
  if (!(width > 0 && height > 0)) throw new Error(`${mb(size)}, too big for the relay (${mb(budget)} at most), and it could not be read to make it smaller`);
  let last = null;
  let skipSide = null;
  for (const step of fitLadder(width, height, ladder)) {
    const side = Math.max(step.width, step.height);
    if (side === skipSide) continue;
    const blob = await encode(step);
    last = { step, size: sizeOf(blob) };
    if (fitsRelay(last.size, budget)) return { blob, step };
    if (last.size > 2 * budget) skipSide = side;
  }
  throw new Error(`${mb(size)}, and still ${mb(last.size)} at ${last.step.width}×${last.step.height} as JPEG: too big for the relay (${mb(budget)} at most)`);
}

// The picture's name on the server: "epn-20261208-101500-photo.png", safe for any FTP server and URL.
// A JPEG 2000 picture goes up as its PNG preview, and a picture too big for the relay as a JPEG
// (fitPicture), so its name follows from its size alone and the page can list pictures already up.
export function webFileName(rec, size = pictureSize(rec)) {
  const ext = !fitsRelay(size) ? 'jpg' : rec.preview ? 'png' : (rec.name.split('.').pop() || 'jpg').toLowerCase().replace('jpeg', 'jpg');
  const base = rec.name.replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^[_-]+|[_-]+$/g, '').slice(0, 60) || 'picture';
  return `${WEB_PREFIX}${stamp(rec.time)}-${base}.${ext}`;
}

const utc = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
const mhz = (hz) => (hz ? `${(hz / 1e6).toFixed(3)} MHz` : '');

// index.html: the station's callsign and its latest pictures, newest first, each with who sent it,
// when, the mode and the frequency. pictures: [{ file, name, callsign, time, mode, freqHz }]
export function buildIndex({ callsign = '', pictures = [], updated = Date.now() } = {}) {
  const call = escapeHtml(callsign || 'EasyPal Next');
  const items = pictures.map((p) => {
    const info = [p.callsign ? `de ${escapeHtml(p.callsign)}` : '', escapeHtml(utc(p.time)), escapeHtml(p.mode || ''), escapeHtml(mhz(p.freqHz))].filter(Boolean).join(' · ');
    const href = escapeHtml(encodeURIComponent(p.file));
    return `<figure><a href="${href}"><img src="${href}" alt="${escapeHtml(p.name)}" loading="lazy"></a>
<figcaption><b>${escapeHtml(p.name)}</b><br>${info}</figcaption></figure>`;
  }).join('\n');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="300">
<title>${call}: pictures received</title>
<style>
body { font: 15px/1.4 system-ui, sans-serif; margin: 0 auto; max-width: 1100px; padding: 16px; color: #222; background: #f6f6f4; }
h1 { margin: 0 0 4px; } p { color: #666; margin: 0 0 16px; }
.pics { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 14px; }
figure { margin: 0; background: #fff; border: 1px solid #ddd; border-radius: 6px; overflow: hidden; }
img { width: 100%; display: block; } figcaption { font-size: 13px; padding: 6px 8px; color: #555; word-break: break-word; }
figcaption b { color: #222; }
</style>
</head>
<body>
<h1>${call}</h1>
<p>Pictures received by ${call}, newest first. Updated ${escapeHtml(utc(updated))}.</p>
<div class="pics">
${items || '<p>Nothing received yet.</p>'}
</div>
<p><small>Made by EasyPal Next.</small></p>
</body>
</html>
`;
}
