// The MFSK mode: MFSK16 and fldigi's other MFSK submodes, keyboard QSOs with fldigi's modem
// (mfsk-worker.js runs it, compiled to WebAssembly). One tone at a time out of 16 (8, 32), with
// forward error correction and interleaving: narrow, robust against fading and static, and
// sensitive. The receiver listens at the audio frequency (the middle of the tones), which must be
// within about half a tone spacing of the signal's; the AFC then follows it. A click on the
// waterfall looks for a signal near it and snaps to the signal's middle (our own search: fldigi's
// MFSK has none). The panel (received text, TX box, macros, QSO box) is the keyboard modes'
// shared one (../keyboard/panel.js); this file adds the controls row (submode, frequency, reverse,
// AFC, squelch, the signal readings), the modem and the log entry.
import './defaults.js';
import { settings, save, onSettingsChange, refreshBound } from '../../settings.js';
import { SAMPLE_RATE, setWaterfallMarks } from '../../audio.js';
import { $ } from '../../ui.js';
import { plural } from '../../i18n.js';
import { withArticle } from '../../ops.js';
import { keyboardMode } from '../keyboard/panel.js';
import { qsoProblem } from '../keyboard/text.js';
import { keyboardPictures } from '../keyboard/pictures.js';
import { MFSK_SPEEDS } from '../keyboard/pictures-core.js';
import { submode, timing, airtime, sendable, prepare, cqText, callDeText, qsoEntry, canSendPicture, pictureAirtime, PICTURE_SUBMODES } from './mfsk-core.js';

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
      const dur = secs < 90 ? `${Math.round(secs)} s` : `${Math.round(secs / 60)} min`;
      return plural(t.length, '{1} character, about {2} in {3}.', '{1} characters, about {2} in {3}.', [t.length, dur, sub()]);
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
  waterfallHint: 'click an MFSK signal: it snaps to the middle of its tones',
  waterfallHelp: 'An MFSK16 signal is a band of 16 tone positions 15.6 Hz apart, 250 Hz wide, one tone at a time stepping about. Click on or near it: the page looks through the last 8 s heard for the signal\'s tones and snaps to their middle (it must be within about half a tone, 8 Hz for MFSK16, to copy; the AFC then follows). The shaded band shows where the tones must fall, and it should line up with the signal\'s edges.',
  tour: {
    controls: { title: 'Submode, frequency, AFC, squelch', text: 'The submode both stations must share: MFSK16 is the usual one; MFSK8 and MFSK4 are slower and narrower, for weak or long paths; MFSK32 to MFSK128 faster and wider. Frequency is the middle of the tones, where you listen and transmit: it must be within half a tone of the signal, so a click on the waterfall looks for the signal near it and snaps to its middle, and the AFC follows from there. Reverse is for a station on LSB. Squelch keeps noise from printing. Text appears a second or two after it is sent (the error correction waits to be sure).' },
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
  deactivate() { kb.worker.post({ type: 'stop' }); pics.stop(); },
  waterfallClick,
  // "Wait while busy": an MFSK signal heard in the last 3 s.
  signalPresent: () => performance.now() - lastSignal < 3000,
  // RSID (../../rsid.js): what we send, and an RSID heard switching the submode and tuning there
  tuning: () => ({ submode: settings.mfskSubmode, hz: settings.mfskFreq }),
  tuneTo({ submode, hz }) {
    if (submode) { save({ mfskSubmode: submode }); refreshBound('mfskSubmode'); }
    if (hz != null) waterfallClick(hz);
  },
});
export default kb;

// Pictures (../keyboard/pictures.js), as fldigi sends them in MFSK: received in any submode, sent
// in those fldigi sends them in, at its three speeds.
const pics = keyboardPictures(kb, {
  label: sub,
  canSend: () => canSendPicture(sub()),
  whyNot: () => `${sub()} sends no pictures: ${PICTURE_SUBMODES.join(', ')} do, as in fldigi (any submode receives them).`,
  speeds: MFSK_SPEEDS,
  airtime: (c) => pictureAirtime(c, sub()),
  hz: () => settings.mfskFreq,
  tuning: () => ({ submode: settings.mfskSubmode, hz: settings.mfskFreq }),
});

const modemConfig = () => ({ submode: sub(), reverse: settings.mfskReverse, afc: settings.mfskAfc, squelch: settings.mfskSquelch, squelchLevel: settings.mfskSquelchLevel });
const sendConfig = () => kb.worker.post({ type: 'config', cfg: modemConfig() });
const sendFreq = () => kb.worker.post({ type: 'freq', hz: settings.mfskFreq });

// A waterfall click: tune there, then let the modem look for a signal near it (within half the
// signal's width and two tone spacings) in the last 8 s heard, and snap to its middle, which then
// is where we transmit too.
let clicks = 0;
let snapping = false;
async function searchAt(hz) {
  const n = ++clicks;
  const at = await kb.worker.request({ type: 'freq', hz, search: true });
  if (n !== clicks || settings.mfskFreq !== hz) return;   // clicked again, or tuned by hand, since
  const to = clampFreq(at);
  if (to === hz) {
    kb.setStatus(`Receiving ${sub()} at ${hz} Hz: no MFSK signal heard near the click yet${settings.mfskAfc ? '; AFC will pull one in from within a quarter of a tone' : ''}.`);
    return;
  }
  snapping = true;
  save({ mfskFreq: to });
  snapping = false;
  refreshBound('mfskFreq');
  kb.setStatus(`Found ${withArticle(sub())} signal at ${to} Hz, ${Math.abs(to - hz)} Hz ${to > hz ? 'above' : 'below'} the click: receiving and transmitting there.`, 'ok');
}

// ---------------------------------------------------------------- receiving
// The decoder's signal metric (0-100; noise alone reads up to about 18, in MFSK31 about 45) and
// fldigi's s/n; the AFC moves the receiver's frequency.
let rxHz = null;        // where the AFC has the receiver
let lastSignal = 0;     // performance.now() when the metric was last over the squelch
function onRx({ text, freq, metric, snr, pic }) {
  if (text) { kb.addText('rx', text); pics.heard(text); }
  pics.show(pic);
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
// The tones kept between 200 and 3000 Hz.
function clampFreq(hz) {
  const half = timing(sub()).width / 2;
  return Math.round(Math.min(3000 - half, Math.max(200 + half, hz)));
}
function waterfallClick(hz) {
  save({ mfskFreq: clampFreq(hz) });
  refreshBound('mfskFreq');
  searchAt(settings.mfskFreq);
}

onSettingsChange((c) => {
  if (['mfskSubmode', 'mfskReverse', 'mfskAfc', 'mfskSquelch', 'mfskSquelchLevel'].some((k) => k in c)) sendConfig();
  if ('mfskFreq' in c) {
    // after a snap the receiver is already there; any other change moves it (and ends a search)
    if (!snapping) { clicks++; sendFreq(); }
    rxHz = null;
    $('mfsk-afc-hz').textContent = '';
  }
  if ('mfskSubmode' in c) { kb.setHeading(sub()); kb.showTxNote(); pics.refresh(); }
  if ('mfskSubmode' in c || 'mfskFreq' in c) showMarks();
});
