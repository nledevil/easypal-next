// The CW mode: fldigi's CW decoder and keyer (cw-worker.js). The receive frequency is also the
// transmit frequency, as in fldigi; a click on the waterfall moves both. The panel (received text,
// TX box, macros, QSO box) is the keyboard modes' shared one (../keyboard/panel.js); this file
// adds CW's controls row (speeds, filter, squelch, the signal), its keyer and its log entry.
import './defaults.js';
import { settings, save, onSettingsChange, refreshBound } from '../../settings.js';
import { setWaterfallMarks } from '../../audio.js';
import { MORSE } from '../../ops.js';
import { $ } from '../../ui.js';
import { keyboardMode } from '../keyboard/panel.js';
import { MACROS, expandMacro, keyerText, unsendable, cwLogEntry, validRst } from './text.js';
import { qsoProblem } from '../keyboard/text.js';

let heard = { wpm: 0, metric: 0, time: 0 };
const txWpm = () => Math.max(5, Math.min(60, Number(settings.cwTxWpm) || 20));
const rxHz = () => Math.max(200, Math.min(3000, Number(settings.cwFreq) || 700));
const farnsworth = () => { const f = Number(settings.cwFarnsworth) || 0; return f > 0 && f < txWpm() ? f : 0; };
const bandwidth = () => (settings.cwMatched ? 2 * txWpm() : Number(settings.cwBandwidth) || 150);

const kb = keyboardMode({
  id: 'cw',
  name: 'CW',
  title: 'Morse code, with fldigi\'s decoder',
  worker: new URL('./cw-worker.js', import.meta.url),
  onMessage(m) { if (m.type === 'state') { heard = { ...m, time: performance.now() }; showLevel(); } },
  tx: {
    // Each word is keyed on its own as it is taken from the box, at the speed set now; while the
    // box is empty the key stays up (nothing to fill: CW is silent between words).
    async open() {
      const opts = { wpm: txWpm(), farnsworth: farnsworth(), hz: rxHz() };
      return {
        encode: async (text, { finish }) => {
          if (finish) return null;
          if (!text) return { pcm: new Int16Array(0) };
          return { pcm: await kb.worker.request({ type: 'encode', text: keyerText(text), ...opts }) };
        },
      };
    },
    note(text) {
      const bad = unsendable(text, MORSE);
      return bad.length ? `No Morse for ${bad.join(' ')}: skipped.` : '';
    },
    // You send your call yourself: no CW ID or waterfall text; CW doesn't wait for a clear channel.
    item: () => ({ name: 'CW', mode: `CW ${txWpm()} WPM`, noWait: true }),
  },
  macros: {
    cq: (me) => expandMacro(MACROS.cq, { mycall: me }) + ' ',
    callDe: (call, me) => expandMacro(MACROS.de, { call, mycall: me }),
  },
  qso: {
    check: (q) => qsoProblem(q, { rstOk: validRst, rstHint: 'A report is 3 digits like 599 (or 5NN).' }),
    // The frequency of the signal: the dial plus the audio frequency, as fldigi logs it (radio on USB).
    entry: (q) => cwLogEntry({ call: q.call, rstSent: q.rstSent, rstRcvd: q.rstRcvd, timeOn: q.timeOn, timeOff: q.time, opName: q.name,
      freqHz: q.dialHz ? q.dialHz + rxHz() : null }),
  },
  tips: {
    rx: 'What the decoder reads at the receive frequency (fldigi\'s CW decoder), and what you send, in red. Click a callsign to put it in the Call box.',
    txPlaceholder: 'Type here, then Send (Ctrl+Enter). Keep typing while it sends. Prosigns: <AR> <SK> <BT> <KN>',
    cq: 'Put a CQ in the box: CQ CQ CQ DE your call (3 times) K',
    log: 'Log this QSO: the call, name, both reports, the frequency (the dial plus the audio frequency) and mode CW',
  },
  waterfallHelp: 'A CW signal is a thin dashed line. Click one to receive it: the red mark shows the frequency and the receive filter\'s width, and you transmit there too.',
  tour: {
    controls: { title: 'Speed, filter, squelch', text: 'WPM sent is your speed; WPM heard is the speed the decoder follows by itself. Bandwidth is the receive filter (Matched: twice the WPM). Frequency is where you receive and transmit (a click on the waterfall sets it). Squelch keeps noise from printing; the Signal bar shows the signal over the noise.' },
    idle: 'with the key up while you think',
    logMode: 'mode CW',
  },
  init() {
    sendConfig();
    showLevel();
  },
  activate: showMarks,
  deactivate() { kb.worker.post({ type: 'stop' }); },
  waterfallClick,
  // "Wait while busy": a CW signal at our frequency (fldigi's metric over the squelch, or 50).
  signalPresent: () => performance.now() - heard.time < 1000 && heard.metric > Math.max(50, settings.cwSquelchOn ? Number(settings.cwSquelch) : 0),
  // RSID (../../rsid.js): what we send, and an RSID heard switching the submode and tuning there
  tuning: () => ({ submode: null, hz: settings.cwFreq }),
  tuneTo({ hz }) { if (hz != null) waterfallClick(hz); },
});
export default kb;

function sendConfig() {
  kb.worker.post({
    type: 'config', freq: rxHz(), bandwidth: Number(settings.cwBandwidth) || 150, matched: !!settings.cwMatched,
    wpm: txWpm(), track: true, squelch: Number(settings.cwSquelch) || 0, squelchOn: !!settings.cwSquelchOn,
  });
}

// ---------------------------------------------------------------- level, speed, waterfall
function showLevel() {
  $('cw-wpm-heard').textContent = heard.wpm ? String(heard.wpm) : '–';
  $('cw-level').style.width = `${Math.max(0, Math.min(100, heard.metric || 0))}%`;
  $('cw-sql-mark').style.left = `${Math.max(0, Math.min(98, Number(settings.cwSquelch) || 0))}%`;
  $('cw-sql-mark').hidden = !settings.cwSquelchOn;
}
function showMarks() {
  if (!kb.isActive()) return;
  const bw = bandwidth();
  setWaterfallMarks([{ hz: rxHz() - bw / 2, bw, kind: 'tx', label: `${rxHz()}` }]);
}
function waterfallClick(hz) {
  save({ cwFreq: Math.round(Math.max(200, Math.min(3000, hz))) });
  refreshBound('cwFreq');
}
onSettingsChange((changes) => {
  if (Object.keys(changes).some((k) => k.startsWith('cw') && k !== 'cwId' && k !== 'cwWpm')) {
    sendConfig();
    showMarks();
    showLevel();
  }
});
