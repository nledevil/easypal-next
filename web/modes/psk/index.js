// The PSK mode: PSK31, PSK63 and PSK125 keyboard QSOs with fldigi's modem (psk-worker.js runs it).
// Receive: the text of the signal at the RX frequency (a click on the waterfall sets it, and
// fldigi's search finds the signal near the click), with fldigi's AFC and squelch and its signal
// readings. Transmit: the text typed in the TX box, as fldigi sends it (preamble, varicode, phase
// reversals while the typist is behind, postamble), at the RX frequency or, with Split, at the TX
// frequency. The panel (received text, TX box, macros, QSO box) is the keyboard modes' shared one
// (../keyboard/panel.js); this file adds PSK's controls row, its modem and its log entry.
import './defaults.js';
import { settings, save, onSettingsChange, refreshBound } from '../../settings.js';
import { SAMPLE_RATE, setWaterfallMarks } from '../../audio.js';
import { $ } from '../../ui.js';
import { keyboardMode } from '../keyboard/panel.js';
import { submodeOf, pskLogEntry, checkQso } from './psk-core.js';

const HZ_MIN = 200, HZ_MAX = 2900;
const clampHz = (hz) => Math.round(Math.min(HZ_MAX, Math.max(HZ_MIN, hz)));
const IDLE_SAMPLES = Math.round(0.25 * SAMPLE_RATE);   // idle sent at a time while the box is empty

const sub = () => submodeOf(settings.pskSubmode);
// The receiver's frequency moves with AFC; the worker reports it with the signal readings.
let rxHz = settings.pskRxHz;
const txHz = () => (settings.pskSplit ? settings.pskTxHz : Math.round(rxHz));

const kb = keyboardMode({
  id: 'psk',
  name: 'PSK',
  title: 'PSK31, PSK63 and PSK125 keyboard QSOs, fldigi compatible',
  heading: sub().name,
  worker: new URL('./psk-worker.js', import.meta.url),
  onMessage(m) { if (m.type === 'stats') showStats(m); },
  tx: {
    // A streamed transmission at the TX frequency as it is now: preamble, the text as it is
    // typed, phase reversals while waiting for more, and the postamble.
    async open() {
      await kb.worker.request({ type: 'txStart', submode: sub().id, hz: txHz() });
      return {
        encode: (text, { finish }) => kb.worker.request({ type: 'txAdd', text, minSamples: text ? 0 : IDLE_SAMPLES, finish }),
        close: () => kb.worker.post({ type: 'txEnd' }),
      };
    },
    // A PSK band always has signals on it, so it doesn't wait for a clear channel; no CW ID.
    item: () => ({ name: `${sub().name} text at ${txHz()} Hz`, mode: sub().name, noWait: true }),
  },
  macros: {
    cq: (me) => `CQ CQ CQ de ${me} ${me} ${me}\nCQ CQ CQ de ${me} ${me} ${me} pse k\n`,
    callDe: (call, me) => `${call} de ${me} `,
  },
  cqSends: true,
  qso: {
    check: checkQso,
    label: () => sub().name,
    // The dial plus the RX audio frequency is the frequency the station was on (USB).
    entry: (q) => pskLogEntry({ call: q.call, rstSent: q.rstSent, rstRcvd: q.rstRcvd, submode: sub().id,
      freqHz: q.dialHz ? q.dialHz + Math.round(rxHz) : null, timeOn: q.timeOn, time: q.time, opName: q.name }),
  },
  tips: {
    cq: 'Call CQ: puts "CQ CQ CQ de (your call)" twice, then "pse k", in the TX box and sends it',
    log: 'Put this QSO in the station log: call, name, reports, mode (ADIF MODE PSK with SUBMODE PSK31, PSK63 or PSK125) and frequency (the dial plus the RX audio frequency, when the dial is known)',
  },
  waterfallHelp: 'A PSK31 signal is a pair of thin lines about 30 Hz wide (PSK63 and PSK125 are wider). Click one to receive it: fldigi\'s search finds the signal near the click and AFC follows it. The mark shows where you receive and transmit; with Split, TX is the red one.',
  tour: {
    controls: { title: 'Mode, frequencies, squelch', text: 'PSK31, PSK63 or PSK125 (both stations must use the same). RX is where the receiver is (AFC moves it with the signal); you transmit there too, or with Split on the TX frequency. Squelch keeps noise from printing; the bar is the signal quality, DCD is lit while text prints, then S/N and, in PSK31, IMD (below -25 dB is a clean signal).' },
    idle: 'with phase reversals (fldigi\'s idle) filling any pause',
    logMode: 'ADIF MODE PSK, SUBMODE PSK31, PSK63 or PSK125',
  },
  init() {
    sendConfig();
    kb.worker.post({ type: 'tune', hz: rxHz, search: false });
    showSquelch();
  },
  activate() {
    lastMarks = '';
    showFrequencies();
  },
  waterfallClick,
  signalPresent: () => dcd,
  // RSID (../../rsid.js): an RSID heard switches the submode and tunes there, searching as a click does
  tuning: () => ({ submode: sub().id, hz: txHz() }),
  tuneTo({ submode, hz }) {
    if (submode && submode !== settings.pskSubmode) { save({ pskSubmode: submode }); refreshBound('pskSubmode'); }
    if (hz != null) waterfallClick(hz);
  },
});
export default kb;

const sendConfig = () => kb.worker.post({
  type: 'config', submode: sub().id, afc: settings.pskAfc, squelch: settings.pskSquelch, level: settings.pskSqlLevel,
});

// ---------------------------------------------------------------- frequencies
function tune(hz, search = false) {
  rxHz = clampHz(hz);
  save({ pskRxHz: rxHz });
  kb.worker.post({ type: 'tune', hz: rxHz, search });
  showFrequencies();
}

let lastMarks = '';
function showFrequencies() {
  const rx = $('psk-rx-hz'), tx = $('psk-tx-hz');
  if (document.activeElement !== rx) rx.value = Math.round(rxHz);
  if (document.activeElement !== tx) tx.value = txHz();
  tx.disabled = !settings.pskSplit;
  if (!kb.isActive()) return;
  const bw = sub().bw;
  // a mark's hz is its left edge: centre each box on the signal's frequency
  const marks = settings.pskSplit
    ? [{ hz: rxHz - bw / 2, bw, kind: 'dx', label: `RX ${Math.round(rxHz)}` }, { hz: settings.pskTxHz - bw / 2, bw, kind: 'tx', label: `TX ${settings.pskTxHz}` }]
    : [{ hz: rxHz - bw / 2, bw, kind: 'tx', label: `RX/TX ${Math.round(rxHz)}` }];
  const key = JSON.stringify(marks.map((m) => [Math.round(m.hz), m.kind, m.bw]));
  if (key !== lastMarks) { lastMarks = key; setWaterfallMarks(marks); }
}

// A click on the waterfall tunes the receiver there and looks for the signal (fldigi's search,
// 25 Hz either side for a signal 9 dB over the noise); without Split, TX follows.
function waterfallClick(hz) {
  tune(hz, true);
  kb.setStatus(`Receiving at ${Math.round(hz)} Hz${settings.pskAfc ? ': AFC will follow the signal' : ''}.`);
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
  $('psk-level').title = settings.pskSquelch ? `Signal quality ${s.metric} of 100 (fldigi's squelch meter); squelch at ${settings.pskSqlLevel}`
    : `Signal quality ${s.metric} of 100 (fldigi's squelch meter); squelch off`;
  $('psk-dcd').dataset.state = dcd ? 'good' : 'idle';
  $('psk-snr').textContent = s.snr == null ? '–' : s.snr;
  $('psk-q').textContent = sub().id === 'psk31' ? `IMD ${s.imd == null ? '–' : s.imd} dB` : `phase ${s.phase == null ? '–' : s.phase}%`;
  $('psk-readings').classList.toggle('stale', !dcd);
}
function showSquelch() {
  $('psk-level-sql').style.left = `${settings.pskSquelch ? settings.pskSqlLevel : 0}%`;
  $('psk-level-sql').hidden = !settings.pskSquelch;
}

onSettingsChange((c) => {
  if ('pskSubmode' in c || 'pskAfc' in c || 'pskSquelch' in c || 'pskSqlLevel' in c) sendConfig();
  if ('pskSubmode' in c) { kb.setHeading(sub().name); lastMarks = ''; }
  if ('pskSquelch' in c || 'pskSqlLevel' in c) showSquelch();
  if ('pskSplit' in c || 'pskTxHz' in c || 'pskSubmode' in c) showFrequencies();
});
