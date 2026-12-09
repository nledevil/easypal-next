// Station settings, kept in localStorage. Inputs with data-setting="key" are bound both ways.
// These are the shell's; each mode adds its own with addDefaults (modes/easypal/defaults.js).
const KEY = 'easypal-next.settings';

export const defaults = {
  callsign: '',
  grid: '',               // Maidenhead locator, 4 or 6 characters (FT8, FT4 and WSPR send 4)
  activeMode: 'easypal',  // the mode shown and given the receiver: a mode's id (MODES in app.js)
  inputDevice: '',
  outputDevice: '',
  txLevelDb: -6,
  pttMethod: 'none',      // none | vox | rts | dtr
  pttBaud: 9600,          // serial port speed, for PTT and CAT
  catRig: 'none',         // none | civ | kenwood | kenwood1 | yaesu | yaesu5 (see cat.js)
  civAddress: 0x94,       // Icom CI-V address: IC-7300 94, IC-705 A4, IC-9700 A2, IC-7610 98
  dialHz: 0,              // the dial frequency picked by hand, with no CAT (for the log)
  pttLeadMs: 200,         // key, wait, then start audio
  pttTailMs: 200,         // audio ends, wait, then unkey
  // Operating aids, as on EasyPal's main window; set in Station setup, used by every mode that
  // doesn't send with noWait or noId (transmit.js).
  waitQrm: true,          // "Wait TX while QRM": hold a transmission while the channel is busy
  cwId: false,            // send "DE <call>" in Morse after each transmission
  cwWpm: 20,
  wfText: '',             // text drawn in the waterfall (blank: the callsign)
  wfId: false,            // send it before each transmission
  tuneSeconds: 10,
  // Waterfall brightness, as WSJT-X's Wide Graph (ops.js wfLevels): gain and zero in dB, and
  // "auto" to start the colours at the measured noise floor instead of a fixed -110 dBFS.
  wfGain: 0,
  wfZero: 0,
  wfAuto: false,
  // Previews (Station setup): parts still being built, off until turned on.
  winlinkMailbox: false,  // the Winlink mailbox (mailbox.js), opened from the header
};

export const settings = { ...defaults, ...safeLoad() };

// A mode's settings: its defaults, under anything already saved. Call before bindSettings().
export function addDefaults(more) {
  const saved = safeLoad();
  for (const [k, v] of Object.entries(more)) {
    defaults[k] = v;
    if (!(k in saved)) settings[k] = v;
  }
}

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

// Re-apply a setting to its inputs, e.g. after a device list is rebuilt or a saved setup is loaded.
export function refreshBound(key, root = document) {
  for (const el of root.querySelectorAll(`[data-setting="${key}"]`)) {
    if (el.type === 'checkbox') el.checked = !!settings[key];
    else el.value = settings[key];
  }
}
