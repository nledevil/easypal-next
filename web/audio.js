// The shell's sound: the audio context, sound-card input with its waterfall, output device
// choice, the channel monitor for "wait while busy", and audio helpers the modes share.
// The active mode gets the live input (attachInput) and says when its own signal is on the
// channel (signalPresent); see app.js.
import { settings, refreshBound, onSettingsChange } from './settings.js';
import { ChannelMonitor, bandPowerDb, wfHz, wfBox } from './ops.js';
import { $, setStatus, setTxStatus } from './ui.js';

export const SAMPLE_RATE = 48000;

let mode = null;   // the active mode
// A new active mode gets the live audio from now on (the old one's port is closed). Its
// waterfall marks go: it sets its own (setWaterfallMarks).
export function setAudioMode(m) {
  mode = m;
  setWaterfallMarks([]);
  $('waterfall').parentElement.classList.toggle('clickable', !!m.waterfallClick);
  if (mic) {
    mic.chan.port1.close();
    mic.chan = new MessageChannel();
    mic.node.port.postMessage('port', [mic.chan.port1]);
    mode.attachInput(mic.chan.port2);
  }
}

// ---------------------------------------------------------------- audio
let ctx = null;
export function audioContext() {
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
    setTxStatus(`Audio out: ${err.message}`, 'bad');
  }
}

export function pcmToFloat(pcm) {
  const f = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) f[i] = pcm[i] / 32768;
  return f;
}

export function wavBlob(pcm) {
  const h = new DataView(new ArrayBuffer(44));
  const str = (o, s) => [...s].forEach((c, i) => h.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); h.setUint32(4, 36 + pcm.byteLength, true); str(8, 'WAVEfmt ');
  h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 1, true);
  h.setUint32(24, SAMPLE_RATE, true); h.setUint32(28, SAMPLE_RATE * 2, true);
  h.setUint16(32, 2, true); h.setUint16(34, 16, true); str(36, 'data'); h.setUint32(40, pcm.byteLength, true);
  return new Blob([h, pcm], { type: 'audio/wav' });
}

// Any audio file -> mono Float32Array at 48 kHz (the browser resamples).
export async function decodeAudioFile(file) {
  const off = new OfflineAudioContext(1, 1, SAMPLE_RATE);
  const buf = await off.decodeAudioData(await file.arrayBuffer());
  return buf.getChannelData(0);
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

// Marks over the waterfall: [{hz, bw, kind, label}], kind a class (tx, dx). The active mode sets
// them; a mode with a waterfallClick(hz) hook gets clicks, as WSJT-X's click to set a frequency.
export function setWaterfallMarks(marks) {
  const box = $('wf-marks');
  box.textContent = '';
  for (const m of marks) {
    if (!Number.isFinite(m.hz)) continue;
    const { left, width } = wfBox(m.hz, m.bw || 0);
    const el = document.createElement('div');
    el.className = `wf-mark ${m.kind || ''}`;
    el.style.left = `${left}%`;
    el.style.width = `${width}%`;
    if (m.label) { const s = document.createElement('span'); s.textContent = m.label; el.append(s); }
    box.append(el);
  }
}
const hzOf = (e) => wfHz(e.offsetX, wf.clientWidth);
wf.addEventListener('click', (e) => mode?.waterfallClick?.(hzOf(e)));
wf.addEventListener('mousemove', (e) => {
  wf.title = `${Math.round(hzOf(e))} Hz${mode?.waterfallClick ? ': click to transmit here' : ''}`;
});

export function ensureAnalyser() {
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
export const channel = new ChannelMonitor();
let onAir = false;   // our own audio is going out: the receiver hears that, so don't measure it
export function setOnAir(on) { onAir = on; }
setInterval(() => {
  if (!mic || !analyser || onAir) return;
  const spec = new Float32Array(analyser.frequencyBinCount);
  analyser.getFloatFrequencyData(spec);
  const now = performance.now();
  channel.update(now, bandPowerDb(spec, audioContext().sampleRate / analyser.fftSize), !!mode?.signalPresent());
}, 100);

// ---------------------------------------------------------------- devices
export async function listDevices() {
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
export const isListening = () => !!mic;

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

export async function startListening() {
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
  mode?.attachInput(chan.port2);   // 48 kHz Float32Array blocks, about 100 ms each
  src.connect(node);
  src.connect(ensureAnalyser());
  mic = { stream, src, node, chan };
  await listDevices();
  $('listen').textContent = 'Stop listening';
  $('listen').classList.add('active');
  const label = stream.getAudioTracks()[0]?.label;
  setStatus('rx-status', `Listening${label ? ' on ' + label : ''}${note}…`);
}

export function stopListening() {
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

export async function restartListening() {
  if (!mic) return;
  stopListening();
  await startListening().catch((err) => setStatus('rx-status', err.message, 'bad'));
}

$('listen').onclick = () => (mic ? stopListening() : startListening().catch((err) => setStatus('rx-status', err.message, 'bad')));


onSettingsChange((changes) => {
  if ('outputDevice' in changes) applyOutputDevice();
  if ('inputDevice' in changes) restartListening();
});
