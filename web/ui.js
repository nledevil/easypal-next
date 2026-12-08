// Small page helpers shared by the shell and the modes.
export const $ = (id) => document.getElementById(id);

// Set an element's text. parts: a string, or an array of whole sentences or phrases, each put in
// its own text node so the page's translator (i18n.js) finds each in its dictionary, rather than one
// long string made of pieces it has no entry for. Anything in the array that isn't a non-empty
// string (false, 0, '' from `cond && '…'`) is left out.
export function setText(el, parts) {
  if (!Array.isArray(parts)) { el.textContent = parts; return; }
  el.replaceChildren(...parts.filter((p) => typeof p === 'string' && p).map((p) => document.createTextNode(p)));
}

export function setStatus(id, text, kind = '') {
  setText($(id), text);
  $(id).className = 'status ' + kind + ($(id).classList.contains('grow') ? ' grow' : '');
}

// A duration, "3.2 s" or "2 min 5 s": English here; the page's translator shows it in the language's
// own units wherever it appears (localizeDuration in i18n-core.js).
export { englishDuration as fmtTime } from './i18n-core.js';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Draw the eye to a panel that just got something (a message, a form).
export function flash(id) {
  $(id).classList.remove('flash');
  void $(id).offsetWidth;   // restart the animation
  $(id).classList.add('flash');
}

// The header pill: the active mode's state ("Modem ready"), unless an older tab holds the database.
// Each mode reports its own with showHeaderState({mode: id, ready, text}); the pill shows the active one's.
const header = { blocked: false, active: '', modes: {} };
export function showHeaderState({ blocked, mode, ready, text, active } = {}) {
  if (blocked !== undefined) header.blocked = blocked;
  if (active !== undefined) header.active = active;
  if (mode) header.modes[mode] = { ready: !!ready, text };
  const pill = $('modem-state');
  const m = header.modes[header.active] || { ready: false };
  if (header.blocked) {
    pill.textContent = 'Close other EasyPal Next tabs';
    pill.className = 'pill bad';
    pill.title = 'Another tab runs an older version of this page. Saved files and the log are not available until it is closed or reloaded.';
  } else {
    pill.removeAttribute('title');
    pill.textContent = m.text || (m.ready ? 'Modem ready' : 'Loading modem…');
    pill.className = 'pill' + (m.ready ? ' ok' : '');
  }
}

// The transmitter's status line: the Transmit panel's in EasyPal, the mode's own panel where the
// mode has no Transmit panel (FT8 and FT4: mode.txStatusId).
let txStatusId = 'tx-status';
export function setTxStatusTarget(id) { txStatusId = id || 'tx-status'; }
export const setTxStatus = (text, kind = '') => setStatus(txStatusId, text, kind);
export const txStatusElement = () => $(txStatusId);

// Station setup is a dialog, opened from the header; focusId: the field to go to (the callsign).
export function openSetup(focusId) {
  const d = $('setup');
  if (!d.open) d.showModal();
  if (focusId) $(focusId).focus();
}
