// The weather fax and NAVTEX mode: receive only, with fldigi's WEFAX and NAVTEX modems
// (wefax-worker.js runs them, compiled from fldigi 4.2.13). Two submodes, one at a time:
//  - Weather fax: the picture fills in a line at a time, started and stopped by the APT tones and
//    phasing as fldigi does; each finished picture goes to Received files (the gallery) as a PNG
//    named as fldigi names them. Skip APT, Skip phasing, Abort, Non-stop and Save are fldigi's
//    buttons; Align moves the picture sideways and Tilt straightens a slanted one.
//  - NAVTEX (or plain SITOR-B): the text as it comes, and the messages (ZCZC..NNNN) in a list by
//    their header: B1 the station, B2 the kind of message, B3B4 its number.
// Nothing is sent: the mode has no Send and no Tune, and the shell's Transmit panel is hidden.
import './defaults.js';
import { settings, save, onSettingsChange, refreshBound } from '../../settings.js';
import { currentFrequency, onFrequency } from '../../ptt.js';
import { formatFrequency } from '../../cat.js';
import { decodeAudioFile, isListening, setWaterfallMarks } from '../../audio.js';
import { addToGallery } from '../../gallery.js';
import { $, setStatus, showHeaderState } from '../../ui.js';
import { plural } from '../../i18n.js';
import {
  FAX_CENTER, FAX_SHIFT, faxStateText, faxReceiving, NAVTEX_STATES, NAVTEX_FREQS, navtexHeader,
  navtexBand, clampNavtexFreq, faxWidth,
} from './wefax-core.js';

const MAX_TEXT = 60000;      // characters of NAVTEX text kept on screen
const MAX_MESSAGES = 300;
const CHUNK_ROWS = 200;      // the canvas grows this many rows at a time

const sub = () => (['fax', 'navtex', 'sitorb'].includes(settings.wefaxSubmode) ? settings.wefaxSubmode : 'fax');
const isFax = () => sub() === 'fax';
let active = false;
let last = { state: '', metric: 0, snr: -99, carrier: FAX_CENTER, freq: settings.navtexFreq };

// ---------------------------------------------------------------- the worker
const worker = new Worker(new URL('./wefax-worker.js', import.meta.url), { type: 'module' });
const pending = new Map();
let nextId = 1;
function request(msg) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ ...msg, id });
  });
}
worker.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'fax') return onFax(m);
  if (m.type === 'faxSaved') return onSaved(m);
  if (m.type === 'faxSkipped') return setStatus('wefax-status', `A ${m.height}-row picture ended (${m.extra}) and was not kept: so short, with no APT stop tone, it is most likely noise. Save keeps what is on screen.`);
  if (m.type === 'navtex') return onNavtex(m);
  if (m.type === 'failed') {
    showHeaderState({ mode: 'wefax', ready: false, text: 'Fax modem failed' });
    return setStatus('wefax-status', `The fax and NAVTEX modem (wasm/wefax.mjs) did not load: ${m.message}`, 'bad');
  }
  const p = pending.get(m.id);
  if (!p) return;
  pending.delete(m.id);
  if (m.type === 'error') p.reject(new Error(m.message)); else p.resolve(m.result);
};

const modemConfig = () => ({
  submode: sub(),
  fax: { ioc: Number(settings.wefaxIoc) === 288 ? 288 : 576, lpm: Number(settings.wefaxLpm) || 120,
    filter: Number(settings.wefaxFilter) || 0, afc: !!settings.wefaxAfc, autoCenter: !!settings.wefaxAutoCenter,
    maxRows: Math.max(100, Number(settings.wefaxMaxRows) || 4000), slant: Number(settings.wefaxSlant) || 0,
    guard: settings.wefaxGuard !== false },
  navtex: { afc: !!settings.navtexAfc, reverse: !!settings.navtexReverse, ita2: !!settings.navtexIta2,
    guard: settings.navtexGuard !== false },
  freq: clampNavtexFreq(settings.navtexFreq),
  dialHz: currentFrequency() || 0,
  station: settings.wefaxStation || '',
});
const sendConfig = () => worker.postMessage({ type: 'config', cfg: modemConfig() });
const command = (what, value) => worker.postMessage({ type: 'command', what, value });

// ---------------------------------------------------------------- the picture
// The picture as received (grey bytes, a row after another), drawn on the canvas as rows come.
// The canvas grows CHUNK_ROWS at a time (a resize clears it, so it is redrawn then).
const canvas = $('wefax-canvas');
const ctx = canvas.getContext('2d');
const pic = { epoch: -1, width: faxWidth(576), height: 0, data: new Uint8Array(0) };

function drawRows(from, to) {
  if (to <= from) return;
  const w = pic.width;
  const img = ctx.createImageData(w, to - from);
  const src = pic.data.subarray(from * w, to * w);
  for (let i = 0; i < src.length; i++) {
    const v = src[i], j = i * 4;
    img.data[j] = img.data[j + 1] = img.data[j + 2] = v;
    img.data[j + 3] = 255;
  }
  ctx.putImageData(img, 0, from);
}

function resizeCanvas(rows) {
  const want = Math.max(CHUNK_ROWS, Math.ceil(rows / CHUNK_ROWS) * CHUNK_ROWS);
  if (canvas.width === pic.width && canvas.height === want) return false;
  canvas.width = pic.width;
  canvas.height = want;
  return true;
}

function showRows({ epoch, width, from, height, pixels }) {
  const wrap = canvas.parentElement;
  const scale = canvas.clientWidth / canvas.width || 1;
  const following = wrap.scrollTop + wrap.clientHeight >= pic.height * scale - 4 || pic.height === 0;
  // fldigi empties its picture when one ends: the last stays on screen until the next has rows.
  if ((epoch !== pic.epoch || width !== pic.width) && height === 0) return;
  if (epoch !== pic.epoch || width !== pic.width) {
    Object.assign(pic, { epoch, width, height: 0, data: new Uint8Array(0) });
    resizeCanvas(0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
  if (pic.data.length < width * height) {
    const d = new Uint8Array(Math.ceil(height / CHUNK_ROWS) * CHUNK_ROWS * width).fill(255);
    d.set(pic.data.subarray(0, Math.min(pic.data.length, d.length)));
    pic.data = d;
  }
  pic.data.set(pixels, from * width);
  pic.height = height;
  if (resizeCanvas(height)) drawRows(0, height); else drawRows(from, height);
  $('wefax-rows').textContent = height;
  if (following && height) wrap.scrollTop = Math.max(0, height * (canvas.clientWidth / canvas.width) - wrap.clientHeight + 8);
}

// fldigi's s/n, shown while it means something (on silence it reads hundreds of dB).
const snrText = (db) => (db > -60 && db < 60 ? String(Math.round(db)) : '–');

function onFax(m) {
  if (m.rows) showRows(m.rows);
  // The APT check turned back a picture fldigi started on noise after a fax (apt_guard.h).
  if (m.guard && last.guard && m.guard.blocked > last.guard.blocked) {
    setStatus('wefax-status', 'Noise after the fax looked like a new picture to fldigi: not started, as no APT start tone or phasing lines came first.');
  }
  last = { ...last, ...m };
  $('wefax-state').textContent = faxStateText(m.state);
  $('wefax-state').className = 'pill' + (faxReceiving(m.state) ? ' ok' : '');
  $('wefax-snr').textContent = snrText(m.snr);
  $('wefax-carrier').textContent = Math.round(m.carrier);
  $('wefax-level').value = Math.max(0, Math.min(100, m.metric));
  $('wefax-manual').classList.toggle('active', !!m.manual);
  $('wefax-manual').setAttribute('aria-pressed', !!m.manual);
  if ($('wefax-align').textContent !== String(m.center)) $('wefax-align').textContent = m.center;   // polite: read when it moves, not on every update
  $('wefax-skip-apt').disabled = m.state !== 'APT start' || m.manual;
  $('wefax-skip-phasing').disabled = m.state !== 'Rx  Phasing';
  showMarks();
}

async function onSaved(m) {
  const freqHz = currentFrequency() || 0;
  const rec = await addToGallery({ name: m.name, callsign: settings.wefaxStation || 'WEFAX', time: m.time, freqHz, mode: 'Weather fax',
    data: new Blob([m.png], { type: 'image/png' }), preview: null });
  if (m.extra === 'aptstop') setStatus('wefax-status', `Kept ${rec.name} (${m.width} x ${m.height}) in Received: ended at the APT stop tone, which fldigi's own check missed.`, 'ok');
  else setStatus('wefax-status', m.extra === 'gui' ? `Kept ${rec.name} (${m.width} x ${m.height}) in Received.` : `Kept ${rec.name} (${m.width} x ${m.height}) in Received (ended: ${m.extra}).`, 'ok');
}

// fldigi's buttons
$('wefax-skip-apt').onclick = () => command('skipApt');
$('wefax-skip-phasing').onclick = () => command('skipPhasing');
$('wefax-abort').onclick = () => command('abort');
$('wefax-manual').onclick = () => command('manual', !last.manual);
$('wefax-save').onclick = () => {
  if (!pic.height) { setStatus('wefax-status', 'No picture to save yet.'); return; }
  command('save');
};
$('wefax-left').onclick = () => command('center', -Number($('wefax-align-step').value));
$('wefax-right').onclick = () => command('center', Number($('wefax-align-step').value));
$('wefax-tilt-down').onclick = () => tilt(-0.0001);
$('wefax-tilt-up').onclick = () => tilt(0.0001);
function tilt(d) {
  save({ wefaxSlant: Math.round(((Number(settings.wefaxSlant) || 0) + d) * 1e4) / 1e4 });
  refreshBound('wefaxSlant');
}

// ---------------------------------------------------------------- NAVTEX
const textPane = $('navtex-text');
const messages = [];   // { time, origin, subject, number, text }

function onNavtex(m) {
  // The AFC check found the signal well away from where it was tuned, and moved there (navtex_afc.h).
  const g = m.guard;
  if (g && g.locked && !last.guard?.locked && settings.navtexAfc && settings.navtexGuard !== false
    && Math.abs(g.signalHz - clampNavtexFreq(settings.navtexFreq)) >= 15) {
    setStatus('wefax-status', `AFC check: a NAVTEX signal at ${Math.round(g.signalHz)} Hz, ${Math.round(Math.abs(g.signalHz - clampNavtexFreq(settings.navtexFreq)))} Hz from where you tuned; following it.`);
  }
  last = { ...last, ...m };
  if (m.text) {
    const wrap = textPane;
    const atBottom = wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 30;
    textPane.textContent = (textPane.textContent + m.text.replace(/\r\n?/g, '\n')).slice(-MAX_TEXT);
    if (atBottom) wrap.scrollTop = wrap.scrollHeight;
  }
  for (const msg of m.messages) addMessage({ ...msg, time: Date.now() });
  $('wefax-state').textContent = NAVTEX_STATES[m.state] || m.state;
  $('wefax-state').className = 'pill' + (m.state === 'READ_DATA' ? ' ok' : '');
  $('wefax-snr').textContent = snrText(m.snr);
  $('navtex-level').value = Math.max(0, Math.min(100, m.metric));
  $('navtex-at').textContent = Math.round(m.freq);
  if (Math.abs(m.freq - (last.shownFreq ?? 0)) >= 1) { last.shownFreq = m.freq; showMarks(); }
}

function addMessage(msg) {
  messages.push(msg);
  while (messages.length > MAX_MESSAGES) messages.shift();
  const h = navtexHeader(msg);
  const tbody = $('navtex-list').tBodies[0];
  const tr = tbody.insertRow(0);
  tr.tabIndex = 0;
  const cells = [new Date(msg.time).toISOString().slice(11, 16), h.id || '?', h.station, `${h.kind} ${h.kindName}`, h.number || '–'];
  for (const c of cells) tr.insertCell().textContent = c;
  tr.title = h.id ? `ZCZC ${h.id}: station ${h.station}, ${h.kindName}, number ${h.number}` : 'The header was lost';
  const open = () => showMessage(msg, tr);
  tr.onclick = open;
  tr.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } };
  while (tbody.rows.length > MAX_MESSAGES) tbody.deleteRow(-1);
  $('navtex-count').textContent = plural(messages.length, '{1} message', '{1} messages');
  if (!$('navtex-message').dataset.pinned) showMessage(msg, tr);
}

function showMessage(msg, tr) {
  for (const r of $('navtex-list').tBodies[0].rows) r.classList.toggle('selected', r === tr);
  const h = navtexHeader(msg);
  const box = $('navtex-message');
  box.textContent = '';
  const head = document.createElement('b');
  head.textContent = h.id ? `ZCZC ${h.id} · ${h.station} · ${h.kindName} · no. ${h.number}` : 'Header lost';
  const body = document.createElement('pre');
  body.textContent = msg.text.replace(/\r\n?/g, '\n');
  box.append(head, body);
  if (tr && msg !== messages.at(-1)) box.dataset.pinned = '1'; else delete box.dataset.pinned;
}

$('navtex-clear').onclick = () => {
  textPane.textContent = '';
  messages.length = 0;
  $('navtex-list').tBodies[0].textContent = '';
  $('navtex-message').textContent = '';
  delete $('navtex-message').dataset.pinned;
  $('navtex-count').textContent = '';
};

function navtexClick(hz) {
  const f = clampNavtexFreq(hz);
  save({ navtexFreq: f });
  refreshBound('navtexFreq');
  worker.postMessage({ type: 'freq', hz: f });
  last.shownFreq = f;
  showMarks();
}

// ---------------------------------------------------------------- what shows
// The waterfall marks (hz: the left edge): the fax's 1500-2300 Hz around its carrier; NAVTEX's
// space to mark, half a baud beyond each.
function showMarks() {
  if (!active) return;
  if (isFax()) {
    const c = Number.isFinite(last.carrier) ? last.carrier : FAX_CENTER;
    setWaterfallMarks([{ hz: c - FAX_SHIFT / 2, bw: FAX_SHIFT, kind: 'dx', label: 'fax' }]);
  } else {
    const b = navtexBand(last.shownFreq ?? clampNavtexFreq(settings.navtexFreq));
    setWaterfallMarks([{ hz: b.low, bw: b.high - b.low, kind: 'dx', label: sub() === 'sitorb' ? 'SITOR-B' : 'NAVTEX' }]);
  }
}

function showSubmode() {
  const fax = isFax();
  $('wefax-fax').hidden = !fax;
  $('wefax-navtex').hidden = fax;
  $('waterfall').parentElement.classList.toggle('clickable', active && !fax);
  $('wefax-state').textContent = '–';
  $('wefax-state').className = 'pill';
  $('wefax-snr').textContent = '–';
  last.shownFreq = undefined;
  showMarks();
  showDial();
}

// What to set the radio to, from the dial (if CAT has it).
function showDial() {
  const dial = currentFrequency();
  const el = $('wefax-dial');
  if (isFax()) {
    el.textContent = dial
      ? `Dial ${formatFrequency(dial)} USB: the station's published frequency is ${formatFrequency(dial + FAX_CENTER)}.`
      : 'Set the radio to USB, 1.9 kHz below the station\'s published frequency (NMF 12750 kHz: dial 12748.1).';
  } else {
    const f = clampNavtexFreq(settings.navtexFreq);
    const khz = (hz) => `${(Math.round(hz / 100) / 10).toFixed(1)} kHz`;
    el.textContent = `USB, the dial ${f} Hz below the station: ${NAVTEX_FREQS.map((n) => `${n.khz} kHz (${n.what}): dial ${khz(n.khz * 1000 - f)}`).join('; ')}.`
      + (dial ? ` Now: ${formatFrequency(dial + f)}.` : '');
  }
}

function showIdle() {
  const idle = !isListening();
  $('wefax-idle').hidden = !idle;
}
setInterval(() => { if (active) showIdle(); }, 500);
$('wefax-listen').onclick = () => { if (!isListening()) $('listen').click(); };   // the shell's button

// ---------------------------------------------------------------- a recording
$('wefax-file').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    setStatus('wefax-status', `Decoding ${file.name}…`);
    const samples = await decodeAudioFile(file);
    for (let i = 0; i < samples.length; i += 48000) worker.postMessage({ type: 'rx', samples: samples.slice(i, i + 48000) });
    await request({ type: 'ping' });   // answered once all of it has been decoded
    setStatus('wefax-status', `${file.name}: decoded (${Math.round(samples.length / 48000)} s).`, 'ok');
  } catch (err) {
    setStatus('wefax-status', `${file.name}: ${err.message}`, 'bad');
  }
  e.target.value = '';
};

onSettingsChange((c) => {
  if (Object.keys(c).some((k) => k.startsWith('wefax') || k.startsWith('navtex'))) sendConfig();
  if ('wefaxSubmode' in c) showSubmode();
  if ('navtexFreq' in c) { last.shownFreq = undefined; showMarks(); showDial(); }
});
onFrequency((hz) => {
  worker.postMessage({ type: 'dial', hz: hz || 0 });
  if (active) showDial();
});

// ---------------------------------------------------------------- the mode
export default {
  id: 'wefax',
  name: 'Fax & NAVTEX',
  title: 'weather fax and NAVTEX reception, from fldigi',
  logLabels: {},
  txStatusId: 'wefax-status',   // receive only: nothing of ours goes out, but say so if something keys the radio
  // RSID (../../rsid.js): fldigi's FAX RSID heard switches to weather fax (it gives no frequency)
  tuneTo({ submode }) { if (submode) { save({ wefaxSubmode: submode }); refreshBound('wefaxSubmode'); } },
  init() {
    request({ type: 'ping' }).then(() => showHeaderState({ mode: 'wefax', ready: true, text: 'Fax & NAVTEX ready' }));
    sendConfig();
    showSubmode();
  },
  activate() {
    active = true;
    sendConfig();
    showSubmode();
    showIdle();
  },
  deactivate() {
    active = false;
    worker.postMessage({ type: 'stop' });
  },
  get waterfallClick() { return isFax() ? undefined : navtexClick; },
  get waterfallHint() { return 'click a NAVTEX signal (between its two tones) to tune to it'; },
  get waterfallHelp() {
    return isFax()
      ? 'The radio\'s audio from 0 to 3 kHz. A weather fax fills 1500 to 2300 Hz (the green box): black at 1500, white at 2300, around a 1900 Hz centre (±400 Hz), so set the dial (USB) 1.9 kHz below the station\'s published frequency. The APT start tone shows as two lines 300 Hz either side of the middle; the picture as a band whose shade follows the chart.'
      : 'The radio\'s audio from 0 to 3 kHz. NAVTEX is two lines 170 Hz apart (100 baud FSK), centred on the green box: with the dial 1 kHz below 518, 490 or 4209.5 kHz it sits on 1000 Hz. Click between the two lines to tune there; AFC then follows it.';
  },
  get tourSteps() {
    const fax = isFax();
    return [
      { sel: '#wefax-panel .wefax-head', title: 'Fax & NAVTEX', text: 'Receive only: weather fax pictures, or NAVTEX and SITOR-B text, decoded by fldigi\'s modems. Pick which here. The pill says what the receiver is doing; s/n is fldigi\'s.' },
      ...(fax ? [
        { sel: '#wefax-fax .wefax-settings', title: 'Fax settings', text: 'IOC and LPM must match the station: almost all send IOC 576 at 120 lines a minute. The filter is fldigi\'s input filter. APT check listens for the APT tones beside fldigi, so a picture ends at the stop tone even through noise. Auto-centre moves the picture\'s margin to the left edge. Station names the saved pictures.' },
        { sel: '#wefax-fax .wefax-buttons', title: 'fldigi\'s buttons', text: 'A picture starts by itself at the APT start tone and phasing, and ends at the APT stop tone. Skip APT and Skip phasing start one by hand, Non-stop takes every line as it comes, Abort drops the picture, Save keeps what is on screen. Align moves the picture sideways; Tilt straightens one that leans (a sound card\'s clock error).' },
        { sel: '.wefax-pic-wrap', title: 'The picture', text: 'It fills in a line at a time. Each finished picture goes to Received as a PNG named as fldigi names them: date and time (UTC), the dial frequency and the station.' },
        { sel: '#received-panel', title: 'Received', text: 'Weather fax pictures, kept in this browser with EasyPal\'s pictures: open, save or delete each.' },
      ] : [
        { sel: '#wefax-navtex .wefax-settings', title: 'NAVTEX settings', text: 'The audio frequency is the middle between the two tones (fldigi\'s 1000 Hz); click the signal on the waterfall to set it. AFC follows it; AFC check tunes to the middle of its two tones, up to 150 Hz away, where fldigi\'s own AFC settles 10 to 20 Hz off. Reverse swaps the tones (an LSB receiver). ITA2 figures for European stations\' figures.' },
        { sel: '#navtex-text', title: 'Text', text: 'Everything decoded, as fldigi prints it, ZCZC headers and NNNN ends included.' },
        { sel: '.navtex-list-wrap', title: 'Messages', text: 'Each message from ZCZC to NNNN: its header B1 (the station\'s letter), B2 (the kind: A navigational warning, B meteorological warning, E forecast, D search and rescue...) and B3B4 (its number). Click one to read it.' },
      ]),
    ];
  },
  attachInput(port) { worker.postMessage({ type: 'rxPort' }, [port]); },
  signalPresent: () => (isFax() ? faxReceiving(last.state) : last.state === 'READ_DATA'),
  signalName: 'a fax or NAVTEX signal',
  txActive(on) { worker.postMessage({ type: 'txActive', on }); },
};
