// The FSQ mode: FSQ and IFKP keyboard QSOs with fldigi's modems (fsq-worker.js runs them, compiled
// to WebAssembly), and FSQCALL, FSQ's directed protocol: who sent each over, the heard list,
// messages for us, the queries we can ask and answer, and '#' messages saved for download; FSQ's
// and IFKP's pictures (and IFKP's avatars) as fldigi sends them, and FSQ's sounder. The panel
// (received text, TX box, macros, QSO box) is the keyboard modes' shared one
// (../keyboard/panel.js), with its pictures (../keyboard/pictures.js); this file adds the controls
// row, the heard list and the sounder (in the QSO column), the modem and the log entry.
import './defaults.js';
import { settings, save, onSettingsChange, refreshBound } from '../../settings.js';
import { SAMPLE_RATE, setWaterfallMarks } from '../../audio.js';
import { sendAudio, transmitting, stopTransmitting } from '../../transmit.js';
import { $ } from '../../ui.js';
import { plural } from '../../i18n.js';
import { keyboardMode } from '../keyboard/panel.js';
import { qsoProblem } from '../keyboard/text.js';
import { keyboardPictures } from '../keyboard/pictures.js';
import { modeName, isIfkp, timing, airtime, cqText, callDeText, qsoEntry, pictureSizes, pictureAirtime } from './fsq-modes.js';
import { sendable } from './fsq-core.js';
import { header, fsqCall, triggerName, autoReply, answerable, HeardList, SavedFiles, Sounder } from './fsqcall.js';

const IDLE_SAMPLES = Math.round(0.5 * SAMPLE_RATE);   // idle sent at a time while the box is empty
const REPLY_TIMEOUT_MS = 10000;   // an answer not on the air by then is dropped (fldigi: 6 s)
const sub = () => settings.fsqSubmode;
const ifkp = () => isIfkp(sub());
const myCall = () => fsqCall(settings.callsign, settings.fsqLowercase);
const squelchLevel = () => (ifkp() ? settings.ifkpSquelchLevel : settings.fsqSquelchLevel);
const freq = () => (ifkp() && settings.ifkpFreqLock ? 1500 : settings.fsqFreq);
const heard = new HeardList();
const saved = new SavedFiles();

const kb = keyboardMode({
  id: 'fsq',
  name: 'FSQ',
  title: 'FSQ and IFKP, slow keyboard modes for NVIS and weak signals, with FSQCALL; fldigi compatible',
  heading: modeName(sub()),
  worker: new URL('./fsq-worker.js', import.meta.url),
  onMessage(m) { if (m.type === 'rx') onRx(m); },
  tx: {
    // A streamed transmission at the audio frequency: FSQ's header (our call and its CRC), the
    // text as it is typed, the modem's idle while waiting for more, and FSQ's end of an over.
    async open() {
      await kb.worker.request({ type: 'txStart', hz: freq() });
      return {
        encode: (text, { finish }) => kb.worker.request({ type: 'txAdd', text, minSamples: text ? 0 : IDLE_SAMPLES, finish }),
        close: () => kb.worker.post({ type: 'txEnd' }),
      };
    },
    prepare: (text) => sendable(text).text,
    note(text) {
      const { text: t, dropped } = sendable(text);
      if (!t.trim()) return '';
      const secs = airtime(t, { submode: sub(), myCall: myCall() }).seconds;
      const dur = secs < 90 ? `${Math.round(secs)} s` : `${Math.round(secs / 60)} min`;
      // Whole sentences (each in the dictionaries), shown as one line by setText.
      const values = [t.length, dur, modeName(sub()), header(myCall())];
      return [ifkp() ? plural(t.length, '{1} character, about {2} in {3}.', '{1} characters, about {2} in {3}.', values)
        : plural(t.length, '{1} character, about {2} in {3}, after "{4}".', '{1} characters, about {2} in {3}, after "{4}".', values),
      dropped.length && ` ${ifkp() ? 'IFKP' : 'FSQ'} can't send ${dropped.join(' ')}: left out.`];
    },
    item: () => ({ name: `${modeName(sub())} at ${freq()} Hz`, mode: modeName(sub()) }),
    withId: true,
    idleHoldMs: 3000,
  },
  macros: { cq: cqText, callDe: callDeText },
  qso: {
    check: qsoProblem,
    label: () => modeName(sub()),
    entry: (q) => qsoEntry({ call: q.call, rstSent: q.rstSent, rstRcvd: q.rstRcvd, timeOn: q.timeOn, now: q.time, opName: q.name,
      dialHz: q.dialHz, audioHz: freq(), submode: sub() }),
  },
  tips: {
    rxHint: 'All that is heard, as fldigi\'s monitor; » marks a message for you. Click a callsign to put it in the Call box.',
    tx: 'Text to send: plain ASCII (and £ ° ± × ÷). FSQ puts your call and its check digits before it. To call one station, start with its call (click it under Heard): "k1abc hello", or a query: "k1abc?" asks your S/N. Lower case is quicker: a capital takes two symbols.',
    log: 'Put this QSO in the station log: their call, name, both reports, the time, the frequency (the dial plus the audio frequency, when the radio\'s frequency is known), and the mode: ADIF MFSK with SUBMODE FSQCALL for FSQ, MFSK alone for IFKP',
  },
  signalName: 'an FSQ or IFKP signal',
  waterfallHint: 'click to receive and transmit here',
  waterfallHelp: 'An FSQ signal is a band of 33 tone positions, 290 Hz wide (IFKP: 386 Hz), with one tone on at a time, stepping slowly. Click its middle: the shaded band is where you receive and transmit. The data is in the steps between tones, so a click within about 60 Hz (IFKP: 100 Hz) of the middle copies. IFKP stays on 1500 Hz unless its lock is off, as in fldigi.',
  tour: {
    controls: { title: 'Mode, frequency, squelch, FSQCALL', text: 'FSQ at 2, 3, 4.5 or 6 baud (both stations alike; 3 and 4.5 are usual on HF, 2 for the weakest signals), or IFKP. Frequency is the middle of the signal (a click on the waterfall sets it). Squelch keeps noise from printing; FSQ prints a whole over once it hears its start. "Answer" lets the page answer a station asking your S/N (?) or QTH (@, your grid), and acknowledge a message it saved for you (#); "$" beside it answers a station asking who you have heard with your heard list. Off, you see what fldigi would answer and nothing is sent. The sounder (off unless you pick an interval) sends your call now and then when the channel is clear; Stop turns it off. Picture… sends a picture, as fldigi does.' },
    idle: 'with FSQ\'s idle symbols (which print nothing) filling any pause',
    logMode: 'ADIF MFSK with SUBMODE FSQCALL (FSQ), or MFSK alone (IFKP, which ADIF has no name for)',
  },
  init() {
    const side = $('fsq-side');
    kb.panel.querySelector('.kbd-qso').prepend(side);
    side.hidden = false;
    $('fsq-heard').addEventListener('click', (e) => {
      const call = e.target.closest('[data-call]')?.dataset.call;
      if (call) pick(call);
    });
    for (const b of document.querySelectorAll('#fsq-side [data-trigger]')) b.onclick = () => ask(b.dataset.trigger);
    $('fsq-heard-clear').onclick = () => { heard.clear(); kb.worker.post({ type: 'heardClear' }); showHeard(); };
    $('fsq-sounder').onchange = (e) => setSounder(Number(e.target.value));
    kb.part('stop').addEventListener('click', () => { if (sounder.on) setSounder(0, 'Stop pressed: the sounder is off.'); });
    sendConfig();
    sendFreq();
    showFamily();
    showHeard();
  },
  activate() { showMarks(); },
  deactivate() { kb.worker.post({ type: 'stop' }); pics.stop(); },
  txActive(on) { if (on && replying) replying.onAir = true; },
  waterfallClick,
  // RSID (../../rsid.js): only IFKP has one (any speed); an IFKP RSID heard switches to IFKP,
  // keeping its speed, and tunes there unless IFKP's frequency is locked to 1500 Hz.
  tuning: () => ({ submode: sub(), hz: freq() }),
  tuneTo({ submode, hz }) {
    if (submode === 'ifkp' && !ifkp()) { save({ fsqSubmode: 'ifkp-1.0' }); refreshBound('fsqSubmode'); }
    if (hz != null && !(ifkp() && settings.ifkpFreqLock)) waterfallClick(hz);
  },
  // "Wait while busy": FSQ's squelch open (an over under way), or the metric well over the noise
  // for a second, in the last 3 s.
  signalPresent: () => performance.now() - lastSignal < 3000,
});
export default kb;

// Pictures (../keyboard/pictures.js), as fldigi sends them: FSQ's to the station in the Call box
// (or allcall), always at 3 baud; IFKP's at its speed, and IFKP's avatars. Received in either
// whatever the speed, for us or allcall in FSQ (fldigi's parser opens its picture window only
// then).
let picFrom = '';   // FSQ: the station whose picture message ('%') came last
const picTo = () => {
  if (ifkp()) return '';
  const typed = kb.part('call').value.trim();
  return typed ? heard.find(typed) || (settings.fsqLowercase ? typed.toLowerCase() : typed) : 'allcall';
};
const pics = keyboardPictures(kb, {
  label: () => (ifkp() ? 'IFKP' : 'FSQ'),
  canSend: () => true,
  whyNot: () => '',
  sizes: () => pictureSizes(sub()),
  airtime: (c) => pictureAirtime(c, sub(), { myCall: myCall(), to: picTo() }),
  hz: freq,
  tuning: () => ({ submode: sub(), hz: freq() }),
  avatars: true,
  avatarOk: ifkp,
  to: picTo,
  sender: () => (ifkp() ? '' : picFrom.toUpperCase()),
});
kb.onCall(() => pics.refresh());

// FSQ's answer to '@': the grid, after "QTH" (fldigi's parser would take a grid alone, FN42, for
// a callsign and print nothing).
const qth = () => (settings.grid ? `QTH ${settings.grid}` : '');
const modemConfig = () => ({ submode: sub(), squelch: settings.fsqSquelch, squelchLevel: squelchLevel(),
  myCall: myCall(), myQth: qth(), lowercase: false, freqLock: settings.ifkpFreqLock });
const sendConfig = () => kb.worker.post({ type: 'config', cfg: modemConfig() });
const sendFreq = () => kb.worker.post({ type: 'freq', hz: settings.fsqFreq });

// ---------------------------------------------------------------- receiving
let lastSignal = 0;
let aboveSince = null;
let channelOpen = false;   // FSQ's squelch open (fldigi's fsq_squelch_open): an over being heard
function onRx({ text, metric, snr, open, heard: calls, directed, files, pic }) {
  if (text) kb.addText('rx', text);
  const level = $('fsq-level');
  level.value = metric;
  level.title = `Signal metric ${Math.round(metric)} of 100 (what the squelch compares; noise alone reads up to about ${ifkp() ? 25 : 18})`;
  const now = performance.now();
  const sure = open || metric >= Math.max(ifkp() ? 35 : 30, settings.fsqSquelch ? squelchLevel() : 0);
  if (!sure) aboveSince = null;
  else if (aboveSince === null) aboveSince = now;
  if (open || (aboveSince !== null && now - aboveSince >= 1000)) lastSignal = now;
  $('fsq-snr').textContent = sure ? `${Math.round(snr)}` : '–';
  channelOpen = !!open;
  for (const h of calls) heard.add(h.call, h.snr);
  if (calls.length) showHeard();
  for (const d of directed) onDirected(d);
  for (const f of files) onFile(f);
  if (text) pics.heard(text);
  pics.show(pic);
}

// A message for us (or allcall): marked in the received text, and answered if it asks and
// "Answer" is on.
function onDirected(d) {
  const what = d.trigger === ' ' ? d.text : `${d.trigger}${d.text ? ` ${d.text}` : ''} (${triggerName(d.trigger)})`;
  kb.addText('dir', `» ${d.from}: ${what}\n`);
  if (d.trigger === '%') picFrom = d.from;
  // What the page could send by itself, and whether its switch is on.
  const reply = answerable(d.trigger) && autoReply({ trigger: d.trigger, reply: d.reply, forUs: d.forUs, grid: settings.grid, answer: true, heard: true });
  if (!reply) {
    if (d.reply || d.delayed) kb.setStatus(`${d.from} sent a ${triggerName(d.trigger)}; fldigi would answer "${(d.reply || d.delayed).trim()}". The page answers only ? @ # and $ (with their switches on).`);
    return;
  }
  if (d.trigger === '$' && !settings.fsqAnswerHeard) {
    kb.setStatus(`${d.from} asked who you have heard. "$" is off: not answered (your heard list would go out).`);
    return;
  }
  if (d.trigger !== '$' && !settings.fsqAutoReply) {
    kb.setStatus(`${d.from} sent a ${triggerName(d.trigger)}. Answer is off: not answered ("${reply}" would go out).`);
    return;
  }
  answer(d.from, reply);
}

// Our answer, as its own over, after the channel is clear (the shell's wait while busy).
let replying = null;
async function answer(from, text) {
  if (transmitting() || replying) { kb.setStatus(`Busy transmitting: ${from} not answered.`); return; }
  replying = { onAir: false };
  const run = replying;
  const timer = setTimeout(() => { if (!run.onAir && transmitting()) stopTransmitting(); }, REPLY_TIMEOUT_MS);
  try {
    const r = await kb.worker.request({ type: 'encode', text, hz: freq() });
    kb.setStatus(`Answering ${from}: "${text}"`);
    const ok = await sendAudio({ pcm: r.pcm, seconds: r.pcm.length / SAMPLE_RATE, name: `${modeName(sub())} answer to ${from}`,
      kind: 'fsq', mode: modeName(sub()), text, noId: true, logName: `answer to ${from}: ${text}` });
    if (ok) kb.addText('tx', `${header(myCall())}${text}\n`);
    else if (!run.onAir) kb.setStatus(`Not answered ${from}: the channel stayed busy.`);
  } finally {
    clearTimeout(timer);
    replying = null;
  }
}

// A '#' message fldigi saved: offered for download (nothing is written anywhere else).
function onFile(f) {
  saved.add(f.name, f.text);
  kb.setStatus(`Saved a message as ${f.name}: download it under Heard.`, 'ok');
  showFiles();
}

// ---------------------------------------------------------------- the heard list
const hhmm = (t) => new Date(t).toISOString().slice(11, 16);
function showHeard() {
  const list = $('fsq-heard');
  const rows = heard.list();
  list.textContent = '';
  for (const h of rows) {
    const li = document.createElement('li');
    const b = Object.assign(document.createElement('button'), { type: 'button', className: 'linkish', textContent: h.call,
      title: `${h.call}: put in the Call box, and its call at the start of the TX box (to send it a message)` });
    b.dataset.call = h.call;
    li.append(b, Object.assign(document.createElement('span'), { className: 'hint', textContent: ` ${hhmm(h.time)}Z ${h.snr}` }));
    list.append(li);
  }
  $('fsq-heard-count').textContent = rows.length ? `(${rows.length})` : '';
  $('fsq-heard-empty').hidden = rows.length > 0;
}

function showFiles() {
  const box = $('fsq-files');
  box.hidden = false;
  const list = $('fsq-file-list');
  list.textContent = '';
  for (const f of saved.list()) {
    const a = Object.assign(document.createElement('a'), { textContent: f.name, download: f.name, title: `Download ${f.name} (${f.text.length} characters)` });
    a.href = URL.createObjectURL(new Blob([f.text], { type: 'text/plain' }));
    a.addEventListener('click', () => setTimeout(() => URL.revokeObjectURL(a.href), 1000));
    list.append(a, ' ');
  }
}

// A heard station: into the Call box, and its call (as it sends it) at the start of the TX box.
function pick(call) {
  const c = kb.part('call');
  c.value = call.toUpperCase();
  c.dispatchEvent(new window.Event('input'));
  const box = kb.part('tx');
  const rest = box.value.replace(new RegExp(`^${call.replace(/[^A-Za-z0-9/]/g, '')}\\s*`, 'i'), '');
  box.value = `${call} ${rest}`;
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
  kb.showTxNote();
}

// A query to the station in the Call box: its call (as heard) and the trigger, on a line.
function ask(trigger) {
  const typed = kb.part('call').value.trim();
  if (!typed) { kb.setStatus('Put their call in the Call box first (click one under Heard).'); return; }
  const call = heard.find(typed) || (settings.fsqLowercase ? typed.toLowerCase() : typed);
  const box = kb.part('tx');
  // The call alone on the last line (a click under Heard put it there) takes the trigger.
  const lines = box.value.split('\n');
  if (lines[lines.length - 1].trim() === call) lines.pop();
  const rest = lines.join('\n');
  box.value = `${rest && !rest.endsWith('\n') ? `${rest}\n` : rest}${call}${trigger}`;
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
  kb.showTxNote();
}

// ---------------------------------------------------------------- the frequency
function showMarks() {
  if (!kb.isActive()) return;
  const { bandwidth } = timing(sub());
  // A mark's hz is its left edge: the 33 tones, centred on the frequency (fldigi's).
  setWaterfallMarks([{ hz: freq() - bandwidth / 2, bw: bandwidth, kind: 'tx', label: `${modeName(sub())} ${freq()}` }]);
}
function waterfallClick(hz) {
  if (ifkp() && settings.ifkpFreqLock) {
    kb.setStatus('IFKP is locked on 1500 Hz (as fldigi by default): untick "1500 Hz" to tune elsewhere.');
    return;
  }
  const half = timing(sub()).bandwidth / 2;
  save({ fsqFreq: Math.round(Math.min(3000 - half, Math.max(200 + half, hz))) });
  refreshBound('fsqFreq');
  kb.setStatus(`Receiving at ${settings.fsqFreq} Hz: a signal within about ${timing(sub()).marginHz} Hz of it copies.`);
}

// What belongs to FSQ or IFKP alone: FSQCALL's options and queries, IFKP's lock; each has its
// own squelch level.
function showFamily() {
  const i = ifkp();
  for (const id of ['fsq-auto-label', 'fsq-heard-answer-label', 'fsq-lower-label', 'fsq-ask', 'fsq-sounder-row', 'fsq-sql-fsq']) $(id).hidden = i;
  for (const id of ['fsq-lock-label', 'fsq-sql-ifkp']) $(id).hidden = !i;
}

// ---------------------------------------------------------------- the sounder
// fldigi's FSQ sounder (fsqcall.js Sounder): off each time the page opens, looked at once a
// second while FSQ (not IFKP) is the mode; a sounding is an over with nothing but our header, sent
// as an answer is (after a clear channel). Stop, or a sounding that doesn't go out in full, turns
// it off.
const sounder = new Sounder({
  busy: () => channelOpen,
  transmitting: () => transmitting() || !!replying,
  send: () => sound(),
});
function setSounder(secs, why = '') {
  if (secs && !settings.callsign) {
    kb.setStatus('Set your callsign in Station setup before turning the sounder on.', 'bad');
    secs = 0;
  }
  sounder.start(secs);
  $('fsq-sounder').value = String(sounder.secs);
  $('fsq-sounder-note').textContent = sounder.on ? 'First in 5 s.' : '';
  if (why) kb.setStatus(why);
}
async function sound() {
  replying = { onAir: false };
  try {
    const r = await kb.worker.request({ type: 'encode', text: ' ', hz: freq() });
    const ok = await sendAudio({ pcm: r.pcm, seconds: r.pcm.length / SAMPLE_RATE, name: `${modeName(sub())} sounding`,
      kind: 'fsq', mode: modeName(sub()), text: ' ', noId: true, logName: 'sounding' });
    const at = new Date().toISOString().slice(11, 19);
    if (ok) {
      kb.addText('tx', `${header(myCall())}\n`);
      $('fsq-sounder-note').textContent = `Sounded at ${at}Z.`;   // fldigi: "Sounded @ hh:mm:ss"
    } else if (sounder.on) setSounder(0, 'The sounding was stopped: the sounder is off.');
  } finally {
    replying = null;
  }
}
setInterval(() => {
  if (!sounder.on || !kb.isActive() || ifkp()) return;
  const did = sounder.tick();
  if (did === 'busy') $('fsq-sounder-note').textContent = 'Channel busy: trying again in 10 s.';
}, 1000);

onSettingsChange((c) => {
  if (['fsqSubmode', 'fsqSquelch', 'fsqSquelchLevel', 'ifkpSquelchLevel', 'callsign', 'grid', 'fsqLowercase', 'ifkpFreqLock'].some((k) => k in c)) sendConfig();
  if ('fsqFreq' in c) sendFreq();
  if ('fsqSubmode' in c) { kb.setHeading(modeName(sub())); showFamily(); pics.refresh(); }
  if (['fsqSubmode', 'callsign', 'fsqLowercase'].some((k) => k in c)) kb.showTxNote();
  if (['fsqSubmode', 'fsqFreq', 'ifkpFreqLock'].some((k) => k in c)) showMarks();
});
