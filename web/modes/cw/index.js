// The CW mode: fldigi's CW decoder and keyer (cw-worker.js) with a receive pane, a type-ahead
// transmit box, CQ and "call DE me" macros, and Log QSO. The receive frequency is also the
// transmit frequency, as in fldigi; a click on the waterfall moves both. The shell (../../app.js)
// calls the hooks on the object exported at the end.
import './defaults.js';
import { settings, save, onSettingsChange, refreshBound } from '../../settings.js';
import { currentFrequency } from '../../ptt.js';
import { isListening, setWaterfallMarks } from '../../audio.js';
import { sendAudio, sendTune, transmitting, stopTransmitting } from '../../transmit.js';
import { log } from '../../log.js';
import { MORSE } from '../../ops.js';
import { $, setStatus, showHeaderState } from '../../ui.js';
import { looksLikeCall, MACROS, expandMacro, keyerText, unsendable, cwLogEntry, validRst } from './text.js';

const MAX_NODES = 4000;   // receive pane: words and spaces kept
const IDLE_HOLD_MS = 3000;   // sending: the box empty this long ends the transmission

// ---------------------------------------------------------------- the worker
const worker = new Worker(new URL('./cw-worker.js', import.meta.url), { type: 'module' });
const pending = new Map();
let nextId = 1;
let ready = false;
let heard = { wpm: 0, metric: 0, time: 0 };
function request(msg) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ ...msg, id });
  });
}
worker.onmessage = (e) => {
  const m = e.data;
  switch (m.type) {
    case 'ready':
      ready = true;
      showHeaderState({ mode: 'cw', ready: true, text: 'CW ready' });
      return;
    case 'failed': return failed(m.message);
    case 'text': return addRx(m.text);
    case 'state': heard = { ...m, time: performance.now() }; return showLevel();
    default: {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.type === 'error') p.reject(new Error(m.message)); else p.resolve(m.result);
    }
  }
};
worker.onerror = (e) => failed(e.message);
function failed(why) {
  showHeaderState({ mode: 'cw', ready: false, text: 'CW modem failed' });
  setStatus('cw-status', `The CW modem did not load: ${why || 'unknown error'}`, 'bad');
}

const txWpm = () => Math.max(5, Math.min(60, Number(settings.cwTxWpm) || 20));
const rxHz = () => Math.max(200, Math.min(3000, Number(settings.cwFreq) || 700));
const farnsworth = () => { const f = Number(settings.cwFarnsworth) || 0; return f > 0 && f < txWpm() ? f : 0; };
const bandwidth = () => (settings.cwMatched ? 2 * txWpm() : Number(settings.cwBandwidth) || 150);

function sendConfig() {
  worker.postMessage({
    type: 'config', freq: rxHz(), bandwidth: Number(settings.cwBandwidth) || 150, matched: !!settings.cwMatched,
    wpm: txWpm(), track: true, squelch: Number(settings.cwSquelch) || 0, squelchOn: !!settings.cwSquelchOn,
  });
}

// ---------------------------------------------------------------- receive pane
// Words arrive a character at a time. The word being received is a span; when a space ends it,
// a word that looks like a callsign is marked, and a click on it copies it into the Call field.
const pane = $('cw-rx');
let word = null;   // the span of the word being received
let lastClass = '';
function atBottom() { return pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 30; }
function trim() { while (pane.childNodes.length > MAX_NODES) pane.firstChild.remove(); }
function endWord() {
  if (word && !word.classList.contains('sent') && looksLikeCall(word.textContent)) word.classList.add('call');
  word = null;
}
function span(cls) { const s = document.createElement('span'); if (cls) s.className = cls; return s; }
function addRx(text, cls = '') {
  const stick = atBottom();
  if (cls !== lastClass) {
    // a new line where our transmission starts or ends, as fldigi does
    endWord();
    lastClass = cls;
    if (pane.textContent && !/\n$/.test(pane.textContent)) pane.append('\n');
  }
  for (const ch of text) {
    if (/\s/.test(ch)) {
      endWord();
      if (cls) pane.append(Object.assign(span(cls), { textContent: ch }));
      else pane.append(ch);
    } else {
      if (!word) { word = span(cls); pane.append(word); }
      word.textContent += ch;
    }
  }
  trim();
  if (stick) pane.scrollTop = pane.scrollHeight;
}
// What we send is shown in the pane too, in grey, as fldigi does.
function addSent(text) { addRx(text, 'sent'); }

pane.addEventListener('click', (e) => {
  const el = e.target.closest?.('.call');
  if (el) setCall(el.textContent);
});
$('cw-rx-clear').onclick = () => { pane.textContent = ''; word = null; };

// ---------------------------------------------------------------- the QSO: call, reports, log
let timeOn = null;   // when the Call field was filled in
function setCall(call) {
  const c = call.toUpperCase();
  if ($('cw-call').value !== c) { $('cw-call').value = c; timeOn = Date.now(); }
  setStatus('cw-tx-status', '');
}
$('cw-call').addEventListener('input', () => {
  $('cw-call').value = $('cw-call').value.toUpperCase().replace(/[^A-Z0-9/]/g, '');
  timeOn = $('cw-call').value ? timeOn || Date.now() : null;
});
$('cw-log').onclick = () => {
  const call = $('cw-call').value.trim().toUpperCase();
  const rstSent = $('cw-rst-sent').value.trim().toUpperCase(), rstRcvd = $('cw-rst-rcvd').value.trim().toUpperCase();
  if (!call || !/[0-9]/.test(call)) return setStatus('cw-tx-status', 'Enter their callsign in Call first (or click it in the receive text).', 'bad');
  if (!validRst(rstSent) || !validRst(rstRcvd)) return setStatus('cw-tx-status', 'A report is 3 digits like 599 (or 5NN).', 'bad');
  // The frequency of the signal: the dial plus the audio frequency, as fldigi logs it (radio on USB).
  const dial = currentFrequency();
  log(cwLogEntry({ call, rstSent, rstRcvd, timeOn, freqHz: dial ? dial + rxHz() : null }));
  setStatus('cw-tx-status', `Logged a CW QSO with ${call}.`, 'ok');
  $('cw-call').value = '';
  $('cw-rst-sent').value = $('cw-rst-rcvd').value = '599';
  timeOn = null;
};

// ---------------------------------------------------------------- transmit
// Send takes the text in the box; while it plays, transmit.js asks for more (item.more) and gets
// the next word typed meanwhile, so the box can be typed ahead of the keyer. Words handed to the
// keyer leave the box and show in the receive pane. With nothing typed for 3 s, it ends.
const box = $('cw-tx');
let sending = null;   // { sent: '', idleSince, stop } while our transmission runs

// The next piece of the box to send: up to the end of its first word, and the space after it.
function takeWord() {
  const v = box.value;
  const m = v.match(/^\s*\S+\s?|^\s+/);
  if (!m) return '';
  const taken = m[0];
  const caret = [box.selectionStart, box.selectionEnd];
  box.value = v.slice(taken.length);
  box.setSelectionRange(Math.max(0, caret[0] - taken.length), Math.max(0, caret[1] - taken.length));
  return taken;
}
async function encode(text) {
  return request({ type: 'encode', text: keyerText(text), wpm: txWpm(), farnsworth: farnsworth(), hz: rxHz() });
}

async function send() {
  if (transmitting()) return;
  if (!ready) { setStatus('cw-tx-status', 'The CW modem is still loading.', ''); return; }
  const first = takeWord();
  if (!first.trim()) { setStatus('cw-tx-status', 'Type the text to send first.', ''); box.focus(); return; }
  const run = { sent: first, idleSince: null, stopped: false };
  sending = run;
  addSent(first);
  const pcm = await encode(first);
  const wpm = txWpm();
  const more = async () => {
    if (run.stopped) return null;
    const next = takeWord();
    if (!next) {
      run.idleSince ??= performance.now();
      return performance.now() - run.idleSince > IDLE_HOLD_MS ? null : new Int16Array(0);
    }
    run.idleSince = null;
    run.sent += next;
    addSent(next);
    return encode(next);
  };
  const ok = await sendAudio({
    pcm, seconds: pcm.length / 48000, name: 'CW', kind: 'cw', mode: `CW ${wpm} WPM`, more,
    noId: true, noWait: true, noLog: true,
  });
  sending = null;
  const text = run.sent.trim();
  if (text) {
    log({ dir: 'tx', kind: 'cw', name: text.length > 60 ? text.slice(0, 57) + '…' : text, text, mode: `CW ${wpm} WPM`, freqHz: currentFrequency() || null });
  }
  if (!ok && box.value.trim()) setStatus('cw-tx-status', 'Stopped. The text not yet sent is still in the box.', '');
}
function stop() {
  if (sending) sending.stopped = true;
  stopTransmitting();
}
$('cw-send').onclick = send;
$('cw-stop').onclick = stop;
$('cw-tx-clear').onclick = () => { box.value = ''; showTxNote(); box.focus(); };
box.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); }
});
box.addEventListener('input', showTxNote);
function insert(text) {
  const v = box.value;
  box.value = v + (v && !/\s$/.test(v) ? ' ' : '') + text;
  showTxNote();
  box.focus();
}
$('cw-cq').onclick = () => insert(expandMacro(MACROS.cq, { mycall: settings.callsign || 'N0CALL' }) + ' ');
$('cw-de').onclick = () => {
  const call = $('cw-call').value.trim();
  if (!call) { setStatus('cw-tx-status', 'Put their callsign in Call first (click it in the receive text).', ''); return; }
  insert(expandMacro(MACROS.de, { call, mycall: settings.callsign || 'N0CALL' }));
};
$('cw-tune').onclick = () => sendTune();

function showTxNote() {
  const bad = unsendable(box.value, MORSE);
  $('cw-tx-note').textContent = bad.length ? `No Morse for ${bad.join(' ')}: skipped.` : '';
}

// ---------------------------------------------------------------- level, speed, waterfall
function showLevel() {
  $('cw-wpm-heard').textContent = heard.wpm ? String(heard.wpm) : '–';
  $('cw-level').style.width = `${Math.max(0, Math.min(100, heard.metric || 0))}%`;
  $('cw-sql-mark').style.left = `${Math.max(0, Math.min(98, Number(settings.cwSquelch) || 0))}%`;
  $('cw-sql-mark').hidden = !settings.cwSquelchOn;
}
let active = false;
function showMarks() {
  if (!active) return;
  const bw = bandwidth();
  setWaterfallMarks([{ hz: rxHz() - bw / 2, bw, kind: 'tx', label: `${rxHz()}` }]);
}
function waterfallClick(hz) {
  save({ cwFreq: Math.round(Math.max(200, Math.min(3000, hz))) });
  refreshBound('cwFreq');
}
onSettingsChange((changes) => {
  if (Object.keys(changes).some((k) => k.startsWith('cw') && k !== 'cwId' && k !== 'cwWpm')) {
    sendConfig();
    showMarks();
    showLevel();
  }
});

let idleTimer = null;
function showIdle() {
  $('cw-idle').hidden = isListening();
}
$('cw-listen').onclick = () => { if (!isListening()) $('listen').click(); };

export default {
  id: 'cw',
  name: 'CW',
  title: 'Morse code, with fldigi\'s decoder',
  logLabels: { tx: { cw: 'CW' }, qso: { cw: 'CW QSO with' } },
  txStatusId: 'cw-tx-status',   // no Transmit panel: the transmitter's status shows in the CW panel
  init() {
    sendConfig();
    showLevel();
    showTxNote();
    if (!ready) showHeaderState({ mode: 'cw', ready: false, text: 'Loading CW modem…' });
  },
  activate() {
    active = true;
    showMarks();
    showIdle();
    idleTimer = setInterval(showIdle, 1000);
  },
  deactivate() {
    active = false;
    clearInterval(idleTimer);
    stop();
    worker.postMessage({ type: 'stop' });
  },
  waterfallClick,
  attachInput(port) { worker.postMessage({ type: 'rxPort' }, [port]); },
  // "Wait while busy": a CW signal at our frequency (fldigi's metric over the squelch, or 50).
  signalPresent: () => performance.now() - heard.time < 1000 && heard.metric > Math.max(50, settings.cwSquelchOn ? Number(settings.cwSquelch) : 0),
  txActive(on) { worker.postMessage({ type: 'txActive', on }); },
};
