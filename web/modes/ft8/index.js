// The FT8, FT4, JT65 and JT9 modes: WSJT-X-style FT8, FT4, JT65A and JT9-1 with the band activity list, answering a CQ or
// calling one, and the QSO sequence (qso.js) run on the period clock (slots.js: 15 s for FT8,
// 7.5 s for FT4, 60 s for JT65 and JT9). The four are one panel and one controller with the protocol
// switched: the messages (JT65/JT9 end with RRR and 73, not RR73; JT65 can use the shorthand ones),
// the QSO and the settings are the same, only the timing and the modulation differ.
// The receiver and decoder are in ft8-worker.js; the transmitter encodes here, at the moment it
// sends, so a reply always carries the latest decode. The shell (../../app.js) calls the hooks on
// the two mode objects exported at the end.
import './defaults.js';
import { settings, save, onSettingsChange, refreshBound } from '../../settings.js';
import { currentFrequency, onFrequency, tuneTo, canTune, catEnabled } from '../../ptt.js';
import { formatFrequency } from '../../cat.js';
import { bandOf } from '../../log-format.js';
import { SAMPLE_RATE, decodeAudioFile, isListening, setWaterfallMarks, markWaterfallRow } from '../../audio.js';
import { sendAudio, sendTune, transmitting, stopTransmitting, onTxChange } from '../../transmit.js';
import { onLogChange } from '../../log.js';
import { $, setStatus, showHeaderState, openSetup } from '../../ui.js';
import { plural } from '../../i18n.js';
import { encodePcm, sameText } from './signal.js';
import { jtPcm } from './jt.js';
import { PROTOCOLS, DIALS, signalWidth, txHzFor, slotOf as slotOfP, slotStart as slotStartP, isEven, txSlot, utcLabel, clockError } from './slots.js';
import { parse, answer, step, sent, messages, newQso, fmtReport, sameCall, bareCall, validGrid } from './qso.js';
import { addWorked, workedStatus, workedTitle, baseCall, isWorkedEntry } from './worked.js';
import { emptyConversation, addDecode, addSent, followQso } from './conversation.js';
import { draftFromQso } from './logentry.js';
import { confirmLog, logDraft } from './log-dialog.js';
import { reportFt8 } from '../../pskreporter-ui.js';
import { DialTrack } from '../../dial-track.js';
import { checkFreeText, freeTextWarning, freeTextCount, customTx5, FREE_TEXT_HELP } from './freetext.js';

const MAX_ROWS = 400;
const REPEAT_LIMIT = 10;   // the same message this many times with no answer: stop (FT8 5 minutes, FT4 2.5)

let proto = PROTOCOLS.ft8;   // the protocol of the active mode
const slotOf = (ms) => slotOfP(ms, proto.periodMs);
const slotStart = (slot) => slotStartP(slot, proto.periodMs);

// ---------------------------------------------------------------- the worker
const worker = new Worker(new URL('./ft8-worker.js', import.meta.url), { type: 'module' });
const pending = new Map();
let nextId = 1;
function request(msg) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ ...msg, id });
  });
}
worker.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'decodes') return onDecodes(m);
  if (m.type === 'avg') return showAvg(m);
  const p = pending.get(m.id);
  if (!p) return;
  pending.delete(m.id);
  if (m.type === 'error') p.reject(new Error(m.message)); else p.resolve(m.result);
};
worker.onerror = (e) => {
  for (const id of Object.keys(PROTOCOLS)) showHeaderState({ mode: id, ready: false, text: `${PROTOCOLS[id].name} decoder failed` });
  setStatus('ft8-status', `The decoder did not load: ${e.message || 'unknown error'}`, 'bad');
};

const myCall = () => settings.callsign;
const correctedNow = () => Date.now() + settings.ft8ClockOffset * 1000;
const sendConfig = () => worker.postMessage({ type: 'config', proto: proto.id, myCall: myCall(), depth: settings.ft8Depth, clockOffset: settings.ft8ClockOffset, ...rxConfig() });
// JT65's submode (A, B or C: tones 1, 2 or 4 x 2.69 Hz apart); 'A' for the other protocols.
const submode = () => (proto.id === 'jt65' && ['B', 'C'].includes(settings.jt65Submode) ? settings.jt65Submode : 'A');
const width = () => signalWidth(proto, submode());
// What a transmission is called: JT65B and JT65C by their submode, the rest by the protocol.
const txName = () => (submode() !== 'A' ? `${proto.name}${submode()}` : proto.name);
// JT65/JT9: where we listen (the DX, or our TX frequency, as WSJT-X's RX marker), JT65's "Sh" and submode,
// and JT65's VHF features (jt65Vhf, then each of averaging, deep search and AP; WSJT-X's defaults: off).
const vhfOn = () => proto.id === 'jt65' && settings.jt65Vhf;
const rxConfig = () => ({
  rxHz: dxHz ?? settings.ft8TxHz, shorthand: proto.id === 'jt65' && settings.jt65Shorthand, submode: submode(),
  vhf: vhfOn() ? { avg: !!settings.jt65Avg, deep: !!settings.jt65Deep, ap: !!settings.jt65Ap } : null,
  qsoProgress: qsoProgress(),
});
// WSJT-X's nQSOProgress, which JT65's AP decoding goes by: 0 calling CQ (Tx6 next), 1-5 Tx1-Tx5 next.
const qsoProgress = () => (!qso || (qso.next ?? 6) === 6 ? 0 : qso.next);
// The message style (qso.js messages): FT8/FT4 RR73, JT65/JT9 RRR, JT65 with Sh the shorthand ones.
const style = () => (!proto.jt ? '' : proto.id === 'jt65' && settings.jt65Shorthand ? 'sh' : 'jt');

// ---------------------------------------------------------------- band activity
let lastSlotShown = null;
let lastDts = [];          // DT of the stations in the last period, for the clock check

function addRow({ slot, d, mine = false, label }) {
  const tbody = $('ft8-list').tBodies[0];
  const m = parse(d.msg);
  const toMe = m.kind === 'std' && sameCall(m.to, myCall());
  const tr = document.createElement('tr');
  if (m.kind === 'cq') tr.classList.add('cq');
  if (m.kind === 'cq' && !mine && !sameCall(m.from, myCall())) tr.dataset.from = m.from;
  if (toMe) tr.classList.add('to-me');
  if (mine) tr.classList.add('mine');
  if (slot !== lastSlotShown) { tr.classList.add('slot-start'); lastSlotShown = slot; }
  const cells = [label ?? utcLabel(slotStart(slot)), mine ? 'TX' : d.snr, mine ? '' : d.dt.toFixed(1), d.freq, d.msg + (d.ap && (!d.flags || d.doubt) ? ' ?' : '')];
  for (const c of cells) { const td = document.createElement('td'); td.textContent = c; tr.append(td); }
  tr.dataset.msg = d.msg;
  if (d.ap) { tr.dataset.ap = 'true'; tr.lastElementChild.title = 'Found with a priori information (likely next messages): more often wrong than a plain decode.'; }   // on the message: a tooltip of its own, so each is one sentence
  if (d.flags) {   // JT65's VHF pass: WSJT-X's flags after the message (jt.js, jtFlags)
    const f = Object.assign(document.createElement('span'), { className: 'ft8-flags', textContent: d.flags, title: flagsTitle(d) });
    tr.lastElementChild.append(' ', f);
  }
  markWorked(tr);
  tr.dataset.show = String(!settings.ft8CqOnly || m.kind === 'cq' || toMe || mine);
  tr.hidden = tr.dataset.show === 'false';
  if (!mine) tr.onclick = () => pickLine(d, slot);
  const wrap = tbody.parentElement.parentElement;
  const atBottom = wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 30;
  tbody.append(tr);
  while (tbody.rows.length > MAX_ROWS) tbody.deleteRow(0);
  if (atBottom) wrap.scrollTop = wrap.scrollHeight;
}

// ---------------------------------------------------------------- worked before
// CQs are marked by whether their station is in the log (worked.js): the index is built from the
// whole log when it loads and grows by one entry per QSO logged, so a decode costs a Map lookup.
const WORKED_CLASS = { new: 'new-call', worked: 'worked', other: 'worked-other' };
let worked = new Map();
let workedLog = null, workedCount = 0;   // the log array indexed, and how many of its entries
onLogChange((entries) => {
  let changed = false;
  if (entries !== workedLog || entries.length < workedCount) {   // loaded or cleared: start again
    worked = new Map();
    workedLog = entries;
    workedCount = 0;
    changed = true;
  }
  for (; workedCount < entries.length; workedCount++) { addWorked(worked, entries[workedCount], bandOf); changed = true; }
  if (changed) remarkWorked();
});

function markWorked(tr) {
  const band = bandOf(currentFrequency() || 0);
  const status = tr.dataset.from ? workedStatus(worked, tr.dataset.from, band) : '';
  tr.classList.remove(...Object.values(WORKED_CLASS));
  if (status) tr.classList.add(WORKED_CLASS[status]);
  const title = workedTitle(status, band);
  if (title) tr.title = title; else tr.removeAttribute('title');
}
function remarkWorked() {
  for (const tr of $('ft8-list').tBodies[0].rows) markWorked(tr);
}

// What a JT65 VHF-pass flag means, as a whole sentence (WSJT-X's f, d and a, and the periods averaged).
function flagsTitle(d) {
  const avg = d.nsum >= 2;
  if (d.flags.startsWith('a')) return avg ? 'AP decoding, from the average of several periods (the last digit): more often wrong than a plain decode.' : 'AP decoding (the digit: which likely message it was matched to): more often wrong than a plain decode.';
  if (d.flags.startsWith('d')) return avg ? 'Deep search, from the average of several periods (the last digit): matched against a list of likely messages; the first digit is its quality, under 3 doubtful.' : 'Deep search: matched against a list of likely messages; the digit is its quality, 0 to 9, under 3 doubtful.';
  return avg ? 'Decoded from the average of several periods (the digit; * for 10 or more).' : 'Decoded by the VHF pass.';
}

function refilter() {
  for (const tr of $('ft8-list').tBodies[0].rows) {
    const m = parse(tr.dataset.msg ?? tr.cells[4].textContent.replace(/ \?$/, ''));
    const show = !settings.ft8CqOnly || m.kind === 'cq' || (m.kind === 'std' && sameCall(m.to, myCall())) || tr.classList.contains('mine');
    tr.hidden = !show;
  }
}

function onDecodes({ proto: from, slot, list, ms, avg }) {
  if (from !== proto.id) return;   // decoded just before a switch
  list.sort((a, b) => a.freq - b.freq);
  for (const d of list) addRow({ slot, d });
  lastDts = list.filter((d) => !d.ap).map((d) => d.dt);
  $('ft8-count').textContent = `${list.length} decoded at ${utcLabel(slotStart(slot))} in ${ms} ms`;
  if (avg) showAvg(avg);
  for (const d of list) if (!d.ap) noteCall(d.msg);
  sendJtContext();
  showClockCheck();
  for (const d of list) heard(d, slot);
  for (const d of list) convHeard(d, slot);
  reportPeriod(slot, list);
}

// PSK Reporter: live FT8 and FT4 periods only (the setting says FT8/FT4: not JT65 or JT9, nor a
// recording), on the dial the period was heard on. A period during which the dial moved isn't
// reported: its decodes might be from either band.
const dials = new DialTrack();
function reportPeriod(slot, list) {
  if (typeof slot !== 'number' || proto.jt) return;
  const { hz, steady } = dials.period(slotStart(slot), slotStart(slot) + proto.periodMs);
  if (steady) reportFt8(list, { mode: proto.name, dialHz: hz, timeMs: slotStart(slot) });
}

// ---------------------------------------------------------------- JT65's VHF features
// WSJT-X's deep search matches each period against a list of likely messages made from CALL3.TXT
// (calls and grids of active VHF/EME stations), the DX's call and grid, and mycall. There is no
// CALL3.TXT here: the list is made from the calls heard in band activity (newest first) and the
// QSOs in the station log, with their grids where known.
const MAX_CALLS = 500;
const heardCalls = new Map();   // call -> grid ('' if none heard), oldest first
function noteCall(text) {
  const m = parse(text);
  if (m.kind !== 'cq' && m.kind !== 'std') return;
  const call = baseCall(m.from);
  if (!call || call.length > 6) return;   // WSJT-X's list holds 6-character calls
  const grid = (m.grid || '').slice(0, 4) || heardCalls.get(call) || '';
  heardCalls.delete(call);
  heardCalls.set(call, grid);
  if (heardCalls.size > MAX_CALLS) heardCalls.delete(heardCalls.keys().next().value);
}
function deepCalls() {
  const calls = new Map([...heardCalls].reverse());
  for (let i = (workedLog?.length ?? 0) - 1; i >= 0 && calls.size < MAX_CALLS; i--) {
    const e = workedLog[i];
    if (!isWorkedEntry(e)) continue;
    const call = baseCall(e.callsign), grid = String(e.grid || '').toUpperCase().slice(0, 4);
    if (call.length > 6) continue;
    if (!calls.has(call) || (!calls.get(call) && grid)) calls.set(call, grid);
  }
  return [...calls].slice(0, MAX_CALLS);
}
let lastContext = '';
function sendJtContext() {
  if (!vhfOn() || !(settings.jt65Deep || settings.jt65Ap)) return;
  const c = { myCall: baseCall(myCall()), hisCall: baseCall(qso?.dx || ''), hisGrid: (qso?.dxGrid || '').slice(0, 4), calls: settings.jt65Deep ? deepCalls() : [] };
  const key = JSON.stringify(c);
  if (key === lastContext) return;
  lastContext = key;
  worker.postMessage({ type: 'jtContext', ...c });
}
// How many periods are in the average (WSJT-X shows it in its flags and Message Averaging window).
function showAvg({ saved = 0, nsum = 0 }) {
  $('jt65-avg-count').textContent = !saved ? 'Average empty' : nsum >= 2 ? plural(nsum, 'Average: {1} period', 'Average: {1} periods', [nsum]) : plural(saved, '{1} period saved', '{1} periods saved', [saved]);
}
function showVhf() {
  const jt65 = proto.id === 'jt65';
  $('jt65-vhf-row').hidden = !jt65;
  $('jt65-vhf-opts').hidden = !vhfOn();
  $('jt65-avg-tools').hidden = !(vhfOn() && settings.jt65Avg);
}
$('jt65-clear-avg').onclick = () => worker.postMessage({ type: 'clearAvg' });
showAvg({});

// ---------------------------------------------------------------- the QSO
let qso = null;            // null: not in a QSO or calling CQ
let txEnabled = false;
let txEven = false;        // transmit in the 1st period (:00, :30)
let repeats = { n: 0, text: '' };
let dxHz = null;           // where the station we're working was last heard (its waterfall mark)

function pickLine(d, slot) {
  const m = parse(d.msg);
  const q = answer(m, { me: myCall(), snr: d.snr, now: Date.now() });
  if (!q) {
    if (m.kind === 'std' || m.kind === 'cq') { setQso(newQso({ dx: bareCall(m.from), next: 1, rptSent: d.snr })); convHeard(d, slot); }
    return;
  }
  setQso(q);
  convHeard(d, slot);   // the line clicked opens the conversation
  dxHz = d.freq;
  showMarks();
  txEven = !isEven(slot);    // answer in the other period
  $('ft8-tx-first').checked = txEven;
  if (m.kind === 'cq' || (m.kind === 'std' && sameCall(m.to, myCall()))) enableTx(true);
}

// A decode: does it move our QSO on?
function heard(d, slot) {
  if (!qso || !myCall()) return;
  const r = step(qso, d.msg, { me: myCall(), snr: d.snr, now: Date.now() });
  if (!r.changed) return;
  const was = qso.next;
  dxHz = d.freq;
  if (settings.ft8AutoSeq) {
    setQso(r.qso);
    if (r.qso.done) enableTx(false);
    else if (!txEnabled && was === 6) { txEven = !isEven(slot); $('ft8-tx-first').checked = txEven; }
  } else {
    setQso({ ...r.qso, next: was });   // keep the user's choice of message, update the rest
  }
}

function setQso(q) {
  if (!q?.dx) dxHz = null;
  sendAsShown = '';
  conv = followQso(conv, qso, q);
  qso = q;
  showConversation();
  repeats = { n: 0, text: '' };
  showQso();
}

function currentMessages() {
  return messages({ me: myCall() || 'MYCALL', myGrid: settings.grid, dx: qso?.dx, rptSent: qso?.rptSent ?? -10, tx5: qso?.tx5, style: style() });
}

function showQso() {
  $('ft8-dx').value = qso?.dx || '';
  $('ft8-dx-grid').value = qso?.dxGrid || '';
  $('ft8-rpt').value = qso?.rptSent != null ? fmtReport(qso.rptSent) : '';
  const box = $('ft8-msgs');
  const typing = document.activeElement === tx5Input && [tx5Input.selectionStart, tx5Input.selectionEnd];
  rebuilding = true;   // taking the Tx5 field out blurs it: not the end of typing (onchange)
  box.textContent = '';
  rebuilding = false;
  const msgs = currentMessages(), next = qso?.next ?? 6;
  for (let n = 1; n <= 6; n++) {
    const label = document.createElement('label');
    label.classList.toggle('next', n === next);
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'ft8-next';
    radio.checked = n === next;
    radio.onchange = () => { qso = { ...(qso || newQso()), next: n }; showQso(); };
    const text = document.createElement('span');
    text.textContent = `Tx${n}  ${msgs[n]}`;
    label.append(radio, text);
    box.append(n === 5 ? tx5Row(label, text, msgs[5], typing) : label);
  }
  if (typing) { tx5Input.focus(); tx5Input.setSelectionRange(...typing); }   // a decode came in while typing Tx5
  showTxState();
  showMarks();
  sendJtContext();
}

// Tx5 can be edited, as in WSJT-X: free text ("TNX 73 GL") instead of "DX ME 73", for this QSO
// (a new one starts with the standard 73). Free text is 13 characters at most (freetext.js): a
// count and a warning show as it is typed. Emptied or reset, it is the standard 73 again.
const tx5Input = Object.assign(document.createElement('input'), {
  id: 'ft8-tx5', spellcheck: false, autocomplete: 'off', maxLength: 40,
  title: 'Tx5: type free text to send instead of the standard 73, like "TNX 73 GL". FT8/FT4 free text is at most 13 characters of A–Z, 0–9, space and + - . / ?. Empty it, or press ↺, for the standard 73. A new QSO starts with the standard one.',
});
tx5Input.setAttribute('autocapitalize', 'characters');
tx5Input.setAttribute('aria-label', 'Tx5 message');
const tx5Count = Object.assign(document.createElement('span'), { className: 'ft8-tx5-count' });
const tx5Reset = Object.assign(document.createElement('button'), {
  type: 'button', className: 'secondary ft8-tx5-reset', textContent: '↺', title: 'Back to the standard 73 message',
});
tx5Reset.setAttribute('aria-label', 'Back to the standard 73 message');   // its ↺ alone says nothing
const tx5Warn = Object.assign(document.createElement('p'), { className: 'hint bad ft8-tx5-warn', title: FREE_TEXT_HELP });
const standardTx5 = () => messages({ me: myCall() || 'MYCALL', dx: qso?.dx, style: style() })[5];

function tx5Row(label, text, msg, typing) {
  const row = document.createElement('div');
  row.className = 'ft8-tx5';
  text.textContent = 'Tx5';
  label.title = 'Send Tx5 next';
  if (!typing) tx5Input.value = msg;
  row.append(label, tx5Input, tx5Count, tx5Reset, tx5Warn);
  showTx5Check();
  return row;
}
function showTx5Check() {
  const custom = qso?.tx5 || '';
  const warn = custom ? freeTextWarning(custom, proto.name) : '';
  tx5Count.textContent = custom ? freeTextCount(custom) || 'standard' : '';
  tx5Count.title = !custom ? '' : checkFreeText(custom).free ? `Free text: ${proto.name} carries ${checkFreeText(custom).max} characters` : 'A standard message: no 13-character limit';
  tx5Count.classList.toggle('bad', !!warn);
  tx5Input.classList.toggle('bad', !!warn);
  tx5Reset.hidden = !custom;
  tx5Warn.textContent = warn;
  tx5Warn.hidden = !warn;
}
tx5Input.oninput = () => {
  const pos = [tx5Input.selectionStart, tx5Input.selectionEnd];
  tx5Input.value = tx5Input.value.toUpperCase();   // as WSJT-X: messages are upper case
  tx5Input.setSelectionRange(...pos);
  qso = { ...(qso || newQso()), tx5: customTx5(tx5Input.value, standardTx5()) };
  showTx5Check();
  showTxState();
};
// Left: the text as it goes out, or the standard 73 again if emptied. (Not a rebuild of the box: a
// click on a Tx radio is what often ends the typing, and must land.)
let rebuilding = false;
tx5Input.onchange = () => { if (!rebuilding) tx5Input.value = qso?.tx5 || standardTx5(); };
tx5Reset.onclick = () => { qso = { ...(qso || newQso()), tx5: '' }; showQso(); };

// ---------------------------------------------------------------- the waterfall
// Our TX frequency in red and the station we're working in green, each as wide as the signal;
// a click on the waterfall moves our TX there (WSJT-X: shift-click), whole signal kept inside 3 kHz.
function showMarks() {
  if (!active) return;
  // A frequency is the lowest tone (as WSJT-X), and each tone is one spacing wide centred on its
  // frequency, so the signal starts half a spacing below it: the box starts there too.
  const { bw, spacing } = width(), below = 0.5 * spacing;
  setWaterfallMarks([
    { hz: settings.ft8TxHz - below, bw, kind: 'tx', label: `TX ${settings.ft8TxHz}` },
    ...(qso?.dx && dxHz != null ? [{ hz: dxHz - below, bw, kind: 'dx', label: qso.dx }] : []),
  ]);
  if (proto.jt) worker.postMessage({ type: 'config', ...rxConfig() });
}
function waterfallClick(hz) {
  save({ ft8TxHz: txHzFor(hz, width().bw) });
  refreshBound('ft8TxHz');
}

function enableTx(on) {
  txEnabled = on;
  if (!on) repeats = { n: 0, text: '' };
  showTxState();
}

// What the next message will say on the air, checked once per text (see signal.js).
const onAirCache = new Map();
const onAirKey = (text) => `${proto.jt ? proto.id : 'ft'} ${text}`;   // FT8 and FT4 carry the same messages
function onAirWarning(text) {
  const key = onAirKey(text);
  if (!onAirCache.has(key)) {
    onAirCache.set(key, null);
    request({ type: 'check', text, proto: proto.id }).then((got) => { onAirCache.set(key, got); showTxState(); }, () => {});
  }
  const got = onAirCache.get(key);
  if (got == null || sameText(got, text)) return '';
  return got ? `${proto.name} can't carry all of "${text}": it goes out as "${got}".` : `${proto.name} can't send "${text}".`;
}
// The same, waited for: the text a receiver will decode ('' if nothing).
async function onAirText(text) {
  const key = onAirKey(text);
  if (onAirCache.get(key) == null) onAirCache.set(key, await request({ type: 'check', text, proto: proto.id }));
  return onAirCache.get(key);
}
// A message that wouldn't arrive as it reads (a compound call the protocol can't carry, free text
// cut short) is not transmitted, by hand or by auto-sequencing, unless the operator has seen what
// would go out and pressed "Send as shown" for that very text and protocol.
let sendAsShown = '';

function showTxState() {
  $('ft8-enable').textContent = txEnabled ? 'Disable TX' : 'Enable TX';
  $('ft8-enable').classList.toggle('active', txEnabled);
  const warn = myCall() ? onAirWarning(currentMessages()[qso?.next ?? 6]) : '';
  let note = '', field = '';
  if (!myCall()) [note, field] = ['Set your callsign to transmit.', 'callsign'];
  else if (!validGrid(settings.grid)) [note, field] = [`Set your grid square: ${proto.name} sends it to the stations you answer.`, 'grid'];
  else if (txEnabled) note = `Sending Tx${qso?.next ?? 6} in the ${txEven ? '1st' : '2nd'} period.`;
  const el = $('ft8-tx-note');
  const text = myCall() ? currentMessages()[qso?.next ?? 6] : '';
  const allowed = warn && sendAsShown === onAirKey(text);
  el.textContent = [warn, allowed && 'It will be sent as shown.', note].filter(Boolean).join(' ');
  el.classList.toggle('bad', !!warn);
  if (warn && !allowed && onAirCache.get(onAirKey(text))) {   // something does go out: it may be sent as it is, if the operator says so
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'secondary';
    b.textContent = 'Send as shown';
    b.title = 'Transmit this message even though the other station will decode the text shown, not what is typed';
    b.onclick = () => { sendAsShown = onAirKey(text); enableTx(true); };
    el.append(' ', b);
  }
  if (field) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'secondary';
    b.textContent = 'Station setup';
    b.onclick = () => openSetup(field);
    el.append(' ', b);
  }
}

$('ft8-cq').onclick = () => {
  setQso(newQso({ next: 6 }));
  txEven = $('ft8-tx-first').checked;
  enableTx(true);
};
$('ft8-enable').onclick = () => {
  if (!txEnabled && !qso) setQso(newQso({ next: 6 }));
  txEven = $('ft8-tx-first').checked;
  enableTx(!txEnabled);
};
$('ft8-tune').onclick = () => sendTune();
$('ft8-halt').onclick = () => { enableTx(false); if (scheduled) scheduled.cancel(); stopTransmitting(); };
$('ft8-tx-first').onchange = () => { txEven = $('ft8-tx-first').checked; showTxState(); };
$('ft8-dx').oninput = () => {
  const v = $('ft8-dx').value.toUpperCase().replace(/[^A-Z0-9/]/g, '');
  $('ft8-dx').value = v;
  qso = { ...(qso || newQso({ next: 1 })), dx: v, ...(v !== qso?.dx ? { tx5: '' } : {}) };   // another station: standard Tx5
  if (qso.next === 6 && v) qso.next = 1;
  showQso();
  $('ft8-dx').focus();
};
$('ft8-dx-grid').onchange = () => { qso = { ...(qso || newQso({ next: 1 })), dxGrid: $('ft8-dx-grid').value.toUpperCase() }; sendJtContext(); };
$('ft8-rpt').onchange = () => {
  const n = parseInt($('ft8-rpt').value, 10);
  if (Number.isFinite(n)) qso = { ...(qso || newQso({ next: 1 })), rptSent: n };
  showQso();
};
$('ft8-listen').onclick = () => { if (!isListening()) $('listen').click(); };   // the shell's button: same permission prompt and errors
$('ft8-clear').onclick = () => { $('ft8-list').tBodies[0].textContent = ''; lastSlotShown = null; };

// ---------------------------------------------------------------- band
// The band list: the protocol's dial frequencies (WSJT-X's). With CAT it tunes the radio; without,
// it records the dial the radio was set to by hand, for the header and the log. A dial off the list
// shows as itself. Moving to another band clears the band activity, which was heard on the old one.
const mhz = (hz) => formatFrequency(hz).replace(' MHz', '');
function showBands() {
  const sel = $('ft8-band'), hz = currentFrequency(), list = DIALS[proto.id];
  const known = list.includes(hz);
  sel.textContent = '';
  const first = new Option(hz ? `${mhz(hz)} (not an ${proto.name} dial)` : 'Pick…', '');
  first.hidden = known;
  sel.append(first, ...list.map((f) => new Option(`${bandOf(f)} ${mhz(f)}`, String(f))));
  sel.value = known ? String(hz) : '';
  sel.title = catEnabled()
    ? `${proto.name} dial frequencies: picking one tunes the radio (CAT)`
    : `${proto.name} dial frequencies. No radio control (CAT) is set up, so this only records the dial for the header and the log: tune the radio to it by hand.`;
}
$('ft8-band').onchange = async () => {
  const hz = Number($('ft8-band').value);
  if (!hz) return;
  try {
    const got = await tuneTo(hz);
    if (!canTune()) setStatus('ft8-status', `Dial set to ${formatFrequency(hz)}: tune the radio there by hand (no CAT).`);
    else if (got !== hz) setStatus('ft8-status', `The radio went to ${formatFrequency(got)}, not ${formatFrequency(hz)}.`, 'bad');
    else setStatus('ft8-status', `Radio on ${formatFrequency(got)}.`, 'ok');
  } catch (err) {
    setStatus('ft8-status', `Could not tune the radio: ${err.message}`, 'bad');
    showBands();
  }
};
onSettingsChange((c) => { if ('catRig' in c) showBands(); });
let lastBand = '';
onFrequency((hz) => {
  dials.set(hz, correctedNow());
  const band = bandOf(hz);
  if (band && lastBand && band !== lastBand) $('ft8-clear').click();
  if (band) lastBand = band;
  showBands();
  remarkWorked();
});

// ---------------------------------------------------------------- the transmitter
// Each of our periods: encode the message chosen now and key up so the audio starts 0.5 s in.
// A transmission is made for the protocol of its period: a mode switch cancels it (deactivate).
let scheduled = null;      // { slot, cancel() }

function txTick() {
  if (!txEnabled || !active || scheduled || transmitting() || !myCall()) return;
  const now = correctedNow();
  const slot = txSlot(now, txEven, proto.lateMs, proto.periodMs);
  const fireAt = slotStart(slot) + proto.txDelayMs - settings.pttLeadMs;
  const wait = fireAt - now;
  if (wait > 400) return;
  let timer = null;
  scheduled = { slot, cancel() { clearTimeout(timer); scheduled = null; } };
  timer = setTimeout(() => transmitIn(slot), Math.max(0, wait));
}

async function transmitIn(slot) {
  try {
    if (!txEnabled) return;
    const n = qso?.next ?? 6;
    const text = currentMessages()[n];
    const got = await onAirText(text).catch(() => '');
    if (!txEnabled || !active) return;
    if (!sameText(got, text) && sendAsShown !== onAirKey(text)) {
      enableTx(false);
      if (got) setStatus('ft8-status', `Not sent: ${proto.name} would send "${got}", not "${text}". Press "Send as shown" to send it anyway.`, 'bad');
      else setStatus('ft8-status', `Not sent: ${proto.name} can't send "${text}".`, 'bad');
      return;
    }
    let pcm;
    try {
      if (proto.jt) {
        const r = await request({ type: 'tones', text, proto: proto.id });
        if (!r) throw new Error(`${proto.name} can't carry it`);
        if (!txEnabled || !active) return;
        pcm = jtPcm(r.tones, settings.ft8TxHz, proto.id, SAMPLE_RATE, { submode: submode() });
      } else pcm = encodePcm(text, settings.ft8TxHz, SAMPLE_RATE, proto.id);
    } catch (err) {
      enableTx(false);
      setStatus('ft8-status', `Can't send "${text}": ${err.message}`, 'bad');
      return;
    }
    repeats = repeats.text === text ? { n: repeats.n + 1, text } : { n: 1, text };
    addRow({ slot, d: { msg: text, freq: settings.ft8TxHz }, mine: true });
    convSent(slot, text);
    const cut = onAirWarning(text);   // shown in the QSO box already; said again as it goes out
    if (cut) setStatus('ft8-status', `Sent anyway: ${cut}`, 'bad');
    const ok = await sendAudio({ pcm, seconds: pcm.length / SAMPLE_RATE, name: `${txName()} "${text}"`, kind: proto.id, noWait: true, noId: true, noLog: true });
    if (!ok) return;
    if (qso) {
      const r = sent(qso, n, style());
      qso = r.qso;
      if (r.log) logQso(qso);
      if (qso.done) enableTx(false);
    }
    if (txEnabled && repeats.n >= REPEAT_LIMIT) {
      enableTx(false);
      setStatus('ft8-status', `Stopped after sending "${text}" ${REPEAT_LIMIT} times with no answer.`);
    }
  } finally {
    scheduled = null;
    showTxState();
  }
}

// A QSO that ended goes to the log (logentry.js has the entry), or first to the Log QSO dialog
// with "Confirm before logging" on (log-dialog.js). The Log QSO button logs the QSO in the box by
// hand, always through the dialog, and marks it logged so its RR73 or 73 doesn't log it again.
function logQso(q) {
  const draft = draftFromQso(q, { kind: proto.id, submode: submode(), freqHz: currentFrequency() });
  if (settings.ft8LogPrompt) confirmLog(draft); else logDraft(draft);
}
$('ft8-log').onclick = () => {
  if (!qso?.dx) { setStatus('ft8-status', 'No QSO to log: put the station in the DX call box first.', 'bad'); return; }
  qso = { ...qso, logged: true };
  confirmLog(draftFromQso(qso, { kind: proto.id, submode: submode(), freqHz: currentFrequency() }));
};

// ---------------------------------------------------------------- the clock
function showClockCheck() {
  const err = clockError(lastDts);
  const fix = $('ft8-fix-clock');
  if (err == null) { $('ft8-dt').textContent = ''; fix.disabled = true; return; }
  const off = Math.abs(err) >= 0.5;
  const dt = `${err >= 0 ? '+' : ''}${err.toFixed(1)}`, by = Math.abs(err).toFixed(1);
  $('ft8-dt').textContent = (!off ? `The stations heard last are at DT ${dt} s on the median, so this clock is right.`
    : err > 0 ? `The stations heard last are at DT ${dt} s on the median: this clock looks ${by} s fast.`
      : `The stations heard last are at DT ${dt} s on the median: this clock looks ${by} s slow.`);
  fix.disabled = !off;
  fix.onclick = () => {
    save({ ft8ClockOffset: Math.round((settings.ft8ClockOffset - err) * 10) / 10 });
    lastDts = [];
    showClockCheck();
  };
}

let active = false;
let lastSlotTicked = null;   // null after a switch: the first period seen is joined part way through
function clockTick() {
  if (!active) return;
  const now = correctedNow(), s = slotOf(now);
  // A line across the waterfall at each period's start, labelled with its UTC time, as WSJT-X.
  if (s !== lastSlotTicked) {
    if (lastSlotTicked != null) markWaterfallRow(utcLabel(slotStart(s)));
    lastSlotTicked = s;
  }
  const into = (now - slotStart(s)) / 1000;
  $('ft8-clock').textContent = utcLabel(now);
  // The clock runs from the computer's time either way; nothing decodes until the sound card is open.
  const idle = !isListening();
  $('ft8-panel').classList.toggle('idle', idle);
  $('ft8-idle').hidden = !idle;
  $('ft8-slot').value = into;
  const mine = txEnabled && isEven(s) === txEven;
  const sec = into.toFixed(1);   // whole sentences, each in the dictionaries
  $('ft8-slot').title = (isEven(s) ? (mine ? `${sec} s into the 1st period (ours)` : `${sec} s into the 1st period`)
    : (mine ? `${sec} s into the 2nd period (ours)` : `${sec} s into the 2nd period`));
}
setInterval(clockTick, 200);
setInterval(txTick, 100);

// ---------------------------------------------------------------- a recording
$('ft8-file').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    setStatus('ft8-status', `Decoding ${file.name}…`);
    const samples = await decodeAudioFile(file);
    const pieces = await request({ type: 'decodeFile', samples });
    let n = 0;
    for (const { offset, list } of pieces) {
      const label = `${file.name.slice(0, 14)} +${offset}s`;
      for (const d of list.sort((a, b) => a.freq - b.freq)) addRow({ slot: `file${offset}`, d, label });
      n += list.length;
    }
    setStatus('ft8-status', plural(pieces.length, '{2}: {3} decoded in {1} period.', '{2}: {3} decoded in {1} periods.', [pieces.length, file.name, n]), n ? 'ok' : '');
  } catch (err) {
    setStatus('ft8-status', `${file.name}: ${err.message}`, 'bad');
  }
  e.target.value = '';
};

onSettingsChange((changes) => {
  if ('callsign' in changes || 'ft8Depth' in changes || 'ft8ClockOffset' in changes) sendConfig();
  if ('ft8CqOnly' in changes || 'callsign' in changes) refilter();
  if ('callsign' in changes || 'grid' in changes || 'jt65Shorthand' in changes) showQso();
  if ('jt65Shorthand' in changes) sendConfig();
  if (['jt65Vhf', 'jt65Avg', 'jt65Deep', 'jt65Ap'].some((k) => k in changes)) { sendConfig(); showVhf(); sendJtContext(); }
  if ('jt65Submode' in changes && proto.id === 'jt65') {   // wider or narrower: keep the signal inside 3 kHz
    const hz = txHzFor(settings.ft8TxHz, width().bw);
    if (hz !== settings.ft8TxHz) { save({ ft8TxHz: hz }); refreshBound('ft8TxHz'); }
    sendConfig();
    showMarks();
  }
  if ('ft8TxHz' in changes) showMarks();
});
onTxChange(() => showTxState());

// ---------------------------------------------------------------- the conversation
// The QSO in progress read top to bottom, as WSJT-X's Rx Frequency pane: what we sent, calls to
// us, and everything the DX sends (conversation.js decides). Earlier QSOs stay above, dimmed.
let conv = emptyConversation();
function convHeard(d, slot) {
  if (typeof slot !== 'number') return;   // a recording's decodes are not on the air now
  conv = addDecode(conv, d, { t: slotStart(slot), me: myCall(), dx: qso?.dx });
  showConversation();
}
function convSent(slot, text) {
  conv = addSent(conv, { t: slotStart(slot), text });
  showConversation();
}
function showConversation() {
  const box = $('ft8-conv');
  box.textContent = '';
  let gen = null;
  for (const l of conv.lines) {
    if (gen != null && l.gen !== gen) box.append(Object.assign(document.createElement('li'), { className: 'sep' }));
    gen = l.gen;
    const li = document.createElement('li');
    li.className = l.why + (l.gen < conv.gen ? ' old' : '');
    for (const c of [utcLabel(l.t), l.mine ? 'TX' : String(l.snr), l.text]) li.append(Object.assign(document.createElement('span'), { textContent: c }));
    box.append(li);
  }
  if (gen !== conv.gen) {   // nothing yet in this one
    if (gen != null) box.append(Object.assign(document.createElement('li'), { className: 'sep' }));
    const text = !qso ? 'Your QSO shows here: what you send, calls to you, and what the station you work sends.'
      : qso.dx ? `Nothing from or to ${qso.dx} yet.` : 'Calling CQ: answers to you show here.';
    box.append(Object.assign(document.createElement('li'), { className: 'none', textContent: text }));
  }
  box.scrollTop = box.scrollHeight;
}
showConversation();

// ---------------------------------------------------------------- the modes
// FT8, FT4, JT65 and JT9 share the panel (data-mode="ft8 ft4 jt65 jt9"), the settings and this controller; activating
// one sets the protocol, the period clock and the decoder, and starts the band activity afresh.
function useProtocol(p) {
  if (p === proto) return;
  proto = p;
  $('ft8-list').tBodies[0].textContent = '';
  $('ft8-count').textContent = '';
  lastSlotShown = null;
  lastDts = [];
  showClockCheck();
  setQso(null);
  showBands();
}

let started = false;
function makeMode(id, title) {
  const p = PROTOCOLS[id];
  return {
    id,
    name: p.name,
    title,
    logLabels: { qso: { [id]: `${p.name} QSO with` } },
    txStatusId: 'ft8-tx-status',   // no Transmit panel: the transmitter's status shows in the QSO box
    init() {
      request({ type: 'ping', proto: id }).then(
        () => showHeaderState({ mode: id, ready: true, text: `${p.name} ready` }),
        (err) => showHeaderState({ mode: id, ready: false, text: `${p.name} decoder failed: ${err.message}` }),
      );
      if (started) return;
      started = true;
      sendConfig();
      showQso();
    },
    activate() {
      useProtocol(p);
      sendConfig();
      $('ft8-title').textContent = p.name;
      $('ft8-panel').dataset.proto = id;
      $('jt65-sh-row').hidden = id !== 'jt65';
      $('jt65-sub-row').hidden = id !== 'jt65';
      showVhf();
      $('ft8-slot').max = p.periodMs / 1000;
      $('ft8-slot').value = 0;
      active = true;
      lastSlotTicked = null;
      clockTick();
      showMarks();
      showBands();
    },
    waterfallClick,
    waterfallHint: 'click to transmit here',
    waterfallHelp: `The radio's audio from 0 to 3 kHz. Each ${p.name} signal is a short stripe. Your TX frequency is the red mark and the station you're working the green one. Click a clear spot to transmit there. A line with the UTC time marks each period's start; Gain and Zero above set the brightness.`,
    // The waterfall's 200 rows hold two periods (FT8 a row each 150 ms, FT4 75 ms, JT 600 ms), so a whole
    // transmission shows between two period lines.
    waterfallRowMs: p.periodMs / 100,
    deactivate() {
      active = false;
      enableTx(false);
      scheduled?.cancel();
      worker.postMessage({ type: 'stop' });
    },
    attachInput(port) { worker.postMessage({ type: 'rxPort' }, [port]); },
    signalPresent: () => false,   // the band is shared by the clock, not by waiting
    txActive(on) { worker.postMessage({ type: 'txActive', on }); },
  };
}

export const ft8 = makeMode('ft8', 'weak-signal QSOs, WSJT-X compatible');
export const ft4 = makeMode('ft4', 'fast QSOs for contests, WSJT-X compatible');
export const jt65 = makeMode('jt65', 'JT65A: 1-minute weak-signal QSOs, WSJT-X compatible');
export const jt9 = makeMode('jt9', 'JT9-1: 1-minute weak-signal QSOs in 16 Hz, WSJT-X compatible');
export default ft8;
