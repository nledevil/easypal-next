// EasyPal Next modem test page.
const $ = (id) => document.getElementById(id);
const SAMPLE_RATE = 48000;
const IMAGE_TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp' };

// ---------------------------------------------------------------- modem worker
const worker = new Worker(new URL('./hamdrm-worker.js', import.meta.url), { type: 'module' });
const pending = new Map();          // encode id -> {resolve, reject}
const fileWaiters = [];             // resolvers waiting for the next received file
let nextId = 1;

worker.onmessage = (e) => {
  const msg = e.data;
  switch (msg.type) {
    case 'ready':
      $('modem-state').textContent = 'Modem ready';
      $('modem-state').className = 'pill ok';
      for (const id of ['encode', 'selftest']) $(id).disabled = false;
      break;
    case 'file':
      addToGallery(msg);
      fileWaiters.splice(0).forEach((r) => r(msg));
      setStatus('rx-status', `Received ${msg.name} from ${msg.callsign || 'unknown'}`, 'ok');
      break;
    case 'status':
      setStatus('rx-status', msg.text);
      break;
    case 'stats':
      $('snr').textContent = msg.snr > 0 ? msg.snr.toFixed(1) : '–';
      $('sync').classList.toggle('on', msg.sync);
      break;
    case 'encoded':
      pending.get(msg.id)?.resolve(msg.pcm);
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

function encode(bytes, name, opts) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ type: 'encode', id, bytes, name, opts });
  });
}

function nextFile(timeoutMs) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('no file decoded')), timeoutMs);
    fileWaiters.push((f) => { clearTimeout(t); resolve(f); });
  });
}

function setStatus(id, text, kind = '') {
  $(id).textContent = text;
  $(id).className = 'status ' + kind;
}

// ---------------------------------------------------------------- audio helpers
let ctx = null;
function audioContext() {
  if (!ctx) ctx = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' });
  return ctx;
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

// Any WAV/audio file -> mono Float32Array at 48 kHz (the browser resamples).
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
      const v = (spec[bin] + 110) / 70;  // map roughly -110..-40 dBFS
      const [r, g, b] = colour(v);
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

// ---------------------------------------------------------------- live receive
let mic = null;

async function listDevices() {
  const sel = $('input-device');
  const keep = sel.value;
  const inputs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  sel.innerHTML = '<option value="">Default</option>' +
    inputs.map((d) => `<option value="${d.deviceId}">${d.label || 'Input ' + d.deviceId.slice(0, 6)}</option>`).join('');
  sel.value = keep;
}

async function startListening() {
  const ac = audioContext();
  await ac.resume();
  const deviceId = $('input-device').value;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      channelCount: 1,
      // These "voice call" filters would destroy a data signal.
      echoCancellation: false, noiseSuppression: false, autoGainControl: false,
    },
  });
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
  setStatus('rx-status', `Listening (${ac.sampleRate} Hz)…`);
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

$('listen').onclick = () => (mic ? stopListening() : startListening().catch((err) => setStatus('rx-status', err.message, 'bad')));

$('wav-file').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    setStatus('rx-status', `Decoding ${file.name}…`);
    worker.postMessage({ type: 'resetRx' });
    feedReceiver(await decodeAudioFile(file));
    await nextFile(15000);
  } catch (err) {
    setStatus('rx-status', `${file.name}: ${err.message}`, 'bad');
  }
  e.target.value = '';
};

// ---------------------------------------------------------------- gallery
function addToGallery({ name, callsign, data, preview }) {
  const gallery = $('gallery');
  gallery.querySelector('.hint')?.remove();
  const ext = name.split('.').pop().toLowerCase();
  const url = URL.createObjectURL(new Blob([data], { type: IMAGE_TYPES[ext] || 'application/octet-stream' }));
  // preview: PNG the worker made from a JPEG 2000 picture; "save" still gives the file as received.
  const imgUrl = preview ? URL.createObjectURL(preview) : IMAGE_TYPES[ext] ? url : null;
  const fig = document.createElement('figure');
  const time = new Date().toISOString().slice(11, 19) + 'Z';
  fig.innerHTML = (imgUrl ? `<img alt="">` : '') +
    `<figcaption><b></b> de <span></span> · ${time} · <a download>save</a></figcaption>`;
  if (imgUrl) fig.querySelector('img').src = imgUrl;
  fig.querySelector('b').textContent = name;
  fig.querySelector('span').textContent = callsign || '?';
  Object.assign(fig.querySelector('a'), { href: url, download: name });
  gallery.prepend(fig);
}

// ---------------------------------------------------------------- transmit
let txPcm = null;
let txSource = null;

function txOptions() {
  return {
    mode: +$('mode').value, qam: +$('qam').value, bandwidth: +$('bandwidth').value,
    interleave: 1, protection: 0, callsign: $('callsign').value.trim().toUpperCase() || 'N0CALL',
  };
}

$('encode').onclick = async () => {
  const file = $('tx-file').files[0];
  if (!file) return setStatus('tx-status', 'Choose a picture or file first.', 'bad');
  setStatus('tx-status', 'Encoding…');
  try {
    txPcm = await encode(new Uint8Array(await file.arrayBuffer()), file.name, txOptions());
    const dl = $('download');
    if (dl.href) URL.revokeObjectURL(dl.href);
    dl.href = URL.createObjectURL(wavBlob(txPcm));
    dl.download = file.name.replace(/\.[^.]*$/, '') + '.wav';
    dl.classList.remove('disabled');
    $('play').disabled = false;
    setStatus('tx-status', `${file.name}: ${(file.size / 1024).toFixed(1)} KB → ${(txPcm.length / SAMPLE_RATE).toFixed(1)} s on air`, 'ok');
  } catch (err) {
    setStatus('tx-status', err.message, 'bad');
  }
};

$('play').onclick = async () => {
  const ac = audioContext();
  await ac.resume();
  if (txSource) { txSource.stop(); return; }
  const buf = ac.createBuffer(1, txPcm.length, SAMPLE_RATE);
  buf.copyToChannel(pcmToFloat(txPcm), 0);
  txSource = ac.createBufferSource();
  txSource.buffer = buf;
  txSource.connect(ac.destination);
  txSource.connect(ensureAnalyser());
  txSource.onended = () => { txSource = null; $('play').textContent = 'Play to radio'; $('play').classList.remove('active'); };
  txSource.start();
  $('play').textContent = 'Stop';
  $('play').classList.add('active');
};

// ---------------------------------------------------------------- self-test
async function testPicture() {
  const c = new OffscreenCanvas(320, 240);
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 320, 240);
  grad.addColorStop(0, '#1f6feb'); grad.addColorStop(1, '#f0b400');
  g.fillStyle = grad; g.fillRect(0, 0, 320, 240);
  g.fillStyle = '#fff'; g.font = 'bold 28px system-ui'; g.fillText('EasyPal Next', 70, 110);
  g.font = '16px system-ui'; g.fillText(new Date().toISOString().slice(0, 19) + 'Z', 70, 140);
  const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
  return new Uint8Array(await blob.arrayBuffer());
}

$('selftest').onclick = async () => {
  const btn = $('selftest');
  btn.disabled = true;
  try {
    const name = `selftest-${Date.now() % 100000}.jpg`;
    const pic = await testPicture();
    setStatus('selftest-status', `Encoding ${pic.length} bytes…`);
    const t0 = performance.now();
    const pcm = await encode(pic, name, { mode: 1, qam: 1, bandwidth: 1, callsign: 'SELFTEST' });
    const t1 = performance.now();
    setStatus('selftest-status', `Decoding ${(pcm.length / SAMPLE_RATE).toFixed(1)} s of audio…`);
    worker.postMessage({ type: 'resetRx' });
    const got = nextFile(30000);
    feedReceiver(pcmToFloat(pcm));
    const f = await got;
    const t2 = performance.now();
    const same = f.name === name && f.data.length === pic.length && f.data.every((b, i) => b === pic[i]);
    setStatus('selftest-status',
      same ? `PASS: ${pic.length} bytes back intact (encode ${(t1 - t0).toFixed(0)} ms, decode ${(t2 - t1).toFixed(0)} ms for ${(pcm.length / SAMPLE_RATE).toFixed(1)} s of audio)`
           : `FAIL: got ${f.name}, ${f.data.length} bytes`,
      same ? 'ok' : 'bad');
  } catch (err) {
    setStatus('selftest-status', 'FAIL: ' + err.message, 'bad');
  }
  btn.disabled = false;
};
