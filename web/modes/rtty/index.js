// The RTTY mode: 45.45 baud Baudot with fldigi's modem (rtty-worker.js runs it, compiled to
// WebAssembly). A click on the waterfall tunes the receiver and transmitter there (the centre
// between mark and space); fldigi's AFC follows the signal from there. The panel (received text,
// TX box, macros, QSO box) is the keyboard modes' shared one (../keyboard/panel.js); this file
// adds RTTY's controls row, its modem (sent as typed, with fldigi's LTRS idle while the typist is
// behind) and its log entry.
import './defaults.js';
import { settings, save, onSettingsChange, refreshBound } from '../../settings.js';
import { SAMPLE_RATE, setWaterfallMarks } from '../../audio.js';
import { $ } from '../../ui.js';
import { plural } from '../../i18n.js';
import { keyboardMode } from '../keyboard/panel.js';
import { sendableText, airtime, cleanRx, cqText, callDeText, qsoEntry, qsoProblem } from './text.js';

const IDLE_SAMPLES = Math.round(0.25 * SAMPLE_RATE);   // idle (LTRS) sent at a time while the box is empty

const kb = keyboardMode({
  id: 'rtty',
  name: 'RTTY',
  title: 'radioteletype, 45.45 baud Baudot',
  worker: new URL('./rtty-worker.js', import.meta.url),
  onMessage(m) { if (m.type === 'rx') onRx(m); },
  tx: {
    // A streamed transmission at the centre frequency: 2 LTRS, the text as it is typed, LTRS
    // (fldigi's idle "diddle") while waiting for more, then CR LF.
    async open() {
      await kb.worker.request({ type: 'txStart', hz: settings.rttyFreq });
      return {
        encode: (text, { finish }) => kb.worker.request({ type: 'txAdd', text, minSamples: text ? 0 : IDLE_SAMPLES, finish }),
        close: () => kb.worker.post({ type: 'txEnd' }),
      };
    },
    prepare: (text) => sendableText(text).text,
    note(text) {
      const { text: t, dropped } = sendableText(text);
      const secs = airtime(t, { baud: settings.rttyBaud, usos: settings.rttyUsos });
      return !t.trim() ? '' : [plural(t.length, '{1} character, about {2} s.', '{1} characters, about {2} s.', [t.length, Math.round(secs)]),
        dropped.length && ` Baudot can't send ${dropped.map((c) => (c === ' ' ? 'space' : c)).join(' ')}: left out.`];
    },
    // It waits for a clear channel ("wait while busy") and gets the CW ID and waterfall text.
    item: () => ({ name: `RTTY at ${settings.rttyFreq} Hz`, mode: `RTTY ${settings.rttyBaud} Bd, ${settings.rttyShift} Hz` }),
    withId: true,
  },
  macros: { cq: cqText, callDe: callDeText },
  qso: {
    check: qsoProblem,
    // The frequency: the dial plus the audio centre (USB), as fldigi logs it.
    entry: (q) => qsoEntry({ call: q.call, rstSent: q.rstSent, rstRcvd: q.rstRcvd, timeOn: q.timeOn, now: q.time, opName: q.name,
      dialHz: q.dialHz, audioHz: rxHz ?? settings.rttyFreq, baud: settings.rttyBaud, shift: settings.rttyShift }),
  },
  tips: {
    tx: 'Text to send: letters, figures and \' - ! : ( " ) # ? & . / ; $ , (Baudot has no lower case or other signs). Keep typing while it goes out: it goes in the same over.',
    log: 'Put this QSO in the station log: their call, name, both reports, the time, and the frequency (the dial plus the audio centre, when the radio\'s frequency is known), mode RTTY',
  },
  waterfallHelp: 'An RTTY signal is two lines 170 Hz apart, the mark and space tones. Click midway between them to receive it: M and S mark the two tones, AFC follows the signal, and you transmit centred there.',
  tour: {
    controls: { title: 'Shift, speed, squelch', text: 'Shift (170 Hz) and Baud (45.45) are the amateur standard. Reverse swaps mark and space, for a signal that prints nonsense. Centre is where you receive and transmit (a click on the waterfall sets it); AFC follows a signal a little off it. Squelch keeps noise from printing; USOS goes back to letters after a space. The Signal meter and s/n are fldigi\'s.' },
    idle: 'with LTRS (fldigi\'s idle "diddle") filling any pause',
    logMode: 'mode RTTY',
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
  // "Wait while busy": an RTTY signal heard in the last 2 s at our frequency.
  signalPresent: () => performance.now() - lastSignal < 2000,
  // RSID (../../rsid.js): what we send, and an RSID heard switching the submode and tuning there
  tuning: () => ({ submode: `${settings.rttyBaud}/${settings.rttyShift}`, hz: settings.rttyFreq }),
  tuneTo({ submode, hz }) {
    const [baud, shift] = String(submode || '').split('/').map(Number);
    if (baud && shift) { save({ rttyBaud: baud, rttyShift: shift }); refreshBound('rttyBaud'); refreshBound('rttyShift'); }
    if (hz != null) waterfallClick(hz);
  },
});
export default kb;

const modemConfig = () => ({
  shift: settings.rttyShift, baud: settings.rttyBaud, reverse: settings.rttyReverse, usos: settings.rttyUsos,
  afc: settings.rttyAfc, squelch: settings.rttySquelch, squelchLevel: settings.rttySquelchLevel,
});
const sendConfig = () => kb.worker.post({ type: 'config', cfg: modemConfig() });
const sendFreq = () => kb.worker.post({ type: 'freq', hz: settings.rttyFreq });

// ---------------------------------------------------------------- receiving
let rxHz = null;            // where AFC has the receiver
let lastSignal = 0;         // performance.now() when the metric was last over the squelch
function onRx({ text, freq, metric, snr }) {
  if (text) kb.addText('rx', cleanRx(text));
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

// ---------------------------------------------------------------- the frequency
function showMarks() {
  if (!kb.isActive()) return;
  const f = rxHz ?? settings.rttyFreq, half = settings.rttyShift / 2, bw = settings.rttyBaud * 1.5;
  const mark = settings.rttyReverse ? f - half : f + half, space = settings.rttyReverse ? f + half : f - half;
  setWaterfallMarks([
    // a mark's hz is its left edge: centre each box on its tone
    { hz: mark - bw / 2, bw, kind: 'rtty-mark', label: 'M' },
    { hz: space - bw / 2, bw, kind: 'rtty-space', label: 'S' },
  ]);
}
function waterfallClick(hz) {
  save({ rttyFreq: Math.round(Math.min(3000, Math.max(200, hz))) });
  refreshBound('rttyFreq');
}

onSettingsChange((changes) => {
  if (['rttyShift', 'rttyBaud', 'rttyReverse', 'rttyUsos', 'rttyAfc', 'rttySquelch', 'rttySquelchLevel'].some((k) => k in changes)) sendConfig();
  if ('rttyFreq' in changes) { sendFreq(); rxHz = null; $('rtty-afc-hz').textContent = ''; showMarks(); }
  if ('rttyShift' in changes || 'rttyReverse' in changes || 'rttyBaud' in changes) showMarks();
  if ('rttyBaud' in changes || 'rttyUsos' in changes) kb.showTxNote();
});
