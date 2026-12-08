// The RTTY mode: 45.45 baud Baudot with fldigi's modem (rtty-worker.js runs it, compiled to
// WebAssembly). Received text scrolls in a pane, where a click on a callsign puts it in the Call
// box; text typed in the TX box goes out with Send, shown in the receive pane as it is sent; a
// QSO is logged with the Log QSO button. A click on the waterfall tunes the receiver and
// transmitter there (the centre between mark and space). The shell (../../app.js) calls the hooks.
import './defaults.js';
import { settings, save, onSettingsChange, refreshBound } from '../../settings.js';
import { currentFrequency } from '../../ptt.js';
import { SAMPLE_RATE, isListening, setWaterfallMarks } from '../../audio.js';
import { sendAudio, sendTune, transmitting, stopTransmitting, onTxChange, waterfallTextPcm } from '../../transmit.js';
import { log } from '../../log.js';
import { $, setStatus, showHeaderState } from '../../ui.js';
import { sendableText, airtime, splitWords, callIn, cleanRx, cqText, callDeText, qsoEntry, qsoProblem } from './text.js';

const STATUS = 'rtty-status';
const MAX_SPANS = 8000;   // words and spaces kept in the receive pane

// ---------------------------------------------------------------- the worker
const worker = new Worker(new URL('./rtty-worker.js', import.meta.url), { type: 'module' });
const pending = new Map();
let nextId = 1;
function request(msg, transfer = []) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ ...msg, id }, transfer);
  });
}
worker.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'rx') return onRx(m);
  if (m.type === 'failed') return worker.onerror(m);
  const p = pending.get(m.id);
  if (!p) return;
  pending.delete(m.id);
  if (m.type === 'error') p.reject(new Error(m.message)); else p.resolve(m.result);
};
worker.onerror = (e) => {
  showHeaderState({ mode: 'rtty', ready: false, text: 'RTTY modem failed' });
  setStatus(STATUS, `The RTTY modem did not load: ${e.message || 'unknown error'}`, 'bad');
};

const modemConfig = () => ({
  shift: settings.rttyShift, baud: settings.rttyBaud, reverse: settings.rttyReverse, usos: settings.rttyUsos,
  afc: settings.rttyAfc, squelch: settings.rttySquelch, squelchLevel: settings.rttySquelchLevel,
});
const sendConfig = () => worker.postMessage({ type: 'config', cfg: modemConfig() });
const sendFreq = () => worker.postMessage({ type: 'freq', hz: settings.rttyFreq });

// ---------------------------------------------------------------- receiving
let active = false;
let rxHz = null;            // where AFC has the receiver
let lastSignal = 0;         // performance.now() when the metric was last over the squelch
function onRx({ text, freq, metric, snr }) {
  if (text) addText(cleanRx(text), 'rx');
  $('rtty-level').value = metric;
  $('rtty-level').title = `Signal metric ${Math.round(metric)} of 100 (noise alone reads about 3), s/n ${Math.round(snr)} dB`;
  $('rtty-snr').textContent = metric > 0 ? `${Math.round(snr)}` : '–';
  if (metric >= settings.rttySquelchLevel) lastSignal = performance.now();
  if (rxHz == null || Math.abs(freq - rxHz) >= 1) {
    rxHz = freq;
    $('rtty-afc-hz').textContent = Math.abs(freq - settings.rttyFreq) >= 1 ? `AFC ${Math.round(freq)} Hz` : '';
    showMarks();
  }
}

// The receive pane: words and the space between them, each a span; a word that looks like a
// callsign is a link to the Call box. The last word stays open until a space ends it, so a
// callsign that arrives in two pieces is still found.
let open = null;   // { span, kind }: the word still arriving
function addText(text, kind) {
  const pane = $('rtty-rx');
  const atBottom = pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 30;
  let s = text;
  if (open && open.kind === kind) { s = open.span.textContent + s; open.span.remove(); }
  open = null;
  const words = splitWords(s);
  words.forEach((w, i) => {
    const span = document.createElement('span');
    span.textContent = w.text;
    span.className = `rtty-${kind}` + (w.call ? ' rtty-call' : '');
    if (w.call) span.title = `Click to put ${callIn(w.text)} in the Call box`;
    pane.append(span);
    if (i === words.length - 1 && !/\s$/.test(w.text)) open = { span, kind };
  });
  while (pane.childElementCount > MAX_SPANS) pane.firstElementChild.remove();
  if (atBottom) pane.scrollTop = pane.scrollHeight;
}
$('rtty-rx').addEventListener('click', (e) => {
  const span = e.target.closest('.rtty-call');
  if (span) setCall(callIn(span.textContent));
});
$('rtty-rx-clear').onclick = () => { $('rtty-rx').textContent = ''; open = null; };

// ---------------------------------------------------------------- the frequency
function showMarks() {
  if (!active) return;
  const f = rxHz ?? settings.rttyFreq, half = settings.rttyShift / 2, bw = settings.rttyBaud * 1.5;
  const mark = settings.rttyReverse ? f - half : f + half, space = settings.rttyReverse ? f + half : f - half;
  setWaterfallMarks([
    { hz: mark, bw, kind: 'rtty-mark', label: 'M' },
    { hz: space, bw, kind: 'rtty-space', label: 'S' },
  ]);
}
function waterfallClick(hz) {
  save({ rttyFreq: Math.round(Math.min(3000, Math.max(200, hz))) });
  refreshBound('rttyFreq');
}

// ---------------------------------------------------------------- the QSO
let timeOn = null;   // when the station in the Call box was first put there
function setCall(call) {
  if (!call) return;
  if (call !== $('rtty-call').value.trim().toUpperCase()) timeOn = Date.now();
  $('rtty-call').value = call;
  showMacros();
}
$('rtty-call').addEventListener('input', () => {
  const v = $('rtty-call').value.toUpperCase().replace(/[^A-Z0-9/]/g, '');
  if (v !== $('rtty-call').value) $('rtty-call').value = v;
  timeOn = v ? timeOn ?? Date.now() : null;
  showMacros();
});
$('rtty-log').onclick = () => {
  const q = { call: $('rtty-call').value, rstSent: $('rtty-rst-sent').value, rstRcvd: $('rtty-rst-rcvd').value };
  const problem = qsoProblem(q);
  if (problem) { setStatus(STATUS, problem, 'bad'); return; }
  const e = qsoEntry({ ...q, timeOn, dialHz: currentFrequency() || 0, audioHz: rxHz ?? settings.rttyFreq, baud: settings.rttyBaud, shift: settings.rttyShift });
  log(e);
  setStatus(STATUS, `Logged the QSO with ${e.callsign}.`, 'ok');
  $('rtty-call').value = '';
  $('rtty-rst-sent').value = $('rtty-rst-rcvd').value = '599';
  timeOn = null;
  showMacros();
};

// ---------------------------------------------------------------- sending
// The TX box is typed into ahead of time; Send takes what is in it and empties it, so the next
// over can be typed while this one goes out. The text appears in the receive pane, in another
// colour, as each character is sent.
function insertText(text) {
  const box = $('rtty-tx');
  const { selectionStart: a, selectionEnd: b, value } = box;
  box.value = value.slice(0, a) + text + value.slice(b);
  box.selectionStart = box.selectionEnd = a + text.length;
  box.focus();
  showTxNote();
}
function showMacros() {
  const call = $('rtty-call').value.trim();
  $('rtty-callde').textContent = `${call || 'Call'} de ${settings.callsign || 'me'}`;
  $('rtty-callde').disabled = !call;
}
$('rtty-cq').onclick = () => insertText(cqText(settings.callsign));
$('rtty-callde').onclick = () => insertText(callDeText($('rtty-call').value.trim(), settings.callsign));
$('rtty-tx-clear').onclick = () => { $('rtty-tx').value = ''; showTxNote(); };
$('rtty-tx').addEventListener('input', showTxNote);
$('rtty-tx').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); }
});
function showTxNote() {
  const { text, dropped } = sendableText($('rtty-tx').value);
  const secs = airtime(text, { baud: settings.rttyBaud, usos: settings.rttyUsos });
  $('rtty-tx-note').textContent = !text.trim() ? '' :
    `${text.length} characters, about ${Math.round(secs)} s` + (dropped.length ? `. Baudot can't send ${dropped.map((c) => (c === ' ' ? 'space' : c)).join(' ')}: left out.` : '');
}

let echo = null;   // { list, i, start }: our text going out, shown as it is sent
function showEcho(upTo) {
  if (!echo) return;
  let s = '';
  while (echo.i < echo.list.length && echo.list[echo.i].t <= upTo) s += echo.list[echo.i++].ch;
  if (s) addText(cleanRx(s), 'tx');
}
let echoTimer = null;

async function send() {
  if (transmitting()) return;
  const { text } = sendableText($('rtty-tx').value);
  if (!text.trim()) { setStatus(STATUS, 'Type something in the TX box to send.', 'bad'); return; }
  let enc;
  try {
    enc = await request({ type: 'encode', text, hz: settings.rttyFreq });
  } catch (err) {
    setStatus(STATUS, `Can't send: ${err.message}`, 'bad');
    return;
  }
  $('rtty-tx').value = '';
  showTxNote();
  setStatus(STATUS, '');
  // The waterfall text, if on, goes first with half a second after it (transmit.js).
  const lead = settings.wfId ? waterfallTextPcm().length / SAMPLE_RATE + 0.5 : 0;
  echo = { list: enc.echo, i: 0, start: null, lead };
  if (!text.startsWith('\n') && !/\n$/.test($('rtty-rx').textContent || '\n')) addText('\n', 'tx');   // start on a new line
  const firstLine = text.trim().split('\n')[0];
  const ok = await sendAudio({
    pcm: enc.pcm, seconds: enc.pcm.length / SAMPLE_RATE, kind: 'rtty', text,
    name: `RTTY "${firstLine.length > 30 ? firstLine.slice(0, 29) + '…' : firstLine}"`,
    mode: `RTTY ${settings.rttyBaud} Bd, ${settings.rttyShift} Hz`,
  });
  clearInterval(echoTimer);
  if (echo) {
    showEcho(ok ? Infinity : (performance.now() - (echo.start ?? performance.now())) / 1000 - echo.lead);
    if (!ok && echo.i < echo.list.length) addText(' [stopped]\n', 'tx');
  }
  echo = null;
}
$('rtty-send').onclick = send;
$('rtty-stop').onclick = () => stopTransmitting();
$('rtty-tune').onclick = sendTune;

function onTxActive(on) {
  worker.postMessage({ type: 'txActive', on });
  if (on && echo && echo.start == null) {
    echo.start = performance.now() + settings.pttLeadMs;
    echoTimer = setInterval(() => showEcho((performance.now() - echo.start) / 1000 - echo.lead), 100);
  }
}

function showTxState() {
  const on = transmitting();
  $('rtty-send').disabled = on;
  $('rtty-stop').disabled = !on;
}
onTxChange(showTxState);

// ---------------------------------------------------------------- idle note and settings
setInterval(() => {
  if (!active) return;
  const idle = !isListening();
  $('rtty-idle').hidden = !idle;
}, 500);
$('rtty-listen').onclick = () => $('listen').click();

onSettingsChange((changes) => {
  if (['rttyShift', 'rttyBaud', 'rttyReverse', 'rttyUsos', 'rttyAfc', 'rttySquelch', 'rttySquelchLevel'].some((k) => k in changes)) sendConfig();
  if ('rttyFreq' in changes) { sendFreq(); rxHz = null; $('rtty-afc-hz').textContent = ''; showMarks(); }
  if ('rttyShift' in changes || 'rttyReverse' in changes || 'rttyBaud' in changes) showMarks();
  if ('rttyBaud' in changes || 'rttyUsos' in changes) showTxNote();
  if ('callsign' in changes) showMacros();
});

let started = false;
export default {
  id: 'rtty',
  name: 'RTTY',
  title: 'radioteletype, 45.45 baud Baudot',
  logLabels: { tx: { rtty: 'RTTY' }, qso: { rtty: 'RTTY QSO with' } },
  txStatusId: 'rtty-tx-status',   // no Transmit panel: the transmitter's status shows by the TX box
  init() {
    request({ type: 'ping' }).then(() => showHeaderState({ mode: 'rtty', ready: true, text: 'RTTY ready' }));
    if (started) return;
    started = true;
    sendConfig();
    sendFreq();
    showMacros();
    showTxState();
  },
  activate() {
    active = true;
    rxHz = null;
    showMarks();
  },
  deactivate() {
    active = false;
    worker.postMessage({ type: 'stop' });
  },
  waterfallClick,
  attachInput(port) { worker.postMessage({ type: 'rxPort' }, [port]); },
  // "Wait while busy": an RTTY signal heard in the last 2 s at our frequency.
  signalPresent: () => performance.now() - lastSignal < 2000,
  txActive: onTxActive,
};
