// The EasyPal mode: HamDRM pictures and files, compatible with EasyPal and QSSTV. Receive (live,
// from a recording, Replay RX), transmit with picture preparation, hybrid, BSR/FIX, messages and
// forms. The shell (../../app.js) calls the hooks on the object exported at the end; see app.js.
import './defaults.js';   // first: its settings must be in place before the rest reads them
import { settings, onSettingsChange } from '../../settings.js';
import { currentFrequency, onFrequency } from '../../ptt.js';
import { preparePicture, expandTemplate } from '../../picture.js';
import { isFormFile, decodeForm } from '../../forms.js';
import { addSent } from '../../store.js';
import { isMessageFile, decodeMessage } from './messages-format.js';
import { SAMPLE_RATE, pcmToFloat, wavBlob, decodeAudioFile } from '../../audio.js';
import { sendAudio, transmitting, stopTransmitting, onTxChange, idExtras } from '../../transmit.js';
import { log } from '../../log.js';
import { addToGallery, addGalleryLink, IMAGE_TYPES } from '../../gallery.js';
import { printPicture } from '../../print.js';
import { $, setStatus, setText, fmtTime, flash, showHeaderState, keyActivates, disableLink } from '../../ui.js';
import { plural } from '../../i18n.js';
import { worker, handlers, state, request, encode, encodeJp2, nextFile, drain, snrNow, txOptions, stamp, modeName } from './modem.js';
import { hybridConfigured, hybridServer, fileSafe, transmitHybrid, fetchHybrid, initHybrid } from './hybrid.js';
import { onBsrReceived, showIncomplete } from './bsr.js';
import { showMessageSend } from './messages.js';
import { viewForm, formSummary, showFormSend } from './forms-panel.js';
import { fileFromReceived, useForTx, rememberSent, loadRecent } from './resend.js';
import { initSetups } from './setups-panel.js';
import { initEffects, txEffects } from './effects-panel.js';
import { initWfPicture, showWfPicture, wfPictureBefore, wfPictureExtra, WF_PIC_GAP } from './wf-picture.js';
import { joinPcm } from '../../ops.js';
import { lampStates, showLamps } from './rx-lights.js';
import { repeaterHears, repeaterKeeps, repeaterStored } from './repeater.js';

const TRANSMIT_TITLE = $('transmit').title;   // the page's tooltip, put back once a callsign is set

// source: 'recording' or 'selftest'; the worker tags the files this audio completes with it.
function feedReceiver(samples, source) {
  for (let i = 0; i < samples.length; i += 4800) {
    worker.postMessage({ type: 'rx', samples: samples.slice(i, i + 4800), source });
  }
  worker.postMessage({ type: 'rx', samples: new Float32Array(SAMPLE_RATE * 3), pad: true, source });  // flush
}

$('wav-file').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const before = state.filesFrom.recording || 0;
  try {
    setStatus('rx-status', `Decoding ${file.name}…`);
    hideProgress();
    const samples = await decodeAudioFile(file);
    worker.postMessage({ type: 'resetRx' });
    state.source = 'recording';
    feedReceiver(samples, 'recording');
    await drain();   // every file in the recording, however many, has arrived (tagged 'recording')
    if ((state.filesFrom.recording || 0) === before) throw new Error('no file decoded');
  } catch (err) {
    setStatus('rx-status', `${file.name}: ${err.message}`, 'bad');
  } finally {
    state.source = 'air';
  }
  e.target.value = '';
};

// ---------------------------------------------------------------- Replay RX
// The worker keeps the audio of the last reception heard while listening (see rx-recorder.js).
let replayState = { recording: false, recorded: 0 };

function showReplay({ recording = false, recorded = 0 }) {
  if (recording === replayState.recording && recorded === replayState.recorded) return;
  replayState = { recording, recorded };
  const btn = $('replay-rx');
  btn.disabled = recording || !recorded || state.source !== 'air';
  btn.textContent = recorded ? `Replay RX (${fmtTime(recorded)})` : 'Replay RX';
  const save = $('save-rx');
  save.hidden = !recorded;
  if (save.href) URL.revokeObjectURL(save.href);
  save.removeAttribute('href');   // made when clicked, so a long recording isn't copied every time
}

$('replay-rx').onclick = async () => {
  const btn = $('replay-rx');
  btn.disabled = true;
  hideProgress();
  completedName = null;
  setStatus('rx-status', `Replaying the last reception (${fmtTime(replayState.recorded)})…`);
  state.source = 'replay';
  const got = nextFile(60000, 'replay');
  got.catch(() => {});
  try {
    const r = await request({ type: 'replay' });
    await drain();   // its files have been posted
    got.cancel();    // no-op if one came
    const f = await got.catch(() => null);
    if (!f) setStatus('rx-status', `Replay of ${fmtTime(r.seconds)} finished: no complete file. Use "Ask for missing parts" if part of one came in.`);
    else if (r.truncated) setStatus('rx-status', `Replayed ${f.name}, but the recording stopped at ${fmtTime(r.seconds)}.`);
  } catch (err) {
    setStatus('rx-status', err.message, 'bad');
  } finally {
    got.cancel();
    state.source = 'air';
    btn.disabled = replayState.recording || !replayState.recorded;
  }
};

keyActivates($('save-rx'));
$('save-rx').onclick = async (e) => {
  const a = $('save-rx');
  if (a.href) return;   // already made: let the browser save it
  e.preventDefault();
  const pcm = await request({ type: 'lastRx' });
  if (!pcm) return;
  a.href = URL.createObjectURL(wavBlob(pcm));
  a.download = `rx-${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}Z.wav`;
  a.click();
};

// ---------------------------------------------------------------- file being received
let completedName = null;

let progressSource = 'air';   // where the file being received comes from (the worker tags it)

function showProgress(p) {
  progressSource = p.source || 'air';
  $('rx-now').hidden = false;
  $('rx-now-name').textContent = p.name || 'Receiving…';
  $('rx-now-call').textContent = p.callsign || '?';
  const bar = $('rx-now-bar');
  if (p.total > 0) bar.value = Math.min(1, p.received / p.total);
  else bar.removeAttribute('value');   // size not known yet
  // Reed-Solomon coded files (.rs1-.rs4) carry spare data, so they can finish before 100%.
  setText($('rx-now-count'), [p.total > 0 ? `${p.received} of ${p.total} segments (${Math.floor((100 * p.received) / p.total)}%)`
    : plural(p.received, '{1} segment', '{1} segments'), /\.rs[1-4]$/i.test(p.name) && ' · error-corrected, can finish early']);
  if (p.preview) {
    const img = $('rx-now-img');
    if (img.src) URL.revokeObjectURL(img.src);
    img.src = URL.createObjectURL(p.preview);
    img.hidden = false;
    $('rx-now-print').hidden = false;
  }
}

// Print the picture received so far (EasyPal's Print Picture).
$('rx-now-print').onclick = () => {
  const img = $('rx-now-img');
  if (!img.src) return;
  printPicture(img.src, { name: $('rx-now-name').textContent, callsign: $('rx-now-call').textContent.replace(/^\?$/, ''),
    mode: 'HamDRM', time: Date.now(), freqHz: progressSource === 'air' ? currentFrequency() || null : null });
};

function hideProgress() {
  $('rx-now').hidden = true;
  const img = $('rx-now-img');
  if (img.src) URL.revokeObjectURL(img.src);
  img.removeAttribute('src');
  img.hidden = true;
  $('rx-now-print').hidden = true;
}

// ---------------------------------------------------------------- gallery
async function onReceived(msg) {
  // Where this file came from: the worker tags each one with the audio that completed it.
  const source = msg.source || 'air';
  const fromRecording = source === 'recording' ? { source: 'recording', note: 'from a recording' }
    : source === 'replay' ? { source: 'replay', note: 'replayed' } : {};
  // A replay's SNR isn't known: the meter shows the live audio's.
  const snr = source !== 'replay' ? snrNow() : null;
  const freqHz = source === 'air' ? currentFrequency() || null : null;
  if (repeaterHears(msg, { snr, source })) return;   // repeater requests and answers: the Repeater panel
  // A text message (EasyPal's .chat, or any .txt): show it under Messages. A .chat file is only a
  // message; a .txt file is also a file someone sent, so it goes to the gallery as well.
  // A form (EasyPal's Send Form): show it in the Forms panel, and keep the file in the gallery.
  const received = isFormFile(msg.name) ? decodeForm(msg.name, msg.data) : null;
  if (received) {
    if (source !== 'selftest') log({ ...fromRecording, dir: 'rx', kind: 'form', callsign: msg.callsign || '', name: msg.name, text: formSummary(received.form, received.values), snr, freqHz });
    viewForm({ ...received, name: msg.name, callsign: msg.callsign || '', time: Date.now() });
  }
  if (isMessageFile(msg.name)) {
    const text = decodeMessage(msg.data, msg.callsign);
    setStatus('rx-status', `Message from ${msg.callsign || 'unknown'}`, 'ok');
    if (source !== 'selftest') log({ ...fromRecording, dir: 'rx', kind: 'message', callsign: msg.callsign || '', name: msg.name, text, snr, freqHz });
    flash('messages-panel');
    if (/\.chat$/i.test(msg.name)) return;
  }
  setStatus('rx-status', `Received ${msg.name} from ${msg.callsign || 'unknown'}`, 'ok');
  const rec = await addToGallery({
    name: msg.name, callsign: msg.callsign || '', time: Date.now(), freqHz,
    data: new Blob([msg.data]), preview: msg.preview || null, repeater: repeaterKeeps(msg),
    mode: /^\.?de_/.test(msg.name) ? 'HamDRM (hybrid)' : 'HamDRM', hybrid: /^\.?de_/.test(msg.name), source,
  });
  repeaterStored();
  if (isMessageFile(msg.name) || received) return;   // logged above
  const ext = msg.name.split('.').pop().toLowerCase();
  if (source !== 'selftest') log({
    ...fromRecording,
    dir: 'rx', kind: /^\.?de_/.test(msg.name) ? 'hybrid' : IMAGE_TYPES[ext] || /^(jp2|j2k|j2c)$/.test(ext) ? 'picture' : 'file',
    callsign: rec.callsign, name: msg.name, snr, freqHz: rec.freqHz,
  });
}

let prepared = null;        // { bytes, name, width, height, pcm, seconds, transportId, opts }
let prepareSeq = 0;

// Re-encode whenever the file or a setting that changes the signal changes: encoding is fast,
// and it gives the exact time on air.
let prepareTimer = 0;
function prepareTxSoon() {
  clearTimeout(prepareTimer);
  prepareTimer = setTimeout(prepareTx, 250);
}

async function prepareTx() {
  const file = $('tx-file').files[0];
  const seq = ++prepareSeq;
  prepared = null;
  updateTxButtons();
  if (!file || !state.ready) {
    $('tx-summary').textContent = file ? 'Waiting for the modem…' : '';
    $('tx-preview').hidden = true;
    showWfPicture();
    return;
  }
  $('tx-summary').textContent = 'Preparing…';
  try {
    const pic = await preparePicture(file, {
      format: settings.picFormat, maxSide: settings.picMaxSide, targetKb: settings.picTargetKb, overlay: overlay(), effects: txEffects(),
    }, encodeJp2);
    const hybrid = settings.txHybrid;
    if (hybrid && !hybridConfigured()) {
      throw new Error(settings.hybridVia === 'received'
        ? 'no hybrid picture received yet, so there is no received server to send with.'
        : 'hybrid mode needs an FTP server: set one under Hybrid mode in Station setup.');
    }
    const opts = txOptions();
    const name = hybrid ? `de_${fileSafe(opts.callsign)}-${settings.hybridCount}-${pic.name}` : stamp(pic.name);
    const { pcm, transportId } = hybrid
      ? await request({ type: 'encodeHybrid', name, server: hybridServer(), callsign: opts.callsign })
      : await encode(pic.bytes, name, opts);
    if (seq !== prepareSeq) return;   // superseded by a newer change
    prepared = {
      ...pic, name, pcm, transportId, opts, hybrid, source: file, seconds: pcm.length / SAMPLE_RATE, preparedAt: Date.now(),
      picture: pic.previewBlob || null,   // the picture as it goes out (TX1.jpg on the station's web page)
      kind: hybrid ? 'hybrid' : pic.width ? 'picture' : 'file',
      mode: hybrid ? 'E/4-QAM announcement' : modeName(opts) + (opts.reedSolomon ? ` RS${opts.reedSolomon}` : ''),
    };
    const img = $('tx-preview').querySelector('img');
    if (img.src) URL.revokeObjectURL(img.src);
    if (pic.previewBlob) { img.src = URL.createObjectURL(pic.previewBlob); $('tx-preview').hidden = false; }
    else { img.removeAttribute('src'); $('tx-preview').hidden = true; }
    $('fx-open').hidden = !pic.width;   // effects: pictures that are scaled and compressed, not files sent as they are
    const dims = pic.width ? `${pic.width}×${pic.height}, ` : '';
    $('tx-summary').innerHTML = '';
    const sentAs = modeName(opts) + (opts.reedSolomon ? `, RS${opts.reedSolomon}` : '');   // one value: no English in it
    // Phrases, one text node each, so each is found in the dictionaries.
    setText($('tx-summary'), [`${name}: ${dims}${(pic.bytes.length / 1024).toFixed(1)} KB `, hybrid && `by FTP to ${hybridServer().host}, `, '→ ']);
    const tail = document.createElement('span');
    setText(tail, [hybrid ? ' on air for the announcement (mode E, 4-QAM)' : ` on air in ${sentAs}`, ...wfPictureExtra(prepared), ...idExtras(opts.callsign)]);
    $('tx-summary').append(Object.assign(document.createElement('b'), { textContent: fmtTime(prepared.seconds) }), tail);
    if (prepared.seconds > 300) {
      $('tx-summary').append(Object.assign(document.createElement('span'), {
        className: 'warn',
        textContent: ' Long transmission: lower the size or target, and check your radio can run full duty that long.',
      }));
    }
    const dl = $('download');
    if (dl.href) URL.revokeObjectURL(dl.href);
    dl.href = URL.createObjectURL(wavBlob(pcm));
    dl.download = name.replace(/\.[^.]*$/, '') + '.wav';
  } catch (err) {
    if (seq === prepareSeq) $('tx-summary').textContent = `Could not prepare: ${err.message}`;
  }
  updateTxButtons();
  if (seq === prepareSeq) showWfPicture();
}

// Text to draw on the picture, from the template, or null.
function overlay() {
  if (!settings.overlayOn) return null;
  const lines = expandTemplate(settings.overlayText, { call: settings.callsign || 'N0CALL', date: new Date(), freqHz: currentFrequency() });
  return lines.length ? {
    lines, position: settings.overlayPosition, color: settings.overlayColor, style: settings.overlayStyle, sizePct: settings.overlaySize,
  } : null;
}
const overlayHas = (field) => settings.overlayOn && settings.picFormat !== 'raw' && settings.overlayText.includes(`{${field}}`);

function updateTxButtons() {
  const tx = transmitting();
  $('transmit').disabled = !(prepared || tx);
  disableLink($('download'), !prepared);
  $('transmit').textContent = tx ? 'Stop' : 'Transmit';
  $('transmit').classList.toggle('active', tx);
  showMessageSend();
  showFormSend();
  if (prepared && !tx && !settings.callsign) $('transmit').title = 'Set your callsign in Station setup first';
  else $('transmit').title = TRANSMIT_TITLE;
}
onTxChange(updateTxButtons);

async function transmitPrepared() {
  // The picture carries the time it was prepared: redraw it if that is more than a minute old.
  if (prepared && overlayHas('time') && Date.now() - prepared.preparedAt > 60000) {
    setStatus('tx-status', 'Updating the time on the picture…');
    await prepareTx();
  }
  const p = prepared;   // a settings change during TX re-prepares; keep what we started
  if (!p) return;
  if (p.hybrid) {
    if (await transmitHybrid(p)) rememberSent(p.source);
    return;
  }
  // The picture in the waterfall first, if that is on (not for hybrid: that goes by FTP).
  let item = p;
  try {
    const before = await wfPictureBefore(p);
    if (before) {
      const pcm = joinPcm([before, p.pcm], WF_PIC_GAP);
      item = { ...p, pcm, seconds: pcm.length / SAMPLE_RATE };
    }
  } catch (err) {
    setStatus('tx-status', `Could not draw the picture in the waterfall: ${err.message}`, 'bad');
    return;
  }
  if (await sendAudio(item)) {
    rememberSent(p.source);
    // Keep it, so a BSR for it can be answered with a FIX.
    addSent({ transportId: p.transportId, name: p.name, bytes: p.bytes, opts: p.opts, time: Date.now() })
      .catch((err) => console.warn('not kept for FIX:', err));
  }
}

$('transmit').onclick = () => (transmitting() ? stopTransmitting() : transmitPrepared());
$('bsr-show').onclick = () => ($('bsr-list').hidden ? showIncomplete() : ($('bsr-list').hidden = true));
$('tx-file').onchange = prepareTxSoon;

// ---------------------------------------------------------------- self-test
async function testPicture() {
  const c = new OffscreenCanvas(320, 240);
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 320, 240);
  grad.addColorStop(0, '#1f6feb'); grad.addColorStop(1, '#f0b400');
  g.fillStyle = grad; g.fillRect(0, 0, 320, 240);
  g.fillStyle = '#fff'; g.font = 'bold 28px system-ui'; g.fillText('EasyPal Next', 70, 110);
  g.font = '16px system-ui'; g.fillText(new Date().toISOString().slice(0, 19) + 'Z', 70, 140);
  const rgba = g.getImageData(0, 0, 320, 240).data;
  return encodeJp2(rgba, 320, 240, 6 * 1024);
}

$('selftest').onclick = async () => {
  const btn = $('selftest');
  btn.disabled = true;
  try {
    const name = `selftest-${Date.now() % 100000}.jp2`;
    const pic = await testPicture();
    setStatus('selftest-status', `Encoding ${pic.length} bytes…`);
    const t0 = performance.now();
    const { pcm } = await encode(pic, name, { mode: 1, qam: 1, bandwidth: 1, callsign: 'SELFTEST' });
    const t1 = performance.now();
    setStatus('selftest-status', `Decoding ${(pcm.length / SAMPLE_RATE).toFixed(1)} s of audio…`);
    worker.postMessage({ type: 'resetRx' });
    const got = nextFile(30000, 'selftest');
    state.source = 'selftest';
    feedReceiver(pcmToFloat(pcm), 'selftest');
    const f = await got.finally(() => drain().finally(() => { state.source = 'air'; }));
    const t2 = performance.now();
    const same = f.name === name && f.data.length === pic.length && f.data.every((b, i) => b === pic[i]);
    setStatus('selftest-status',
      same ? `PASS: ${pic.length}-byte JPEG 2000 back intact (encode ${(t1 - t0).toFixed(0)} ms, decode ${(t2 - t1).toFixed(0)} ms for ${(pcm.length / SAMPLE_RATE).toFixed(1)} s of audio)`
           : `FAIL: got ${f.name}, ${f.data.length} bytes`,
      same ? 'ok' : 'bad');
  } catch (err) {
    setStatus('selftest-status', 'FAIL: ' + err.message, 'bad');
  }
  btn.disabled = false;
};


// ---------------------------------------------------------------- the worker's messages

Object.assign(handlers, {
  ready() {
    showHeaderState({ mode: 'easypal', ready: true });
    $('selftest').disabled = false;
    updateTxButtons();
    initHybrid();
    prepareTx();
  },
  failed() {
    $('modem-state').textContent = 'Modem failed to load';
    $('modem-state').className = 'pill bad';
  },
  hybridRequest: fetchHybrid,
  file(msg) {
    completedName = msg.name;
    hideProgress();
    onReceived(msg);
  },
  progress(msg) {
    if (msg.name !== completedName) showProgress(msg);
  },
  bsr: onBsrReceived,
  status(msg) { setStatus('rx-status', msg.text); },
  stats(msg) {
    $('snr').textContent = msg.snr > 0 ? msg.snr.toFixed(1) : '–';
    showLamps(lampStates(state.stats));
    showReplay(msg);
  },
});
// The worker reports only while audio reaches it: once that stops (listening stopped, a
// recording or self-test finished), the lamps go back to grey rather than freeze lit.
setInterval(() => {
  if (performance.now() - state.stats.time > 1000) showLamps(lampStates(null));
}, 500);

// ---------------------------------------------------------------- settings and frequency
const SIGNAL_SETTINGS = ['picFormat', 'picMaxSide', 'picTargetKb', 'mode', 'qam', 'bandwidth', 'interleave', 'reedSolomon', 'callsign',
  'txHybrid', 'hybridCount', 'hybridVia', 'hybridLast', 'hybridHost', 'hybridUser', 'hybridPassword', 'hybridDir',
  'cwId', 'cwWpm', 'wfId', 'wfText', 'wfPicBefore', 'wfPicWidth', 'wfPicLines', 'wfPicSeconds', 'overlayOn', 'overlayText', 'overlayPosition', 'overlayColor', 'overlayStyle', 'overlaySize'];
onSettingsChange((changes) => {
  if ('callsign' in changes) updateTxButtons();
  if (SIGNAL_SETTINGS.some((k) => k in changes)) prepareTxSoon();
  if ('overlayOn' in changes) $('overlay-options').hidden = !settings.overlayOn;
});
onFrequency(() => { if (overlayHas('freq')) prepareTxSoon(); });

// EasyPal's ">>Tx": a received picture or file into the Transmit panel, to send on or back.
addGalleryLink({
  mode: 'easypal',
  test: (rec) => !isFormFile(rec.name) && !isMessageFile(rec.name),
  text: 'send again',
  title: 'Put this in the Transmit panel, to send it on (EasyPal\'s >>Tx)',
  open: (rec) => useForTx(fileFromReceived(rec), `${rec.name} from ${rec.callsign || 'unknown'} is in the Transmit panel`),
});
loadRecent();

addGalleryLink({
  mode: 'easypal',
  test: (rec) => isFormFile(rec.name),
  text: 'open form',
  async open(rec) {
    const got = decodeForm(rec.name, new Uint8Array(await new Blob([rec.data]).arrayBuffer()));
    if (got) viewForm({ ...got, name: rec.name, callsign: rec.callsign, time: rec.time });
  },
});

// ---------------------------------------------------------------- the mode
export default {
  id: 'easypal',
  name: 'EasyPal',
  title: 'HamDRM digital SSTV',
  logLabels: {
    rx: { picture: 'Picture', file: 'File', hybrid: 'Hybrid picture', bsr: 'BSR (asks for a FIX) for', receipt: 'Received our', message: 'Message', form: 'Form' },
    tx: { picture: 'Sent picture', file: 'Sent file', hybrid: 'Sent hybrid announcement for', bsr: 'Sent BSR for', fix: 'Sent FIX for', message: 'Sent message', form: 'Sent form' },
  },
  init() {
    $('overlay-options').hidden = !settings.overlayOn;
    initSetups();
    initEffects({ onChange: prepareTxSoon, overlay });
    initWfPicture(() => (prepared?.width ? prepared.previewBlob : null));
    updateTxButtons();
  },
  attachInput(port) { worker.postMessage({ type: 'rxPort' }, [port]); },
  // HamDRM frame sync, if the receiver reported it in the last second.
  signalPresent: () => state.stats.sync && performance.now() - state.stats.time < 1000,
  signalName: 'a HamDRM signal',
  waterfallHelp: 'The radio\'s audio from 0 to 3 kHz, newest at the top. A HamDRM signal is a solid block about 2.3 kHz wide. Hover to see the frequency. Gain and Zero above it set how bright it is; Auto follows the band noise.',
  txActive(on) { worker.postMessage({ type: 'txActive', on }); },
};
