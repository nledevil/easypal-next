// The MT63 mode: keyboard QSOs and nets with fldigi's MT63 modem (mt63-worker.js runs it, compiled
// to WebAssembly). MT63 is what ARES and other emergency nets use: 64 carriers at once, each
// character spread over all of them and interleaved over several seconds, so it shrugs off fades,
// static crashes and carriers, needs no fine tuning, and sends 10 characters a second at
// MT63-1000. The frequency, as in fldigi, is the middle of the band (MT63-1000 on 1500 Hz fills
// 1000-2000 Hz); a click on the waterfall sets it. The panel (received text, TX box, macros, QSO
// box) is the keyboard modes' shared one (../keyboard/panel.js); this file adds the controls row
// (mode, frequency, 8-bit, integration, start tones, squelch, the signal readings), the modem and
// the log entry.
import './defaults.js';
import { settings, save, onSettingsChange, refreshBound } from '../../settings.js';
import { SAMPLE_RATE, setWaterfallMarks } from '../../audio.js';
import { $ } from '../../ui.js';
import { plural } from '../../i18n.js';
import { keyboardMode } from '../keyboard/panel.js';
import { qsoProblem } from '../keyboard/text.js';
import { parseSubmode, modeName, timing, band, clampFreq, clampToneSeconds, airtime, sendable, prepare, cqText, callDeText, qsoEntry } from './mt63-core.js';

const IDLE_SAMPLES = Math.round(0.25 * SAMPLE_RATE);   // idle sent at a time while the box is empty
const SIGNAL_METRIC = 7;   // the decoder's S/N over this is a signal: noise alone reads 3 to 6
const cfg = () => parseSubmode(settings.mt63Submode);
const freq = () => clampFreq(settings.mt63Freq, cfg());

let sending = null;   // { eightBit } as a streamed transmission started, while it runs
const kb = keyboardMode({
  id: 'mt63',
  name: 'MT63',
  title: 'MT63, the robust keyboard mode of ARES and emergency nets, fldigi compatible',
  heading: modeName(cfg()),
  worker: new URL('./mt63-worker.js', import.meta.url),
  onMessage(m) { if (m.type === 'rx') onRx(m); },
  tx: {
    // A streamed transmission on the frequency: fldigi's start tones, the text a character a symbol
    // as it is typed, nulls (which print nothing) while waiting for more, then the interleave
    // flushed and the end.
    async open() {
      await kb.worker.request({ type: 'txStart', hz: freq() });
      sending = { eightBit: settings.mt63EightBit };   // the worker holds setting changes until txEnd: so does prepare()
      return {
        encode: (text, { finish }) => kb.worker.request({ type: 'txAdd', text, minSamples: text ? 0 : IDLE_SAMPLES, finish }),
        close: () => { sending = null; kb.worker.post({ type: 'txEnd' }); },
      };
    },
    prepare: (text) => prepare(text, sending ? sending.eightBit : settings.mt63EightBit),
    note(text) {
      const c = { ...cfg(), ...startTones(), eightBit: settings.mt63EightBit };
      const { text: t, dropped } = sendable(text, c.eightBit);
      if (!t.trim()) return '';
      const secs = airtime(t, c);
      const dur = secs < 90 ? `${Math.round(secs)} s` : `${Math.round(secs / 60)} min`;
      return [plural(t.length, '{1} character, about {2} at {3} a second.', '{1} characters, about {2} at {3} a second.', [t.length, dur, timing(c).cps]),
        dropped.length && ` Without 8-bit characters, ${dropped.join(' ')} can't be sent: left out.`];
    },
    // It waits for a clear channel ("wait while busy") and gets the CW ID and waterfall text.
    item: () => ({ name: `${modeName(cfg())} at ${freq()} Hz`, mode: modeName(cfg()) }),
    withId: true,
  },
  macros: { cq: cqText, callDe: callDeText },
  qso: {
    check: qsoProblem,
    label: () => modeName(cfg()),
    entry: (q) => qsoEntry({ call: q.call, rstSent: q.rstSent, rstRcvd: q.rstRcvd, timeOn: q.timeOn, now: q.time, opName: q.name,
      dialHz: q.dialHz, audioHz: freq(), cfg: cfg() }),
  },
  tips: {
    tx: 'Text to send: any text with 8-bit characters on (as UTF-8, like fldigi), plain ASCII without. Keep typing while it goes out: it goes in the same over, a character a symbol.',
    log: 'Put this QSO in the station log: their call, name, both reports, the time, the frequency (the dial plus the audio frequency, when the radio\'s frequency is known), and the mode: ADIF MT63',
  },
  signalName: 'an MT63 signal',
  waterfallHint: 'click to put MT63\'s band here (the click is its middle)',
  waterfallHelp: 'An MT63 signal is a flat block of noise-like carriers with straight edges: 500, 1000 or 2000 Hz wide, with a steady tone at each edge for a few seconds as it starts. Click its middle (fldigi puts MT63-1000 on 1500 Hz: 1000 to 2000 Hz); the shaded band is where you receive and transmit, and the receiver finds the signal within an eighth of the bandwidth either way (125 Hz at MT63-1000).',
  tour: {
    controls: { title: 'Mode, frequency, squelch', text: 'The setting both stations must share: MT63-1000L (1000 Hz wide, long interleave) is what most nets use; 500 is slower and narrower, 2000 faster and wider; Long interleave rides out longer fades than Short, at a longer delay. Frequency is the middle of the band, as in fldigi (a click on the waterfall sets it), and the band is shown beside it. 8-bit sends accented letters and symbols; Long integration steadies the sync on weak signals. Start tones (fldigi\'s: a steady tone at the band\'s bottom, and top, for 4 s) let others tune in and set their levels before the text. Squelch keeps noise from printing. Text appears a few seconds after it is sent: each character is spread over the interleave.' },
    idle: 'with nulls (which print nothing) filling any pause',
    logMode: 'ADIF MODE MT63',
  },
  init() {
    sendConfig();
    sendFreq();
    showBand();
    showTones();
  },
  activate() { showMarks(); },
  deactivate() { kb.worker.post({ type: 'stop' }); },
  waterfallClick,
  // "Wait while busy": an MT63 signal heard in the last 3 s.
  signalPresent: () => performance.now() - lastSignal < 3000,
  // RSID (../../rsid.js): what we send, and an RSID heard switching the submode and tuning there
  tuning: () => ({ submode: settings.mt63Submode, hz: settings.mt63Freq }),
  tuneTo({ submode, hz }) {
    if (submode) { save({ mt63Submode: submode }); refreshBound('mt63Submode'); }
    if (hz != null) waterfallClick(hz);
  },
});
export default kb;

// fldigi's start tones: the upper one only goes with the lower (its box is greyed out without it).
const startTones = () => ({ startTones: settings.mt63StartTones, upperTone: settings.mt63UpperTone, toneSeconds: clampToneSeconds(settings.mt63ToneSeconds) });
const modemConfig = () => ({ ...cfg(), ...startTones(), eightBit: settings.mt63EightBit, longIntegration: settings.mt63LongIntegration,
  squelch: settings.mt63Squelch, squelchLevel: settings.mt63SquelchLevel });
const showTones = () => { $('mt63-upper-tone').disabled = !settings.mt63StartTones; $('mt63-tone-seconds').disabled = !settings.mt63StartTones; };
const sendConfig = () => kb.worker.post({ type: 'config', cfg: modemConfig() });
const sendFreq = () => kb.worker.post({ type: 'freq', hz: freq() });

// ---------------------------------------------------------------- receiving
// The decoder's S/N as a ratio (fldigi's metric; 0 while squelched, noise alone 3 to 6, a good
// signal 20 to 60), fldigi's s/n and the signal's offset from our frequency.
let lastSignal = 0;
function onRx({ text, metric, snr, offset }) {
  if (text) kb.addText('rx', text);
  $('mt63-level').value = metric;
  $('mt63-level').title = `Signal metric ${metric.toFixed(1)}: the decoder's S/N (noise alone reads 3 to 6); it prints above the squelch level`;
  const sure = metric >= SIGNAL_METRIC;
  if (sure) lastSignal = performance.now();
  $('mt63-snr').textContent = sure && snr > -99 ? `${Math.round(snr)}` : '–';
  $('mt63-offset').textContent = sure ? `${offset > 0 ? '+' : ''}${Math.round(offset)}` : '–';
}

// ---------------------------------------------------------------- the frequency
// fldigi's frequency is the middle of the band; a mark's hz is its left edge, so the mark starts
// half a carrier spacing under the lowest carrier and is the bandwidth wide: exactly the signal.
function showBand() {
  const b = band(freq(), cfg());
  $('mt63-band').textContent = `${Math.round(b.first)}–${Math.round(b.last)}`;
  $('mt63-band').parentElement.title = `The ${modeName(cfg())} signal's 64 carriers, ${timing(cfg()).spacing} Hz apart, run from ${Math.round(b.first)} to ${Math.round(b.last)} Hz`;
}
function showMarks() {
  if (!kb.isActive()) return;
  const c = cfg();
  const b = band(freq(), c);
  setWaterfallMarks([{ hz: b.low, bw: c.bandwidth, kind: 'tx', label: `${modeName(c)} ${freq()}` }]);
}
function waterfallClick(hz) {
  save({ mt63Freq: clampFreq(hz, cfg()) });
  refreshBound('mt63Freq');
  kb.setStatus(`Receiving ${modeName(cfg())} on ${settings.mt63Freq} Hz: a signal within ${timing(cfg()).marginHz} Hz is found by itself.`);
}

onSettingsChange((c) => {
  const tones = ['mt63StartTones', 'mt63UpperTone', 'mt63ToneSeconds'];
  if (['mt63Submode', 'mt63EightBit', 'mt63LongIntegration', 'mt63Squelch', 'mt63SquelchLevel', ...tones].some((k) => k in c)) sendConfig();
  if (tones.some((k) => k in c)) { showTones(); kb.showTxNote(); }
  // A wider mode may not fit where a narrower one was: it moves in, and the setting with it.
  if ('mt63Submode' in c && freq() !== settings.mt63Freq) { save({ mt63Freq: freq() }); refreshBound('mt63Freq'); }
  if ('mt63Freq' in c || 'mt63Submode' in c) sendFreq();
  if ('mt63Submode' in c) kb.setHeading(modeName(cfg()));
  if ('mt63Submode' in c || 'mt63EightBit' in c) kb.showTxNote();
  if ('mt63Submode' in c || 'mt63Freq' in c) { showMarks(); showBand(); }
});
