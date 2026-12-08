// The PSK mode: PSK31, PSK63 and PSK125 keyboard QSOs with fldigi's modem (psk-worker.js runs it).
// Receive: the text of the signal at the RX frequency (a click on the waterfall sets it, and
// fldigi's search finds the signal near the click), with fldigi's AFC and squelch and its signal
// readings. Transmit: the text typed in the TX box, as fldigi sends it, at the RX frequency or,
// with Split, at the TX frequency. A word that looks like a callsign can be clicked into the Call
// box, and Log QSO logs the QSO. The shell (../../app.js) calls the hooks on the object exported
// at the end.
import './defaults.js';
import { settings, save, onSettingsChange } from '../../settings.js';
import { currentFrequency } from '../../ptt.js';
import { formatFrequency } from '../../cat.js';
import { SAMPLE_RATE, decodeAudioFile, isListening, setWaterfallMarks } from '../../audio.js';
import { sendAudio, sendTune, transmitting, stopTransmitting, onTxChange } from '../../transmit.js';
import { log } from '../../log.js';
import { $, setStatus, showHeaderState, openSetup } from '../../ui.js';
import { submodeOf, splitCalls, pskLogEntry, checkQso } from './psk-core.js';

const STATUS = 'psk-status';
const MAX_SEGMENTS = 300;     // pieces of received and sent text kept on screen
const HZ_MIN = 200, HZ_MAX = 2900;
const clampHz = (hz) => Math.round(Math.min(HZ_MAX, Math.max(HZ_MIN, hz)));

// ---------------------------------------------------------------- the worker
const worker = new Worker(new URL('./psk-worker.js', import.meta.url), { type: 'module' });
const pending = new Map();
let nextId = 1;
function request(msg) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ ...msg, id });
  });
}
function failed(why) {
  showHeaderState({ mode: 'psk', ready: false, text: 'PSK modem failed' });
  setStatus(STATUS, `The PSK modem did not load: ${why}`, 'bad');
}
worker.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'text') return addText('rx', m.text);
  if (m.type === 'stats') return showStats(m);
  if (m.type === 'failed') return failed(m.message);
  const p = pending.get(m.id);
  if (!p) return;
  pending.delete(m.id);
  if (m.type === 'error') p.reject(new Error(m.message)); else p.resolve(m.value);
};
worker.onerror = (e) => failed(e.message || 'unknown error');

const sub = () => submodeOf(settings.pskSubmode);
const sendConfig = () => worker.postMessage({
  type: 'config', submode: sub().id, afc: settings.pskAfc, squelch: settings.pskSquelch, level: settings.pskSqlLevel,
});

// ---------------------------------------------------------------- frequencies
// The receiver's frequency moves with AFC; the worker reports it with the signal readings.
let rxHz = settings.pskRxHz;
const txHz = () => (settings.pskSplit ? settings.pskTxHz : Math.round(rxHz));

function tune(hz, search = false) {
  rxHz = clampHz(hz);
  save({ pskRxHz: rxHz });
  worker.postMessage({ type: 'tune', hz: rxHz, search });
  showFrequencies();
}

let lastMarks = '';
function showFrequencies() {
  const rx = $('psk-rx-hz'), tx = $('psk-tx-hz');
  if (document.activeElement !== rx) rx.value = Math.round(rxHz);
  if (document.activeElement !== tx) tx.value = txHz();
  tx.disabled = !settings.pskSplit;
  if (!active) return;
  const bw = sub().bw;
  const marks = settings.pskSplit
    ? [{ hz: rxHz, bw, kind: 'dx', label: `RX ${Math.round(rxHz)}` }, { hz: settings.pskTxHz, bw, kind: 'tx', label: `TX ${settings.pskTxHz}` }]
    : [{ hz: rxHz, bw, kind: 'tx', label: `RX/TX ${Math.round(rxHz)}` }];
  const key = JSON.stringify(marks.map((m) => [Math.round(m.hz), m.kind, m.bw]));
  if (key !== lastMarks) { lastMarks = key; setWaterfallMarks(marks); }
}

// A click on the waterfall tunes the receiver there and looks for the signal (fldigi's search,
// 25 Hz either side for a signal 9 dB over the noise); without Split, TX follows.
function waterfallClick(hz) {
  tune(hz, true);
  setStatus(STATUS, `Receiving at ${Math.round(hz)} Hz${settings.pskAfc ? ': AFC will follow the signal' : ''}.`);
}

$('psk-rx-hz').onchange = () => {
  const v = Number($('psk-rx-hz').value);
  if (Number.isFinite(v)) tune(v);
};
$('psk-tx-hz').onchange = () => {
  const v = Number($('psk-tx-hz').value);
  if (Number.isFinite(v)) save({ pskTxHz: clampHz(v) });
  showFrequencies();
};

// ---------------------------------------------------------------- signal readings
// As fldigi shows them: the signal quality bar (0-100) with the squelch level on it, DCD (the
// squelch is open), S/N and, in PSK31, IMD.
let dcd = false;
let savedAt = 0;
function showStats(s) {
  rxHz = s.hz;
  dcd = !!s.dcd;
  // Where the search or AFC took the receiver is kept for next time (at most every 5 s).
  if (Math.abs(Math.round(rxHz) - settings.pskRxHz) >= 1 && performance.now() - savedAt > 5000) {
    savedAt = performance.now();
    save({ pskRxHz: Math.round(rxHz) });
  }
  showFrequencies();
  $('psk-level-fill').style.width = `${Math.max(0, Math.min(100, s.metric))}%`;
  $('psk-level-fill').classList.toggle('open', !settings.pskSquelch || s.metric > settings.pskSqlLevel);
  $('psk-level').title = `Signal quality ${s.metric} of 100 (fldigi's squelch meter); squelch ${settings.pskSquelch ? `at ${settings.pskSqlLevel}` : 'off'}`;
  $('psk-dcd').dataset.state = dcd ? 'good' : 'idle';
  $('psk-snr').textContent = s.snr == null ? '–' : s.snr;
  $('psk-q').textContent = sub().id === 'psk31' ? `IMD ${s.imd == null ? '–' : s.imd} dB` : `phase ${s.phase == null ? '–' : s.phase}%`;
  $('psk-readings').classList.toggle('stale', !dcd);
}
function showSquelch() {
  $('psk-level-sql').style.left = `${settings.pskSquelch ? settings.pskSqlLevel : 0}%`;
  $('psk-level-sql').hidden = !settings.pskSquelch;
}

// ---------------------------------------------------------------- the text
// Received text (and our own, in red, as it goes out), in pieces of one kind. Only the last piece
// changes; words that look like callsigns are links that copy the call to the Call box.
const segments = [];   // { kind: 'rx' | 'tx', text, el }
function addText(kind, text) {
  const box = $('psk-rx');
  const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 30;
  let seg = segments.at(-1);
  for (const ch of text) {
    if (ch === '\b') { if (seg?.kind === kind) seg.text = seg.text.slice(0, -1); continue; }
    if (!seg || seg.kind !== kind || (seg.text.length > 1500 && seg.text.endsWith('\n'))) {
      if (seg) render(seg);
      seg = { kind, text: '', el: Object.assign(document.createElement('span'), { className: `psk-seg-${kind}` }) };
      segments.push(seg);
      box.append(seg.el);
    }
    seg.text += ch;
  }
  if (seg) render(seg);
  while (segments.length > MAX_SEGMENTS) segments.shift().el.remove();
  if (atBottom) box.scrollTop = box.scrollHeight;
}
function render(seg) {
  seg.el.textContent = '';
  for (const p of splitCalls(seg.text)) {
    if (!p.call) { seg.el.append(p.text); continue; }
    const a = Object.assign(document.createElement('span'), { className: 'psk-call', textContent: p.text, title: `${p.call}: click to put in the Call box` });
    a.dataset.call = p.call;
    seg.el.append(a);
  }
}
$('psk-rx').onclick = (e) => {
  const call = e.target.closest?.('.psk-call')?.dataset.call;
  if (call && call !== (settings.callsign || '').toUpperCase()) setCall(call);
};
$('psk-rx-clear').onclick = () => { segments.length = 0; $('psk-rx').textContent = ''; };

// ---------------------------------------------------------------- the QSO
let timeOn = null;   // when the station in the Call box was put there
function setCall(call) {
  $('psk-call').value = call;
  timeOn = Date.now();
  showMacros();
}
$('psk-call').oninput = () => {
  $('psk-call').value = $('psk-call').value.toUpperCase().replace(/[^A-Z0-9/]/g, '');
  timeOn = $('psk-call').value ? timeOn || Date.now() : null;
  showMacros();
};

// The station log: the dial plus the RX audio frequency is the frequency the station was on (USB).
$('psk-log').onclick = () => {
  const q = { call: $('psk-call').value, rstSent: $('psk-rst-sent').value, rstRcvd: $('psk-rst-rcvd').value };
  const wrong = checkQso(q);
  if (wrong) { setStatus(STATUS, wrong, 'bad'); return; }
  const dial = currentFrequency();
  const freqHz = dial ? dial + Math.round(rxHz) : null;
  log(pskLogEntry({ ...q, submode: sub().id, freqHz, timeOn, opName: $('psk-name').value.trim() }));
  setStatus(STATUS, `Logged the ${sub().name} QSO with ${q.call.toUpperCase()}${freqHz ? ` on ${formatFrequency(freqHz)}` : ''}.`, 'ok');
  $('psk-call').value = '';
  $('psk-name').value = '';
  $('psk-rst-sent').value = $('psk-rst-rcvd').value = '599';
  timeOn = null;
  showMacros();
};

// ---------------------------------------------------------------- transmitting
// Send transmits what is in the TX box, as fldigi does: preamble, the text, postamble. What goes
// out is echoed in red in the receive pane as it is sent, and leaves the TX box; anything typed
// meanwhile stays for the next Send. Stop cuts the transmission at once (fldigi's Abort).
const tx = $('psk-tx');
let sending = null;   // { text, starts, t0, shown, timer }

const me = () => (settings.callsign || 'MYCALL').toUpperCase();
function showMacros() {
  const call = $('psk-call').value || 'CALL';
  $('psk-macro-call').textContent = `${call} de ${me()}`;
  $('psk-macro-call').title = `Type "${call} de ${me()} " into the TX box${$('psk-call').value ? '' : ' (put their call in the Call box first)'}`;
}
function insert(text) {
  const [a, b] = [tx.selectionStart ?? tx.value.length, tx.selectionEnd ?? tx.value.length];
  tx.setRangeText(text, a, b, 'end');
  tx.focus();
}
$('psk-macro-call').onclick = () => insert(`${$('psk-call').value || 'CALL'} de ${me()} `);
$('psk-cq').onclick = () => {
  const cq = `CQ CQ CQ de ${me()} ${me()} ${me()}\nCQ CQ CQ de ${me()} ${me()} ${me()} pse k\n`;
  tx.value = tx.value && !tx.value.endsWith('\n') ? `${tx.value}\n${cq}` : tx.value + cq;
  send();
};

async function send() {
  if (transmitting() || sending) return;
  const text = tx.value;
  if (!text.trim()) { setStatus(STATUS, 'Type something in the TX box to send.'); tx.focus(); return; }
  if (!settings.callsign) { setStatus(STATUS, 'Set your callsign before transmitting.', 'bad'); openSetup('callsign'); return; }
  const hz = txHz();
  let r;
  try {
    r = await request({ type: 'encode', text, submode: sub().id, hz });
  } catch (err) {
    setStatus(STATUS, `Could not make the signal: ${err.message}`, 'bad');
    return;
  }
  sending = { text, starts: r.starts, t0: null, shown: 0, timer: null };
  showTxState();
  let ok = false;
  try {
    ok = await sendAudio({ pcm: r.pcm, seconds: r.seconds, name: `${sub().name} text at ${hz} Hz`, kind: 'psk', noWait: true, noId: true, noLog: true });
  } finally {
    const s = sending;
    sending = null;
    clearInterval(s.timer);
    echo(s, ok ? s.text.length : sentChars(s));   // all of it if it went out in full, else what did
    if (tx.value.startsWith(s.text.slice(0, s.shown))) tx.value = tx.value.slice(s.shown);
    showTxState();
  }
}

// How many characters have started going out.
function sentChars(s) {
  if (s.t0 == null) return 0;
  const at = ((performance.now() - s.t0) / 1000) * SAMPLE_RATE;
  let n = s.shown;
  while (n < s.text.length && (s.starts[n] < 0 || s.starts[n] <= at)) n++;
  return n;
}
function echo(s, upTo) {
  if (upTo > s.shown) addText('tx', s.text.slice(s.shown, upTo));
  s.shown = Math.max(s.shown, upTo);
}
// The shell calls txActive(true) as it keys the radio; the audio starts after the PTT lead.
function txStarted() {
  if (!sending) return;
  sending.t0 = performance.now() + settings.pttLeadMs;
  sending.timer = setInterval(() => sending && echo(sending, sentChars(sending)), 100);
}

$('psk-send').onclick = send;
$('psk-stop').onclick = () => { if (transmitting()) stopTransmitting(); };
$('psk-tx-clear').onclick = () => { tx.value = ''; tx.focus(); };
$('psk-tune').onclick = () => sendTune();
tx.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); }
  if (e.key === 'Escape' && transmitting()) { e.preventDefault(); stopTransmitting(); }
});

function showTxState() {
  const on = !!sending;
  $('psk-send').disabled = on || transmitting();
  $('psk-cq').disabled = on || transmitting();
  $('psk-stop').disabled = !transmitting();
  $('psk-send').title = `Send the TX box's text in ${sub().name} at ${txHz()} Hz (Ctrl+Enter)`;
}
onTxChange(() => showTxState());

// ---------------------------------------------------------------- listening and recordings
function showIdle() {
  const idle = !isListening();
  $('psk-idle').hidden = !idle;
}
setInterval(() => { if (active) showIdle(); }, 500);
$('psk-listen').onclick = () => { if (!isListening()) $('listen').click(); };   // the shell's button

$('psk-file').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    setStatus(STATUS, `Decoding ${file.name} at ${Math.round(rxHz)} Hz…`);
    const samples = await decodeAudioFile(file);
    for (let i = 0; i < samples.length; i += 4800) worker.postMessage({ type: 'rx', samples: samples.slice(i, i + 4800) });
    await request({ type: 'ping' });   // after the last block
    setStatus(STATUS, `${file.name}: decoded ${(samples.length / SAMPLE_RATE).toFixed(1)} s at ${Math.round(rxHz)} Hz.`, 'ok');
  } catch (err) {
    setStatus(STATUS, `${file.name}: ${err.message}`, 'bad');
  }
  e.target.value = '';
};

onSettingsChange((c) => {
  if ('pskSubmode' in c || 'pskAfc' in c || 'pskSquelch' in c || 'pskSqlLevel' in c) sendConfig();
  if ('pskSubmode' in c) { $('psk-title').textContent = sub().name; lastMarks = ''; }
  if ('pskSquelch' in c || 'pskSqlLevel' in c) showSquelch();
  if ('pskSplit' in c || 'pskTxHz' in c || 'pskSubmode' in c) { showFrequencies(); showTxState(); }
  if ('callsign' in c) showMacros();
});

// ---------------------------------------------------------------- the mode
let active = false;
export default {
  id: 'psk',
  name: 'PSK',
  title: 'PSK31 and PSK63 keyboard QSOs, fldigi compatible',
  logLabels: { qso: { psk: 'PSK QSO with' } },
  txStatusId: 'psk-tx-status',   // no Transmit panel: the transmitter's status shows in the PSK panel
  init() {
    sendConfig();
    worker.postMessage({ type: 'tune', hz: rxHz, search: false });
    request({ type: 'ping' }).then(() => showHeaderState({ mode: 'psk', ready: true, text: 'PSK modem ready' }), () => {});
    $('psk-title').textContent = sub().name;
    showSquelch();
    showMacros();
    showTxState();
  },
  activate() {
    active = true;
    lastMarks = '';
    showFrequencies();
    showIdle();
  },
  deactivate() {
    active = false;
    if (sending && transmitting()) stopTransmitting();
  },
  waterfallClick,
  attachInput(port) { worker.postMessage({ type: 'rxPort' }, [port]); },
  signalPresent: () => dcd,
  txActive(on) {
    worker.postMessage({ type: 'txActive', on });
    if (on) txStarted();
  },
};

