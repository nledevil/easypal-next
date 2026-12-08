// The station's web page of received pictures (EasyPal's "Allow FTP Auto-Upload of your received
// pictures" and "Upload my Web NOW"), without the page: which pictures go up, their names on the
// server and the index.html that shows them. webpage.js uploads them; test/webpage.test.mjs checks them.
// Our own simple page, not EasyPal's (which uploaded Image1..ImageN for the station's own HTML).

// Every picture of ours on the server starts with this: the relay prunes only these (hybrid-relay.mjs).
export const WEB_PREFIX = 'epn-';
// The picture we last sent, always under this name (EasyPal's "Auto Force FTP Upload as TX1.jpg"),
// so any web page can show it. The relay accepts it besides index.html and epn- names; never pruned.
export const TX1_NAME = 'TX1.jpg';
// Thumbnails on the index: JPEG, long side THUMB_SIDE px, named after their picture.
export const THUMB_SIDE = 320;   // about the width of a picture on the index
export const THUMB_QUALITY = 0.7;
// A picture's name never has a dot before its extension (webFileName), so ".thumb.jpg" can't clash.
export const thumbName = (file) => file.replace(/\.[^.]*$/, '') + '.thumb.jpg';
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
// PNG; with force (a tagged picture, TX1.jpg) it is always encoded as JPEG. Otherwise the first
// step of fitLadder whose JPEG fits; when the best quality at a size is more than twice the
// budget, the lower qualities there are skipped. Throws, saying why,
// when even the smallest does not fit.
export async function fitPicture({ size, width, height }, encode, { budget = PICTURE_BUDGET, force = false, ...ladder } = {}) {
  if (!force && fitsRelay(size, budget)) return { blob: null, step: null };
  if (!(width > 0 && height > 0)) {
    throw new Error(force ? 'it could not be read as a picture' : `${mb(size)}, too big for the relay (${mb(budget)} at most), and it could not be read to make it smaller`);
  }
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
// (fitPicture), and a tagged one (tag) as a JPEG too, so its name follows from its size and the tag
// setting alone.
export function webFileName(rec, size = pictureSize(rec), { tag = false } = {}) {
  const ext = tag || !fitsRelay(size) ? 'jpg' : rec.preview ? 'png' : (rec.name.split('.').pop() || 'jpg').toLowerCase().replace('jpeg', 'jpg');
  const base = rec.name.replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^[_-]+|[_-]+$/g, '').slice(0, 60) || 'picture';
  return `${WEB_PREFIX}${stamp(rec.time)}-${base}.${ext}`;
}

const utc = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
const mhz = (hz) => (hz ? `${(hz / 1e6).toFixed(3)} MHz` : '');

// The band of a frequency (as log-format.js's bandOf, kept here so this file imports nothing).
const BANDS = [[1.8, 2, '160m'], [3.5, 4, '80m'], [5.06, 5.45, '60m'], [7, 7.3, '40m'], [10.1, 10.15, '30m'],
  [14, 14.35, '20m'], [18.068, 18.168, '17m'], [21, 21.45, '15m'], [24.89, 24.99, '12m'], [28, 29.7, '10m'],
  [50, 54, '6m'], [144, 148, '2m'], [420, 450, '70cm']];
const band = (hz) => BANDS.find(([lo, hi]) => hz / 1e6 >= lo && hz / 1e6 <= hi)?.[2] || '';

// The line drawn on a tagged picture (EasyPal's "Tag FTP received pics uploads with callsign,
// date, mode, band"): "de N0XYZ · 2026-12-08 10:15 UTC · HamDRM · 20m 14.233 MHz". Plain text,
// drawn on a canvas, never HTML.
export function tagText(rec) {
  const freq = rec.freqHz ? [band(rec.freqHz), mhz(rec.freqHz)].filter(Boolean).join(' ') : '';
  return [rec.callsign ? `de ${rec.callsign}` : '', rec.time ? utc(rec.time) : '', rec.mode || '', freq]
    .filter(Boolean).join(' · ').replace(/[\u0000-\u001f]/g, ' ').slice(0, 160);
}

// index.html: the station's callsign and its latest pictures, newest first, each with who sent it,
// when, the mode and the frequency; a picture with a thumbnail shows that, linked to the picture.
// lastSent: show TX1.jpg first, as "Last sent".
// pictures: [{ file, thumb?, name, callsign, time, mode, freqHz }]
export function buildIndex({ callsign = '', pictures = [], updated = Date.now(), lastSent = false } = {}) {
  const call = escapeHtml(callsign || 'EasyPal Next');
  const items = pictures.map((p) => {
    const info = [p.callsign ? `de ${escapeHtml(p.callsign)}` : '', escapeHtml(utc(p.time)), escapeHtml(p.mode || ''), escapeHtml(mhz(p.freqHz))].filter(Boolean).join(' · ');
    const href = escapeHtml(encodeURIComponent(p.file));
    const src = p.thumb ? escapeHtml(encodeURIComponent(p.thumb)) : href;
    return `<figure><a href="${href}"><img src="${src}" alt="${escapeHtml(p.name)}" loading="lazy"></a>
<figcaption><b>${escapeHtml(p.name)}</b><br>${info}</figcaption></figure>`;
  }).join('\n');
  // The query makes a browser fetch the new TX1.jpg after each update, not its cached copy.
  const tx1 = `${TX1_NAME}?${Math.floor(updated / 1000)}`;
  const last = lastSent ? `<h2>Last sent</h2>
<figure class="last"><a href="${tx1}"><img src="${tx1}" alt="The picture ${call} sent last"></a></figure>
<h2>Received</h2>
` : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="300">
<title>${call}: pictures received</title>
<style>
body { font: 15px/1.4 system-ui, sans-serif; margin: 0 auto; max-width: 1100px; padding: 16px; color: #222; background: #f6f6f4; }
h1 { margin: 0 0 4px; } h2 { font-size: 17px; margin: 8px 0; } p { color: #666; margin: 0 0 16px; }
.last { max-width: 480px; margin-bottom: 16px; }
.pics { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 14px; }
figure { margin: 0; background: #fff; border: 1px solid #ddd; border-radius: 6px; overflow: hidden; }
img { width: 100%; display: block; } figcaption { font-size: 13px; padding: 6px 8px; color: #555; word-break: break-word; }
figcaption b { color: #222; }
</style>
</head>
<body>
<h1>${call}</h1>
<p>Pictures received by ${call}, newest first. Updated ${escapeHtml(utc(updated))}.</p>
${last}<div class="pics">
${items || '<p>Nothing received yet.</p>'}
</div>
<p><small>Made by EasyPal Next.</small></p>
</body>
</html>
`;
}

// Bytes to base64, in the browser and in Node.
export const toBase64 = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

// Uploads the pictures (all of them, or only `only`), then index.html, and deletes our older files.
// What the index lists comes from the server itself: after the uploads the relay lists the directory
// (web with list), and only pictures that are there are listed. So a picture that failed, in this
// session or before a reload, or one received before uploads were turned on and never sent, is never
// listed although it was never uploaded; and one uploaded earlier is listed although not sent again.
//   records: the pictures under Received; keep, skipHybrid: which go up (pickPictures);
//   thumbs: a thumbnail for each; tag: pictures tagged (prepare does it; names end .jpg);
//   lastSent: show TX1.jpg on the page when it is there; indexOnly: upload no picture, only the index.
//   prepare(rec) -> { data (base64), thumb (base64 or null) }: the picture's bytes; throws when it
//     can't be made to fit, which fails that picture alone.
//   web(body) -> the relay's web action, with the server filled in.
// A picture the relay refuses as too large fails alone; any other relay or FTP error (no relay,
// wrong login) stops the whole upload, so a wrong password isn't tried once per picture.
// Returns { count, removed, failed: [{ file, name, why }], uploaded: [{ file, name }], listed }.
export async function publishWebPage({ records, keep, skipHybrid, thumbs = false, tag = false, lastSent = false,
  callsign = '', only = null, indexOnly = false, prepare, web, now = Date.now() }) {
  const files = pickPictures(records, { keep, skipHybrid }).map((rec) => ({ rec, file: webFileName(rec, pictureSize(rec), { tag }) }));
  const failed = [];
  const uploaded = [];
  for (const { rec, file } of files) {
    if (indexOnly || (only && rec.id !== only.id)) continue;
    let pic = null;
    try {
      pic = await prepare(rec);
      await web({ files: [{ name: file, data: pic.data }] });
      uploaded.push({ file, name: rec.name });
    } catch (err) {
      if (pic && err.message !== 'too large') throw err;
      failed.push({ file, name: rec.name, why: err.message === 'too large' ? "over the relay's 4 MB limit" : err.message });
      continue;
    }
    // A thumbnail that does not go up only means the page shows the picture itself.
    if (thumbs && pic.thumb) await web({ files: [{ name: thumbName(file), data: pic.thumb }] }).catch(() => {});
  }
  const { present = [] } = await web({ files: [], list: true });
  const there = new Set(present);
  const listed = files.filter((f) => there.has(f.file)).map((f) => ({ ...f, thumb: thumbs && there.has(thumbName(f.file)) ? thumbName(f.file) : null }));
  const html = buildIndex({
    callsign, updated: now, lastSent: lastSent && there.has(TX1_NAME),
    pictures: listed.map(({ rec, file, thumb }) => ({ file, thumb, name: rec.name, callsign: rec.callsign, time: rec.time, mode: rec.mode, freqHz: rec.freqHz })),
  });
  const { removed = [] } = await web({
    files: [{ name: 'index.html', data: toBase64(new TextEncoder().encode(html)) }],
    keep: listed.flatMap((f) => (f.thumb ? [f.file, f.thumb] : [f.file])),
  });
  return { count: listed.length, removed: removed.length, failed, uploaded, listed: listed.map((f) => f.file) };
}

// The upload list (EasyPal's "Show FTP Upload List (max 100)"): what went up and what didn't,
// newest first, at most max. entries: [{ time, file, name, ok, why? }]
export const UPLOAD_LIST_MAX = 100;
export function addToUploadList(list, entries, max = UPLOAD_LIST_MAX) {
  return [...entries.slice().reverse(), ...(Array.isArray(list) ? list : [])].slice(0, max);
}
