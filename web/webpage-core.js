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

// The picture's name on the server: "epn-20261208-101500-photo.png", safe for any FTP server and URL.
// A JPEG 2000 picture goes up as its PNG preview.
export function webFileName(rec) {
  const ext = rec.preview ? 'png' : (rec.name.split('.').pop() || 'jpg').toLowerCase().replace('jpeg', 'jpg');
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
