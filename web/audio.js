// The shell's sound: the audio context, sound-card input with its waterfall, output device
// choice, the channel monitor for "wait while busy", and audio helpers the modes share.
// The active mode gets the live input (attachInput) and says when its own signal is on the
// channel (signalPresent); see app.js.
import { settings, refreshBound, onSettingsChange } from './settings.js';
import { ChannelMonitor, signalPhrase, bandPowerDb, wfHz, wfBox, wfLevels, wfIndex, spectrumFloorDb, WF_MAX_HZ } from './ops.js';
import { $, setStatus, setTxStatus } from './ui.js';

export const SAMPLE_RATE = 48000;

let mode = null;   // the active mode
// A new active mode gets the live audio from now on (the old one's port is closed). Its
// waterfall marks go: it sets its own (setWaterfallMarks).
export function setAudioMode(m) {
  mode = m;
  setWaterfallMarks([]);
  clearRowMarks();
  $('waterfall').parentElement.classList.toggle('clickable', !!m.waterfallClick);
  showWaterfallKeys();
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

// The output device is set asynchronously; outputReady() waits for it, so the radio is never keyed
// while the audio still goes to the default output (issue #24, C5). sinkError: why the device the
// user chose could not be used, or null.
let sinkReady = Promise.resolve();
let sinkError = null;
function applyOutputDevice() {
  if (!ctx || typeof ctx.setSinkId !== 'function') return sinkReady;
  const want = settings.outputDevice || '';
  const p = sinkReady = ctx.setSinkId(want).then(
    () => { if (sinkReady === p) sinkError = null; },
    (err) => {
      if (sinkReady !== p) return;
      sinkError = want ? err : null;   // the default output failing is left to the browser
      setTxStatus(`Audio out: ${err.message}`, 'bad');
    });
  return p;
}

// Resolves once the audio goes to the output chosen in Station setup. Throws if a device was
// chosen and can't be used (unplugged, or refused): the transmitter then doesn't key the radio.
export async function outputReady() {
  audioContext();
  let p;
  do { p = sinkReady; await p; } while (p !== sinkReady);   // a newer choice made meanwhile
  if (sinkError) await applyOutputDevice();   // plugged back in since?
  if (sinkError) throw new Error(`The audio out chosen in Station setup can't be used (${sinkError.message}), so the radio was not keyed. Plug it in or choose another.`);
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

// 256 colours, dark blue .. blue .. cyan .. yellow .. white, indexed by wfIndex (ops.js).
const PALETTE = (() => {
  const stops = [[0, 0, 32], [0, 0, 160], [0, 160, 200], [240, 220, 0], [255, 255, 255]];
  const p = new Uint8ClampedArray(256 * 4);
  for (let i = 0; i < 256; i++) {
    const x = Math.min(0.999, i / 255) * (stops.length - 1);
    const k = Math.floor(x), t = x - k, a = stops[k], b = stops[k + 1];
    p.set([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, 255], i * 4);
  }
  return p;
})();

// Gain and zero (WSJT-X's Wide Graph sliders), and with "Auto" the noise floor: read once per
// row, so a change shows on the next row. The floor is measured with the channel monitor, every
// 100 ms while listening and not transmitting, and smoothed over about 2 s so it doesn't flicker.
let noiseFloor = null;
const levels = () => wfLevels({ gain: settings.wfGain, zero: settings.wfZero, floorDb: settings.wfAuto ? noiseFloor : null });

// Period lines (markWaterfallRow): the next row is drawn as a thin line, and its label, an element
// over the waterfall, moves down with it a row at a time. Labels are elements, not canvas text,
// because the canvas is stretched to the page (a phone squeezes 1024 columns into 350 px).
let pendingMark = null;
const rowMarks = [];   // { el, rows: rows drawn since its line }

function startWaterfall() {
  if (wfRunning) return;
  wfRunning = true;
  const row = wfCtx.createImageData(wf.width, 1);
  const line = wfCtx.createImageData(wf.width, 1);
  for (let x = 0; x < wf.width; x++) line.data.set([230, 230, 230, 255], x * 4);
  let spec = null, bins = null, nextAt = 0, lineRows = 0;
  const draw = (t) => {
    if (!analyser) { wfRunning = false; return; }
    requestAnimationFrame(draw);
    // A mode may slow the waterfall (FT8: a row each 150 ms, so two periods fit); by default a row
    // is drawn every frame. Rows are timed from the clock, so a slow frame doesn't stretch them.
    const rowMs = mode?.waterfallRowMs || 0;
    if (rowMs) {
      if (t < nextAt) return;
      nextAt = t - nextAt > rowMs * 4 ? t + rowMs : nextAt + rowMs;
    }
    if (!spec || spec.length !== analyser.frequencyBinCount) {
      spec = new Float32Array(analyser.frequencyBinCount);
      const hzPerBin = audioContext().sampleRate / analyser.fftSize;
      bins = Int32Array.from({ length: wf.width }, (_, x) => Math.min(spec.length - 1, Math.round((x / wf.width) * WF_MAX_HZ / hzPerBin)));
    }
    wfCtx.drawImage(wf, 0, 0, wf.width, wf.height - 1, 0, 1, wf.width, wf.height - 1);
    if (rowMarks.length) moveRowMarks();
    if (pendingMark != null) {
      const el = document.createElement('span');
      el.className = 'wf-row-label';
      el.textContent = pendingMark;
      el.style.transform = 'translateY(-100%)';   // above the top edge: it scrolls into view
      $('wf-rows').append(el);
      rowMarks.push({ el, rows: 0 });
      pendingMark = null;
      lineRows = 2;   // two rows: the canvas is shown shorter than its 200 rows, and one could vanish
    }
    if (lineRows) {
      lineRows--;
      wfCtx.putImageData(line, 0, 0);
      return;
    }
    analyser.getFloatFrequencyData(spec);
    const lv = levels(), d = row.data;
    for (let x = 0; x < bins.length; x++) {
      const c = wfIndex(spec[bins[x]], lv) * 4;
      d[x * 4] = PALETTE[c]; d[x * 4 + 1] = PALETTE[c + 1]; d[x * 4 + 2] = PALETTE[c + 2]; d[x * 4 + 3] = 255;
    }
    wfCtx.putImageData(row, 0, 0);
  };
  requestAnimationFrame(draw);
}

// The labels sit just above their line, in the period they name (newer rows are above), as
// WSJT-X writes the time a few rows into the period.
function moveRowMarks() {
  const px = wf.clientHeight / wf.height;
  for (let i = rowMarks.length - 1; i >= 0; i--) {
    const m = rowMarks[i];
    m.rows++;   // its line moved down a row
    if ((m.rows - 1) * px > wf.clientHeight + 20 || m.rows > 2 * wf.height) { m.el.remove(); rowMarks.splice(i, 1); continue; }   // label gone off the bottom too
    m.el.style.transform = `translateY(calc(${((m.rows - 1) * px).toFixed(1)}px - 100%))`;   // above both line rows
  }
}

// A line across the waterfall at the next row, labelled at the left: FT8 and FT4 mark each
// period's start with its UTC time, so a signal can be matched to its period. Nothing happens
// while the waterfall isn't running.
export function markWaterfallRow(label) {
  if (wfRunning) pendingMark = String(label);
}
function clearRowMarks() {
  pendingMark = null;
  for (const m of rowMarks) m.el.remove();
  rowMarks.length = 0;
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
wf.addEventListener('click', (e) => { if (!mode?.waterfallClick) return; keyHz = hzOf(e); mode.waterfallClick(keyHz); showWaterfallKeys(); });
// The keyboard's click: in a mode with waterfallClick the waterfall is a tab stop and a slider (the
// frequency the mode is tuned to), Left and Right tune by 10 Hz, with Shift by 100 Hz, as a click
// there would (index.html's #wf-keys says so to a screen reader). It starts from the mode's own
// frequency (its tuning() hook, as RSID uses), else from where the keys left it.
let keyHz = 1500;
function showWaterfallKeys() {
  const on = !!mode?.waterfallClick;
  if (!on) { wf.removeAttribute('tabindex'); wf.removeAttribute('role'); ['aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'aria-valuetext'].forEach((a) => wf.removeAttribute(a)); return; }
  const hz = mode.tuning?.()?.hz;
  if (Number.isFinite(hz)) keyHz = hz;
  Object.entries({ tabindex: 0, role: 'slider', 'aria-valuemin': 0, 'aria-valuemax': WF_MAX_HZ, 'aria-valuenow': Math.round(keyHz), 'aria-valuetext': `${Math.round(keyHz)} Hz` })
    .forEach(([a, v]) => wf.setAttribute(a, v));
}
wf.addEventListener('focus', showWaterfallKeys);
wf.addEventListener('keydown', (e) => {
  if (!mode?.waterfallClick) return;
  const step = { ArrowRight: 10, ArrowUp: 10, ArrowLeft: -10, ArrowDown: -10, PageUp: 100, PageDown: -100 }[e.key];
  if (step === undefined) return;
  e.preventDefault();
  keyHz = Math.min(WF_MAX_HZ, Math.max(0, Math.round((keyHz + step * (e.shiftKey && Math.abs(step) === 10 ? 10 : 1)) / 10) * 10));
  mode.waterfallClick(keyHz);
  showWaterfallKeys();
});
// The tooltip: the frequency, and what a click does in the active mode (waterfallHint).
wf.addEventListener('mousemove', (e) => {
  wf.title = `${Math.round(hzOf(e))} Hz${mode?.waterfallClick ? `: ${mode.waterfallHint || 'click to tune here'}` : ''}`;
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
// "Wait TX while QRM": while listening, watch the passband for the active mode's own signal (its
// signalPresent(): EasyPal's modem has frame sync, RTTY's decoder hears a signal) or anything well
// above the noise, and hold a transmission until it has been clear for 3 s.
export const channel = new ChannelMonitor();
let onAir = false;   // our own audio is going out: the receiver hears that, so don't measure it
export function setOnAir(on) { onAir = on; }
setInterval(() => {
  if (!mic || !analyser || onAir) return;
  const spec = new Float32Array(analyser.frequencyBinCount);
  analyser.getFloatFrequencyData(spec);
  const now = performance.now();
  channel.update(now, bandPowerDb(spec, audioContext().sampleRate / analyser.fftSize), !!mode?.signalPresent(), signalPhrase(mode));
  const floor = spectrumFloorDb(spec, audioContext().sampleRate / analyser.fftSize);
  if (floor != null) noiseFloor = noiseFloor == null ? floor : noiseFloor + 0.05 * (floor - noiseFloor);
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

// Listeners to the live input besides the active mode (the shell's RSID detector, rsid.js): each
// connect(port) gets a new MessagePort with a copy of the same audio whenever listening starts.
const taps = new Set();
export function addInputTap(connect) {
  taps.add(connect);
  if (mic) tapInput(mic.node, connect);
}
function tapInput(node, connect) {
  const c = new MessageChannel();
  node.port.postMessage('tap', [c.port1]);
  connect(c.port2);
}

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
  let stream, fellBack = false;
  try {
    stream = await open(deviceId);
  } catch (err) {
    // A saved input that isn't plugged in now: fall back to the default one, and say so.
    if (!deviceId || !['OverconstrainedError', 'NotFoundError'].includes(err.name)) throw new Error(micError(err), { cause: err });
    stream = await open('').catch((e) => { throw new Error(micError(e), { cause: e }); });
    fellBack = true;
  }
  await ac.audioWorklet.addModule(new URL('./capture-worklet.js', import.meta.url));
  const src = ac.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ac, 'capture', { numberOfInputs: 1, numberOfOutputs: 0 });
  const chan = new MessageChannel();
  node.port.postMessage('port', [chan.port1]);
  mode?.attachInput(chan.port2);   // 48 kHz Float32Array blocks, about 100 ms each
  for (const t of taps) tapInput(node, t);
  src.connect(node);
  src.connect(ensureAnalyser());
  mic = { stream, src, node, chan };
  await listDevices();
  $('listen').textContent = 'Stop listening';
  $('listen').classList.add('active');
  const label = stream.getAudioTracks()[0]?.label;
  // Whole sentences, so each is in the dictionaries (the device's name is left as it is).
  setStatus('rx-status', [label ? `Listening on ${label}…` : 'Listening…', fellBack && ' The saved input is not connected, so this is the default one.']);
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
