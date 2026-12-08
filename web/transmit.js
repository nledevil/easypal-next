// The shell's transmitter: plays audio into the radio with PTT, after waiting for a clear channel,
// with the CW ID and waterfall text around it, and logs what went out. Tune, CW ID and waterfall
// text are sent from here too. Modes hand it their audio with sendAudio().
import { settings, onSettingsChange } from './settings.js';
import { setPtt, currentFrequency } from './ptt.js';
import { tonePcm, morsePcm, joinPcm, waterfallPcm } from './ops.js';
import { SAMPLE_RATE, audioContext, pcmToFloat, ensureAnalyser, channel, setOnAir, isListening } from './audio.js';
import { log } from './log.js';
import { $, setTxStatus, setTxStatusTarget, txStatusElement, openSetup, fmtTime, sleep } from './ui.js';

let mode = null;   // the active mode
export function setTransmitMode(m) { mode = m; setTxStatusTarget(m.txStatusId); }

let txRun = null;           // { source, stop() } while transmitting
export const transmitting = () => !!txRun;
export const stopTransmitting = () => txRun?.stop();

// Called when a transmission starts or ends, so modes can enable and disable their buttons.
// Buttons with class "needs-tx" are disabled during a transmission here.
const txListeners = new Set();
export function onTxChange(fn) { txListeners.add(fn); }
function txChanged() {
  for (const b of document.querySelectorAll('.needs-tx')) b.disabled = !!txRun;
  txListeners.forEach((fn) => fn(!!txRun));
}

export function setTxState(on) {
  setOnAir(on);
  $('tx-state').textContent = on ? 'TX' : 'RX';
  $('tx-state').className = 'pill' + (on ? ' bad' : '');
  mode?.txActive(on);
}

// Waiting for a clear channel, shown alike in every mode: the header's TX pill says "Wait" (with
// what is heard in its tooltip), the transmitter's status line (the mode's txStatusId) says what is
// heard, and "Send now" sits just after that line. reason: what is heard, or null when done.
function showWaiting(reason) {
  const pill = $('tx-state'), now = $('tx-now');
  if (reason == null) {
    now.hidden = true;
    if (pill.textContent === 'Wait') { pill.textContent = 'RX'; pill.className = 'pill'; pill.removeAttribute('title'); }
    return;
  }
  const text = `Waiting for a clear channel: hearing ${reason}…`;
  pill.textContent = 'Wait';
  pill.className = 'pill warn';
  pill.title = `${text} "Send now" by the transmitter's status sends anyway; Stop cancels.`;
  setTxStatus(text);
  const status = txStatusElement();
  if (now.previousElementSibling !== status) status.after(now);
  now.hidden = false;
}

// Hold until the channel is clear, if "wait while busy" is on and we're listening.
// Returns false if stopped while waiting.
async function waitForClearChannel(run) {
  if (!settings.waitQrm || !isListening()) return true;
  let sendNow = false;
  $('tx-now').onclick = () => { sendNow = true; };
  try {
    while (channel.busy(performance.now()) && !sendNow) {
      if (run.stopped) return false;
      showWaiting(channel.reason);
      await sleep(250);
    }
  } finally {
    showWaiting(null);
  }
  return !run.stopped;
}

// Plays one transmission into the radio with PTT.
//   item: { pcm, seconds, name, kind, mode?, noId?, noWait?, noLog? }   kind and mode go to the station log.
// Waits for a clear channel first ("wait while busy"), and adds the CW ID if that is on.
// noId: no CW ID or waterfall text; noWait: start now even if the channel is busy (FT8 starts on
// the clock, in a band that is always busy); noLog: the mode logs it itself (FT8 logs QSOs).
// more: optional, for text typed while sending (CW's type-ahead): called while the audio plays,
// when less than a second of it is left; it returns the next Int16 audio to play straight after
// (an empty one: nothing yet, ask again), or null when there is no more. The CW ID and waterfall
// text are not added to such a transmission.
// Returns true if it went out in full.
export async function sendAudio(item) {
  if (txRun) return false;
  if (!settings.callsign) {
    setTxStatus('Set your callsign in Station setup before transmitting.', 'bad');
    openSetup('callsign');
    return false;
  }
  const ac = audioContext();
  await ac.resume();
  let completed = false;
  const run = { sources: [], stopped: false, stop: () => { run.stopped = true; for (const src of run.sources) src.stop(); } };
  txRun = run;
  txChanged();
  if (!item.noId && !item.more && (settings.cwId || settings.wfId)) {
    const pcm = joinPcm([
      settings.wfId ? waterfallTextPcm() : null,
      item.pcm,
      settings.cwId ? morsePcm(`DE ${settings.callsign}`, { wpm: settings.cwWpm }) : null,
    ], 0.5);
    item = { ...item, pcm, seconds: pcm.length / SAMPLE_RATE };
  }
  try {
    if (!item.noWait && !(await waitForClearChannel(run))) throw Object.assign(new Error('Stopped.'), { quiet: true });
    setTxState(true);
    await setPtt(true);
    setTxStatus('PTT on…');
    await sleep(settings.pttLeadMs);
    if (!run.stopped) {
      const gain = ac.createGain();
      gain.gain.value = 10 ** (settings.txLevelDb / 20);
      gain.connect(ac.destination);
      gain.connect(ensureAnalyser());
      // Each piece starts where the last one ends (item.more adds pieces while it plays).
      let endAt = ac.currentTime, ended = null;
      const play = (pcm) => {
        const buf = ac.createBuffer(1, pcm.length, SAMPLE_RATE);
        buf.copyToChannel(pcmToFloat(pcm), 0);
        const src = ac.createBufferSource();
        src.buffer = buf;
        src.connect(gain);
        run.sources.push(src);
        ended = new Promise((r) => { src.onended = r; });
        const at = Math.max(endAt, ac.currentTime);
        src.start(at);
        endAt = at + pcm.length / SAMPLE_RATE;
      };
      play(item.pcm);
      let seconds = item.seconds;
      const tick = setInterval(() => {
        const left = Math.max(0, endAt - ac.currentTime);
        setTxStatus(`Transmitting ${item.name}: ${fmtTime(left)} left`);
      }, 500);
      if (item.more) {
        while (!run.stopped) {
          if (endAt - ac.currentTime < 1) {
            const next = await item.more();
            if (!next) break;
            if (next.length && !run.stopped) { play(next); seconds += next.length / SAMPLE_RATE; }
          }
          await sleep(100);
        }
      }
      // A stopped source still fires onended; the last one scheduled ends last.
      while (!run.stopped && ac.currentTime < endAt - 0.05) await Promise.race([ended, sleep(200)]);
      if (!run.stopped) await ended;
      clearInterval(tick);
      item = { ...item, seconds };
      await sleep(settings.pttTailMs);
      completed = !run.stopped;
    }
    setTxStatus(completed ? `Sent ${item.name} (${fmtTime(item.seconds)}).` : 'Stopped.', completed ? 'ok' : '');
    if (completed && !item.noLog) {
      log({ dir: 'tx', kind: item.kind || 'file', name: item.logName ?? item.name, mode: item.mode || '', text: item.text,
        seconds: Math.round(item.seconds * 10) / 10, freqHz: currentFrequency() || null });
    }
  } catch (err) {
    setTxStatus(err.message, err.quiet ? '' : 'bad');
  } finally {
    try { await setPtt(false); } catch (err) { setTxStatus('Could not release PTT: ' + err.message, 'bad'); }
    setTxState(false);
    txRun = null;
    txChanged();
  }
  return completed;
}

// ---------------------------------------------------------------- tune and CW ID
// A steady 1500 Hz tone to set the TX level; the modes without a Transmit panel have their own button.
export function sendTune() {
  const seconds = settings.tuneSeconds;
  return sendAudio({ pcm: tonePcm({ seconds }), seconds, name: 'tune tone', logName: '', kind: 'tune', noId: true, mode: '1500 Hz' });
}
$('tune').onclick = sendTune;
$('cw-id').onclick = () => {
  const pcm = morsePcm(`DE ${settings.callsign}`, { wpm: settings.cwWpm });
  sendAudio({ pcm, seconds: pcm.length / SAMPLE_RATE, name: `CW ID (DE ${settings.callsign})`, logName: `DE ${settings.callsign}`, kind: 'id', noId: true, mode: `CW ${settings.cwWpm} WPM` });
};

// ---------------------------------------------------------------- waterfall text
// The text as a bitmap: one row per 0.2 s, one column per 10 Hz, centred on 1500 Hz. A callsign
// comes out about 600 Hz wide and 3-4 s long, which reads well on the usual waterfalls.
const WF_ROWS = 16, WF_COL_HZ = 10, WF_MAX_COLS = 150, WF_ROW_S = 0.2;
const waterfallText = () => (settings.wfText.trim() || settings.callsign || 'N0CALL').toUpperCase();
let wfCache = { text: '', pcm: null };

function waterfallBitmap(text) {
  const c = new OffscreenCanvas(WF_MAX_COLS * 4, WF_ROWS);
  const g = c.getContext('2d');
  g.font = `bold ${WF_ROWS - 2}px system-ui, -apple-system, "Segoe UI", Arial, sans-serif`;
  const w = Math.min(WF_MAX_COLS, Math.ceil(g.measureText(text).width) + 2);
  const textW = g.measureText(text).width;
  const out = new OffscreenCanvas(w, WF_ROWS);
  const o = out.getContext('2d');
  o.font = g.font;
  o.textBaseline = 'middle';
  o.fillStyle = '#fff';
  // Squeeze text that is wider than the band allows.
  o.setTransform(Math.min(1, (w - 2) / textW), 0, 0, 1, 1, 0);
  o.fillText(text, 0, WF_ROWS / 2 + 1);
  const rgba = o.getImageData(0, 0, w, WF_ROWS).data;
  const data = new Float32Array(w * WF_ROWS);
  for (let i = 0; i < data.length; i++) data[i] = rgba[i * 4 + 3] / 255;
  return { width: w, height: WF_ROWS, data };
}

export function waterfallTextPcm() {
  const text = waterfallText();
  if (wfCache.text !== text) {
    const bmp = waterfallBitmap(text);
    const half = ((bmp.width - 1) * WF_COL_HZ) / 2;
    wfCache = { text, pcm: waterfallPcm(bmp, { loHz: 1500 - half, hiHz: 1500 + half, rowSeconds: WF_ROW_S }) };
  }
  return wfCache.pcm;
}

$('wf-send').onclick = () => {
  const pcm = waterfallTextPcm();
  sendAudio({ pcm, seconds: pcm.length / SAMPLE_RATE, name: `waterfall text (${waterfallText()})`, logName: waterfallText(), kind: 'wftext', noId: true });
};

export function showWfSeconds() { $('wf-seconds').textContent = `(${fmtTime(waterfallTextPcm().length / SAMPLE_RATE)})`; }


// Seconds the CW ID and waterfall text add to a transmission, for a mode's airtime summary.
export function idExtras(callsign) {
  return [
    settings.cwId ? `, then ${fmtTime(0.5 + morsePcm(`DE ${callsign}`, { wpm: settings.cwWpm }).length / SAMPLE_RATE)} of CW ID` : '',
    settings.wfId ? `, after ${fmtTime(0.5 + waterfallTextPcm().length / SAMPLE_RATE)} of waterfall text` : '',
  ].join('');
}

onSettingsChange((changes) => {
  if ('wfText' in changes || 'callsign' in changes) showWfSeconds();
});
