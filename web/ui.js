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

// The header pill: the active mode's modem state, unless an older tab holds the database.
const header = { ready: false, blocked: false };
export function showHeaderState(changes) {
  Object.assign(header, changes);
  const pill = $('modem-state');
  if (header.blocked) {
    pill.textContent = 'Close other EasyPal Next tabs';
    pill.className = 'pill bad';
    pill.title = 'Another tab runs an older version of this page. Saved files and the log are not available until it is closed or reloaded.';
  } else {
    pill.removeAttribute('title');
    pill.textContent = header.ready ? 'Modem ready' : 'Loading modem…';
    pill.className = 'pill' + (header.ready ? ' ok' : '');
  }
}
