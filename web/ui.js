// Small page helpers shared by the shell and the modes.
export const $ = (id) => document.getElementById(id);

export function setStatus(id, text, kind = '') {
  $(id).textContent = text;
  $(id).className = 'status ' + kind + ($(id).classList.contains('grow') ? ' grow' : '');
}

export const fmtTime = (s) => (s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${s.toFixed(1)} s`);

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
