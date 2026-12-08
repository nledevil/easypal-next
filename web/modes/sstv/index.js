// The SSTV mode: analog SSTV pictures, received and sent with QSSTV's code (sstv-worker.js runs it,
// compiled to WebAssembly). The receiver finds the mode by itself, from the VIS code at the start of
// a picture or from its line syncs, straightens a slanted picture, and draws the picture here line
// by line as it comes in. Each picture ends up in Received (the gallery EasyPal shares) named by its
// mode and the UTC time, with the sender's callsign when an FSK ID follows it. Sending: a picture
// file, or a received one ("send again"), scaled and cropped to the mode's size, text drawn on it if
// wanted (picture.js, as EasyPal does), then the leader, VIS code, picture and FSK ID through the
// shell's transmitter. The QSO row logs a contact as ADIF MODE SSTV. The shell (../../app.js) calls
// the hooks of the mode object at the end.
import './defaults.js';
import { settings, onSettingsChange } from '../../settings.js';
import { currentFrequency, onFrequency } from '../../ptt.js';
import { formatFrequency } from '../../cat.js';
import { SAMPLE_RATE, decodeAudioFile, wavBlob, setWaterfallMarks } from '../../audio.js';
import { sendAudio, sendTune, transmitting, stopTransmitting, onTxChange } from '../../transmit.js';
import { log } from '../../log.js';
import { addToGallery, addGalleryLink, IMAGE_TYPES } from '../../gallery.js';
import { expandTemplate, drawOverlay } from '../../picture.js';
import { printCanvas } from '../../print.js';
import { $, setStatus, setText, fmtTime, flash, showHeaderState } from '../../ui.js';
import { startWorker } from '../keyboard/panel.js';
import { qsoProblem } from '../keyboard/text.js';
import { fileFromReceived } from '../easypal/resend.js';
import { TX_GROUPS, RX_MODES, modeByShort, airtime, pictureName, cleanCall, qsoEntry, PictureCatch, isGrey } from './sstv-core.js';

const TX_STATUS = 'sstv-tx-status';
const status = (text, kind = '') => setStatus('sstv-status', text, kind);
const txStatus = (text, kind = '') => setStatus(TX_STATUS, text, kind);
const modeLabel = (short) => { const m = modeByShort(short); return m ? (m.name === short ? short : `${m.name} (${short})`) : short; };

// ---------------------------------------------------------------- the worker
let ready = false;
const worker = startWorker(new URL('./sstv-worker.js', import.meta.url), {
  onEvent(m) {
    if (m.type === 'rx') onRx(m);
    else if (m.type === 'fileDone') onFileDone();
  },
  onFailed(why) {
    showHeaderState({ mode: 'sstv', ready: false, text: 'SSTV modem failed' });
    status(`The SSTV modem (wasm/sstv.mjs) did not load: ${why}`, 'bad');
  },
});
const sendConfig = () => worker.post({ type: 'config', cfg: { sensitivity: settings.sstvSensitivity, autoSlant: settings.sstvAutoSlant, minCompletion: 25, mode: settings.sstvRxMode } });

// ---------------------------------------------------------------- receiving
// The picture being received is drawn on the canvas as its lines come in. A picture that ends is
// held a few seconds for the FSK ID after it (PictureCatch), then saved.
const rxCanvas = $('sstv-rx-canvas');
const rxCtx = rxCanvas.getContext('2d');
const catcher = new PictureCatch();
let current = null;       // { mode, width, height, lines } while a picture comes in
let shown = null;         // what the canvas shows: { mode, lines, call, saved }
let lastBusy = -Infinity; // when the receiver last had a picture (for "wait while busy")
let fromFile = null;      // the recording being decoded: its name

function clearRx(width, height) {
  rxCanvas.width = width;
  rxCanvas.height = height;
  rxCtx.fillStyle = '#000';
  rxCtx.fillRect(0, 0, width, height);
}

function onRx(r) {
  const now = Date.now();
  if (r.started) {
    for (const p of catcher.take(now, true)) savePicture(p);
    current = { mode: r.mode, width: r.width, height: r.height };
    shown = { mode: r.mode, lines: 0, call: '', saved: false };
    clearRx(r.width, r.height);
  }
  if (r.busy) lastBusy = performance.now();
  if (r.rows && current && r.rowsFrom >= 0) {
    const n = r.rowsTo - r.rowsFrom + 1;
    if (r.rows.length === current.width * n * 4) rxCtx.putImageData(new ImageData(new Uint8ClampedArray(r.rows.buffer, r.rows.byteOffset, r.rows.length), current.width, n), 0, r.rowsFrom);
  }
  if (r.busy && current) {
    shown.lines = r.lines;
    showRxInfo(`${modeLabel(current.mode)}: ${r.lines} of ${current.height} lines`, true);
    $('sstv-rx-bar').value = r.lines / current.height;
  }
  for (const d of r.done) {
    // The whole picture as the receiver kept it (slant corrected): redraw it.
    clearRx(d.width, d.height);
    rxCtx.putImageData(new ImageData(new Uint8ClampedArray(d.rgba.buffer, d.rgba.byteOffset, d.rgba.length), d.width, d.height), 0, 0);
    shown = { mode: d.mode, lines: d.lines, call: '', saved: false };
    current = null;
    catcher.add({ ...d, time: now, fromFile }, now);
    showRxInfo(`${modeLabel(d.mode)}: ${d.lines} of ${d.height} lines, waiting for an FSK ID`);
    $('sstv-rx-bar').value = d.lines / d.height;
  }
  if (r.aborted && !r.busy) {
    current = null;
    showRxInfo(`The picture was lost after ${shown?.lines || 0} lines (too few to keep): waiting for the next one`);
  }
  if (r.call) {
    const call = cleanCall(r.call);
    catcher.call(call, now);
    if (call && shown) { shown.call = call; showRxInfo(`${modeLabel(shown.mode)} de ${call}`); }
    if (call && call !== (settings.callsign || '').toUpperCase() && !$('sstv-call').value) setCall(call);
  }
  if (r.vis && !r.busy) showRxInfo(`VIS code: ${modeLabel(r.vis)}`);
  for (const p of catcher.take(now)) savePicture(p);
  $('sstv-rx-save').disabled = !shown || shown.saved || !shown.lines;
  $('sstv-rx-print').disabled = !shown || !shown.lines;
}

// A polite live region (index.html): the line count, which changes with each line, is not read out;
// the picture's start (VIS), end, loss and sender are.
function showRxInfo(text, counting = false) {
  const el = $('sstv-rx-info');
  el.setAttribute('aria-live', counting ? 'off' : 'polite');
  el.textContent = text;
}

const pngOf = (canvas) => new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));

// A picture received in full (or as far as the receiver kept it), to Received and the log.
async function savePicture(p) {
  if (!settings.sstvAutoSave) return;
  const c = new OffscreenCanvas(p.width, p.height);
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(p.rgba.buffer, p.rgba.byteOffset, p.rgba.length), p.width, p.height), 0, 0);
  await keep({ mode: p.mode, call: p.call, time: p.time, lines: p.lines, height: p.height, fromFile: p.fromFile, blob: await c.convertToBlob({ type: 'image/png' }) });
  if (shown && shown.mode === p.mode && !current) { shown.saved = true; $('sstv-rx-save').disabled = true; }
}

async function keep({ mode, call, time, lines, height, fromFile: file, blob }) {
  const name = pictureName(mode, time);
  const freqHz = file ? null : currentFrequency() || null;
  await addToGallery({ name, callsign: call || '', time, freqHz, mode: `SSTV ${modeLabel(mode)}`, data: blob, preview: null, ...(file ? { source: 'recording' } : {}) });
  const note = [lines < height ? `${lines} of ${height} lines` : '', file ? `from ${file}` : ''].filter(Boolean).join(', ');
  log({ dir: 'rx', kind: 'sstv', name, mode: modeLabel(mode), callsign: call || '', freqHz, ...(file ? { source: 'recording' } : {}), ...(note ? { note } : {}) });
  status(call ? `Received ${modeLabel(mode)} from ${call}: ${name}` : `Received ${modeLabel(mode)}: ${name}`, 'ok');
}

// Save: the picture on the canvas, as far as it has come (with Save pictures off, or a picture cut short).
$('sstv-rx-save').onclick = async () => {
  if (!shown) return;
  const height = shown.lines && shown.lines < rxCanvas.height ? shown.lines : rxCanvas.height;
  const c = document.createElement('canvas');
  c.width = rxCanvas.width;
  c.height = height;
  c.getContext('2d').drawImage(rxCanvas, 0, 0);
  shown.saved = true;
  $('sstv-rx-save').disabled = true;
  await keep({ mode: shown.mode, call: shown.call, time: Date.now(), lines: shown.lines, height: rxCanvas.height, fromFile, blob: await pngOf(c) });
};

// Print the picture on the canvas, as far as it has come.
$('sstv-rx-print').onclick = () => {
  if (!shown) return;
  const time = Date.now();
  printCanvas(rxCanvas, { name: pictureName(shown.mode, time), callsign: shown.call, mode: `SSTV ${modeLabel(shown.mode)}`, time, freqHz: fromFile ? null : currentFrequency() || null });
};

$('sstv-rx-reset').onclick = () => {
  worker.post({ type: 'reset' });
  current = null;
  $('sstv-rx-bar').value = 0;
  showRxInfo('Waiting for a picture');
};

// ---------------------------------------------------------------- a recording
$('sstv-file').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    status(`Decoding ${file.name}…`);
    const samples = await decodeAudioFile(file);
    fromFile = file.name;
    const step = SAMPLE_RATE * 10;
    for (let i = 0; i < samples.length; i += step) {
      const piece = samples.slice(i, i + step);
      worker.post({ type: 'rx', samples: piece, first: i === 0, last: i + step >= samples.length }, [piece.buffer]);
    }
    status(`Decoding ${file.name} (${fmtTime(samples.length / SAMPLE_RATE)})…`);
  } catch (err) {
    status(`${file.name}: ${err.message}`, 'bad');
  }
};

function onFileDone() {
  for (const p of catcher.take(Date.now(), true)) savePicture(p);
  status(`${fromFile}: decoded.`, 'ok');
  fromFile = null;
}

// ---------------------------------------------------------------- the picture to send
// The picked picture, drawn at the mode's size (cropped to fill it, or whole with bars), with the
// text on it. Drawn again when the mode or text changes, and just before sending ({time}).
let source = null;   // { bitmap, name }
const txCanvas = $('sstv-tx-canvas');

function overlay() {
  if (!settings.sstvOverlayOn) return null;
  const lines = expandTemplate(settings.sstvOverlayText, { call: settings.callsign || 'N0CALL', date: new Date(), freqHz: currentFrequency() });
  return { lines, position: settings.sstvOverlayPosition, color: settings.sstvOverlayColor, style: settings.sstvOverlayStyle, sizePct: settings.sstvOverlaySize };
}

function drawTx() {
  const m = modeByShort(settings.sstvTxMode) || modeByShort('M1');
  txCanvas.width = m.width;
  txCanvas.height = m.height;
  const g = txCanvas.getContext('2d');
  g.fillStyle = '#000';
  g.fillRect(0, 0, m.width, m.height);
  if (source) {
    const { bitmap: b } = source;
    const s = settings.sstvFit === 'fit' ? Math.min(m.width / b.width, m.height / b.height) : Math.max(m.width / b.width, m.height / b.height);
    const w = b.width * s, h = b.height * s;
    g.imageSmoothingQuality = 'high';
    g.drawImage(b, (m.width - w) / 2, (m.height - h) / 2, w, h);
    drawOverlay(g, m.width, m.height, overlay());
  }
  if (isGrey(m.short)) {   // black and white modes (B/W, FAX480): show it as it will be seen
    const img = g.getImageData(0, 0, m.width, m.height), d = img.data;
    for (let i = 0; i < d.length; i += 4) d[i] = d[i + 1] = d[i + 2] = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
    g.putImageData(img, 0, 0);
  }
  showTxSummary();
}

function showTxSummary() {
  const m = modeByShort(settings.sstvTxMode);
  const call = settings.sstvFskId ? (settings.callsign || '').toUpperCase() : '';
  const el = $('sstv-tx-summary');
  if (!m) { el.textContent = 'Pick a mode.'; return; }
  const secs = airtime(m.short, call);
  // Phrases, each in the dictionaries, in one line (setText); the picture's name as it is.
  setText(el, [source ? source.name : 'No picture picked', ` · ${modeLabel(m.short)}, ${m.width}x${m.height}, ${fmtTime(secs)} on the air`,
    call && `, FSK ID ${call}`, settings.cwId && ', then the CW ID', '.']);
  updateTxButtons();
}

async function useFile(file, note) {
  try {
    const bitmap = await createImageBitmap(file);
    source?.bitmap.close();
    source = { bitmap, name: file.name };
    drawTx();
    txStatus(note || '');
  } catch {
    txStatus(`${file.name}: not a picture this browser can read.`, 'bad');
  }
}
$('sstv-tx-file').onchange = (e) => { if (e.target.files[0]) useFile(e.target.files[0]); };

// "send again" under a received picture, in this mode: it becomes the picture to send.
addGalleryLink({
  mode: 'sstv',
  test: (rec) => !!(rec.preview || IMAGE_TYPES[rec.name.split('.').pop().toLowerCase()]),
  text: 'send again',
  title: 'Make this the picture to send in SSTV',
  open(rec) {
    $('sstv-tx-file').value = '';
    useFile(fileFromReceived(rec), `${rec.name} from ${rec.callsign || 'unknown'} is ready: check the mode, then press Transmit.`);
    $('sstv-panel').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    flash('sstv-panel');
  },
});

// ---------------------------------------------------------------- sending
async function encodeTx() {
  drawTx();   // {time} and {freq} as they are now
  const m = modeByShort(settings.sstvTxMode);
  const rgba = txCanvas.getContext('2d').getImageData(0, 0, m.width, m.height).data;
  const call = settings.sstvFskId ? (settings.callsign || '').toUpperCase() : '';
  const { pcm } = await worker.request({ type: 'encode', mode: m.short, rgba, width: m.width, height: m.height, call });
  return { pcm, m, call };
}

async function transmit() {
  if (!source) return;
  try {
    txStatus('Preparing…');
    const { pcm, m } = await encodeTx();
    // The picture as it goes out, overlays and all (TX1.jpg on the station's web page).
    const picture = await new Promise((resolve) => txCanvas.toBlob(resolve, 'image/png'));
    await sendAudio({ pcm, seconds: pcm.length / SAMPLE_RATE, name: `${source.name} in ${m.short}`, logName: source.name, kind: 'sstv', mode: modeLabel(m.short), picture });
  } catch (err) {
    txStatus(err.message, 'bad');
  }
}

$('sstv-transmit').onclick = () => (transmitting() ? stopTransmitting() : transmit());
$('sstv-tune').onclick = () => sendTune();
$('sstv-download').onclick = async () => {
  if (!source) return;
  try {
    const { pcm, m } = await encodeTx();
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(wavBlob(pcm)), download: `${source.name.replace(/\.[^.]*$/, '')}_${m.short}.wav` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    txStatus(`Saved the ${modeLabel(m.short)} transmission as ${a.download} (${fmtTime(pcm.length / SAMPLE_RATE)}).`, 'ok');
  } catch (err) {
    txStatus(err.message, 'bad');
  }
};

function updateTxButtons() {
  const on = transmitting();
  $('sstv-transmit').textContent = on ? 'Stop' : 'Transmit';
  $('sstv-transmit').disabled = !on && (!source || !ready);
  $('sstv-download').disabled = on || !source || !ready;
}
onTxChange(updateTxButtons);

// ---------------------------------------------------------------- the QSO
let timeOn = null;   // when the station in the Call box was put there
function setCall(call) {
  if (call !== $('sstv-call').value) { $('sstv-call').value = call; timeOn = Date.now(); }
}
$('sstv-call').addEventListener('input', () => {
  const v = $('sstv-call').value.toUpperCase().replace(/[^A-Z0-9/]/g, '');
  if (v !== $('sstv-call').value) $('sstv-call').value = v;
  timeOn = v ? timeOn ?? Date.now() : null;
});
// RSV: readability 1-5, signal 1-9, video 1-5 (595); RST (599) is taken too.
const rsvOk = (r) => /^[1-5][1-9][1-9]?$/.test(r);
$('sstv-log').onclick = () => {
  const q = { call: $('sstv-call').value.trim().toUpperCase(), rstSent: $('sstv-rst-sent').value.trim(), rstRcvd: $('sstv-rst-rcvd').value.trim() };
  const wrong = qsoProblem(q, { rstOk: rsvOk, rstHint: 'A report is RSV (readability, signal, video), like 595.' });
  if (wrong) { txStatus(wrong, 'bad'); return; }
  const e = qsoEntry({ ...q, timeOn, now: Date.now(), dialHz: currentFrequency() || 0, mode: shown?.mode ? modeLabel(shown.mode) : '', opName: $('sstv-name').value.trim() });
  log(e);
  txStatus(e.freqHz ? `Logged the SSTV QSO with ${e.callsign} on ${formatFrequency(e.freqHz)}.` : `Logged the SSTV QSO with ${e.callsign}.`, 'ok');
  $('sstv-call').value = $('sstv-name').value = '';
  $('sstv-rst-sent').value = $('sstv-rst-rcvd').value = '595';
  timeOn = null;
};

// ---------------------------------------------------------------- settings
function fillSelects() {
  const group = (label, list) => {
    const og = document.createElement('optgroup');
    og.label = label;
    og.append(...list.map((s) => new Option(modeLabel(s), s)));
    return og;
  };
  $('sstv-tx-mode').append(...TX_GROUPS.map(([label, list]) => group(label, list)));
  const others = RX_MODES.filter((s) => !TX_GROUPS.some(([, l]) => l.includes(s)));
  $('sstv-rx-mode').append(new Option('Auto (VIS and sync)', 'auto'), ...TX_GROUPS.map(([label, list]) => group(label, list)), group('Others', others));
}
fillSelects();   // before bindSettings, so the saved choices are set

onSettingsChange((c) => {
  if (['sstvSensitivity', 'sstvAutoSlant', 'sstvRxMode'].some((k) => k in c)) sendConfig();
  if (Object.keys(c).some((k) => /^sstv(TxMode|Fit|Overlay)/.test(k))) drawTx();
  if ('sstvOverlayOn' in c) $('sstv-overlay-options').hidden = !settings.sstvOverlayOn;
  if (['sstvFskId', 'callsign', 'cwId'].some((k) => k in c)) showTxSummary();
});
onFrequency(() => { if (settings.sstvOverlayOn && settings.sstvOverlayText.includes('{freq}')) drawTx(); });

// ---------------------------------------------------------------- the mode
let active = false;
const showMarks = () => {
  // A mark's hz is its left edge: from the 1200 Hz sync (less a little) to 2300 Hz white.
  if (active) setWaterfallMarks([{ hz: 1100, bw: 1200, kind: 'tx', label: 'SSTV 1200–2300 Hz' }]);
};

export default {
  id: 'sstv',
  name: 'SSTV',
  title: 'Analog SSTV pictures (Martin, Scottie, Robot, PD and more), QSSTV compatible',
  logLabels: {
    rx: { sstv: 'SSTV picture' },
    tx: { sstv: 'Sent SSTV picture' },
    qso: { sstv: 'SSTV QSO with' },
  },
  txStatusId: TX_STATUS,   // no shell Transmit panel: the transmitter's status shows in ours
  init() {
    if (!ready) showHeaderState({ mode: 'sstv', ready: false, text: 'Loading SSTV modem…' });
    worker.request({ type: 'ping' }).then(() => {
      ready = true;
      showHeaderState({ mode: 'sstv', ready: true, text: 'SSTV ready' });
      updateTxButtons();
    }, () => {});
    sendConfig();
    $('sstv-overlay-options').hidden = !settings.sstvOverlayOn;
    clearRx(320, 256);
    drawTx();
  },
  activate() { active = true; showMarks(); },
  deactivate() { active = false; worker.post({ type: 'stop' }); },
  attachInput(port) { worker.post({ type: 'rxPort' }, [port]); },
  // "Wait while busy": a picture coming in, in the last 2 s.
  signalPresent: () => performance.now() - lastBusy < 2000,
  signalName: 'an SSTV signal',
  txActive(on) { worker.post({ type: 'txActive', on }); },
  waterfallHelp: 'The radio\'s audio from 0 to 3 kHz, newest at the top. An SSTV picture fills the shaded band, 1200 to 2300 Hz: a bright line at 1200 Hz for the line syncs, the picture between 1500 (black) and 2300 Hz (white), and a burst at 1100–1300 Hz for the VIS code at the start. The receiver needs no tuning: set the radio on the usual frequency (14.230 MHz USB, for one). Gain and Zero above set how bright the waterfall is.',
  tourSteps: [
    { sel: '#sstv-panel .sstv-controls', title: 'Receiving', text: 'The receiver finds the mode by itself (Auto): from the VIS code at the start of a picture, or from its line syncs if the start was missed. Sensitivity is QSSTV\'s: higher finds weaker pictures, and starts more false ones in noise. Auto slant straightens a picture that leans because one of the sound cards runs a little fast or slow.' },
    { sel: '#sstv-rx-canvas', title: 'The picture coming in', text: 'It fills in line by line. When it ends it goes in Received, named by its mode and the UTC time, with the sender\'s callsign if an FSK ID follows it (QSSTV and MMSSTV send one). Save keeps the picture shown now; Reset drops it. Decode a recording runs a WAV file through the same receiver.' },
    { sel: '#sstv-tx-file', title: 'A picture to send', text: 'Pick a picture, or "send again" under one in Received. It is cropped to the mode\'s shape (or shown whole with bars) and scaled to its size; text can go on it, as in EasyPal. The FSK ID sends your callsign after it.' },
    { sel: '#sstv-tx-mode', title: 'Mode', text: 'Martin 1 and Scottie 1 are the usual modes on HF (about 2 minutes); Robot 36 is quick, and PD modes sharper. The line under it gives the time on the air.' },
    { sel: '#sstv-transmit', title: 'Transmit', text: 'Keys the radio and sends: a leader tone, the VIS code (which tells receivers the mode), the picture, then the FSK ID. It waits for a clear channel first if that is set in Station setup. Download WAV saves the audio instead; Tune sends a steady tone to set the TX level.' },
    { sel: '#sstv-panel .sstv-qso', title: 'Log the QSO', text: 'The FSK ID of a picture puts the sender\'s call here. Add the reports both ways (RSV, 595 unless you change them), then Log QSO: it goes in the station log as ADIF MODE SSTV, with the dial frequency when it is known.' },
    { sel: '#received-panel', title: 'Received', text: 'Pictures received in SSTV and EasyPal, kept in this browser. "send again" under one makes it the picture to send in the mode shown.' },
    { sel: '#log-panel', title: 'Station log', text: 'Pictures received and sent, and SSTV QSOs, ready to export as ADIF (only QSOs go in the ADIF file: a picture alone isn\'t one).' },
  ],
};
