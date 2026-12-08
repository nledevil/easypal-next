// EasyPal Next web app: the shell, with the digital modes plugged in.
//
// The shell (sound card, waterfall, PTT and CAT, transmit with CW ID and waterfall text, station
// log, received-file gallery, setup) is in the modules imported below. Each mode lives in
// modes/<id>/ and default-exports an object with these hooks:
//
//   id, name, title          'easypal', 'EasyPal', 'HamDRM digital SSTV' (the tab and the header)
//   logLabels                {rx: {kind: 'words'}, tx: {...}, qso: {...}} for its station-log entries
//   init()                   once, after settings are bound: set up its panels
//   attachInput(port)        live sound-card audio: 48 kHz Float32Array blocks (~100 ms) on a MessagePort
//   signalPresent()          true while its decoder hears its own kind of signal ("wait while busy")
//   txActive(on)             our transmission starts or stops (ignore what the receiver hears meanwhile)
//   activate(), deactivate() optional: the mode is switched to, or away from
//   waterfallClick(hz)       optional: a click on the waterfall (FT8: TX there); marks with setWaterfallMarks() (audio.js)
//   waterfallRowMs           optional: draw a waterfall row each this many ms (FT8: 150, so 2 periods fit; WSPR: 600,
//                            one 2-minute slot) instead of every frame
//
// A mode can mark its own timing on the waterfall with markWaterfallRow(label) (audio.js): a line at
// the next row, labelled at the left, which scrolls with the picture (FT8 and FT4: each period's
// start, from their clock tick, labelled with its UTC time; WSPR: each slot's).
//   txStatusId               optional: the element for the transmitter's status, for a mode that hides the Transmit panel
//
// A mode transmits with sendAudio() (transmit.js), logs with log() (log.js), keeps received files
// with addToGallery() (gallery.js), declares its settings with addDefaults() (settings.js) and
// shows its state in the header with showHeaderState({mode: id, ready}) (ui.js).
//
// One mode is active at a time: it gets the receiver and the transmitter, and the page shows the
// parts marked data-mode="<its id>" (a space-separated list) and every part with no data-mode.
import { bindSettings, settings, save } from './settings.js';
import { onStoreBlocked } from './store.js';
import { listDevices, setAudioMode } from './audio.js';
import { setTransmitMode, showWfSeconds, onTxChange } from './transmit.js';
import { addLogLabels, loadLog } from './log.js';
import { loadGallery } from './gallery.js';
import { initStation } from './station.js';
import { initTour, endTour } from './tour.js';
import { $, setStatus, showHeaderState } from './ui.js';
import easypal from './modes/easypal/index.js';
import { ft8, ft4 } from './modes/ft8/index.js';
import psk from './modes/psk/index.js';
import rtty from './modes/rtty/index.js';
import cw from './modes/cw/index.js';
import wspr from './modes/wspr/index.js';

const MODES = [easypal, ft8, ft4, wspr, psk, rtty, cw];
for (const m of MODES) addLogLabels(m.logLabels);
let mode = null;

function activate(m) {
  if (m === mode) return;
  mode?.deactivate?.();
  endTour();   // its steps were for the other mode
  mode = m;
  setAudioMode(m);
  setTransmitMode(m);
  for (const el of document.querySelectorAll('[data-mode]')) el.hidden = !el.dataset.mode.split(' ').includes(m.id);
  for (const b of $('mode-tabs').children) b.setAttribute('aria-selected', b.dataset.id === m.id);
  $('mode-sub').textContent = m.title;
  $('mode-sub').parentElement.title = `EasyPal Next: ${m.title}`;   // the whole of it, when the header shortens it
  document.body.dataset.activeMode = m.id;   // for the stylesheet (not data-mode: that hides an element)
  document.title = `EasyPal Next · ${m.name}`;
  showHeaderState({ active: m.id });
  m.activate?.();
  if (settings.activeMode !== m.id) save({ activeMode: m.id });
}

for (const m of MODES) {
  const b = document.createElement('button');
  b.type = 'button';
  b.role = 'tab';
  b.dataset.id = m.id;
  b.textContent = m.name;
  b.title = m.title;
  b.onclick = () => activate(m);
  $('mode-tabs').append(b);
}
// Switching while on the air would leave the transmission with the wrong mode.
onTxChange((on) => { for (const b of $('mode-tabs').children) b.disabled = on; });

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
for (const m of MODES) m.init();
activate(MODES.find((m) => m.id === settings.activeMode) || MODES[0]);
initTour();
listDevices().catch(() => {});
loadGallery();
loadLog();
