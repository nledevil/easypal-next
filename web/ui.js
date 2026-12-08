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

// Status lines are polite live regions (index.html: aria-live), read out by a screen reader when
// they change; the same line set again is left alone, so it isn't read again.
export function setStatus(id, text, kind = '') {
  const el = $(id);
  const className = 'status ' + kind + (el.classList.contains('grow') ? ' grow' : '');
  const joined = Array.isArray(text) ? text.filter((p) => typeof p === 'string' && p).join('') : String(text ?? '');
  if (el.className === className && el.textContent === joined) return;
  setText(el, text);
  el.className = className;
}

// A line that counts (a transmission's time left, twice a second): muted while it counts, so a
// screen reader isn't made to read every tick, and polite again for the next real message.
export function quietStatus(el, quiet) {
  if (el?.hasAttribute('aria-live')) el.setAttribute('aria-live', quiet ? 'off' : 'polite');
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

// An element that acts as a button but isn't one (a link made only when clicked, a label holding a
// hidden file input; index.html gives it role="button" and tabindex="0"): Enter and Space click it.
// A link with its href already works with Enter by itself.
export function keyActivates(el) {
  el.addEventListener('keydown', (e) => {
    if (e.target !== el || !(e.key === ' ' || (e.key === 'Enter' && !el.hasAttribute('href')))) return;
    e.preventDefault();
    el.click();
  });
}

// A picture shown small that a click makes larger (fig gets .big) and smaller again: from the
// keyboard too, as a toggle button (Tab to it, Enter or Space), and Escape makes it small again.
// The keyboard modes' received and sent pictures (modes/keyboard/pictures.js).
export function enlargeable(fig, canvas) {
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'button');
  canvas.ariaLabel = 'Enlarge the picture';
  const set = (big) => { fig.classList.toggle('big', big); canvas.setAttribute('aria-pressed', String(big)); };
  set(false);
  canvas.onclick = () => set(!fig.classList.contains('big'));
  keyActivates(canvas);
  canvas.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !fig.classList.contains('big')) return;
    e.preventDefault();
    e.stopPropagation();
    set(false);
  });
}

// A link styled as a button, greyed out (.disabled stops the mouse): out of the tab order too, and
// said to be unavailable, so the keyboard can't follow it either.
export function disableLink(a, off) {
  a.classList.toggle('disabled', off);
  if (off) { a.setAttribute('aria-disabled', 'true'); a.tabIndex = -1; } else { a.removeAttribute('aria-disabled'); a.removeAttribute('tabindex'); }
}

// Station setup is a dialog, opened from the header; focusId: the field to go to (the callsign).
export function openSetup(focusId) {
  const d = $('setup');
  if (!d.open) d.showModal();
  if (focusId) $(focusId).focus();
}
