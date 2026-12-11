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
//   signalName               optional: what the busy wait says it hears then ('a HamDRM signal'); by
//                            default "a <name> signal" ("an RTTY signal": signalPhrase() in ops.js)
//   txActive(on)             our transmission starts or stops (ignore what the receiver hears meanwhile)
//   activate(), deactivate() optional: the mode is switched to, or away from
//   waterfallClick(hz)       optional: a click on the waterfall (FT8: TX there); marks with setWaterfallMarks() (audio.js)
//   waterfallHint            optional: what a click does, for the waterfall's tooltip ('click to transmit here');
//                            by default 'click to tune here' for a mode with waterfallClick, nothing without
//   waterfallHelp            optional: the guided tour's words on the waterfall in this mode (a sentence or two
//                            on what its signals look like and what a click does); by default a general one
//   tourSteps                optional: the guided tour's steps for its own panels ([{ sel, title, text }], tour.js);
//                            without, tour.js has them for EasyPal, FT8/FT4 and WSPR
//   waterfallRowMs           optional: draw a waterfall row each this many ms (FT8: 150, so 2 periods fit; WSPR: 600,
//                            one 2-minute slot) instead of every frame
//   tuning(), tuneTo(to)     optional: what it is set to, { submode, hz } (and fec for DominoEX), and switching it
//                            there: RSID's (rsid.js, rsid-core.js names the submodes). The keyboard modes have both
//
// A mode can mark its own timing on the waterfall with markWaterfallRow(label) (audio.js): a line at
// the next row, labelled at the left, which scrolls with the picture (FT8 and FT4: each period's
// start, from their clock tick, labelled with its UTC time; WSPR: each slot's).
//   txStatusId               optional: the element for the transmitter's status, for a mode that hides the Transmit panel.
//                            While a transmission waits for a clear channel, "Send now" appears just after it.
//
// The keyboard modes (PSK, RTTY, CW) don't write these hooks themselves: keyboardMode() in
// modes/keyboard/panel.js builds the mode object around their shared panel from what each one
// supplies (its worker, encoder, controls row and log entry); see web/README.md.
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
import { setTransmitMode, showWfSeconds, onTxChange, transmitting } from './transmit.js';
import { initUpdates } from './update.js';
import { addLogLabels, loadLog } from './log.js';
import { loadGallery } from './gallery.js';
import { initStation } from './station.js';
import { initWebPage } from './webpage.js';
import { initMailbox } from './mailbox.js';
import { initTour, setTourMode } from './tour.js';
import { initRsid, setRsidMode } from './rsid.js';
import { $, setStatus, showHeaderState } from './ui.js';
import { t, onLanguageChange } from './i18n.js';
import easypal from './modes/easypal/index.js';
import sstv from './modes/sstv/index.js';
import { ft8, ft4, jt65, jt9 } from './modes/ft8/index.js';
import psk from './modes/psk/index.js';
import rtty from './modes/rtty/index.js';
import mfsk from './modes/mfsk/index.js';
import olivia from './modes/olivia/index.js';
import mt63 from './modes/mt63/index.js';
import hell from './modes/hell/index.js';
import fsq from './modes/fsq/index.js';
import thor from './modes/thor/index.js';
import cw from './modes/cw/index.js';
import wspr from './modes/wspr/index.js';
import wefax from './modes/wefax/index.js';

const MODES = [easypal, sstv, ft8, ft4, jt65, jt9, wspr, psk, rtty, mfsk, olivia, thor, mt63, hell, fsq, cw, wefax];
for (const m of MODES) addLogLabels(m.logLabels);
let mode = null;

// The window's title: not in the page, so translated here (only "Fax & NAVTEX" has a word in it).
const showTitle = () => { if (mode) document.title = t('EasyPal Next · {1}', [t(mode.name)]); };
onLanguageChange(showTitle);

function activate(m) {
  if (m === mode) return;
  mode?.deactivate?.();
  setTourMode(m);   // ends a tour of the other mode
  mode = m;
  setAudioMode(m);
  setTransmitMode(m);
  setRsidMode(m);
  for (const el of document.querySelectorAll('[data-mode]')) el.hidden = !el.dataset.mode.split(' ').includes(m.id);
  // The tabs and their panel: one <main> whose parts change with the mode (a part can belong to
  // several modes, so there is no panel per tab), named by the selected tab.
  $('mode-view').setAttribute('aria-labelledby', `mode-tab-${m.id}`);
  for (const b of $('mode-tabs').children) {
    b.setAttribute('aria-selected', b.dataset.id === m.id);
    b.tabIndex = b.dataset.id === m.id ? 0 : -1;   // one tab stop: the arrows move between the tabs
  }
  $('mode-select').value = m.id;
  $('mode-sub').textContent = m.title;
  $('mode-sub').parentElement.title = `EasyPal Next: ${m.title}`;   // the whole of it, when the header shortens it
  document.body.dataset.activeMode = m.id;   // for the stylesheet (not data-mode: that hides an element)
  showTitle();
  showHeaderState({ active: m.id });
  m.activate?.();
  fitHeader();   // its pill and subtitle differ
  if (settings.activeMode !== m.id) save({ activeMode: m.id });
}

for (const m of MODES) {
  const b = document.createElement('button');
  b.type = 'button';
  b.role = 'tab';
  b.id = `mode-tab-${m.id}`;
  b.setAttribute('aria-controls', 'mode-view');
  b.dataset.id = m.id;
  b.textContent = m.name;
  b.title = m.title;
  b.onclick = () => activate(m);
  $('mode-tabs').append(b);
}
// The keyboard, as for any tab list: Left and Right (Home, End) move between the tabs, Enter or Space
// picks one (not on the move: switching modes is not instant).
$('mode-tabs').addEventListener('keydown', (e) => {
  const tabs = [...$('mode-tabs').children].filter((b) => !b.disabled);
  const i = tabs.indexOf(document.activeElement);
  if (i < 0) return;
  const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  tabs[(to + tabs.length) % tabs.length].focus();
});
// The same, as a drop-down, for a header too narrow for the tabs (fitHeader).
$('mode-select').append(...MODES.map((m) => Object.assign(new Option(m.name, m.id), { title: m.title })));
$('mode-select').onchange = () => activate(MODES.find((m) => m.id === $('mode-select').value));
// Switching while on the air would leave the transmission with the wrong mode.
onTxChange((on) => {
  for (const b of $('mode-tabs').children) b.disabled = on;
  $('mode-select').disabled = on;
});

// The header stays one line on a computer: the subtitle gives way first (style.css), then the tabs
// become the drop-down. Measured, not set at a width, as the pills change with the mode and the
// radio (the dial, "Wait", the mode's state) and the tabs with the number of modes. A phone (560 px
// and less) always has the drop-down, under the title.
function fitHeader() {
  const head = document.querySelector('header');
  if (window.innerWidth <= 560) { head.classList.add('compact'); return; }
  head.classList.remove('compact');
  // On one line the parts' tops differ by a few px (pills are shorter than buttons); wrapped, by a line.
  const tops = [head.querySelector('h1'), $('mode-pick'), ...head.querySelector('.row').children]
    .filter((el) => el.getClientRects().length).map((el) => el.getBoundingClientRect().top);
  head.classList.toggle('compact', Math.max(...tops) - Math.min(...tops) > 16);
}
{
  const ro = new window.ResizeObserver(fitHeader);
  ro.observe(document.querySelector('header'));        // wrapped onto a second line
  ro.observe(document.querySelector('header .row'));   // a pill grew or shrank
}
window.addEventListener('resize', fitHeader);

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
// sw.js keeps a copy of the page and modem, so it opens without a network; update.js offers a new
// version without swapping it in under a transmission or reception.
initUpdates({ busy: () => transmitting() || !!mode?.signalPresent?.(), onShow: fitHeader });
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
initWebPage();
initMailbox();
showWfSeconds();
for (const m of MODES) m.init();
initRsid(MODES, activate);
activate(MODES.find((m) => m.id === settings.activeMode) || MODES[0]);
initTour();
listDevices().catch(() => {});
loadGallery();
loadLog();
