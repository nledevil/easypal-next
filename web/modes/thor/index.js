// The THOR mode: THOR and DominoEX keyboard QSOs with fldigi's modems (thor-worker.js runs them,
// compiled to WebAssembly). 18 tones, the data in the step from one to the next, so the receiver
// needs no exact tuning and copies through drift and some multipath; THOR adds FEC and an
// interleaver against noise and static. The receiver listens at the audio frequency (a click on
// the waterfall sets it) and we transmit there. The panel (received text, TX box, macros, QSO box)
// is the keyboard modes' shared one (../keyboard/panel.js); this file adds the controls row
// (submode, frequency, reverse, FEC, squelch, the signal readings), the modem and the log entry.
import './defaults.js';
import { settings, save, onSettingsChange, refreshBound } from '../../settings.js';
import { SAMPLE_RATE, setWaterfallMarks } from '../../audio.js';
import { $ } from '../../ui.js';
import { plural } from '../../i18n.js';
import { keyboardMode } from '../keyboard/panel.js';
import { qsoProblem } from '../keyboard/text.js';
import { keyboardPictures } from '../keyboard/pictures.js';
import { modeName, isDominoex, timing, airtime, sendable, prepare, cqText, callDeText, qsoEntry, canSendPicture, pictureAirtime } from './thor-core.js';

const IDLE_SAMPLES = Math.round(0.25 * SAMPLE_RATE);   // idle sent at a time while the box is empty
const sub = () => settings.thorSubmode;
const txCfg = () => ({ submode: sub(), fec: settings.thorFec });
let sending = null;   // txCfg() as a streamed transmission started, while it runs
// The squelch level: THOR's and DominoEX's apart, as their metrics read differently.
const squelchLevel = () => (isDominoex(sub()) ? settings.dominoexSquelchLevel : settings.thorSquelchLevel);

const kb = keyboardMode({
  id: 'thor',
  name: 'THOR',
  title: 'THOR and DominoEX, keyboard modes that need no exact tuning, fldigi compatible',
  heading: modeName(sub()),
  worker: new URL('./thor-worker.js', import.meta.url),
  onMessage(m) { if (m.type === 'rx') onRx(m); },
  tx: {
    // A streamed transmission at the audio frequency: fldigi's preamble, the text as it is typed,
    // the secondary text (our callsign) while waiting for more, and fldigi's end of an over.
    async open() {
      await kb.worker.request({ type: 'txStart', hz: settings.thorFreq });
      sending = txCfg();   // the worker holds setting changes until txEnd: so does prepare()
      return {
        encode: (text, { finish }) => kb.worker.request({ type: 'txAdd', text, minSamples: text ? 0 : IDLE_SAMPLES, finish }),
        close: () => { sending = null; kb.worker.post({ type: 'txEnd' }); },
      };
    },
    prepare: (text) => prepare(text, sending || txCfg()),
    note(text) {
      const { text: t, dropped } = sendable(text, txCfg());
      if (!t.trim()) return '';
      const secs = airtime(t, txCfg()).seconds;
      const dur = secs < 90 ? `${Math.round(secs)} s` : `${Math.round(secs / 60)} min`;
      return [plural(t.length, '{1} character, about {2} in {3}.', '{1} characters, about {2} in {3}.', [t.length, dur, modeName(sub())]),
        dropped.length && ` DominoEX's FEC can't send ${dropped.map((ch) => (ch === '\t' ? 'tab' : ch)).join(' ')}: left out.`];
    },
    // It waits for a clear channel ("wait while busy") and gets the CW ID and waterfall text.
    item: () => ({ name: `${modeName(sub())} at ${settings.thorFreq} Hz`, mode: modeName(sub()) }),
    withId: true,
    idleHoldMs: 5000,
  },
  macros: { cq: cqText, callDe: callDeText },
  qso: {
    check: qsoProblem,
    label: () => modeName(sub()),
    entry: (q) => qsoEntry({ call: q.call, rstSent: q.rstSent, rstRcvd: q.rstRcvd, timeOn: q.timeOn, now: q.time, opName: q.name,
      dialHz: q.dialHz, audioHz: settings.thorFreq, submode: sub() }),
  },
  tips: {
    tx: 'Text to send. THOR and DominoEX carry any text (as UTF-8, like fldigi). Keep typing while it goes out: it goes in the same over. While you pause, your callsign goes out as idle text.',
    log: 'Put this QSO in the station log: their call, name, both reports, the time, the frequency (the dial plus the audio frequency, when the radio\'s frequency is known), and the mode: ADIF THOR with its submode (THOR16), or DOMINO with its speed (DOM11)',
  },
  signalName: 'a THOR or DominoEX signal',
  waterfallHint: 'click to receive and transmit here',
  waterfallHelp: 'A THOR or DominoEX signal is a band of 18 tone positions with one tone on at a time, stepping about: 280 Hz wide in THOR 16 and DominoEX 16, 36 Hz in the Micro modes, 1800 Hz in THOR 100. Click its middle: the shaded band is where you receive and transmit. The data is in the steps between tones, so a click within a tone or two of the middle copies.',
  tour: {
    controls: { title: 'Mode, frequency, squelch', text: 'The submode both stations must share: THOR 16 and 22 and DominoEX 11 and 16 are common on HF; the slow ones (THOR 4, DominoEX 4, the Micro modes) are for weak signals on the low bands. THOR has error correction, DominoEX is plain (FEC is MultiPSK\'s, rarely used). Frequency is where you listen and transmit (a click on the waterfall sets it); the receiver copies a signal within a tone or two of it. Reverse is for a station on LSB. Squelch keeps noise from printing. Idle shows the other station\'s idle text, usually its callsign.' },
    idle: 'with your callsign (the idle text, which the other station sees under its controls) filling any pause',
    logMode: 'ADIF MODE THOR with SUBMODE THOR16 and so on, or MODE DOMINO with SUBMODE DOM11 and so on',
  },
  init() {
    sendConfig();
    sendFreq();
    showFec();
  },
  activate() { showMarks(); },
  deactivate() { kb.worker.post({ type: 'stop' }); pics.stop(); },
  waterfallClick,
  // "Wait while busy": a THOR or DominoEX signal over the squelch for a second, in the last 3 s.
  signalPresent: () => performance.now() - lastSignal < 3000,
  // RSID (../../rsid.js): what we send, and an RSID heard switching the submode and tuning there
  tuning: () => ({ submode: settings.thorSubmode, hz: settings.thorFreq, fec: settings.thorFec }),
  tuneTo({ submode, hz, fec }) {
    if (submode) { save({ thorSubmode: submode, ...(fec == null ? {} : { thorFec: fec }) }); refreshBound('thorSubmode'); refreshBound('thorFec'); }
    if (hz != null) waterfallClick(hz);
  },
});
export default kb;

// Pictures (../keyboard/pictures.js), as fldigi sends them in THOR: received in any THOR submode,
// sent in those fldigi sends them in, but THOR 25 (see thor-core.js).
const pics = keyboardPictures(kb, {
  label: () => modeName(sub()),
  canSend: () => canSendPicture(sub()),
  whyNot: () => `${modeName(sub())} sends no pictures here: THOR 11, 16, 22, 32, 44 and 56 do (not THOR 25, nor DominoEX).`,
  airtime: (c) => pictureAirtime(c, sub()),
  hz: () => settings.thorFreq,
  tuning: () => ({ submode: settings.thorSubmode, hz: settings.thorFreq, fec: settings.thorFec }),
  avatars: true,
});

// What goes out while idle: our callsign, as fldigi users set their secondary text.
const secText = () => (settings.callsign ? `${settings.callsign.toUpperCase()} ` : '');
const modemConfig = () => ({ submode: sub(), reverse: settings.thorReverse, squelch: settings.thorSquelch,
  squelchLevel: squelchLevel(), fec: settings.thorFec, secText: secText() });
const sendConfig = () => kb.worker.post({ type: 'config', cfg: modemConfig() });
const sendFreq = () => kb.worker.post({ type: 'freq', hz: settings.thorFreq });

// ---------------------------------------------------------------- receiving
// The signal metric (0-100; THOR's noise alone reads up to about 27, DominoEX's mostly 0 with
// spikes), fldigi's s/n and THOR's err (both shown while the squelch is open), and the other
// station's idle text.
let lastSignal = 0;
let aboveSince = null;
let idleText = '';
function onRx({ text, sec, metric, snr, err, pic }) {
  if (text) { kb.addText('rx', text); pics.heard(text); }
  pics.show(pic);
  const level = $('thor-level');
  level.value = metric;
  level.title = `Signal metric ${Math.round(metric)} of 100 (what the squelch compares; noise alone reads up to about 27 in THOR)`;
  const now = performance.now();
  const sure = metric >= Math.max(isDominoex(sub()) ? 10 : 30, settings.thorSquelch ? squelchLevel() : 0);
  if (!sure) aboveSince = null;
  else if (aboveSince === null) aboveSince = now;
  else if (now - aboveSince >= 1000) lastSignal = now;
  $('thor-snr').textContent = sure && snr !== null ? `${Math.round(snr)}` : '–';
  $('thor-err').textContent = sure && err !== null ? `${err}` : '–';
  if (sec) {
    idleText = (idleText + sec.replace(/[^ -~]/g, '')).slice(-24);
    $('thor-sec').textContent = idleText.trim() || '–';
  }
}

// ---------------------------------------------------------------- the frequency
function showMarks() {
  if (!kb.isActive()) return;
  const { bandwidth } = timing(sub());
  // A mark's hz is its left edge: the 18 tones, centred on the frequency (fldigi's, as its
  // waterfall cursor shows it).
  setWaterfallMarks([{ hz: settings.thorFreq - bandwidth / 2, bw: bandwidth, kind: 'tx', label: `${modeName(sub())} ${settings.thorFreq}` }]);
}
function waterfallClick(hz) {
  const half = timing(sub()).bandwidth / 2;
  save({ thorFreq: Math.round(Math.min(3000 - half, Math.max(200 + half, hz))) });
  refreshBound('thorFreq');
  kb.setStatus(`Receiving at ${settings.thorFreq} Hz: a signal within ${Math.round(timing(sub()).marginHz)} Hz of it copies.`);
}

// FEC is DominoEX's only, err THOR's; each has its own squelch level.
function showFec() {
  const dom = isDominoex(sub());
  $('thor-fec-label').hidden = !dom;
  $('thor-err-meter').hidden = dom;
  $('thor-sql-thor').hidden = dom;
  $('thor-sql-dominoex').hidden = !dom;
}

onSettingsChange((c) => {
  if (['thorSubmode', 'thorReverse', 'thorSquelch', 'thorSquelchLevel', 'dominoexSquelchLevel', 'thorFec', 'callsign'].some((k) => k in c)) sendConfig();
  if ('thorFreq' in c) sendFreq();
  if ('thorSubmode' in c) { kb.setHeading(modeName(sub())); showFec(); idleText = ''; $('thor-sec').textContent = '–'; pics.refresh(); }
  if ('thorSubmode' in c || 'thorFec' in c) kb.showTxNote();
  if ('thorSubmode' in c || 'thorFreq' in c) showMarks();
});
