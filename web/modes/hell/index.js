// The Hell mode: Hellschreiber keyboard QSOs with fldigi's Hell modem (hell-worker.js runs it,
// compiled to WebAssembly): Feld Hell, Slow Hell, Hell X5 and X9, FSK Hell-245 and -105, and
// Hell 80. Hell sends text as pictures, a column of pixels at a time, and the receiver paints the
// columns it hears instead of decoding them, so the received pane is a picture (raster.js, as
// fldigi's Hell raster): the eye reads it, through noise that would stop a decoder, and nothing is
// ever printed wrong. The panel (TX box, macros, QSO box) is the keyboard modes' shared one
// (../keyboard/panel.js), with this mode's picture in its received pane (its rxView hook); this
// file adds the controls row (mode, frequency, receive filter, reverse, squelch, the signal, and
// fldigi's other Hell settings folded under Options), the modem and the log entry.
import './defaults.js';
import { settings, save, onSettingsChange, refreshBound } from '../../settings.js';
import { SAMPLE_RATE, setWaterfallMarks } from '../../audio.js';
import { $ } from '../../ui.js';
import { plural } from '../../i18n.js';
import { keyboardMode } from '../keyboard/panel.js';
import { qsoProblem } from '../keyboard/text.js';
import { Raster, EchoPainter } from './raster.js';
import { modeName, submodeOf, isFsk, filterFor, clampFreq, FILTER_MIN, FILTER_MAX, airtime, sendable, prepare,
  charColumns, BusyDetector, cqText, callDeText, qsoEntry } from './hell-core.js';

const IDLE_SAMPLES = Math.round(0.25 * SAMPLE_RATE);   // idle sent at a time while the box is empty
const sub = () => settings.hellSubmode;
const filter = () => filterFor(sub(), settings.hellFilter);
const freq = () => clampFreq(settings.hellFreq, filter());
let glyphs = null;   // the transmit font, from the modem (the echo and the airtime)
let view = null;     // the received picture (rxView), made while the panel is built

const kb = keyboardMode({
  id: 'hell',
  name: 'Hell',
  title: 'Hellschreiber: Feld Hell and its relatives, text sent as pictures, fldigi compatible',
  heading: modeName(sub()),
  worker: new URL('./hell-worker.js', import.meta.url),
  onMessage,
  rxView,
  tx: {
    // A streamed transmission on the frequency: fldigi's three dots, the text as it is typed,
    // blank columns (or dots) while waiting for more, and three dots and a space at the end.
    async open() {
      await kb.worker.request({ type: 'txStart', hz: freq() });
      return {
        encode: (text, { finish }) => kb.worker.request({ type: 'txAdd', text, minSamples: text ? 0 : IDLE_SAMPLES, finish }),
        close: () => kb.worker.post({ type: 'txEnd' }),
      };
    },
    prepare,
    note(text) {
      const { text: t, dropped } = sendable(text);
      if (!t.trim()) return '';
      const secs = airtime(t, { submode: sub(), glyphs, txWidth: settings.hellTxWidth });
      const dur = secs < 90 ? `${Math.round(secs)} s` : `${Math.round(secs / 60)} min`;
      return [plural(t.length, '{1} character, about {2} in {3}.', '{1} characters, about {2} in {3}.', [t.length, dur, modeName(sub())]),
        dropped.length && ` Hell's fonts have no ${dropped.join(' ')}: left out.`];
    },
    // It waits for a clear channel ("wait while busy") and gets the CW ID and waterfall text.
    item: () => ({ name: `${modeName(sub())} at ${freq()} Hz`, mode: modeName(sub()) }),
    withId: true,
    idleHoldMs: 4000,
  },
  macros: { cq: cqText, callDe: callDeText },
  qso: {
    check: qsoProblem,
    label: () => modeName(sub()),
    entry: (q) => qsoEntry({ call: q.call, rstSent: q.rstSent, rstRcvd: q.rstRcvd, timeOn: q.timeOn, now: q.time, opName: q.name,
      dialHz: q.dialHz, audioHz: freq(), submode: sub() }),
  },
  tips: {
    rx: 'What the receiver hears at the frequency marked on the waterfall, painted a column at a time as fldigi does: read it by eye. Each line shows the text twice, one copy above the other, so a slanted line still reads whole in one of them. What you send is painted here too, as it goes out.',
    rxHint: 'Hell is read by eye: the receiver paints what it hears, twice over. Your own text is painted as it goes out.',
    tx: 'Text to send: letters, figures and punctuation (ASCII; Hell\'s fonts have nothing else). A new line goes as a space. Keep typing while it goes out: it goes in the same over.',
    log: 'Put this QSO in the station log: their call, name, both reports, the time, the frequency (the dial plus the audio frequency, when the radio\'s frequency is known), and the mode: ADIF HELL, with its submode (SLOWHELL, HELLX5, HELLX9, FSKH245, FSKH105, HELL80; Feld Hell has none)',
  },
  signalName: 'a Hell signal',
  waterfallHint: 'click to receive and transmit here',
  waterfallHelp: 'A Feld Hell signal is a band about 250 Hz wide of broken, dotted marks (the pixels of its letters); Slow Hell is 30 Hz wide, Hell X5 and X9 1200 and 2200 Hz. The FSK modes are two close tones with the letters between them. Click its middle: the shaded band is the receive filter. Hell needs no exact tuning: a little off, the letters still paint.',
  tour: {
    rx: { title: 'Received picture', text: 'Hell is not decoded: the receiver paints the columns of pixels it hears side by side, as fldigi does, and you read the letters by eye. Each line shows the text twice, one copy above the other: when the other station\'s timing differs a little the text slants, and one of the copies still reads whole. Through noise the letters stay readable long after a decoder would print rubbish. What you send is painted here too as it goes out. Clear empties it.' },
    controls: { title: 'Mode, frequency, filter', text: 'The mode both stations must share: Feld Hell is the usual one (DARC\'s Hell contests use it); Slow Hell is very narrow, for weak signals; X5 and X9 are faster and wider; FSK Hell-245, FSK Hell-105 and Hell 80 shift between two tones instead of keying one on and off. Frequency is where you listen and transmit (a click on the waterfall sets it), Filter the receive bandwidth (fldigi\'s, set for each mode). Reverse swaps black and white in the FSK modes (a station on LSB). Options holds fldigi\'s other Hell settings: the transmit font and width, the pulse shape, dots while idle, and how the picture is painted (height, width, AGC, white on black, a scrolling strip).' },
    idle: 'with blank columns (or dots, with "dots when idle") filling any pause',
    logMode: 'ADIF MODE HELL with SUBMODE SLOWHELL, HELLX5, HELLX9, FSKH245, FSKH105 or HELL80 (plain HELL for Feld Hell)',
  },
  init() {
    sendConfig();
    sendFreq();
    showFilter();
    showReverse();
  },
  activate() { showMarks(); view?.resize(); },
  deactivate() { kb.worker.post({ type: 'stop' }); },
  waterfallClick,
  // "Wait while busy": a Hell signal (the level in the filter well over the noise floor) for a
  // second in the last 3 s.
  signalPresent: () => busy.heard(performance.now()),
  // RSID (../../rsid.js): what we send, and an RSID heard switching the submode and tuning there
  tuning: () => ({ submode: settings.hellSubmode, hz: settings.hellFreq }),
  tuneTo({ submode, hz }) {
    if (submode) { save({ hellSubmode: submode }); refreshBound('hellSubmode'); }
    if (hz != null) waterfallClick(hz);
  },
});
export default kb;

const modemConfig = () => ({ submode: sub(), reverse: settings.hellReverse, squelch: settings.hellSquelch,
  squelchLevel: settings.hellSquelchLevel, filterHz: filter(), rxHeight: settings.hellRxHeight, rxWidth: settings.hellRxWidth,
  blackboard: settings.hellBlackboard, agc: settings.hellAgc, font: settings.hellFont, txWidth: settings.hellTxWidth,
  pulse: settings.hellPulse, idleDots: settings.hellIdleDots });
function sendConfig() { kb.worker.post({ type: 'config', cfg: modemConfig() }); }
function sendFreq() { kb.worker.post({ type: 'freq', hz: freq() }); }

// ---------------------------------------------------------------- the received picture
// A canvas filling the received pane, with fldigi's raster behind it: each worker message's
// columns are added and the canvas redrawn on the next frame. The echo of what we send is painted
// from the font as each character starts to go out.
function rxView(pane) {
  pane.classList.add('hell-rx');
  pane.removeAttribute('aria-live');
  pane.setAttribute('aria-label', 'Received Hell picture');
  const canvas = Object.assign(document.createElement('canvas'), { className: 'hell-canvas' });
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'The Hell signal heard, painted a column at a time: read it by eye');
  pane.append(canvas);
  const ctx = canvas.getContext('2d');
  const height = () => 2 * settings.hellRxHeight;
  const raster = new Raster({ width: 600, height: 140, columnHeight: height(), reverse: settings.hellBlackboard, marquee: settings.hellMarquee });
  const echo = new EchoPainter();
  let image = null, dirty = false;

  function draw() {
    dirty = false;
    if (!image || image.width !== raster.width || image.height !== raster.height) image = ctx.createImageData(raster.width, raster.height);
    const px = image.data, buf = raster.buf;
    for (let i = 0, j = 0; i < buf.length; i++, j += 4) {
      const v = buf[i];
      px[j] = px[j + 1] = px[j + 2] = v;
      px[j + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
  }
  const redraw = () => { if (!dirty) { dirty = true; requestAnimationFrame(draw); } };

  // The canvas has a pixel for each of the pane's CSS pixels; a new size starts a new page.
  function resize() {
    const w = Math.round(pane.clientWidth), h = Math.round(pane.clientHeight);
    if (!w || !h || (w === canvas.width && h === canvas.height && raster.rowheight === height())) return;
    canvas.width = w;
    canvas.height = h;
    raster.setSize(w, h, height());
    redraw();
  }
  new window.ResizeObserver(resize).observe(pane);

  view = {
    resize,
    columns(cols, h) {
      if (h !== raster.rowheight) return;   // from before a new receive height
      raster.columns(cols, h);
      redraw();
    },
    addText(kind, text) {
      if (kind !== 'tx' || !glyphs) return;
      for (const ch of text) {
        const cols = echo.paint(charColumns(ch, glyphs, settings.hellTxWidth),
          { rxHeight: settings.hellRxHeight, rxWidth: settings.hellRxWidth, blackboard: settings.hellBlackboard });
        raster.columns(cols, height());
      }
      redraw();
    },
    clear() { raster.clear(); redraw(); },
    restyle() {
      raster.marquee = settings.hellMarquee;
      raster.setReverse(settings.hellBlackboard);
      raster.setSize(raster.width, raster.height, height());
      redraw();
    },
  };
  return view;
}

// ---------------------------------------------------------------- receiving
const busy = new BusyDetector();
function onMessage(m) {
  if (m.type === 'rx') onRx(m);
  else if (m.type === 'info') {
    if (m.glyphs) { glyphs = m.glyphs; kb.showTxNote(); }
  } else if (m.type === 'reset') busy.reset(performance.now());
}

// fldigi's metric is 1000 x the average amplitude in the filter, clamped at 100: what the squelch
// compares, so it says how loud the band is there, not whether a Hell signal is.
function onRx({ cols, height, metric, level }) {
  if (cols?.length) view?.columns(cols, height);
  const meter = $('hell-level');
  meter.value = metric;
  const there = busy.add(level, performance.now());
  meter.title = `Signal level ${Math.round(metric)} of 100 in the receive filter (fldigi's metric, what the squelch compares)${there ? ': a signal well over the noise' : ''}`;
  $('hell-signal').dataset.state = there ? 'good' : 'idle';
}

// ---------------------------------------------------------------- the frequency and filter
// fldigi's frequency for Hell is the middle of the receive filter (the carrier, or between the FSK
// tones), and its waterfall marks the filter; a mark's hz is its left edge.
function showMarks() {
  if (!kb.isActive()) return;
  setWaterfallMarks([{ hz: freq() - filter() / 2, bw: filter(), kind: 'tx', label: `${modeName(sub())} ${freq()}` }]);
}
function waterfallClick(hz) {
  save({ hellFreq: clampFreq(hz, filter()) });
  refreshBound('hellFreq');
  kb.setStatus(`Receiving ${modeName(sub())} at ${settings.hellFreq} Hz, through a ${filter()} Hz filter.`);
}

// The filter is kept for each mode, as fldigi's slider starts each mode at its own.
const filterInput = $('hell-filter');
filterInput.min = FILTER_MIN;
filterInput.max = FILTER_MAX;
function showFilter() {
  filterInput.value = filter();
  filterInput.title = `The receive filter's bandwidth, Hz (fldigi's, ${FILTER_MIN}–${FILTER_MAX}); ${modeName(sub())} starts at ${submodeOf(sub()).filter}. Narrower keeps out more noise and nearby signals; too narrow blurs the letters.`;
}
filterInput.addEventListener('change', () => {
  const v = Number(filterInput.value);
  const map = { ...settings.hellFilter };
  if (Number.isFinite(v) && v >= FILTER_MIN) map[sub()] = Math.min(FILTER_MAX, Math.round(v / 5) * 5);
  else delete map[sub()];
  save({ hellFilter: map });
});
$('hell-filter-reset').onclick = () => {
  const map = { ...settings.hellFilter };
  delete map[sub()];
  save({ hellFilter: map });
};

// Reverse is the FSK modes' only (fldigi's).
function showReverse() { $('hell-reverse-label').hidden = !isFsk(sub()); }

onSettingsChange((c) => {
  const keys = ['hellSubmode', 'hellReverse', 'hellSquelch', 'hellSquelchLevel', 'hellFilter', 'hellRxHeight', 'hellRxWidth',
    'hellBlackboard', 'hellAgc', 'hellFont', 'hellTxWidth', 'hellPulse', 'hellIdleDots'];
  if (keys.some((k) => k in c)) sendConfig();
  // A wider filter may not fit where a narrower one was: the frequency moves in, and the setting with it.
  if (('hellSubmode' in c || 'hellFilter' in c) && freq() !== settings.hellFreq) { save({ hellFreq: freq() }); refreshBound('hellFreq'); }
  if ('hellFreq' in c || 'hellSubmode' in c || 'hellFilter' in c) sendFreq();
  if ('hellSubmode' in c) { kb.setHeading(modeName(sub())); showReverse(); }
  if ('hellSubmode' in c || 'hellFilter' in c) showFilter();
  if (['hellSubmode', 'hellTxWidth', 'hellFont'].some((k) => k in c)) kb.showTxNote();
  if (['hellSubmode', 'hellFreq', 'hellFilter'].some((k) => k in c)) showMarks();
  if (['hellRxHeight', 'hellBlackboard', 'hellMarquee'].some((k) => k in c)) view?.restyle();
});
