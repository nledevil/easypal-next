// The station log: every transmission and reception, kept in the browser, with CSV and ADIF export.
// Modes add the words for their kinds of entry (addLogLabels) and can follow changes (onLogChange).
import { settings, onSettingsChange } from './settings.js';
import { formatFrequency } from './cat.js';
import { addLog, allLog, clearLog } from './store.js';
import { toAdif, toCsv } from './log-format.js';
import { printLog } from './print.js';
import { $, fmtTime, disableLink, setText } from './ui.js';
import { t, plural } from './i18n.js';

export let logEntries = [];
const logListeners = new Set();
export function onLogChange(fn) { logListeners.add(fn); }

// Entries this browser would not keep (storage full, IndexedDB failing): still in the log and its
// exports, and the count says so, so they can be exported before a reload loses them (issue #31).
let unsaved = 0;

export function log(entry) {
  const e = { time: Date.now(), callsign: '', ...entry };
  logEntries.push(e);
  addLog(e).catch((err) => {
    console.warn('log entry not saved:', err);
    unsaved++;
    renderLog();
  });
  renderLog();
}

const LOG_WHAT = {
  rx: {},
  tx: { tune: 'Tune', id: 'CW ID', wftext: 'Waterfall text', wfpic: 'Waterfall picture' },
};
// labels: { dir: { kind: 'words' } }, dir being rx, tx or another (FT8's 'qso').
export function addLogLabels(labels) {
  for (const [dir, kinds] of Object.entries(labels)) LOG_WHAT[dir] = { ...LOG_WHAT[dir], ...kinds };
}

// One entry as the table shows it (and prints it).
function logRow(e) {
  const excerpt = (t) => `“${t.length > 60 ? t.slice(0, 59) + '…' : t}”`;
  const parts = [LOG_WHAT[e.dir]?.[e.kind] || e.kind, e.kind === 'message' || e.kind === 'form' ? excerpt((e.text || '').replace(/\s+/g, ' ')) : e.name];
  if (e.seconds) parts.push(`(${fmtTime(e.seconds)}${e.mode ? ', ' + e.mode : ''})`);
  else if (e.mode) parts.push(`(${e.mode})`);
  if (e.note) parts.push('· ' + e.note);
  return {
    time: e.time, dir: e.dir.toUpperCase(), station: e.callsign || (e.dir === 'tx' ? settings.callsign : ''),
    what: parts.filter(Boolean).join(' '), snr: e.snr != null ? `${e.snr} dB` : '', freq: e.freqHz ? formatFrequency(e.freqHz) : '',
  };
}

function renderLog() {
  const body = $('log').tBodies[0];
  body.innerHTML = '';
  const shown = logEntries.slice(-300).reverse();
  for (const e of shown) {
    const tr = body.insertRow();
    const cell = (text, cls) => { const td = tr.insertCell(); td.textContent = text ?? ''; if (cls) td.className = cls; };
    const r = logRow(e);
    cell(new Date(r.time).toISOString().slice(0, 19).replace('T', ' '));
    cell(r.dir, 'dir-' + e.dir);
    cell(r.station);
    cell(r.what, 'what');
    cell(r.snr);
    cell(r.freq);
  }
  const n = logEntries.length;
  const count = $('log-count');
  setText(count, [
    n > 0 && plural(n, '{1} entry', '{1} entries'),
    unsaved > 0 && ' · ',
    unsaved > 0 && plural(unsaved, '{1} not saved in this browser: export the log to keep it', '{1} not saved in this browser: export the log to keep them'),
  ]);
  count.classList.toggle('bad', unsaved > 0);
  $('log-clear').disabled = !n;
  $('log-print').disabled = !n;
  // Export links, rebuilt with the log (it is small).
  const day = new Date().toISOString().slice(0, 10);
  const link = (id, text, type, file) => {
    const a = $(id);
    if (a.href) URL.revokeObjectURL(a.href);
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = file;
    disableLink(a, !n);
  };
  link('log-adif', toAdif(logEntries, { myCall: settings.callsign, myGrid: settings.grid }), 'text/plain', `easypal-next-${day}.adi`);
  link('log-csv', toCsv(logEntries), 'text/csv', `easypal-next-${day}.csv`);
  logListeners.forEach((fn) => fn(logEntries));
}

// Print the whole log, newest first (the table above shows the last 300).
$('log-print').onclick = () => printLog(logEntries.slice().reverse().map(logRow), { callsign: settings.callsign });

$('log-clear').onclick = async () => {
  if (!confirm(t('Delete the whole station log from this browser? Export it first to keep a copy.'))) return;
  await clearLog();
  logEntries = [];
  unsaved = 0;
  renderLog();
};

export async function loadLog() {
  try { logEntries = await allLog(); } catch (err) { console.warn('log not loaded:', err); }
  renderLog();
}


onSettingsChange((changes) => { if ('callsign' in changes) renderLog(); });
