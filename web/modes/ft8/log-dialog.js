// The Log QSO dialog (WSJT-X's): a QSO to log, shown with its fields to check and correct. OK logs
// it, Cancel doesn't. The QSO goes on underneath (the dialog only waits for the operator), so a
// second QSO that ends while it is open waits in a queue and is shown next. The values and checks
// are in logentry.js.
import { $, setStatus } from '../../ui.js';
import { plural } from '../../i18n.js';
import { log } from '../../log.js';
import { draftFields, applyEdits, bandText, logEntry } from './logentry.js';

const STATUS = 'ft8-status';
const INPUTS = {
  callsign: 'log-call', grid: 'log-grid', timeOn: 'log-time-on', timeOff: 'log-time-off', freq: 'log-freq',
  rstSent: 'log-rst-sent', rstRcvd: 'log-rst-rcvd', opName: 'log-name', comment: 'log-comment',
};
const MODE = { ft8: 'FT8', ft4: 'FT4 (MFSK)' };
const queue = [];   // drafts waiting; the first is the one shown

// Log a draft as it is.
export function logDraft(draft) {
  log(logEntry(draft));
  setStatus(STATUS, `Logged the QSO with ${draft.callsign}.`, 'ok');
}

// Open the dialog for a draft, or queue it behind the one open.
export function confirmLog(draft) {
  queue.push(draft);
  if (queue.length === 1) show();
  else showWaiting();
  setStatus(STATUS, `Check the QSO with ${draft.callsign || 'the station'} in the Log QSO dialog to log it.`);
}

function showWaiting() {
  const n = queue.length - 1;
  $('log-qso-more').textContent = n ? plural(n, '{1} more QSO waiting after this one', '{1} more QSOs waiting after this one') : '';
}

function show() {
  const dr = queue[0], f = draftFields(dr);
  for (const [k, id] of Object.entries(INPUTS)) { $(id).value = f[k]; $(id).removeAttribute('aria-invalid'); }
  $('log-mode').value = MODE[dr.kind] || (dr.submode ? `${dr.kind.toUpperCase()}${dr.submode}` : dr.kind.toUpperCase());
  $('log-band').textContent = bandText(dr.freqHz);
  $('log-qso-error').textContent = '';
  showWaiting();
  const d = $('log-qso');
  d.returnValue = '';
  d.showModal();
  $('log-qso-ok').focus();
}

const read = () => Object.fromEntries(Object.entries(INPUTS).map(([k, id]) => [k, $(id).value]));

$('log-freq').oninput = () => {
  const mhz = Number($('log-freq').value);
  $('log-band').textContent = mhz > 0 ? bandText(mhz * 1e6) : '';
};
for (const id of ['log-call', 'log-grid']) {
  $(id).addEventListener('input', () => { $(id).value = $(id).value.toUpperCase(); });
}

// OK: check, then log; a field that is wrong keeps the dialog open and says why.
$('log-qso-form').addEventListener('submit', (e) => {
  const { draft, errors } = applyEdits(queue[0], read());
  const bad = Object.keys(errors);
  for (const [k, id] of Object.entries(INPUTS)) $(id).toggleAttribute('aria-invalid', bad.includes(k));
  if (bad.length) {
    e.preventDefault();
    $('log-qso-error').textContent = bad.map((k) => errors[k]).join(' ');
    $(INPUTS[bad[0]]).focus();
    return;
  }
  queue[0] = draft;
  logDraft(draft);
});
$('log-qso-cancel').onclick = () => $('log-qso').close('cancel');

// Closed by OK, Cancel or Escape: on to the next QSO waiting, if any.
$('log-qso').addEventListener('close', () => {
  const dr = queue.shift();
  if ($('log-qso').returnValue !== 'ok' && dr) setStatus(STATUS, `Not logged: the QSO with ${dr.callsign || 'the station'} was cancelled.`);
  if (queue.length) show();
});
