// The station's web page (EasyPal's "Allow FTP Auto-Upload of your received pictures", "Upload my
// Web NOW", "Do NOT upload Hybrid pics to my site", "Tag FTP received pics uploads", "Show FTP
// Upload List" and "Auto Force FTP Upload as TX1.jpg"): index.html and the latest received pictures
// on the station's own FTP server, through the FTP relay (relay.js). Off by default. The login is
// the station's own and is used only by the relay, never sent over the air.
// What goes up, the page itself and the upload: webpage-core.js (publishWebPage).
import { settings, addDefaults, onSettingsChange } from './settings.js';
import { allReceived } from './store.js';
import { onGalleryAdd } from './gallery.js';
import { onPictureSent } from './transmit.js';
import { relay, resetRelay } from './relay.js';
import {
  webShowable, isHybridPicture, fitsRelay, fitPicture, scaledSize, tagText, publishWebPage, toBase64,
  TX1_NAME, THUMB_SIDE, THUMB_QUALITY, addToUploadList,
} from './webpage-core.js';
import { $, setStatus } from './ui.js';
import { plural } from './i18n.js';

addDefaults({
  webUpload: false,       // upload each received picture
  webSkipHybrid: false,   // EasyPal's "Do NOT upload Hybrid pics to my site"
  webUseHybrid: false,    // log in as for hybrid mode (hybridHost, hybridUser, hybridPassword)
  webHost: '', webUser: '', webPassword: '', webDir: '',
  webKeep: 10,            // pictures on the page; older ones of ours are deleted
  webThumbs: false,       // small JPEG thumbnails on the index, linked to the pictures
  webTag: false,          // EasyPal's "Tag FTP received pics uploads with callsign, date, mode, band"
  webTx1: false,          // EasyPal's "Auto Force FTP Upload as TX1.jpg": the picture we last sent
});

function webServer() {
  const h = settings.webUseHybrid;
  return {
    host: (h ? settings.hybridHost : settings.webHost).trim(), port: 21,
    user: h ? settings.hybridUser : settings.webUser, password: h ? settings.hybridPassword : settings.webPassword,
    directory: settings.webDir.trim().replace(/^\/+|\/+$/g, ''),
  };
}

const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer());
const pictureBlob = (rec) => (rec.preview || rec.data) instanceof Blob ? (rec.preview || rec.data) : new Blob([rec.preview || rec.data]);

// The tag: a dark band along the bottom with the line in white, its size from the picture's,
// made smaller until it fits the width.
function drawTag(g, width, height, text) {
  let px = Math.max(10, Math.min(48, Math.round(Math.min(width, height) / 20)));
  const font = () => `bold ${px}px system-ui, sans-serif`;
  g.font = font();
  while (px > 8 && g.measureText(text).width > width - px) { px--; g.font = font(); }
  const band = Math.round(px * 1.6);
  g.fillStyle = 'rgba(0, 0, 0, 0.6)';
  g.fillRect(0, height - band, width, band);
  g.fillStyle = '#fff';
  g.textBaseline = 'middle';
  g.fillText(text, Math.round(px / 2), height - band / 2);
}

// The canvas side of fitPicture (webpage-core.js): decode once, then each step scaled and
// encoded as JPEG on white (JPEG has no transparency), with the tag drawn when step.tag is given.
async function encoderFor(blob) {
  const full = await createImageBitmap(blob).catch(() => null);
  const encode = async ({ width, height, type, quality, tag }) => {
    const bmp = width === full.width && height === full.height ? full
      : await createImageBitmap(full, { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' });
    const canvas = new OffscreenCanvas(width, height);
    const g = canvas.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, width, height);
    g.drawImage(bmp, 0, 0);
    if (bmp !== full) bmp.close();
    if (tag) drawTag(g, width, height, tag);
    return canvas.convertToBlob({ type, quality });
  };
  return { width: full?.width || 0, height: full?.height || 0, encode, close: () => full?.close() };
}

// A picture's bytes as they go up, as base64, and its thumbnail when asked for: the picture as it
// is when it fits the relay and isn't tagged, else a JPEG (tagged, and smaller if it must be).
async function preparePicture(rec, { tag = false, thumbs = false } = {}) {
  const blob = pictureBlob(rec);
  if (fitsRelay(blob.size) && !tag && !thumbs) return { data: toBase64(await bytesOf(blob)), thumb: null };
  const enc = await encoderFor(blob);
  try {
    let data;
    if (fitsRelay(blob.size) && !tag) data = await bytesOf(blob);
    else {
      const line = tag ? tagText(rec) : '';
      const { blob: fitted } = await fitPicture({ size: blob.size, width: enc.width, height: enc.height },
        (step) => enc.encode({ ...step, tag: line }), { force: tag });
      data = await bytesOf(fitted);
    }
    let thumb = null;
    if (thumbs && enc.width) {
      const size = scaledSize(enc.width, enc.height, THUMB_SIDE);
      thumb = toBase64(await bytesOf(await enc.encode({ ...size, type: 'image/jpeg', quality: THUMB_QUALITY })));
    }
    return { data: toBase64(data), thumb };
  } finally {
    enc.close();
  }
}

// ---------------------------------------------------------------- the upload list
// EasyPal's "Show FTP Upload List (max 100)": what went up and what didn't, newest first, kept in
// this browser.
const LIST_KEY = 'easypal-next.web-uploads';
function uploadList() {
  try { return JSON.parse(localStorage.getItem(LIST_KEY)) || []; } catch { return []; }
}
const utc = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ');
function showUploadList(list = uploadList()) {
  const ol = $('web-list-items');
  ol.textContent = '';
  for (const e of list) {
    const li = document.createElement('li');
    const what = document.createElement('span');
    what.textContent = `${utc(e.time)}  ${e.file}${e.name && e.name !== e.file ? ` (${e.name})` : ''}`;
    li.append(what);
    if (!e.ok) {
      li.className = 'bad';
      const no = document.createElement('span');
      no.textContent = 'not uploaded:';
      const why = document.createElement('span');
      why.textContent = e.why || '';
      li.append(' ', no, ' ', why);
    }
    ol.append(li);
  }
  $('web-list-empty').hidden = list.length > 0;
  $('web-list-clear').hidden = list.length === 0;
}
function noteUploads(entries) {
  if (!entries.length) return;
  const list = addToUploadList(uploadList(), entries);
  try { localStorage.setItem(LIST_KEY, JSON.stringify(list)); } catch {}
  if ($('web-list').open) showUploadList(list);
}
$('web-list').ontoggle = () => { if ($('web-list').open) showUploadList(); };
$('web-list-clear').onclick = () => { localStorage.removeItem(LIST_KEY); showUploadList([]); };

// ---------------------------------------------------------------- uploads
// Uploads the given pictures (all of them, only the new one, or none: indexOnly), then index.html
// listing those that are on the server, and deletes our older ones (publishWebPage, webpage-core.js).
async function publish({ only = null, indexOnly = false } = {}) {
  const server = webServer();
  if (!server.host) throw new Error('Set the server first (Station setup → My web page).');
  const tag = settings.webTag, thumbs = settings.webThumbs;
  const r = await publishWebPage({
    records: await allReceived(), keep: settings.webKeep, skipHybrid: settings.webSkipHybrid,
    thumbs, tag, lastSent: settings.webTx1, callsign: settings.callsign, only, indexOnly,
    prepare: (rec) => preparePicture(rec, { tag, thumbs }),
    web: (body) => relay('web', { server, ...body }),
  });
  const time = Date.now();
  noteUploads([...r.uploaded.map((u) => ({ time, ...u, ok: true })), ...r.failed.map((f) => ({ time, ...f, ok: false }))]);
  return { ...r, host: server.host, failed: r.failed.map((f) => `${f.name} (${f.why})`) };
}

// One upload at a time, in the order the pictures came in.
let queue = Promise.resolve();
const enqueue = (fn) => (queue = queue.then(fn, fn));

onGalleryAdd((rec) => {
  if (!settings.webUpload || rec.source === 'selftest' || !webShowable(rec)) return;
  if (settings.webSkipHybrid && isHybridPicture(rec)) return;
  enqueue(async () => {
    try {
      setStatus('web-status', `Uploading ${rec.name} to my web page…`);
      const r = await publish({ only: rec });
      const bad = r.failed.length > 0;
      const line = bad
        ? plural(r.count, 'Web page updated without {3}: {1} picture on {2}.', 'Web page updated without {3}: {1} pictures on {2}.', [r.count, r.host, rec.name])
        : plural(r.count, 'Web page updated with {3}: {1} picture on {2}.', 'Web page updated with {3}: {1} pictures on {2}.', [r.count, r.host, rec.name]);
      setStatus('web-status', [line, r.removed && ` ${r.removed} older removed.`, r.failed.length > 0 && ` Not uploaded: ${r.failed.join('; ')}.`], bad ? 'bad' : 'ok');
    } catch (err) {
      setStatus('web-status', `Web page not updated: ${err.message}`, 'bad');
    }
  });
});

// TX1.jpg: the picture we last sent (as it went out), replacing the one before: a JPEG, smaller
// if it must be, never tagged. Then the index again if we keep one, so it shows it.
onPictureSent(({ picture, name }) => {
  if (!settings.webTx1 || !picture) return;
  enqueue(async () => {
    const server = webServer();
    if (!server.host) return;
    const time = Date.now();
    try {
      setStatus('web-status', `Uploading ${name} as TX1.jpg…`);
      let data;
      if (picture.type === 'image/jpeg' && fitsRelay(picture.size)) data = await bytesOf(picture);
      else {
        const enc = await encoderFor(picture);
        try {
          data = await bytesOf((await fitPicture({ size: picture.size, width: enc.width, height: enc.height }, enc.encode, { force: true })).blob);
        } finally {
          enc.close();
        }
      }
      await relay('web', { server, files: [{ name: TX1_NAME, data: toBase64(data) }] });
      noteUploads([{ time, file: TX1_NAME, name, ok: true }]);
      if (settings.webUpload) await publish({ indexOnly: true });
      setStatus('web-status', `Uploaded ${name} as TX1.jpg to ${server.host}.`, 'ok');
    } catch (err) {
      noteUploads([{ time, file: TX1_NAME, name, ok: false, why: err.message }]);
      setStatus('web-status', `TX1.jpg not uploaded: ${err.message}`, 'bad');
    }
  });
});

$('web-upload-now').onclick = () => {
  resetRelay();   // look for the relay again (it may have been started since)
  $('web-upload-now').disabled = true;
  setStatus('web-status', 'Uploading my web page…');
  enqueue(async () => {
    try {
      const r = await publish();
      setStatus('web-status', [plural(r.count, 'Uploaded: {1} picture on {2}.', 'Uploaded: {1} pictures on {2}.', [r.count, r.host]), r.removed && ` ${r.removed} older removed.`, r.failed.length > 0 && ` Not uploaded: ${r.failed.join('; ')}.`], r.failed.length ? 'bad' : 'ok');
    } catch (err) {
      setStatus('web-status', err.message, 'bad');
    } finally {
      $('web-upload-now').disabled = false;
    }
  });
};

function showWebFields() {
  for (const el of document.querySelectorAll('#setup .web-own')) el.hidden = settings.webUseHybrid;
}
onSettingsChange((changes) => { if ('webUseHybrid' in changes) showWebFields(); });
export function initWebPage() { showWebFields(); }
