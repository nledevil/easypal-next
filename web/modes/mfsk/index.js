// The MFSK mode: MFSK16 and fldigi's other MFSK submodes, keyboard QSOs with fldigi's modem
// (mfsk-worker.js runs it, compiled to WebAssembly). One tone at a time out of 16 (8, 32), with
// forward error correction and interleaving: narrow, robust against fading and static, and
// sensitive. The receiver listens at the audio frequency (the middle of the tones; a click on the
// waterfall sets it), which must be within about half a tone spacing of the signal's; the AFC
// then follows it. The panel (received text, TX box, macros, QSO box) is the keyboard modes'
// shared one (../keyboard/panel.js); this file adds the controls row (submode, frequency, reverse,
// AFC, squelch, the signal readings), the modem and the log entry.
import './defaults.js';
import { settings, save, onSettingsChange, refreshBound } from '../../settings.js';
import { SAMPLE_RATE, setWaterfallMarks } from '../../audio.js';
import { $ } from '../../ui.js';
import { keyboardMode } from '../keyboard/panel.js';
import { qsoProblem } from '../keyboard/text.js';
import { submode, timing, airtime, sendable, prepare, cqText, callDeText, qsoEntry } from './mfsk-core.js';

const IDLE_SAMPLES = Math.round(0.25 * SAMPLE_RATE);   // idle sent at a time while the box is empty
const sub = () => submode(settings.mfskSubmode).id;

const kb = keyboardMode({
  id: 'mfsk',
  name: 'MFSK',
  title: 'MFSK16 and the other MFSK modes: robust keyboard QSOs, fldigi compatible',
  heading: sub(),
  worker: new URL('./mfsk-worker.js', import.meta.url),
  onMessage(m) { if (m.type === 'rx') onRx(m); },
  tx: {
    // A streamed transmission at the audio frequency: fldigi's preamble, the text as it is typed,
    // fldigi's idle (null characters and zero bits, which print nothing) while waiting for more,
    // and its end.
    async open() {
      await kb.worker.request({ type: 'txStart', hz: settings.mfskFreq });
      return {
        encode: (text, { finish }) => kb.worker.request({ type: 'txAdd', text, minSamples: text ? 0 : IDLE_SAMPLES, finish }),
        close: () => kb.worker.post({ type: 'txEnd' }),
      };
    },
    prepare,
    note(text) {
      const t = sendable(text).text;
      if (!t.trim()) return '';
      const secs = airtime(t, sub());
      return `${t.length} characters, about ${secs < 90 ? `${Math.round(secs)} s` : `${Math.round(secs / 60)} min`} in ${sub()}`;
    },
    // It waits for a clear channel ("wait while busy") and gets the CW ID and waterfall text.
    item: () => ({ name: `${sub()} at ${settings.mfskFreq} Hz`, mode: sub() }),
    withId: true,
  },
  macros: { cq: cqText, callDe: callDeText },
  qso: {
    check: qsoProblem,
    label: sub,
    entry: (q) => qsoEntry({ call: q.call, rstSent: q.rstSent, rstRcvd: q.rstRcvd, timeOn: q.timeOn, now: q.time, opName: q.name,
      dialHz: q.dialHz, audioHz: settings.mfskFreq, submode: sub() }),
  },
  tips: {
    tx: 'Text to send: any text (as UTF-8, like fldigi). Keep typing while it goes out: it goes in the same over.',
    log: 'Put this QSO in the station log: their call, name, both reports, the time, the frequency (the dial plus the audio frequency, when the radio\'s frequency is known), and the mode: ADIF MFSK with its submode (MFSK16 and so on)',
  },
  signalName: 'an MFSK signal',
  waterfallHint: 'click the middle of the tones to receive and transmit there',
  waterfallHelp: 'An MFSK16 signal is a band of 16 tone positions 15.6 Hz apart, 250 Hz wide, one tone at a time stepping about. Click its middle: the shaded band shows where the tones must fall, and it should line up with the signal\'s edges. Get within about half a tone (8 Hz for MFSK16): the AFC does the rest.',
  tour: {
    controls: { title: 'Submode, frequency, AFC, squelch', text: 'The submode both stations must share: MFSK16 is the usual one; MFSK8 and MFSK4 are slower and narrower, for weak or long paths; MFSK32 to MFSK128 faster and wider. Frequency is the middle of the tones, where you listen and transmit (a click on the waterfall sets it): it must be within half a tone of the signal, and the AFC follows from there. Reverse is for a station on LSB. Squelch keeps noise from printing. Text appears a second or two after it is sent (the error correction waits to be sure).' },
    idle: 'with null characters (which print nothing) filling any pause',
    logMode: 'ADIF MODE MFSK with SUBMODE MFSK16 and so on',
  },
  init() {
    sendConfig();
    sendFreq();
  },
  activate() {
    rxHz = null;
    showMarks();
  },
  deactivate() { kb.worker.post({ type: 'stop' }); },
  waterfallClick,
  // "Wait while busy": an MFSK signal heard in the last 3 s.
  signalPresent: () => performance.now() - lastSignal < 3000,
});
export default kb;

const modemConfig = () => ({ submode: sub(), reverse: settings.mfskReverse, afc: settings.mfskAfc, squelch: settings.mfskSquelch, squelchLevel: settings.mfskSquelchLevel });
const sendConfig = () => kb.worker.post({ type: 'config', cfg: modemConfig() });
const sendFreq = () => kb.worker.post({ type: 'freq', hz: settings.mfskFreq });

// ---------------------------------------------------------------- receiving
// The decoder's signal metric (0-100; noise alone reads up to about 18, in MFSK31 about 45) and
// fldigi's s/n; the AFC moves the receiver's frequency.
let rxHz = null;        // where the AFC has the receiver
let lastSignal = 0;     // performance.now() when the metric was last over the squelch
function onRx({ text, freq, metric, snr }) {
  if (text) kb.addText('rx', text);
  $('mfsk-level').value = metric;
  $('mfsk-level').title = `Signal metric ${Math.round(metric)} of 100 (fldigi's, from the error correction; noise alone reads up to about 18)`;
  const sure = metric >= Math.max(settings.mfskSquelchLevel, 20);
  if (sure) lastSignal = performance.now();
  $('mfsk-snr').textContent = sure && snr > -99 ? `${Math.round(snr)}` : '–';
  if (rxHz == null || Math.abs(freq - rxHz) >= 0.5) {
    rxHz = freq;
    const off = freq - settings.mfskFreq;
    $('mfsk-afc-hz').textContent = Math.abs(off) >= 0.5 ? `AFC ${off > 0 ? '+' : ''}${off.toFixed(1)} Hz` : '';
    showMarks();
  }
}

// ---------------------------------------------------------------- the frequency
// fldigi's frequency for MFSK is the middle of the tones: the lowest is (tones - 1) / 2 spacings
// below it. A mark's hz is its left edge, and each tone takes a spacing centred on it, so the
// mark starts half a spacing below the lowest tone and is tones spacings wide.
function showMarks() {
  if (!kb.isActive()) return;
  const t = timing(sub());
  const f = rxHz ?? settings.mfskFreq;
  setWaterfallMarks([{ hz: f - t.bandwidth / 2 - t.spacing / 2, bw: t.width, kind: 'tx', label: `${sub()} ${Math.round(f)}` }]);
}
function waterfallClick(hz) {
  const half = timing(sub()).width / 2;
  save({ mfskFreq: Math.round(Math.min(3000 - half, Math.max(200 + half, hz))) });
  refreshBound('mfskFreq');
}

onSettingsChange((c) => {
  if (['mfskSubmode', 'mfskReverse', 'mfskAfc', 'mfskSquelch', 'mfskSquelchLevel'].some((k) => k in c)) sendConfig();
  if ('mfskFreq' in c) { sendFreq(); rxHz = null; $('mfsk-afc-hz').textContent = ''; }
  if ('mfskSubmode' in c) { kb.setHeading(sub()); kb.showTxNote(); }
  if ('mfskSubmode' in c || 'mfskFreq' in c) showMarks();
});
