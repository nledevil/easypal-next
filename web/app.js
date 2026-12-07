// EasyPal Next web app: the shell, with the digital modes plugged in.
//
// The shell (sound card, waterfall, PTT and CAT, transmit with CW ID and waterfall text, station
// log, received-file gallery, setup) is in the modules imported below. Each mode lives in
// modes/<id>/ and default-exports an object with these hooks:
//
//   id, name                 'easypal', 'EasyPal (HamDRM)'
//   logLabels                {rx: {kind: 'words'}, tx: {...}} for its station-log entries
//   init()                   once, after settings are bound: set up its panels
//   attachInput(port)        live sound-card audio: 48 kHz Float32Array blocks (~100 ms) on a MessagePort
//   signalPresent()          true while its decoder hears its own kind of signal ("wait while busy")
//   txActive(on)             our transmission starts or stops (ignore what the receiver hears meanwhile)
//
// A mode transmits with sendAudio() (transmit.js), logs with log() (log.js), keeps received files
// with addToGallery() (gallery.js), and declares its settings with addDefaults() (settings.js).
// Only EasyPal exists so far, so it is always the active mode and its panels are always shown.
import { bindSettings } from './settings.js';
import { onStoreBlocked } from './store.js';
import { listDevices, setAudioMode } from './audio.js';
import { setTransmitMode, showWfSeconds } from './transmit.js';
import { addLogLabels, loadLog } from './log.js';
import { loadGallery } from './gallery.js';
import { initStation } from './station.js';
import { $, setStatus, showHeaderState } from './ui.js';
import easypal from './modes/easypal/index.js';

const MODES = [easypal];
const mode = MODES[0];
for (const m of MODES) addLogLabels(m.logLabels);
setAudioMode(mode);
setTransmitMode(mode);

// ---------------------------------------------------------------- start
onStoreBlocked((blocked) => {
  showHeaderState({ blocked });
  setStatus('rx-status', blocked ? 'Another EasyPal Next tab has an older version open: close or reload it to see saved files and the log.' : '', blocked ? 'bad' : '');
});
// ---------------------------------------------------------------- about
// deploy-web.sh stamps the commit into data-commit; the version links to that exact source.
{
  const v = $('app-version'), commit = v.dataset.commit;
  if (commit) {
    v.textContent = '';
    const a = document.createElement('a');
    a.href = `https://github.com/nledevil/easypal-next/tree/${commit}`;
    a.textContent = commit.slice(0, 7);
    v.append(a);
  }
  $('about-link').onclick = () => { $('about-panel').open = true; };
}

// ---------------------------------------------------------------- offline and install
// sw.js keeps a copy of the page and modem, so it opens without a network. Browsers allow
// service workers only on HTTPS and localhost.
if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('sw.js').catch((err) => console.warn('offline copy not available:', err));
}
const showOnline = () => { $('offline-state').hidden = navigator.onLine; };
window.addEventListener('online', showOnline);
window.addEventListener('offline', showOnline);
showOnline();
// Chrome and Edge offer installing through this event; Safari uses Share > Add to Dock / Home Screen.
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  $('install-app').hidden = false;
});
window.addEventListener('appinstalled', () => { installPrompt = null; $('install-app').hidden = true; });
$('install-app').onclick = async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice.catch(() => {});
  installPrompt = null;
  $('install-app').hidden = true;
};

bindSettings();
initStation();
showWfSeconds();
mode.init();
listDevices().catch(() => {});
loadGallery();
loadLog();
