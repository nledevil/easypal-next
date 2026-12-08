// The station's web page (EasyPal's "Allow FTP Auto-Upload of your received pictures", "Upload my
// Web NOW" and "Do NOT upload Hybrid pics to my site"): index.html and the latest received pictures
// on the station's own FTP server, through the FTP relay (relay.js). Off by default. The login is
// the station's own and is used only by the relay, never sent over the air.
// What goes up and the page itself: webpage-core.js.
import { settings, addDefaults, onSettingsChange } from './settings.js';
import { allReceived } from './store.js';
import { onGalleryAdd } from './gallery.js';
import { relay, toBase64, resetRelay } from './relay.js';
import { pickPictures, webFileName, buildIndex, webShowable, isHybridPicture } from './webpage-core.js';
import { $, setStatus } from './ui.js';
import { plural } from './i18n.js';

addDefaults({
  webUpload: false,       // upload each received picture
  webSkipHybrid: false,   // EasyPal's "Do NOT upload Hybrid pics to my site"
  webUseHybrid: false,    // log in as for hybrid mode (hybridHost, hybridUser, hybridPassword)
  webHost: '', webUser: '', webPassword: '', webDir: '',
  webKeep: 10,            // pictures on the page; older ones of ours are deleted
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
const pictureBlob = (rec) => rec.preview || rec.data;

// Uploads the given pictures (all of them, or only the new one), then index.html, and deletes our
// older pictures. One request per picture: the relay takes up to 4 MB at a time.
async function publish(only = null) {
  const server = webServer();
  if (!server.host) throw new Error('Set the server first (Station setup → My web page).');
  const picks = pickPictures(await allReceived(), { keep: settings.webKeep, skipHybrid: settings.webSkipHybrid });
  const files = picks.map((rec) => ({ rec, file: webFileName(rec) }));
  for (const { rec, file } of files) {
    if (only && rec.id !== only.id) continue;
    await relay('web', { server, files: [{ name: file, data: toBase64(await bytesOf(pictureBlob(rec))) }] });
  }
  const html = buildIndex({
    callsign: settings.callsign,
    pictures: files.map(({ rec, file }) => ({ file, name: rec.name, callsign: rec.callsign, time: rec.time, mode: rec.mode, freqHz: rec.freqHz })),
  });
  const { removed } = await relay('web', {
    server, files: [{ name: 'index.html', data: toBase64(new TextEncoder().encode(html)) }], keep: files.map((f) => f.file),
  });
  return { count: files.length, removed: removed.length, host: server.host };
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
      const r = await publish(rec);
      setStatus('web-status', [plural(r.count, 'Web page updated with {3}: {1} picture on {2}.', 'Web page updated with {3}: {1} pictures on {2}.', [r.count, r.host, rec.name]), r.removed && ` ${r.removed} older removed.`], 'ok');
    } catch (err) {
      setStatus('web-status', `Web page not updated: ${err.message}`, 'bad');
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
      setStatus('web-status', [plural(r.count, 'Uploaded: {1} picture on {2}.', 'Uploaded: {1} pictures on {2}.', [r.count, r.host]), r.removed && ` ${r.removed} older removed.`], 'ok');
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
