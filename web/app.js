// EasyPal Next web app.
import { settings, save, bindSettings, refreshBound, onSettingsChange } from './settings.js';
import {
  serialSupported, choosePort, restorePort, reconfigure, setPtt, needsPort, portInfo,
  catEnabled, catProtocols, onFrequency, currentFrequency, readFrequencyNow,
} from './ptt.js';
import { formatFrequency } from './cat.js';
import { preparePicture, expandTemplate } from './picture.js';
import { FORMS, formByKey, isFormFile, formFileName, originTime, emptyValues, encodeForm, decodeForm } from './forms.js';
import { addReceived, allReceived, deleteReceived, clearReceived, addSent, findSent, addLog, allLog, clearLog, onStoreBlocked } from './store.js';
import {
  tonePcm, morsePcm, joinPcm, ChannelMonitor, bandPowerDb, toAdif, toCsv,
  chatFileName, isMessageFile, encodeMessage, decodeMessage, waterfallPcm, hybridSender, announcedServer, fixMode } from './ops.js';

const $ = (id) => document.getElementById(id);
const SAMPLE_RATE = 48000;
const IMAGE_TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp' };

// ---------------------------------------------------------------- modem worker
const worker = new Worker(new URL('./hamdrm-worker.js', import.meta.url), { type: 'module' });
const pending = new Map();          // request id -> {resolve, reject}
const fileWaiters = [];             // resolvers waiting for the next received file
let nextId = 1;
let modemReady = false;
let rxStats = { snr: 0, sync: false, time: 0 };   // latest from the receiver
let rxSource = 'air';   // 'air' (sound card), 'recording' (a file being decoded), 'replay' (Replay RX) or 'selftest'

worker.onmessage = (e) => {
  const msg = e.data;
  switch (msg.type) {
    case 'ready':
      modemReady = true;
      if (!storeBlocked) {
        $('modem-state').textContent = 'Modem ready';
        $('modem-state').className = 'pill ok';
      }
      $('selftest').disabled = false;
      updateTxButtons();
      worker.postMessage({ type: 'hybrid', enabled: hybridRxOn() });
      prepareTx();
      break;
    case 'hybridRequest':
      fetchHybrid(msg);
      break;
    case 'file':
      completedName = msg.name;
      hideProgress();
      onReceived(msg);
      fileWaiters.splice(0).forEach((r) => r(msg));
      break;
    case 'progress':
      // a partial-picture update can still be on its way after the file completes
      if (msg.name !== completedName) showProgress(msg);
      break;
    case 'bsr':
      onBsrReceived(msg);
      break;
    case 'status':
      setStatus('rx-status', msg.text);
      break;
    case 'stats':
      $('snr').textContent = msg.snr > 0 ? msg.snr.toFixed(1) : '–';
      $('sync').classList.toggle('on', msg.sync);
      rxStats = { snr: msg.snr, sync: msg.sync, time: performance.now() };
      showReplay(msg);
      break;
    case 'result':
      pending.get(msg.id)?.resolve(msg.value);
      pending.delete(msg.id);
      break;
    case 'error':
      pending.get(msg.id)?.reject(new Error(msg.message));
      pending.delete(msg.id);
      break;
  }
};
worker.onerror = (e) => {
  $('modem-state').textContent = 'Modem failed to load';
  $('modem-state').className = 'pill bad';
  console.error(e);
};

function request(msg, transfer = []) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ ...msg, id }, transfer);
  });
}
// -> { pcm: Int16Array, transportId }
const encode = (bytes, name, opts) => request({ type: 'encode', bytes, name, opts });
const encodeJp2 = (rgba, width, height, maxBytes) => request({ type: 'encodeJp2', rgba, width, height, maxBytes });

function nextFile(timeoutMs) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('no file decoded')), timeoutMs);
    fileWaiters.push((f) => { clearTimeout(t); resolve(f); });
  });
}

function setStatus(id, text, kind = '') {
  $(id).textContent = text;
  $(id).className = 'status ' + kind + ($(id).classList.contains('grow') ? ' grow' : '');
}

const fmtTime = (s) => (s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${s.toFixed(1)} s`);

// ---------------------------------------------------------------- audio
let ctx = null;
function audioContext() {
  if (!ctx) {
    ctx = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' });
    applyOutputDevice();
  }
  return ctx;
}

async function applyOutputDevice() {
  if (!ctx || typeof ctx.setSinkId !== 'function') return;
  try {
    await ctx.setSinkId(settings.outputDevice || '');
  } catch (err) {
    setStatus('tx-status', `Audio out: ${err.message}`, 'bad');
  }
}

function pcmToFloat(pcm) {
  const f = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) f[i] = pcm[i] / 32768;
  return f;
}

function wavBlob(pcm) {
  const h = new DataView(new ArrayBuffer(44));
  const str = (o, s) => [...s].forEach((c, i) => h.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); h.setUint32(4, 36 + pcm.byteLength, true); str(8, 'WAVEfmt ');
  h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 1, true);
  h.setUint32(24, SAMPLE_RATE, true); h.setUint32(28, SAMPLE_RATE * 2, true);
  h.setUint16(32, 2, true); h.setUint16(34, 16, true); str(36, 'data'); h.setUint32(40, pcm.byteLength, true);
  return new Blob([h, pcm], { type: 'audio/wav' });
}

// Any audio file -> mono Float32Array at 48 kHz (the browser resamples).
async function decodeAudioFile(file) {
  const off = new OfflineAudioContext(1, 1, SAMPLE_RATE);
  const buf = await off.decodeAudioData(await file.arrayBuffer());
  return buf.getChannelData(0);
}

function feedReceiver(samples) {
  for (let i = 0; i < samples.length; i += 4800) {
    worker.postMessage({ type: 'rx', samples: samples.slice(i, i + 4800) });
  }
  worker.postMessage({ type: 'rx', samples: new Float32Array(SAMPLE_RATE * 3) });  // flush
}

// ---------------------------------------------------------------- waterfall
const wf = $('waterfall');
const wfCtx = wf.getContext('2d');
let analyser = null;
let wfRunning = false;

function colour(v) {  // 0..1 -> dark blue .. yellow .. white
  const stops = [[0, 0, 32], [0, 0, 160], [0, 160, 200], [240, 220, 0], [255, 255, 255]];
  const x = Math.min(0.999, Math.max(0, v)) * (stops.length - 1);
  const i = Math.floor(x), t = x - i, a = stops[i], b = stops[i + 1];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function startWaterfall() {
  if (wfRunning) return;
  wfRunning = true;
  const row = wfCtx.createImageData(wf.width, 1);
  let spec = null;
  const draw = () => {
    if (!analyser) { wfRunning = false; return; }
    if (!spec || spec.length !== analyser.frequencyBinCount) spec = new Float32Array(analyser.frequencyBinCount);
    analyser.getFloatFrequencyData(spec);
    const hzPerBin = audioContext().sampleRate / analyser.fftSize;
    for (let x = 0; x < wf.width; x++) {
      const bin = Math.min(spec.length - 1, Math.round((x / wf.width) * 3000 / hzPerBin));
      const [r, g, b] = colour((spec[bin] + 110) / 70);  // roughly -110..-40 dBFS
      row.data.set([r, g, b, 255], x * 4);
    }
    wfCtx.drawImage(wf, 0, 0, wf.width, wf.height - 1, 0, 1, wf.width, wf.height - 1);
    wfCtx.putImageData(row, 0, 0);
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
}

function ensureAnalyser() {
  if (!analyser) {
    analyser = audioContext().createAnalyser();
    analyser.fftSize = 8192;
    analyser.smoothingTimeConstant = 0;
  }
  startWaterfall();
  return analyser;
}

// ---------------------------------------------------------------- channel monitor
// "Wait TX while QRM": while listening, watch the passband for a HamDRM signal (the modem's frame
// sync) or anything well above the noise, and hold a transmission until it has been clear for 3 s.
const channel = new ChannelMonitor();
let onAir = false;   // our own audio is going out: the receiver hears that, so don't measure it
setInterval(() => {
  if (!mic || !analyser || onAir) return;
  const spec = new Float32Array(analyser.frequencyBinCount);
  analyser.getFloatFrequencyData(spec);
  const now = performance.now();
  const sync = rxStats.sync && now - rxStats.time < 1000;
  channel.update(now, bandPowerDb(spec, audioContext().sampleRate / analyser.fftSize), sync);
}, 100);

// ---------------------------------------------------------------- devices
async function listDevices() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  const fill = (sel, kind, key) => {
    const list = devices.filter((d) => d.kind === kind && d.deviceId !== 'default' && d.deviceId !== '');
    sel.innerHTML = '<option value="">Default</option>' + list.map((d, i) => `<option></option>`).join('');
    list.forEach((d, i) => {
      const opt = sel.options[i + 1];
      opt.value = d.deviceId;
      opt.textContent = d.label || `${kind === 'audioinput' ? 'Input' : 'Output'} ${i + 1}`;
    });
    // A remembered device that is not plugged in now: keep it selectable so the choice isn't lost.
    if (settings[key] && !list.some((d) => d.deviceId === settings[key])) {
      sel.add(new Option('(saved device, not connected)', settings[key]));
    }
    refreshBound(key);
  };
  fill($('input-device'), 'audioinput', 'inputDevice');
  fill($('output-device'), 'audiooutput', 'outputDevice');
  const labelled = devices.some((d) => d.label);
  $('devices-hint').hidden = labelled;
  $('devices-hint').textContent = 'Device names appear after you allow microphone access (Start listening).';
  if (!devices.some((d) => d.kind === 'audioinput')) {
    $('devices-hint').hidden = false;
    $('devices-hint').textContent = 'No audio input is connected. Plug in the radio\'s USB audio or a sound card; the list updates by itself.';
  }
  if (typeof AudioContext.prototype.setSinkId !== 'function') {
    $('output-device').disabled = true;
    $('devices-hint').hidden = false;
    $('devices-hint').textContent = 'This browser can only play to the system default output. Set the radio interface as the default output, or use Chrome or Edge.';
  }
}
navigator.mediaDevices?.addEventListener?.('devicechange', listDevices);

// ---------------------------------------------------------------- live receive
let mic = null;

// getUserMedia's errors ("Requested device not found") don't say what to do: say it.
function micError(err) {
  const msg = {
    NotFoundError: 'No audio input found. Connect the radio\'s audio: its USB port, or a USB sound card or interface (a Mac mini has no microphone), then press Start listening again. Decode a recording works without one.',
    NotAllowedError: 'Audio input is blocked. Allow the microphone for this site (the icon at the left of the address bar); on a Mac also allow your browser under System Settings → Privacy & Security → Microphone.',
    NotReadableError: 'The audio input is in use by another program or could not be opened. Close other programs using it, or pick another input under Station setup.',
    OverconstrainedError: 'The saved audio input is not connected. Pick another under Station setup, or reconnect it.',
    SecurityError: 'Audio input needs a secure page (https).',
  }[err?.name];
  return msg || err?.message || String(err);
}

async function startListening() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser has no audio input here: open the page over https in Chrome, Edge, Firefox or Safari.');
  const ac = audioContext();
  await ac.resume();
  const deviceId = settings.inputDevice;
  const open = (id) => navigator.mediaDevices.getUserMedia({
    audio: {
      deviceId: id ? { exact: id } : undefined,
      channelCount: 1,
      // These "voice call" filters would destroy a data signal.
      echoCancellation: false, noiseSuppression: false, autoGainControl: false,
    },
  });
  let stream, note = '';
  try {
    stream = await open(deviceId);
  } catch (err) {
    // A saved input that isn't plugged in now: fall back to the default one, and say so.
    if (!deviceId || !['OverconstrainedError', 'NotFoundError'].includes(err.name)) throw new Error(micError(err));
    stream = await open('').catch((e) => { throw new Error(micError(e)); });
    note = ' (the saved input is not connected, so this is the default one)';
  }
  await ac.audioWorklet.addModule(new URL('./capture-worklet.js', import.meta.url));
  const src = ac.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ac, 'capture', { numberOfInputs: 1, numberOfOutputs: 0 });
  const chan = new MessageChannel();
  node.port.postMessage('port', [chan.port1]);
  worker.postMessage({ type: 'rxPort' }, [chan.port2]);
  src.connect(node);
  src.connect(ensureAnalyser());
  mic = { stream, src, node, chan };
  await listDevices();
  $('listen').textContent = 'Stop listening';
  $('listen').classList.add('active');
  const label = stream.getAudioTracks()[0]?.label;
  setStatus('rx-status', `Listening${label ? ' on ' + label : ''}${note}…`);
}

function stopListening() {
  if (!mic) return;
  mic.src.disconnect();
  mic.node.disconnect();
  mic.chan.port1.close();
  mic.stream.getTracks().forEach((t) => t.stop());
  mic = null;
  $('listen').textContent = 'Start listening';
  $('listen').classList.remove('active');
  setStatus('rx-status', 'Stopped');
}

async function restartListening() {
  if (!mic) return;
  stopListening();
  await startListening().catch((err) => setStatus('rx-status', err.message, 'bad'));
}

$('listen').onclick = () => (mic ? stopListening() : startListening().catch((err) => setStatus('rx-status', err.message, 'bad')));

$('wav-file').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    setStatus('rx-status', `Decoding ${file.name}…`);
    hideProgress();
    worker.postMessage({ type: 'resetRx' });
    rxSource = 'recording';
    feedReceiver(await decodeAudioFile(file));
    await nextFile(15000);
  } catch (err) {
    setStatus('rx-status', `${file.name}: ${err.message}`, 'bad');
  } finally {
    setTimeout(() => { rxSource = 'air'; }, 1000);   // files still in the worker's queue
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
  btn.disabled = recording || !recorded || rxSource !== 'air';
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
  rxSource = 'replay';
  const got = nextFile(4000);
  try {
    const r = await request({ type: 'replay' });
    const f = await got.catch(() => null);
    if (!f) setStatus('rx-status', `Replay of ${fmtTime(r.seconds)} finished: no complete file. Use "Ask for missing parts" if part of one came in.`);
    else if (r.truncated) setStatus('rx-status', `Replayed ${f.name}, but the recording stopped at ${fmtTime(r.seconds)}.`);
  } catch (err) {
    setStatus('rx-status', err.message, 'bad');
  } finally {
    setTimeout(() => { rxSource = 'air'; btn.disabled = replayState.recording || !replayState.recorded; }, 1000);
  }
};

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

function showProgress(p) {
  $('rx-now').hidden = false;
  $('rx-now-name').textContent = p.name || 'Receiving…';
  $('rx-now-call').textContent = p.callsign || '?';
  const bar = $('rx-now-bar');
  let text;
  if (p.total > 0) {
    bar.value = Math.min(1, p.received / p.total);
    text = `${p.received} of ${p.total} segments (${Math.floor((100 * p.received) / p.total)}%)`;
  } else {
    bar.removeAttribute('value');   // size not known yet
    text = `${p.received} segment${p.received === 1 ? '' : 's'}`;
  }
  // Reed-Solomon coded files (.rs1-.rs4) carry spare data, so they can finish before 100%.
  if (/\.rs[1-4]$/i.test(p.name)) text += ' · error-corrected, can finish early';
  $('rx-now-count').textContent = text;
  if (p.preview) {
    const img = $('rx-now-img');
    if (img.src) URL.revokeObjectURL(img.src);
    img.src = URL.createObjectURL(p.preview);
    img.hidden = false;
  }
}

function hideProgress() {
  $('rx-now').hidden = true;
  const img = $('rx-now-img');
  if (img.src) URL.revokeObjectURL(img.src);
  img.removeAttribute('src');
  img.hidden = true;
}

// ---------------------------------------------------------------- gallery
async function onReceived(msg) {
  const fromRecording = rxSource === 'recording' ? { source: 'recording', note: 'from a recording' }
    : rxSource === 'replay' ? { source: 'replay', note: 'replayed' } : {};
  // A replay's SNR isn't known: the meter shows the live audio's.
  const snr = rxStats.snr > 0 && rxSource !== 'replay' ? Math.round(rxStats.snr * 10) / 10 : null;
  const freqHz = rxSource === 'air' ? currentFrequency() || null : null;
  // A text message (EasyPal's .chat, or any .txt): show it under Messages. A .chat file is only a
  // message; a .txt file is also a file someone sent, so it goes to the gallery as well.
  // A form (EasyPal's Send Form): show it in the Forms panel, and keep the file in the gallery.
  const received = isFormFile(msg.name) ? decodeForm(msg.name, msg.data) : null;
  if (received) {
    if (rxSource !== 'selftest') log({ ...fromRecording, dir: 'rx', kind: 'form', callsign: msg.callsign || '', name: msg.name, text: formSummary(received.form, received.values), snr, freqHz });
    viewForm({ ...received, name: msg.name, callsign: msg.callsign || '', time: Date.now() });
  }
  if (isMessageFile(msg.name)) {
    const text = decodeMessage(msg.data, msg.callsign);
    setStatus('rx-status', `Message from ${msg.callsign || 'unknown'}`, 'ok');
    if (rxSource !== 'selftest') log({ ...fromRecording, dir: 'rx', kind: 'message', callsign: msg.callsign || '', name: msg.name, text, snr, freqHz });
    $('messages-panel').classList.remove('flash');
    void $('messages-panel').offsetWidth;   // restart the animation
    $('messages-panel').classList.add('flash');
    if (/\.chat$/i.test(msg.name)) return;
  }
  setStatus('rx-status', `Received ${msg.name} from ${msg.callsign || 'unknown'}`, 'ok');
  const rec = {
    name: msg.name, callsign: msg.callsign || '', time: Date.now(), freqHz,
    data: new Blob([msg.data]), preview: msg.preview || null,
  };
  try {
    rec.id = await addReceived(rec);
  } catch (err) {
    console.warn('gallery not saved:', err);   // still show it
  }
  showInGallery(rec);
  if (isMessageFile(msg.name) || received) return;   // logged above
  const ext = msg.name.split('.').pop().toLowerCase();
  if (rxSource !== 'selftest') log({
    ...fromRecording,
    dir: 'rx', kind: /^\.?de_/.test(msg.name) ? 'hybrid' : IMAGE_TYPES[ext] || /^(jp2|j2k|j2c)$/.test(ext) ? 'picture' : 'file',
    callsign: rec.callsign, name: msg.name, snr, freqHz: rec.freqHz,
  });
}

function showInGallery(rec) {
  const gallery = $('gallery');
  gallery.querySelector('.hint')?.remove();
  const ext = rec.name.split('.').pop().toLowerCase();
  const file = new Blob([rec.data], { type: IMAGE_TYPES[ext] || 'application/octet-stream' });
  const url = URL.createObjectURL(file);
  // preview: PNG the worker made from a JPEG 2000 picture; "save" still gives the file as received.
  const imgUrl = rec.preview ? URL.createObjectURL(rec.preview) : IMAGE_TYPES[ext] ? url : null;
  const fig = document.createElement('figure');
  const when = new Date(rec.time);
  const time = when.toISOString().slice(0, 16).replace('T', ' ') + 'Z';
  fig.innerHTML = (imgUrl ? `<a class="open" target="_blank"><img alt=""></a>` : '<div class="nofile">file</div>') +
    `<figcaption><b></b><br>de <span></span> · ${time}${rec.freqHz ? ' · ' + formatFrequency(rec.freqHz) : ''}<br><a class="save" download>save</a> · <a class="del" href="#">delete</a></figcaption>`;
  if (imgUrl) { fig.querySelector('img').src = imgUrl; fig.querySelector('a.open').href = imgUrl; }
  fig.querySelector('b').textContent = rec.name;
  fig.querySelector('span').textContent = rec.callsign || '?';
  Object.assign(fig.querySelector('a.save'), { href: url, download: rec.name });
  if (isFormFile(rec.name)) {
    const open = Object.assign(document.createElement('a'), { href: '#', textContent: 'open form' });
    open.onclick = async (e) => {
      e.preventDefault();
      const got = decodeForm(rec.name, new Uint8Array(await new Blob([rec.data]).arrayBuffer()));
      if (got) viewForm({ ...got, name: rec.name, callsign: rec.callsign, time: rec.time });
    };
    fig.querySelector('a.save').before(open, ' · ');
  }
  fig.querySelector('a.del').onclick = async (e) => {
    e.preventDefault();
    if (rec.id != null) await deleteReceived(rec.id);
    URL.revokeObjectURL(url);
    if (imgUrl && imgUrl !== url) URL.revokeObjectURL(imgUrl);
    fig.remove();
    updateGalleryCount();
  };
  gallery.prepend(fig);
  updateGalleryCount();
}

function updateGalleryCount() {
  const n = $('gallery').querySelectorAll('figure').length;
  $('gallery-count').textContent = n ? `${n} file${n === 1 ? '' : 's'}, kept in this browser` : '';
  $('gallery-clear').disabled = n === 0;
  if (!n && !$('gallery').querySelector('.hint')) $('gallery').innerHTML = '<p class="hint">Nothing received yet.</p>';
}

$('gallery-clear').onclick = async () => {
  if (!confirm('Delete every received file from this browser?')) return;
  await clearReceived();
  $('gallery').innerHTML = '';
  updateGalleryCount();
};

async function loadGallery() {
  try {
    for (const rec of await allReceived()) showInGallery(rec);
  } catch (err) {
    console.warn('gallery not loaded:', err);
  }
}

// ---------------------------------------------------------------- transmit
let prepared = null;        // { bytes, name, width, height, pcm, seconds, transportId, opts }
let prepareSeq = 0;
let txRun = null;           // { source, stop() } while transmitting

function txOptions() {
  return {
    mode: settings.mode, qam: settings.qam, bandwidth: settings.bandwidth,
    interleave: settings.interleave, protection: 0, callsign: settings.callsign || 'N0CALL',
    reedSolomon: settings.reedSolomon,
  };
}

// EasyPal and QSSTV put a UTC timestamp in front of every name they send. Transport IDs are a
// hash of the name, so this keeps two stations' "photo.jp2" apart.
function stamp(name) {
  return new Date().toISOString().replace(/\D/g, '').slice(2, 14) + '-' + name;
}

const modeName = (o) => ['A', 'B', 'E'][o.mode] + '/' + [4, 16, 64][o.qam] + '-QAM/' + ['2.3', '2.5'][o.bandwidth] + ' kHz';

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
  if (!file || !modemReady) {
    $('tx-summary').textContent = file ? 'Waiting for the modem…' : '';
    $('tx-preview').hidden = true;
    return;
  }
  $('tx-summary').textContent = 'Preparing…';
  try {
    const pic = await preparePicture(file, {
      format: settings.picFormat, maxSide: settings.picMaxSide, targetKb: settings.picTargetKb, overlay: overlay(),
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
      ...pic, name, pcm, transportId, opts, hybrid, seconds: pcm.length / SAMPLE_RATE, preparedAt: Date.now(),
      kind: hybrid ? 'hybrid' : pic.width ? 'picture' : 'file',
      mode: hybrid ? 'E/4-QAM announcement' : modeName(opts) + (opts.reedSolomon ? ` RS${opts.reedSolomon}` : ''),
    };
    const img = $('tx-preview').querySelector('img');
    if (img.src) URL.revokeObjectURL(img.src);
    if (pic.previewBlob) { img.src = URL.createObjectURL(pic.previewBlob); $('tx-preview').hidden = false; }
    else { img.removeAttribute('src'); $('tx-preview').hidden = true; }
    const dims = pic.width ? `${pic.width}×${pic.height}, ` : '';
    $('tx-summary').innerHTML = '';
    const rs = opts.reedSolomon ? `, RS${opts.reedSolomon}` : '';
    $('tx-summary').append(`${name}: ${dims}${(pic.bytes.length / 1024).toFixed(1)} KB ${hybrid ? `by FTP to ${hybridServer().host}, ` : ''}→ `,
      Object.assign(document.createElement('b'), { textContent: fmtTime(prepared.seconds) + ' on air' }),
      hybrid ? ' for the announcement (mode E, 4-QAM)' : ` in ${modeName(opts)}${rs}`,
      settings.cwId ? `, then ${fmtTime(0.5 + morsePcm(`DE ${opts.callsign}`, { wpm: settings.cwWpm }).length / SAMPLE_RATE)} of CW ID` : '',
      settings.wfId ? `, after ${fmtTime(0.5 + waterfallTextPcm().length / SAMPLE_RATE)} of waterfall text` : '');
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
    if (seq === prepareSeq) $('tx-summary').textContent = 'Could not prepare: ' + err.message;
  }
  updateTxButtons();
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
  const ready = !!prepared && !txRun;
  for (const b of document.querySelectorAll('.needs-tx')) b.disabled = !!txRun;
  $('transmit').disabled = !(prepared || txRun);
  $('download').classList.toggle('disabled', !prepared);
  $('transmit').textContent = txRun ? 'Stop' : 'Transmit';
  $('transmit').classList.toggle('active', !!txRun);
  $('message-send').disabled = !!txRun || !modemReady || !$('message-text').value.trim();
  $('form-send').disabled = !!txRun || !modemReady || formViewing !== null;
  if (ready && !settings.callsign) $('transmit').title = 'Set your callsign in Station setup first';
  else $('transmit').removeAttribute('title');
}

function setTxState(on) {
  onAir = on;
  $('tx-state').textContent = on ? 'TX' : 'RX';
  $('tx-state').className = 'pill' + (on ? ' bad' : '');
  worker.postMessage({ type: 'txActive', on });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Hold until the channel is clear, if "wait while busy" is on and we're listening.
// Returns false if stopped while waiting.
async function waitForClearChannel(run) {
  if (!settings.waitQrm || !mic) return true;
  let sendNow = false;
  $('tx-now').onclick = () => { sendNow = true; };
  try {
    while (channel.busy(performance.now()) && !sendNow) {
      if (run.stopped) return false;
      $('tx-now').hidden = false;
      setStatus('tx-status', `Waiting for a clear channel: hearing ${channel.reason}…`);
      await sleep(250);
    }
  } finally {
    $('tx-now').hidden = true;
  }
  return !run.stopped;
}

// Plays one transmission into the radio with PTT.
//   item: { pcm, seconds, name, kind, mode?, noId? }   kind and mode go to the station log.
// Waits for a clear channel first ("wait while busy"), and adds the CW ID if that is on.
// Returns true if it went out in full.
async function sendAudio(item) {
  if (txRun) return false;
  if (!settings.callsign) {
    setStatus('tx-status', 'Set your callsign in Station setup before transmitting.', 'bad');
    $('callsign').focus();
    return false;
  }
  const ac = audioContext();
  await ac.resume();
  let completed = false;
  const run = { source: null, stopped: false, stop: () => { run.stopped = true; run.source?.stop(); } };
  txRun = run;
  updateTxButtons();
  if (!item.noId && (settings.cwId || settings.wfId)) {
    const pcm = joinPcm([
      settings.wfId ? waterfallTextPcm() : null,
      item.pcm,
      settings.cwId ? morsePcm(`DE ${settings.callsign}`, { wpm: settings.cwWpm }) : null,
    ], 0.5);
    item = { ...item, pcm, seconds: pcm.length / SAMPLE_RATE };
  }
  try {
    if (!(await waitForClearChannel(run))) throw Object.assign(new Error('Stopped.'), { quiet: true });
    setTxState(true);
    await setPtt(true);
    setStatus('tx-status', 'PTT on…');
    await sleep(settings.pttLeadMs);
    if (!run.stopped) {
      const buf = ac.createBuffer(1, item.pcm.length, SAMPLE_RATE);
      buf.copyToChannel(pcmToFloat(item.pcm), 0);
      const src = ac.createBufferSource();
      const gain = ac.createGain();
      gain.gain.value = 10 ** (settings.txLevelDb / 20);
      src.buffer = buf;
      src.connect(gain).connect(ac.destination);
      gain.connect(ensureAnalyser());
      run.source = src;
      const ended = new Promise((r) => { src.onended = r; });
      src.start();
      const t0 = ac.currentTime;
      const tick = setInterval(() => {
        const left = Math.max(0, item.seconds - (ac.currentTime - t0));
        setStatus('tx-status', `Transmitting ${item.name}: ${fmtTime(left)} left`);
      }, 500);
      await ended;
      clearInterval(tick);
      await sleep(settings.pttTailMs);
      completed = !run.stopped;
    }
    setStatus('tx-status', completed ? `Sent ${item.name} (${fmtTime(item.seconds)}).` : 'Stopped.', completed ? 'ok' : '');
    if (completed) {
      log({ dir: 'tx', kind: item.kind || 'file', name: item.logName ?? item.name, mode: item.mode || '', text: item.text,
        seconds: Math.round(item.seconds * 10) / 10, freqHz: currentFrequency() || null });
    }
  } catch (err) {
    setStatus('tx-status', err.message, err.quiet ? '' : 'bad');
  } finally {
    try { await setPtt(false); } catch (err) { setStatus('tx-status', 'Could not release PTT: ' + err.message, 'bad'); }
    setTxState(false);
    txRun = null;
    updateTxButtons();
  }
  return completed;
}

async function transmitPrepared() {
  // The picture carries the time it was prepared: redraw it if that is more than a minute old.
  if (prepared && overlayHas('time') && Date.now() - prepared.preparedAt > 60000) {
    setStatus('tx-status', 'Updating the time on the picture…');
    await prepareTx();
  }
  const p = prepared;   // a settings change during TX re-prepares; keep what we started
  if (!p) return;
  if (p.hybrid) return transmitHybrid(p);
  if (await sendAudio(p)) {
    // Keep it, so a BSR for it can be answered with a FIX.
    addSent({ transportId: p.transportId, name: p.name, bytes: p.bytes, opts: p.opts, time: Date.now() })
      .catch((err) => console.warn('not kept for FIX:', err));
  }
}

// ---------------------------------------------------------------- hybrid mode
// The picture goes to an FTP server and the radio sends only where to fetch it. Browsers can't
// speak FTP, so the page asks the server it came from (serve.mjs, hybrid-relay.mjs) to do it.
// EasyPal's "TX with received server": send through the server of the last hybrid picture we
// fetched, so a station without a server of its own can still answer in hybrid.
const viaReceived = () => settings.hybridVia === 'received';
const hybridConfigured = () => viaReceived() ? !!settings.hybridLast?.host : !!settings.hybridHost.trim();
// EasyPal's "Ignore Hybrid pics in normal mode": fetch only while hybrid sending is on.
const hybridRxOn = () => settings.hybridRx && (!settings.hybridRxOnlyHybrid || settings.txHybrid);
// The callsign goes into FTP file names, where "/" (as in N0CALL/P) would be a directory.
const fileSafe = (call) => call.replace(/[^A-Za-z0-9]/g, '-');
const myServer = () => ({
  host: settings.hybridHost.trim(), port: 21, user: settings.hybridUser,
  password: settings.hybridPassword, directory: settings.hybridDir.trim().replace(/^\/+|\/+$/g, ''),
});
const hybridServer = () => viaReceived() ? announcedServer(settings.hybridLast || {}) : myServer();

// The relay: the page's own server if it has one (serve.mjs), otherwise the one on this computer
// (easypal-relay.mjs), for the page on a static host such as easypal.org.
let relayBase = null;
const localRelay = () => `http://127.0.0.1:${settings.hybridRelayPort || 8765}/hybrid/`;
// targetAddressSpace tells Chrome's Local Network Access check that a public page means to reach
// this computer; Chrome then asks the user once. Other browsers ignore it.
const relayPost = (base, action, body) => fetch(base + action, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  ...(base.startsWith('http://127.0.0.1') ? { targetAddressSpace: 'loopback' } : {}),
});
async function findRelay() {
  const isRelay = async (base) => {
    try {
      const r = await relayPost(base, 'ping', {});
      return r.ok && (await r.json()).relay === 'easypal-next';
    } catch { return false; }
  };
  if (await isRelay('hybrid/')) relayBase = 'hybrid/';
  else {
    // Chrome holds the request until the user answers its permission prompt: say so.
    const slow = setTimeout(() => { $('relay-state').textContent = 'Waiting for the browser: if it asks to let this page reach apps or devices on this computer or your local network, choose Allow.'; }, 1500);
    relayBase = (await isRelay(localRelay())) ? localRelay() : null;
    clearTimeout(slow);
  }
  showRelay();
  return relayBase;
}
function showRelay() {
  $('relay-state').textContent = relayBase === null ? 'No relay found.' : relayBase === 'hybrid/' ? 'Using this page\'s server.' : 'Relay found on this computer.';
}
async function relay(action, body) {
  if (!relayBase && !(await findRelay())) {
    throw new Error(`No FTP relay found: run easypal-relay.mjs on this computer (port ${settings.hybridRelayPort || 8765}), see Station setup → Hybrid mode.`);
  }
  let r;
  try {
    r = await relayPost(relayBase, action, body);
  } catch {
    relayBase = null;   // the local relay was stopped: look again next time
    throw new Error('The FTP relay stopped answering: is easypal-relay.mjs still running?');
  }
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `relay error ${r.status}`);
  return (r.headers.get('content-type') || '').startsWith('application/json') ? r.json() : new Uint8Array(await r.arrayBuffer());
}

const toBase64 = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

async function transmitHybrid(p) {
  if (!settings.callsign) return sendAudio(p);   // says what is missing
  const server = hybridServer();
  setStatus('tx-status', `Uploading ${p.name} to ${server.host}…`);
  try {
    await relay('upload', { server, name: p.name, data: toBase64(p.bytes) });
  } catch (err) {
    setStatus('tx-status', `Upload failed, nothing sent: ${err.message}`, 'bad');
    return;
  }
  if (!(await sendAudio(p))) return;
  save({ hybridCount: settings.hybridCount + 1 });   // the next send gets a new name
  watchReceipts(server, p.name);
}

// Stations that fetched the picture leave a note on the server; check for 10 minutes.
let receiptsTimer = 0;
function watchReceipts(server, name) {
  clearTimeout(receiptsTimer);
  const until = Date.now() + 10 * 60 * 1000;
  const logged = new Set();
  const check = async () => {
    try {
      const { receipts } = await relay('receipts', { server, name });
      for (const r of receipts) {
        if (logged.has(r.callsign)) continue;
        logged.add(r.callsign);
        log({ dir: 'rx', kind: 'receipt', callsign: r.callsign, name, snr: r.snr });
      }
      if (receipts.length) {
        setStatus('tx-status', `${name} received by ` + receipts.map((r) => r.snr == null ? r.callsign : `${r.callsign} (${r.snr} dB)`).join(', '), 'ok');
      }
    } catch { /* try again */ }
    if (Date.now() < until) receiptsTimer = setTimeout(check, 20000);
  };
  receiptsTimer = setTimeout(check, 15000);
}

// A hybrid announcement came in: fetch the file and hand it to the modem, which delivers it.
async function fetchHybrid(req) {
  const server = announcedServer(req);
  setStatus('rx-status', `Hybrid: fetching ${req.remoteName} from ${req.host}…`);
  let bytes = null;
  try {
    bytes = await relay('download', { server, name: req.remoteName });
  } catch (err) {
    setStatus('rx-status', `Hybrid: could not fetch ${req.remoteName} from ${req.host}: ${err.message}`, 'bad');
  }
  worker.postMessage({ type: 'hybridData', bytes }, bytes ? [bytes.buffer] : []);
  // Fetched, so the server works: remember it for "send with the received server".
  if (bytes) save({ hybridLast: { ...server, callsign: hybridSender(req.remoteName), time: Date.now() } });
  if (bytes && settings.hybridNotify && settings.callsign) {
    relay('notify', { server, name: req.remoteName, callsign: fileSafe(settings.callsign), snr: req.snr })
      .catch((err) => console.warn('hybrid note not left:', err));
  }
}

function showHybridVia() {
  $('hybrid-via-row').hidden = !settings.txHybrid;
  const last = settings.hybridLast;
  const opt = $('hybrid-via').querySelector('option[value="received"]');
  opt.textContent = last?.host
    ? `the server ${last.callsign || 'the last station'} used (${last.host}, ${new Date(last.time).toISOString().slice(0, 16).replace('T', ' ')} UTC)`
    : 'the server of the last hybrid picture received (none yet)';
}

$('hybrid-test').onclick = async () => {
  if (!settings.hybridHost.trim()) return setStatus('hybrid-status', 'Enter a server first.', 'bad');
  const server = myServer();
  setStatus('hybrid-status', `Connecting to ${server.host}…`);
  relayBase = null;   // look for the relay again (it may have been started since)
  try {
    // Upload a small file and read it back: proves login, directory and both directions.
    const probe = new TextEncoder().encode(`EasyPal Next test ${new Date().toISOString()}\r\n`);
    const name = `de_${fileSafe(settings.callsign || 'N0CALL')}-0-test.txt`;
    await relay('upload', { server, name, data: toBase64(probe) });
    const back = await relay('download', { server, name });
    const ok = back.length === probe.length && back.every((b, i) => b === probe[i]);
    setStatus('hybrid-status', ok ? `Works: uploaded and read back ${name}.` : 'Uploaded, but read back something else.', ok ? 'ok' : 'bad');
  } catch (err) {
    setStatus('hybrid-status', err.message, 'bad');
  }
};

// ---------------------------------------------------------------- BSR / FIX
// A BSR (bad segment report) arrives as a small bsr.bin: a station lists the segments it missed
// of something we sent. We answer with a FIX: the same file and name, only those segments, in the
// mode fixMode() picks (EasyPal's BSR Mode Automatic or User Select).
async function onBsrReceived(b) {
  const sent = await findSent(b.transportId).catch(() => null);
  const who = b.callsign || 'A station';
  log({ dir: 'rx', kind: 'bsr', callsign: b.callsign || '', name: sent?.name || b.fileName || '', snr: rxStats.snr > 0 ? Math.round(rxStats.snr * 10) / 10 : null, freqHz: currentFrequency() || null, note: `${b.segments.length} segments` });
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
  fixBtn.disabled = !!txRun;
  dismissBtn.onclick = () => card.remove();
  const hint = card.querySelector('.hint');
  // The FIX's mode follows the BSR setting and our TX mode, so make it again if either changed.
  let fix = null, fixKey = '';
  const prepare = async () => {
    const { opts, note } = fixMode(settings.bsrMode, b.mode, sent.opts, txOptions(), b.segmentSize);
    const key = JSON.stringify(opts);
    if (key !== fixKey) {
      fix = { ...(await encode(sent.bytes, sent.name, { ...opts, callsign: settings.callsign || sent.opts.callsign, segments })), opts };
      fixKey = key;
    }
    hint.textContent = `${fmtTime(fix.pcm.length / SAMPLE_RATE)} on air in ${modeName(fix.opts)}${note ? ` (${note})` : ''}`;
    return fix;
  };
  try {
    await prepare();
    fixBtn.onclick = async () => {
      try { await prepare(); } catch (err) { hint.textContent = 'Could not prepare the FIX: ' + err.message; return; }
      const item = { pcm: fix.pcm, seconds: fix.pcm.length / SAMPLE_RATE, name: `FIX for ${sent.name}`, logName: sent.name, kind: 'fix', mode: modeName(fix.opts) };
      if (await sendAudio(item)) card.remove();
    };
  } catch (err) {
    hint.textContent = 'Could not prepare the FIX: ' + err.message;
    fixBtn.disabled = true;
  }
  $('fix-requests').prepend(card);
}

// Files we have only part of: offer to send a BSR for each.
async function showIncomplete() {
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
    btn.disabled = !!txRun;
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
        hint.textContent = 'Could not make the BSR: ' + err.message;
      }
    };
    list.append(row);
  }
}

$('transmit').onclick = () => (txRun ? txRun.stop() : transmitPrepared());
$('bsr-show').onclick = () => ($('bsr-list').hidden ? showIncomplete() : ($('bsr-list').hidden = true));
$('tx-file').onchange = prepareTxSoon;

// ---------------------------------------------------------------- tune and CW ID
$('tune').onclick = () => {
  const seconds = settings.tuneSeconds;
  sendAudio({ pcm: tonePcm({ seconds }), seconds, name: 'tune tone', logName: '', kind: 'tune', noId: true, mode: '1500 Hz' });
};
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

function waterfallTextPcm() {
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

function showWfSeconds() { $('wf-seconds').textContent = `(${fmtTime(waterfallTextPcm().length / SAMPLE_RATE)})`; }

// ---------------------------------------------------------------- station log
let logEntries = [];

function log(entry) {
  const e = { time: Date.now(), callsign: '', ...entry };
  logEntries.push(e);
  addLog(e).catch((err) => console.warn('log entry not saved:', err));
  renderLog();
}

const LOG_WHAT = {
  rx: { picture: 'Picture', file: 'File', hybrid: 'Hybrid picture', bsr: 'BSR (asks for a FIX) for', receipt: 'Received our', message: 'Message', form: 'Form' },
  tx: { picture: 'Sent picture', file: 'Sent file', hybrid: 'Sent hybrid announcement for', bsr: 'Sent BSR for', fix: 'Sent FIX for', tune: 'Tune', id: 'CW ID', message: 'Sent message', form: 'Sent form', wftext: 'Waterfall text' },
};

function renderLog() {
  const body = $('log').tBodies[0];
  body.innerHTML = '';
  const shown = logEntries.slice(-300).reverse();
  for (const e of shown) {
    const tr = body.insertRow();
    const cell = (text, cls) => { const td = tr.insertCell(); td.textContent = text ?? ''; if (cls) td.className = cls; };
    cell(new Date(e.time).toISOString().slice(0, 19).replace('T', ' '));
    cell(e.dir.toUpperCase(), 'dir-' + e.dir);
    cell(e.callsign || (e.dir === 'tx' ? settings.callsign : ''));
    const excerpt = (t) => `“${t.length > 60 ? t.slice(0, 59) + '…' : t}”`;
    const parts = [LOG_WHAT[e.dir]?.[e.kind] || e.kind, e.kind === 'message' || e.kind === 'form' ? excerpt((e.text || '').replace(/\s+/g, ' ')) : e.name];
    if (e.seconds) parts.push(`(${fmtTime(e.seconds)}${e.mode ? ', ' + e.mode : ''})`);
    else if (e.mode) parts.push(`(${e.mode})`);
    if (e.note) parts.push('· ' + e.note);
    cell(parts.filter(Boolean).join(' '), 'what');
    cell(e.snr != null ? `${e.snr} dB` : '');
    cell(e.freqHz ? formatFrequency(e.freqHz) : '');
  }
  const n = logEntries.length;
  $('log-count').textContent = n ? `${n} entr${n === 1 ? 'y' : 'ies'}` : '';
  $('log-clear').disabled = !n;
  // Export links, rebuilt with the log (it is small).
  const day = new Date().toISOString().slice(0, 10);
  const link = (id, text, type, file) => {
    const a = $(id);
    if (a.href) URL.revokeObjectURL(a.href);
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = file;
    a.classList.toggle('disabled', !n);
  };
  link('log-adif', toAdif(logEntries, { myCall: settings.callsign }), 'text/plain', `easypal-next-${day}.adi`);
  link('log-csv', toCsv(logEntries), 'text/csv', `easypal-next-${day}.csv`);
  renderMessages();
}

// ---------------------------------------------------------------- messages
// Kept in the station log (kind 'message'); this shows the last 100 as a conversation.
function renderMessages() {
  const box = $('messages');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
  const list = logEntries.filter((e) => e.kind === 'message').slice(-100);
  box.innerHTML = list.length ? '' : '<p class="hint">No messages yet.</p>';
  for (const e of list) {
    const div = document.createElement('div');
    div.className = 'msg ' + e.dir;
    div.innerHTML = '<div class="meta"><b></b> <span></span></div><div class="body"></div>';
    div.querySelector('b').textContent = e.dir === 'tx' ? (settings.callsign || 'me') : (e.callsign || '?');
    const t = new Date(e.time).toISOString().slice(11, 16) + 'Z';
    div.querySelector('span').textContent = [t, e.snr != null ? `${e.snr} dB` : '', e.note || ''].filter(Boolean).join(' · ');
    div.querySelector('.body').textContent = e.text || '';
    box.append(div);
  }
  if (atBottom || list.at(-1)?.dir === 'tx') box.scrollTop = box.scrollHeight;
}

async function sendMessage() {
  const text = $('message-text').value.trim();
  if (!text || txRun) return;
  if (!settings.callsign) {
    setStatus('tx-status', 'Set your callsign in Station setup before transmitting.', 'bad');
    $('callsign').focus();
    return;
  }
  // Same mode as pictures, without Reed-Solomon: a message is a few segments.
  const opts = { ...txOptions(), reedSolomon: 0 };
  try {
    const name = chatFileName();
    const { pcm } = await encode(encodeMessage(settings.callsign, text), name, opts);
    const item = { pcm, seconds: pcm.length / SAMPLE_RATE, name: 'message', logName: name, kind: 'message', mode: modeName(opts), text };
    if (await sendAudio(item)) {
      $('message-text').value = '';
      updateTxButtons();
    }
  } catch (err) {
    setStatus('tx-status', 'Could not send the message: ' + err.message, 'bad');
  }
}

$('message-send').onclick = sendMessage;
$('message-text').oninput = updateTxButtons;
$('message-text').onkeydown = (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sendMessage(); }
};

// ---------------------------------------------------------------- forms
// EasyPal's Send Form (forms.js has the file format). What you type is kept per form in this
// browser, so a half-filled form survives a reload; a received form is shown in the same boxes,
// read-only, until "Back to my form".
const FORMS_KEY = 'easypal-next.forms';
const formState = (() => {
  try { return { kind: 'default', drafts: {}, ...JSON.parse(localStorage.getItem(FORMS_KEY)) }; } catch { return { kind: 'default', drafts: {} }; }
})();
const saveFormState = () => { try { localStorage.setItem(FORMS_KEY, JSON.stringify(formState)); } catch { /* private mode */ } };
let formViewing = null;   // a received form on show: { form, values, name, callsign, time }

const formDraft = (key) => ({ ...emptyValues(key), ...(formState.drafts[key] || {}) });
const formSummary = (form, v) => `${form.title}: ${[v.subject, v.to && 'to ' + v.to.split('\n')[0], v.message || v.text].find((x) => x && x.trim()) || '(empty)'}`;

function renderForm() {
  const form = formViewing?.form || formByKey(formState.kind);
  const values = formViewing?.values || formDraft(form.key);
  const box = $('form-fields');
  box.innerHTML = '';
  box.classList.toggle('readonly', !!formViewing);
  for (const f of form.fields) {
    if (f.section) box.append(Object.assign(document.createElement('h3'), { textContent: f.section }));
    const label = document.createElement('label');
    label.className = 'span' + (f.span || 4);
    label.append(f.label);
    const input = f.multi ? document.createElement('textarea') : document.createElement('input');
    if (f.multi) input.rows = f.rows || 3;
    input.value = values[f.id] || '';
    if (f.auto === 'origin' && !formViewing) input.placeholder = 'filled in when sent';
    input.readOnly = !!formViewing;
    input.dataset.field = f.id;
    input.spellcheck = f.multi;
    input.oninput = () => {
      formState.drafts[form.key] = { ...formDraft(form.key), [f.id]: input.value };
      saveFormState();
    };
    label.append(input);
    box.append(label);
  }
  $('form-kind').value = form.key;
  $('form-kind').disabled = !!formViewing;
  $('form-back').hidden = !formViewing;
  $('form-clear').hidden = !!formViewing;
  $('forms-panel').classList.toggle('viewing', !!formViewing);
  $('form-source').textContent = formViewing
    ? `Received ${formViewing.name} from ${formViewing.callsign || 'unknown'}, ${new Date(formViewing.time).toISOString().slice(0, 16).replace('T', ' ')}Z`
    : '';
  updateTxButtons();
}

function viewForm(received) {
  formViewing = received;
  $('forms-panel').open = true;
  renderForm();
  $('forms-panel').classList.remove('flash');
  void $('forms-panel').offsetWidth;
  $('forms-panel').classList.add('flash');
}

$('form-kind').innerHTML = FORMS.map((f) => `<option value="${f.key}">${f.title}</option>`).join('');
$('form-kind').onchange = () => { formState.kind = $('form-kind').value; saveFormState(); renderForm(); };
$('form-back').onclick = () => { formViewing = null; renderForm(); };
$('form-clear').onclick = () => {
  if (!confirm('Clear every box of this form?')) return;
  delete formState.drafts[formState.kind];
  saveFormState();
  renderForm();
};

async function sendForm() {
  if (txRun || formViewing) return;
  if (!settings.callsign) {
    setStatus('tx-status', 'Set your callsign in Station setup before transmitting.', 'bad');
    $('callsign').focus();
    return;
  }
  const form = formByKey(formState.kind);
  const values = formDraft(form.key);
  for (const f of form.fields) if (f.auto === 'origin' && !values[f.id].trim()) values[f.id] = originTime();
  const opts = { ...txOptions(), reedSolomon: 0 };   // a form is a few segments, like a message
  try {
    const name = formFileName(form.key);
    const { pcm } = await encode(encodeForm(form.key, values), name, opts);
    $('form-summary').textContent = `${name}: ${fmtTime(pcm.length / SAMPLE_RATE)} on air in ${modeName(opts)}`;
    await sendAudio({ pcm, seconds: pcm.length / SAMPLE_RATE, name, logName: name, kind: 'form', mode: modeName(opts), text: formSummary(form, values) });
  } catch (err) {
    setStatus('tx-status', 'Could not send the form: ' + err.message, 'bad');
  }
}
$('form-send').onclick = sendForm;
renderForm();

$('log-clear').onclick = async () => {
  if (!confirm('Delete the whole station log from this browser? Export it first to keep a copy.')) return;
  await clearLog();
  logEntries = [];
  renderLog();
};

async function loadLog() {
  try { logEntries = await allLog(); } catch (err) { console.warn('log not loaded:', err); }
  renderLog();
}

// ---------------------------------------------------------------- station setup
function showCallsign() {
  $('station-call').textContent = settings.callsign || 'No callsign set';
  $('station-call').className = 'pill' + (settings.callsign ? ' ok' : ' bad');
}

function showTxLevel() { $('tx-level-db').textContent = `${settings.txLevelDb} dB`; }

function showPttControls() {
  const port = needsPort();
  const cat = catEnabled();
  $('ptt-port').disabled = !port || !serialSupported;
  $('serial-baud').disabled = !port;
  $('civ-row').hidden = settings.catRig !== 'civ';
  $('ptt-test').disabled = settings.pttMethod === 'none' || settings.pttMethod === 'vox';
  $('cat-test').disabled = !cat || !portInfo();
  if (port && !serialSupported) $('ptt-port-name').textContent = 'Needs Chrome or Edge (Web Serial)';
  else $('ptt-port-name').textContent = port ? (portInfo() || 'none chosen') : '';
}

// Radio types for the CAT menu, from cat.js.
for (const [key, p] of Object.entries(catProtocols)) {
  $('cat-rig').append(new Option(p.label, key));
}

const civHex = () => settings.civAddress.toString(16).toUpperCase().padStart(2, '0');
$('civ-address').value = civHex();
$('civ-address').onchange = () => {
  const v = parseInt($('civ-address').value, 16);
  if (v >= 1 && v <= 0xdf) save({ civAddress: v });
  $('civ-address').value = civHex();
};

onFrequency((hz) => {
  $('radio-freq').hidden = !hz;
  $('radio-freq').textContent = formatFrequency(hz);
  if (overlayHas('freq')) prepareTxSoon();
});

$('ptt-port').onclick = async () => {
  try {
    await choosePort();
    setStatus('ptt-status', 'Port open, PTT off.', 'ok');
  } catch (err) {
    if (err.name !== 'NotFoundError') setStatus('ptt-status', err.message, 'bad');   // NotFoundError: dialog cancelled
  }
  showPttControls();
};

$('ptt-test').onclick = async () => {
  $('ptt-test').disabled = true;
  try {
    await setPtt(true);
    setTxState(true);
    setStatus('ptt-status', 'PTT on (no audio)…');
    await sleep(1000);
    setStatus('ptt-status', 'PTT test done.', 'ok');
  } catch (err) {
    setStatus('ptt-status', err.message, 'bad');
  } finally {
    await setPtt(false).catch(() => {});
    setTxState(false);
    showPttControls();
  }
};

$('cat-test').onclick = async () => {
  try {
    setStatus('ptt-status', `Radio is on ${formatFrequency(await readFrequencyNow())}.`, 'ok');
  } catch (err) {
    setStatus('ptt-status', err.message, 'bad');
  }
};

// Settings that change how the port is opened or spoken to.
let reconfiguring = Promise.resolve();
function reopenPort() {
  reconfiguring = reconfiguring.then(() => reconfigure()).catch((err) => setStatus('ptt-status', err.message, 'bad')).then(showPttControls);
}

onSettingsChange((changes) => {
  if ('callsign' in changes) { showCallsign(); updateTxButtons(); }
  if ('txLevelDb' in changes) showTxLevel();
  if ('catRig' in changes && catProtocols[changes.catRig]) {
    save({ pttBaud: catProtocols[changes.catRig].baud });   // the usual default for that radio
    refreshBound('pttBaud');
    if (settings.pttMethod === 'none' || settings.pttMethod === 'vox') save({ pttMethod: 'cat' }), refreshBound('pttMethod');
  }
  if (['pttMethod', 'catRig', 'pttBaud', 'civAddress'].some((k) => k in changes)) {
    if (['catRig', 'pttBaud', 'civAddress', 'pttMethod'].some((k) => k in changes)) reopenPort();
    showPttControls();
  }
  if ('outputDevice' in changes) applyOutputDevice();
  if ('inputDevice' in changes) restartListening();
  if (['hybridRx', 'hybridRxOnlyHybrid', 'txHybrid'].some((k) => k in changes)) worker.postMessage({ type: 'hybrid', enabled: hybridRxOn() });
  if (['txHybrid', 'hybridVia', 'hybridLast'].some((k) => k in changes)) showHybridVia();
  if (['picFormat', 'picMaxSide', 'picTargetKb', 'mode', 'qam', 'bandwidth', 'interleave', 'reedSolomon', 'callsign',
    'txHybrid', 'hybridCount', 'hybridVia', 'hybridLast', 'hybridHost', 'hybridUser', 'hybridPassword', 'hybridDir', 'cwId', 'cwWpm', 'wfId', 'wfText', 'overlayOn', 'overlayText', 'overlayPosition', 'overlayColor', 'overlayStyle', 'overlaySize'].some((k) => k in changes)) prepareTxSoon();
  if ('overlayOn' in changes) $('overlay-options').hidden = !settings.overlayOn;
  if ('wfText' in changes || 'callsign' in changes) showWfSeconds();
  if ('callsign' in changes) renderLog();
});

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
    const got = nextFile(30000);
    rxSource = 'selftest';
    feedReceiver(pcmToFloat(pcm));
    const f = await got.finally(() => setTimeout(() => { rxSource = 'air'; }, 1000));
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

// ---------------------------------------------------------------- start
let storeBlocked = false;
onStoreBlocked((blocked) => {
  storeBlocked = blocked;
  if (blocked) {
    $('modem-state').textContent = 'Close other EasyPal Next tabs';
    $('modem-state').className = 'pill bad';
    $('modem-state').title = 'Another tab runs an older version of this page. Saved files and the log are not available until it is closed or reloaded.';
    setStatus('rx-status', 'Another EasyPal Next tab has an older version open: close or reload it to see saved files and the log.', 'bad');
  } else {
    $('modem-state').removeAttribute('title');
    $('modem-state').textContent = modemReady ? 'Modem ready' : 'Loading modem…';
    $('modem-state').className = 'pill' + (modemReady ? ' ok' : '');
    setStatus('rx-status', '');
  }
});
// ---------------------------------------------------------------- about
// deploy-web.sh stamps the commit into data-commit; the version links to that exact source.
{
  const v = $('app-version'), commit = v.dataset.commit;
  if (commit) {
    v.textContent = '';
    const a = document.createElement('a');
    a.href = `https://github.com/nledevil/easypal-next/tree/${commit}`;
    a.textContent = commit.slice(0, 7);
    v.append(a);
  }
  $('about-link').onclick = () => { $('about-panel').open = true; };
}

// ---------------------------------------------------------------- offline and install
// sw.js keeps a copy of the page and modem, so it opens without a network. Browsers allow
// service workers only on HTTPS and localhost.
if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('sw.js').catch((err) => console.warn('offline copy not available:', err));
}
const showOnline = () => { $('offline-state').hidden = navigator.onLine; };
window.addEventListener('online', showOnline);
window.addEventListener('offline', showOnline);
showOnline();
// Chrome and Edge offer installing through this event; Safari uses Share > Add to Dock / Home Screen.
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  $('install-app').hidden = false;
});
window.addEventListener('appinstalled', () => { installPrompt = null; $('install-app').hidden = true; });
$('install-app').onclick = async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice.catch(() => {});
  installPrompt = null;
  $('install-app').hidden = true;
};

bindSettings();
$('overlay-options').hidden = !settings.overlayOn;
showWfSeconds();
showHybridVia();
showCallsign();
showTxLevel();
showPttControls();
updateTxButtons();
listDevices().catch(() => {});
loadGallery();
loadLog();
if (needsPort()) restorePort().then((name) => { if (name) setStatus('ptt-status', `Port reopened (${name}), PTT off.`, 'ok'); showPttControls(); });
