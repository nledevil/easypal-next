// The shell's transmitter: plays audio into the radio with PTT, after waiting for a clear channel,
// with the CW ID and waterfall text around it, and logs what went out. Tune, CW ID and waterfall
// text are sent from here too. Modes hand it their audio with sendAudio().
import { settings, onSettingsChange } from './settings.js';
import { setPtt, currentFrequency } from './ptt.js';
import { tonePcm, morsePcm, joinPcm, waterfallTextPcm as textInWaterfallPcm } from './ops.js';
import { SAMPLE_RATE, audioContext, pcmToFloat, ensureAnalyser, channel, setOnAir, isListening } from './audio.js';
import { log } from './log.js';
import { $, setTxStatus, setTxStatusTarget, txStatusElement, openSetup, fmtTime, sleep, quietStatus } from './ui.js';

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

// Called after a picture went out in full, with { picture: Blob (as sent), name }: a mode sets
// item.picture for sendAudio (EasyPal, SSTV). The station's web page uploads it as TX1.jpg.
const pictureListeners = new Set();
export function onPictureSent(fn) { pictureListeners.add(fn); }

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
    // "Wait": by its class, as its text may be translated (i18n.js)
    if (pill.classList.contains('warn')) { pill.textContent = 'RX'; pill.className = 'pill'; pill.removeAttribute('title'); }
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
// total: optional, with more: the whole transmission's seconds when it is known up front (a
// picture handed over a piece at a time), so the status counts down all of it, not the piece
// queued, and says how much has gone.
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
  let tick = null;   // the status line's countdown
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
      const startAt = endAt - item.pcm.length / SAMPLE_RATE;
      let seconds = item.seconds, ticks = 0;
      tick = setInterval(() => {
        if (ticks++ === 1) quietStatus(txStatusElement(), true);   // the first is read, not each one after
        const queued = Math.max(0, endAt - ac.currentTime);
        if (!item.total) { setTxStatus(`Transmitting ${item.name}: ${fmtTime(queued)} left`); return; }
        const gone = Math.max(0, ac.currentTime - startAt);
        const left = Math.max(queued, item.total - gone);
        setTxStatus(`Transmitting ${item.name}: ${fmtTime(left)} left (${Math.min(100, Math.floor(100 * gone / (gone + left || 1)))}% sent)`);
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
      quietStatus(txStatusElement(), false);
      item = { ...item, seconds };
      await sleep(settings.pttTailMs);
      completed = !run.stopped;
    }
    setTxStatus(completed ? `Sent ${item.name} (${fmtTime(item.seconds)}).` : 'Stopped.', completed ? 'ok' : '');
    if (completed && !item.noLog) {
      log({ dir: 'tx', kind: item.kind || 'file', name: item.logName ?? item.name, mode: item.mode || '', text: item.text,
        seconds: Math.round(item.seconds * 10) / 10, freqHz: currentFrequency() || null });
    }
    if (completed && item.picture) {
      for (const fn of pictureListeners) {
        try { fn({ picture: item.picture, name: item.logName ?? item.name }); } catch (err) { console.warn(err); }
      }
    }
  } catch (err) {
    // An error part way (a mode's more() failing): the audio scheduled and the countdown end too.
    clearInterval(tick);
    quietStatus(txStatusElement(), false);   // the error is read out
    for (const src of run.sources) { try { src.stop(); } catch { /* not started */ } }
    setTxStatus(err.message, err.quiet ? '' : 'bad');
  } finally {
    clearInterval(tick);
    quietStatus(txStatusElement(), false);
    try { await setPtt(false); } catch (err) { setTxStatus(`Could not release PTT: ${err.message}`, 'bad'); }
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
// The text in ops.js's dot-matrix font, centred on 1500 Hz: columns 20 Hz apart (10 Hz ones beat
// into stripes on our own waterfall), rows 0.45 s. A callsign comes out about 600 Hz wide and
// 3.15 s long, which reads well on the usual waterfalls.
const waterfallText = () => (settings.wfText.trim() || settings.callsign || 'N0CALL').toUpperCase();
let wfCache = { text: '', pcm: null };

export function waterfallTextPcm() {
  const text = waterfallText();
  if (wfCache.text !== text) wfCache = { text, pcm: textInWaterfallPcm(text) };
  return wfCache.pcm;
}

$('wf-send').onclick = () => {
  const pcm = waterfallTextPcm();
  sendAudio({ pcm, seconds: pcm.length / SAMPLE_RATE, name: `waterfall text (${waterfallText()})`, logName: waterfallText(), kind: 'wftext', noId: true });
};

export function showWfSeconds() { $('wf-seconds').textContent = `(${fmtTime(waterfallTextPcm().length / SAMPLE_RATE)})`; }


// Seconds the CW ID and waterfall text add to a transmission, for a mode's airtime summary: phrases
// for setText or append() (one text node each, so each is found in the dictionaries).
export function idExtras(callsign) {
  return [
    settings.cwId ? `, then ${fmtTime(0.5 + morsePcm(`DE ${callsign}`, { wpm: settings.cwWpm }).length / SAMPLE_RATE)} of CW ID` : '',
    settings.wfId ? `, after ${fmtTime(0.5 + waterfallTextPcm().length / SAMPLE_RATE)} of waterfall text` : '',
  ];
}

onSettingsChange((changes) => {
  if ('wfText' in changes || 'callsign' in changes) showWfSeconds();
});
