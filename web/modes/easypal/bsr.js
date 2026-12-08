// EasyPal's BSR and FIX.
import { settings } from '../../settings.js';
import { currentFrequency } from '../../ptt.js';
import { findSent } from '../../store.js';
import { fixMode } from './fix-mode.js';
import { SAMPLE_RATE } from '../../audio.js';
import { sendAudio, transmitting } from '../../transmit.js';
import { log } from '../../log.js';
import { $, setStatus, fmtTime } from '../../ui.js';
import { request, encode, txOptions, modeName, snrNow } from './modem.js';
import { repeaterFix } from './repeater.js';

// A BSR (bad segment report) arrives as a small bsr.bin: a station lists the segments it missed
// of something we sent. We answer with a FIX: the same file and name, only those segments, in the
// mode fixMode() picks (EasyPal's BSR Mode Automatic or User Select).
export async function onBsrReceived(b) {
  const sent = await findSent(b.transportId).catch(() => null);
  const who = b.callsign || 'A station';
  log({ dir: 'rx', kind: 'bsr', callsign: b.callsign || '', name: sent?.name || b.fileName || '', snr: snrNow(), freqHz: currentFrequency() || null, note: `${b.segments.length} segments` });
  if (!sent) {
    setStatus('rx-status', `BSR received for ${b.fileName || 'a transmission'} not sent from this browser.`);
    return;
  }
  const segments = Array.from(b.segments);
  const card = document.createElement('div');
  card.className = 'request';
  card.innerHTML = `<div><b></b> asks for <b></b> missing segments of <span></span>.</div>
    <div class="row"><button class="needs-tx">Send FIX</button><button class="secondary">Dismiss</button><span class="hint"></span></div>`;
  const [whoEl, nEl] = card.querySelectorAll('b');
  whoEl.textContent = who;
  nEl.textContent = segments.length;
  card.querySelector('span').textContent = sent.name;
  const [fixBtn, dismissBtn] = card.querySelectorAll('button');
  fixBtn.disabled = transmitting();
  dismissBtn.onclick = () => card.remove();
  const hint = card.querySelector('.hint');
  // The FIX's mode follows the BSR setting and our TX mode, so make it again if either changed.
  let fix = null, fixKey = '';
  const prepare = async () => {
    const { opts, qams } = fixMode(settings.bsrMode, b.mode, sent.opts, txOptions(), b.segmentSize);
    const key = JSON.stringify(opts);
    if (key !== fixKey) {
      fix = { ...(await encode(sent.bytes, sent.name, { ...opts, callsign: settings.callsign || sent.opts.callsign, segments })), opts };
      fixKey = key;
    }
    // Whole sentences (the dictionaries have each); qams: our QAM was higher than the BSR's.
    const secs = fmtTime(fix.pcm.length / SAMPLE_RATE), mode = modeName(fix.opts);
    hint.textContent = qams ? `${secs} on air in ${mode} (${qams[0]}-QAM is higher than the BSR's ${qams[1]}-QAM, so the FIX goes in the BSR's mode)`
      : `${secs} on air in ${mode}`;
    return fix;
  };
  try {
    await prepare();
    fixBtn.onclick = async () => {
      try { await prepare(); } catch (err) { hint.textContent = `Could not prepare the FIX: ${err.message}`; return; }
      const item = { pcm: fix.pcm, seconds: fix.pcm.length / SAMPLE_RATE, name: `FIX for ${sent.name}`, logName: sent.name, kind: 'fix', mode: modeName(fix.opts) };
      if (await sendAudio(item)) card.remove();
    };
    // A file our repeater sent: it answers by itself.
    if (repeaterFix(sent, b.callsign, fixBtn.onclick)) card.firstElementChild.append(' The repeater sends the FIX by itself.');
  } catch (err) {
    hint.textContent = `Could not prepare the FIX: ${err.message}`;
    fixBtn.disabled = true;
  }
  $('fix-requests').prepend(card);
}

// Files we have only part of: offer to send a BSR for each.
export async function showIncomplete() {
  const list = $('bsr-list');
  list.hidden = false;
  list.textContent = 'Looking…';
  const files = await request({ type: 'incomplete' }).catch(() => []);
  list.innerHTML = '';
  const usable = files.filter((f) => f.total > f.received);
  if (!usable.length) {
    list.innerHTML = '<p class="hint">Nothing received in part. A BSR asks the sender for the segments you missed of a picture that did not complete.</p>';
    return;
  }
  for (const f of usable.reverse()) {   // newest first
    const row = document.createElement('div');
    row.className = 'request';
    row.innerHTML = `<div><b></b> de <span></span>: <span></span></div>
      <div class="row"><button class="needs-tx">Send BSR</button><span class="hint"></span></div>`;
    row.querySelector('b').textContent = f.name || '(name not received)';
    const [callEl, countEl] = row.querySelectorAll('div > span');
    callEl.textContent = f.callsign || '?';
    countEl.textContent = `${f.received} of ${f.total} segments, ${f.total - f.received} missing, sent in ${modeName(f.mode)}`;
    const btn = row.querySelector('button');
    btn.disabled = transmitting();
    btn.onclick = async () => {
      const hint = row.querySelector('.hint');
      try {
        const bsr = await request({ type: 'makeBsr', transportId: f.transportId });
        if (!bsr) throw new Error('nothing missing');
        // Reply in the mode the file came in: the sender's settings suit the path.
        const { pcm } = await encode(bsr, 'bsr.bin', { ...f.mode, callsign: settings.callsign || 'N0CALL' });
        hint.textContent = `${fmtTime(pcm.length / SAMPLE_RATE)} on air`;
        const item = { pcm, seconds: pcm.length / SAMPLE_RATE, name: `BSR for ${f.name || 'file'}`, logName: f.name || '', kind: 'bsr', mode: modeName(f.mode) };
        if (await sendAudio(item)) {
          hint.textContent = 'BSR sent. A FIX from the sender will complete the file.';
        }
      } catch (err) {
        hint.textContent = `Could not make the BSR: ${err.message}`;
      }
    };
    list.append(row);
  }
}

