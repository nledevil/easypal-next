// Station settings, kept in localStorage. Inputs with data-setting="key" are bound both ways.
const KEY = 'easypal-next.settings';

export const defaults = {
  callsign: '',
  inputDevice: '',
  outputDevice: '',
  txLevelDb: -6,
  pttMethod: 'none',      // none | vox | rts | dtr
  pttBaud: 9600,          // serial port speed, for PTT and CAT
  catRig: 'none',         // none | civ | kenwood | kenwood1 | yaesu | yaesu5 (see cat.js)
  civAddress: 0x94,       // Icom CI-V address: IC-7300 94, IC-705 A4, IC-9700 A2, IC-7610 98
  pttLeadMs: 200,         // key, wait, then start audio
  pttTailMs: 200,         // audio ends, wait, then unkey
  mode: 1, qam: 1, bandwidth: 1, interleave: 1,
  reedSolomon: 0,         // 0 off, 1-4 = EasyPal's RS1-RS4
  bsrMode: 'auto',        // auto | user: the mode a FIX goes out in (EasyPal's BSR Mode Automatic / User Select)
  // Hybrid mode: the picture goes by FTP, the radio sends where to fetch it (EasyPal's format).
  txHybrid: false,
  hybridRx: true,         // fetch pictures that hybrid announcements point to
  hybridNotify: true,     // leave the sender a "received" note on the server, as EasyPal does
  hybridHost: '', hybridUser: '', hybridPassword: '', hybridDir: '',
  hybridCount: 1,         // the n in "de_CALL-n-name", one more for each hybrid send
  hybridVia: 'mine',      // mine | received: EasyPal's "TX with received server"
  hybridLast: null,       // the server of the last hybrid picture fetched: {host, …, callsign, time}
  hybridRelayPort: 8765,  // local-relay.mjs / easypal-relay.mjs, for pages on a static host such as easypal.org
  hybridRxOnlyHybrid: false,   // EasyPal's "Ignore Hybrid pics in normal mode"
  // Operating aids, as on EasyPal's main window.
  waitQrm: true,          // "Wait TX while QRM": hold a transmission while the channel is busy
  cwId: false,            // send "DE <call>" in Morse after each transmission
  cwWpm: 20,
  wfText: '',             // text drawn in the waterfall (blank: the callsign)
  wfId: false,            // send it before each transmission
  tuneSeconds: 10,
  // Text on TX pictures (EasyPal's "Add TX Text"); fields {call} {date} {time} {freq}.
  overlayOn: false,
  overlayText: 'de {call}',
  overlayPosition: 'bottom',   // top | bottom
  overlayColor: '#ffffff',
  overlayStyle: 'band',        // band (dark strip behind the text) | outline
  overlaySize: 8,              // text height, % of the picture height
  picFormat: 'jp2',       // jp2 | jpeg | raw
  picMaxSide: 640,
  picTargetKb: 15,
};

export const settings = { ...defaults, ...safeLoad() };

function safeLoad() {
  try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; }
}

const listeners = new Set();
export function onSettingsChange(fn) { listeners.add(fn); }

export function save(changes = {}) {
  Object.assign(settings, changes);
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* private mode: keep in memory */ }
  listeners.forEach((fn) => fn(changes));
}

function readInput(el) {
  if (el.type === 'checkbox') return el.checked;
  if (el.type === 'number' || el.type === 'range' || el.dataset.number !== undefined) return Number(el.value);
  return el.value;
}

// Fill bound inputs from settings and save on change.
export function bindSettings(root = document) {
  for (const el of root.querySelectorAll('[data-setting]')) {
    const key = el.dataset.setting;
    if (el.type === 'checkbox') el.checked = !!settings[key];
    else el.value = settings[key];
    const live = (el.tagName === 'INPUT' && el.type !== 'checkbox') || el.tagName === 'TEXTAREA';
    el.addEventListener(live ? 'input' : 'change', () => {
      let v = readInput(el);
      if (key === 'callsign') { v = v.toUpperCase().replace(/[^A-Z0-9/]/g, ''); el.value = v; }
      save({ [key]: v });
    });
  }
}

// Re-apply a setting to its inputs, e.g. after a device list is rebuilt.
export function refreshBound(key, root = document) {
  for (const el of root.querySelectorAll(`[data-setting="${key}"]`)) el.value = settings[key];
}
