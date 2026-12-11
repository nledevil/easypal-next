// The Olivia mode: Olivia and Contestia keyboard QSOs with fldigi's modems (olivia-worker.js runs
// them, compiled to WebAssembly). Slow and very robust: each block of a few characters is spread
// over 64 tones (Contestia: 32) and copies well below the noise. The receiver listens around the
// audio frequency (a click on the waterfall sets it) and finds a signal within 4 tone spacings
// either way by itself; we transmit there. The panel (received text, TX box, macros, QSO box) is
// the keyboard modes' shared one (../keyboard/panel.js); this file adds the controls row (setting,
// frequency, reverse, squelch, the signal readings), the modem and the log entry.
import './defaults.js';
import { settings, save, onSettingsChange, refreshBound } from '../../settings.js';
import { SAMPLE_RATE, setWaterfallMarks } from '../../audio.js';
import { $ } from '../../ui.js';
import { plural } from '../../i18n.js';
import { keyboardMode } from '../keyboard/panel.js';
import { qsoProblem } from '../keyboard/text.js';
import { parseSubmode, modeName, timing, airtime, sendable, prepare, cqText, callDeText, qsoEntry } from './olivia-core.js';

const IDLE_SAMPLES = Math.round(0.25 * SAMPLE_RATE);   // idle sent at a time while the box is empty
const cfg = () => parseSubmode(settings.oliviaSubmode);
let sending = null;   // the setting a streamed transmission started with, while it runs

const kb = keyboardMode({
  id: 'olivia',
  name: 'Olivia',
  title: 'Olivia and Contestia, slow keyboard modes that copy below the noise, fldigi compatible',
  heading: modeName(cfg()),
  worker: new URL('./olivia-worker.js', import.meta.url),
  onMessage(m) { if (m.type === 'rx') onRx(m); },
  tx: {
    // A streamed transmission at the audio frequency: fldigi's start tones, the text in blocks as
    // it is typed, null characters (which print nothing) while waiting for more, the stop tones.
    async open() {
      await kb.worker.request({ type: 'txStart', hz: settings.oliviaFreq });
      sending = cfg();   // the worker holds setting changes until txEnd: so does prepare()
      return {
        encode: (text, { finish }) => kb.worker.request({ type: 'txAdd', text, minSamples: text ? 0 : IDLE_SAMPLES, finish }),
        close: () => { sending = null; kb.worker.post({ type: 'txEnd' }); },
      };
    },
    prepare: (text) => prepare(text, (sending || cfg()).mode),
    note(text) {
      const c = cfg();
      const { text: t, dropped } = sendable(text, c.mode);
      if (!t.trim()) return '';
      const secs = airtime(t, c);
      const dur = secs < 90 ? `${Math.round(secs)} s` : `${Math.round(secs / 60)} min`;
      return [plural(t.length, '{1} character, about {2} at {3} a second.', '{1} characters, about {2} at {3} a second.', [t.length, dur, timing(c).cps.toFixed(1)]),
        dropped.length && ` Contestia can't send ${dropped.map((ch) => (ch === ' ' ? 'space' : ch)).join(' ')}: left out.`];
    },
    // It waits for a clear channel ("wait while busy") and gets the CW ID and waterfall text.
    item: () => ({ name: `${modeName(cfg())} at ${settings.oliviaFreq} Hz`, mode: modeName(cfg()) }),
    withId: true,
    // An over is slow: a pause in typing of up to 6 s goes out as idle rather than ending it.
    idleHoldMs: 6000,
  },
  macros: { cq: cqText, callDe: callDeText },
  qso: {
    check: qsoProblem,
    label: () => modeName(cfg()),
    entry: (q) => qsoEntry({ call: q.call, rstSent: q.rstSent, rstRcvd: q.rstRcvd, timeOn: q.timeOn, now: q.time, opName: q.name,
      dialHz: q.dialHz, audioHz: settings.oliviaFreq, cfg: cfg() }),
  },
  tips: {
    tx: 'Text to send. Olivia carries any text (as UTF-8, like fldigi); Contestia capitals, figures and punctuation only. Keep typing while it goes out: it goes in the same over, a few characters to a block.',
    log: 'Put this QSO in the station log: their call, name, both reports, the time, the frequency (the dial plus the audio frequency, when the radio\'s frequency is known), and the mode: ADIF OLIVIA with its submode (OLIVIA 8/250), or CONTESTI',
  },
  signalName: 'an Olivia signal',
  waterfallHint: 'click to receive and transmit here',
  waterfallHelp: 'An Olivia signal is a block of tones that hops about: a band 250 Hz wide (8/250) to 1000 Hz (32/1000), its edges marked by a tone at each end as it starts and stops. Click its middle: the shaded band is where you receive and transmit, and the receiver finds the signal anywhere within about 4 tones of it (125 Hz for 8/250).',
  tour: {
    controls: { title: 'Mode, frequency, squelch', text: 'The setting both stations must share: Olivia 8/250 (8 tones in 250 Hz) is the usual one, 32/1000 for poor paths; Contestia is twice as fast, capitals only, and less sensitive. Frequency is where you listen and transmit (a click on the waterfall sets it); the receiver finds a signal within a few tones of it, and Offset says how far. Reverse is for a station on LSB. Squelch keeps noise from printing. Text appears a few seconds after it is sent: the decoder waits for four blocks to be sure.' },
    idle: 'with null characters (which print nothing) filling any pause',
    logMode: 'ADIF MODE OLIVIA with SUBMODE OLIVIA 8/250 and so on, or CONTESTI',
  },
  init() {
    sendConfig();
    sendFreq();
  },
  activate() { showMarks(); },
  deactivate() { kb.worker.post({ type: 'stop' }); },
  waterfallClick,
  // "Wait while busy": an Olivia signal heard in the last 5 s (its blocks are seconds long).
  signalPresent: () => performance.now() - lastSignal < 5000,
  // RSID (../../rsid.js): what we send, and an RSID heard switching the submode and tuning there
  tuning: () => ({ submode: settings.oliviaSubmode, hz: settings.oliviaFreq }),
  tuneTo({ submode, hz }) {
    if (submode) {
      const sel = document.querySelector('[data-setting="oliviaSubmode"]');   // it lists the common ones
      if (![...sel.options].some((o) => o.value === submode)) sel.add(new Option(modeName(parseSubmode(submode)), submode));
      save({ oliviaSubmode: submode });
      refreshBound('oliviaSubmode');
    }
    if (hz != null) waterfallClick(hz);
  },
});
export default kb;

const modemConfig = () => ({ ...cfg(), reverse: settings.oliviaReverse, squelch: settings.oliviaSquelch, squelchLevel: settings.oliviaSquelchLevel });
const sendConfig = () => kb.worker.post({ type: 'config', cfg: modemConfig() });
const sendFreq = () => kb.worker.post({ type: 'freq', hz: settings.oliviaFreq });

// ---------------------------------------------------------------- receiving
// The decoder's signal metric (0-100, from its S/N; noise alone reads 0-3), fldigi's s/n and the
// signal's offset from our frequency (both updated as characters print).
let lastSignal = 0;
function onRx({ text, metric, snr, offset }) {
  if (text) kb.addText('rx', text);
  $('olivia-level').value = metric;
  $('olivia-level').title = `Signal metric ${Math.round(metric)} of 100 (the decoder's S/N; noise alone reads 0 to 3)`;
  const sure = metric >= 10;   // noise alone reads 0 to 3
  if (sure) lastSignal = performance.now();
  $('olivia-snr').textContent = sure && snr > -99 ? `${Math.round(snr)}` : '–';
  $('olivia-offset').textContent = sure ? `${offset > 0 ? '+' : ''}${Math.round(offset)}` : '–';
}

// ---------------------------------------------------------------- the frequency
function showMarks() {
  if (!kb.isActive()) return;
  const c = cfg();
  // A mark's hz is its left edge: the band of tones, centred on the frequency.
  setWaterfallMarks([{ hz: settings.oliviaFreq - c.bandwidth / 2, bw: c.bandwidth, kind: 'tx', label: `${modeName(c)} ${settings.oliviaFreq}` }]);
}
function waterfallClick(hz) {
  const half = cfg().bandwidth / 2;
  save({ oliviaFreq: Math.round(Math.min(3000 - half, Math.max(200 + half, hz))) });
  refreshBound('oliviaFreq');
  kb.setStatus(`Receiving around ${settings.oliviaFreq} Hz: a signal within ${Math.round(timing(cfg()).marginHz)} Hz is found by itself.`);
}

onSettingsChange((c) => {
  if (['oliviaSubmode', 'oliviaReverse', 'oliviaSquelch', 'oliviaSquelchLevel'].some((k) => k in c)) sendConfig();
  if ('oliviaFreq' in c) sendFreq();
  if ('oliviaSubmode' in c) { kb.setHeading(modeName(cfg())); kb.showTxNote(); }
  if ('oliviaSubmode' in c || 'oliviaFreq' in c) showMarks();
});
