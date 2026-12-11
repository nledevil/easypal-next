// The WSPR mode: WSJT-X-style WSPR beacons in 2-minute slots. Every slot is decoded by WSJT-X's
// wsprd (in wspr-worker.js) once its 114 s of audio are in, and listed as WSJT-X lists them, with
// the distance and bearing from our grid. Our own beacon (call, grid, power) goes out in about
// "TX %" of the slots, chosen at random as WSJT-X does, starting 1 s into the slot. WSPR has no
// QSOs: decodes don't go in the station log, our transmissions do. With "Upload spots" each slot's
// decodes go to wsprnet.org (wsprnet.js), and with "Band hopping" each slot's band follows WSJT-X's
// coordinated schedule (hopping.js). The rules are in wspr.js, the audio in signal.js; the shell
// (../../app.js) calls the hooks of the mode object at the end.
import './defaults.js';
import { settings, save, onSettingsChange, refreshBound } from '../../settings.js';
import { currentFrequency, onFrequency, tuneTo, canTune, catEnabled } from '../../ptt.js';
import { formatFrequency } from '../../cat.js';
import { bandOf } from '../../log-format.js';
import { SAMPLE_RATE, decodeAudioFile, isListening, setWaterfallMarks, markWaterfallRow } from '../../audio.js';
import { sendAudio, sendTune, transmitting, stopTransmitting, onTxChange } from '../../transmit.js';
import { tonePcm } from '../../ops.js';
import { $, setStatus, setText, showHeaderState, openSetup } from '../../ui.js';
import { plural } from '../../i18n.js';
import {
  SLOT_MS, LATE_MS, TX_MIN_HZ, TX_MAX_HZ, BANDWIDTH_HZ, DIALS, POWERS, slotOf, slotStart, txStartOf, utcHm,
  dbmLabel, beaconMessages, nextTxSlot, gridDistance,
} from './wspr.js';
import { wsprPcm } from './signal.js';
import { SpotUploader, SPREAD_MS, slotBodies, uploadProblem } from './wsprnet.js';
import { BandHopper, TxTable, TUNE_SECONDS, COORDINATED, coordinatedDial, hopGate } from './hopping.js';

const MAX_ROWS = 400;

// ---------------------------------------------------------------- the worker
const worker = new Worker(new URL('./wspr-worker.js', import.meta.url), { type: 'module' });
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
  if (m.type === 'decoding') { $('wspr-count').textContent = `Decoding ${utcHm(slotStart(m.slot))}…`; return; }
  if (m.type === 'decodes') return onDecodes(m);
  const p = pending.get(m.id);
  if (!p) return;
  pending.delete(m.id);
  if (m.type === 'error') p.reject(new Error(m.message)); else p.resolve(m.result);
};
worker.onerror = (e) => {
  showHeaderState({ mode: 'wspr', ready: false, text: 'WSPR decoder failed' });
  setStatus('wspr-status', `The WSPR decoder (wasm/wspr.mjs) did not load: ${e.message || 'unknown error'}`, 'bad');
};

const correctedNow = () => Date.now() + settings.ft8ClockOffset * 1000;
const sendConfig = () => worker.postMessage({ type: 'config', dialHz: currentFrequency() || 0, depth: settings.wsprDepth, clockOffset: settings.ft8ClockOffset });

// ---------------------------------------------------------------- the decodes
// As WSJT-X lists them: UTC, dB, DT, frequency (dial + audio, MHz), drift, call, grid, dBm, and
// distance and bearing from our grid. Our own transmissions are listed too, in grey.
function addRow(cells, { mine = false, title = '' } = {}) {
  const tbody = $('wspr-list').tBodies[0];
  const tr = document.createElement('tr');
  if (mine) tr.classList.add('mine');
  if (title) tr.title = title;
  for (const c of cells) { const td = document.createElement('td'); td.textContent = c ?? ''; tr.append(td); }
  const wrap = $('wspr-list').parentElement;
  const atBottom = wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 30;
  tbody.append(tr);
  while (tbody.rows.length > MAX_ROWS) tbody.deleteRow(0);
  if (atBottom) wrap.scrollTop = wrap.scrollHeight;
}

function decodeRow(d, label) {
  const far = gridDistance(settings.grid, d.grid);
  const freq = d.freqMHz.toFixed(6);
  addRow([label, d.snr, d.dt.toFixed(1), freq, d.drift, d.call, d.grid, d.dbm, far ? far.km : '', far ? far.az : ''], {
    title: `${d.msg}: ${d.snr} dB, ${dbmLabel(d.dbm)}, heard at ${d.audioHz} Hz audio${far ? `, ${far.km} km at ${far.az}° from ${settings.grid.toUpperCase()}` : ''}`,
  });
}

function onDecodes({ slot, list, ms, dialHz, dialSteady }) {
  list.sort((a, b) => a.freqMHz - b.freqMHz);
  if (settings.wsprUpload) {
    if (dialSteady) queueUpload(slot, list, dialHz);
    else { netNote = `${utcHm(slotStart(slot))} not uploaded: the dial changed during the slot.`; showNet(); }
  }
  for (const d of list) decodeRow(d, utcHm(slotStart(slot)));
  $('wspr-count').textContent = `${list.length} decoded at ${utcHm(slotStart(slot))} in ${ms} ms`;
  if (list.length) $('wspr-list').tBodies[0].rows[$('wspr-list').tBodies[0].rows.length - list.length]?.classList.add('slot-start');
}

$('wspr-clear').onclick = () => { $('wspr-list').tBodies[0].textContent = ''; $('wspr-count').textContent = ''; };

// ---------------------------------------------------------------- the beacon
// txEnabled: transmit in about wsprTxPct% of slots (WSJT-X's Enable Tx, not saved: a reload never
// starts a transmitter by itself). nextTx: the slot planned for our next transmission, or null.
// "Transmit next slot" plans one for the very next slot, TX enabled or not.
let txEnabled = false;
let nextTx = null;
let turn = 0;              // which of the beacon's messages goes next (type 2 / type 3 in turn)
let scheduled = null;      // { slot, cancel() }
let active = false;

const beacon = () => beaconMessages(settings.callsign, settings.grid, settings.wsprDbm);
// The settings as used (a field may hold a half-typed number): TX in the window, a percentage.
const txHz = () => Math.round(Math.max(TX_MIN_HZ, Math.min(TX_MAX_HZ, settings.wsprTxHz || 1500)));
const txPct = () => Math.max(0, Math.min(100, Number(settings.wsprTxPct) || 0));

function plan(fromSlot) {
  // Hopping: WSJT-X's 2-hour TX tables; otherwise K1JT's random gaps (the same at 25% and under).
  nextTx = !txEnabled ? null : hopping() ? txTable.nextAfter(fromSlot, txPct()) : nextTxSlot(fromSlot, txPct());
  showTxState();
}

function enableTx(on) {
  txEnabled = on;
  scheduled?.cancel();
  plan(slotOf(correctedNow()));
}

function showTxState() {
  $('wspr-enable').textContent = txEnabled ? 'Disable TX' : 'Enable TX';
  $('wspr-enable').classList.toggle('active', txEnabled);
  $('wspr-enable').disabled = !txPct() && !txEnabled;
  const b = beacon(), el = $('wspr-msg');
  el.textContent = '';
  el.classList.toggle('bad', !!b.error);
  if (b.error) {
    el.append(b.error, ' ');
    const btn = Object.assign(document.createElement('button'), { type: 'button', className: 'secondary', textContent: 'Station setup' });
    btn.onclick = () => openSetup(/callsign/i.test(b.error) && !settings.callsign ? 'callsign' : 'grid');
    el.append(btn);
  } else {
    const [m1, m2] = b.messages, dbm = dbmLabel(settings.wsprDbm);   // one message, or two sent in turn
    el.textContent = m2 ? `Sends "${m1}" and "${m2}" (${dbm}) at ${txHz()} Hz audio, in turn.` : `Sends "${m1}" (${dbm}) at ${txHz()} Hz audio.`;
  }
  showPlan();
}

// The plan for this slot and the next, under the clock.
function showPlan() {
  const now = correctedNow(), s = slotOf(now);
  const thisSlot = transmitting() && scheduled?.slot === s ? 'transmitting' : (isListening() ? 'receiving' : 'not listening');
  const next = nextTx === s + 1 ? 'transmit' : 'receive';
  const h = hopping() ? hopFor(s + 1) : null;
  const now1 = utcHm(slotStart(s)), next1 = utcHm(slotStart(s + 1)), band = h && bandOf(h.dial);
  // Whole sentences, each in the dictionaries (setText shows them as one line).
  setText($('wspr-plan'), [
    thisSlot === 'transmitting' ? `This slot (${now1}): transmitting.` : thisSlot === 'receiving' ? `This slot (${now1}): receiving.` : `This slot (${now1}): not listening.`,
    next === 'transmit' ? (h ? ` Next (${next1}): transmit on ${band}.` : ` Next (${next1}): transmit.`) : (h ? ` Next (${next1}): receive on ${band}.` : ` Next (${next1}): receive.`),
    nextTx != null && nextTx > s + 1 ? ` Next transmission at ${utcHm(slotStart(nextTx))}.` : !txEnabled && nextTx == null ? (txPct() ? ' TX is off.' : ' Receive only (TX 0%).') : '',
  ]);
}

$('wspr-enable').onclick = () => enableTx(!txEnabled);
$('wspr-next').onclick = () => {
  const now = correctedNow(), s = slotOf(now);
  // This slot if its start is still ahead (or only just past), else the next.
  nextTx = now <= txStartOf(s) + LATE_MS - settings.pttLeadMs - 500 ? s : s + 1;
  showTxState();
};
$('wspr-halt').onclick = () => { enableTx(false); scheduled?.cancel(); stopTransmitting(); };
$('wspr-tune').onclick = () => sendTune();

// Each planned slot: encode the message, make the audio, and key up so it starts 1 s in.
function txTick() {
  if (!active || nextTx == null || scheduled || transmitting()) return;
  const now = correctedNow();
  const fireAt = txStartOf(nextTx) - settings.pttLeadMs;
  const wait = fireAt - now;
  if (wait < -LATE_MS) {   // missed it: browsers slow the timers of a tab in the background
    setStatus('wspr-status', `Missed the ${utcHm(slotStart(nextTx))} transmission: the browser held this tab back (keep it in front while beaconing).`, 'bad');
    plan(slotOf(now));
    return;
  }
  if (wait > 10000) return;   // prepared 10 s ahead, so a slowed timer still has time
  const b = beacon();
  if (b.error) {
    setStatus('wspr-status', `Not transmitting: ${b.error}`, 'bad');
    nextTx = null;
    if (txEnabled) plan(slotOf(now) + 1);
    return;
  }
  const slot = nextTx, text = b.messages[turn % b.messages.length], hz = txHz();
  let timer = null, cancelled = false;
  scheduled = { slot, cancel() { cancelled = true; clearTimeout(timer); scheduled = null; } };
  request({ type: 'encode', message: text }).then((symbols) => {
    if (cancelled) return;
    if (!symbols) throw new Error(`WSPR can't encode "${text}"`);
    const pcm = wsprPcm(symbols, hz, SAMPLE_RATE);
    timer = setTimeout(() => transmitIn(slot, text, hz, pcm), Math.max(0, fireAt - correctedNow()));
  }).catch((err) => {
    scheduled = null;
    setStatus('wspr-status', err.message, 'bad');
    enableTx(false);
  });
}

// While hopping, a slot transmits only if its hop was made and the radio reports the slot's dial
// right now (hopGate): otherwise the beacon would go out on the band before. The slot is skipped.
function hopProblem(slot) {
  if (!hopping()) return '';
  const why = hopGate(hopped, slot, currentFrequency()), at = utcHm(slotStart(slot));
  if (!why) return '';
  if (why === 'no-hop') return `Skipped the ${at} transmission: no band hop was made for it.`;
  const want = formatFrequency(hopped.dial);
  if (why === 'failed') return `Skipped the ${at} transmission: the hop to ${want} failed.`;
  const now = currentFrequency();
  if (!now) return `Skipped the ${at} transmission: the radio's frequency isn't known, and the slot is on ${want}.`;
  return `Skipped the ${at} transmission: the radio is on ${formatFrequency(now)}, not ${want}.`;
}

async function transmitIn(slot, text, hz, pcm) {
  try {
    const skip = hopProblem(slot);
    if (skip) { setStatus('wspr-status', skip, 'bad'); return; }
    const w = text.split(' ');   // call [grid] dBm
    addRow([utcHm(slotStart(slot)), 'TX', '', (((currentFrequency() || 0) + hz) / 1e6).toFixed(6), '', w[0], w.length === 3 ? w[1] : '', w.at(-1), '', ''],
      { mine: true, title: `Our beacon: ${text}` });
    turn++;
    await sendAudio({ pcm, seconds: pcm.length / SAMPLE_RATE, name: `"${text}"`, kind: 'wspr', mode: `${hz} Hz`, noWait: true, noId: true });
  } finally {
    scheduled = null;
    if (nextTx != null && nextTx > slot) showTxState();   // "Transmit next slot" pressed meanwhile
    else plan(slot);
  }
}

// ---------------------------------------------------------------- the waterfall
// WSPR's 200 Hz window (1400-1600 Hz) and our signal in it; a click in the window moves our TX there.
function showMarks() {
  if (!active) return;
  setWaterfallMarks([
    { hz: TX_MIN_HZ, bw: TX_MAX_HZ - TX_MIN_HZ, kind: 'wspr-window' },
    { hz: txHz() - BANDWIDTH_HZ / 2, bw: BANDWIDTH_HZ, kind: 'tx', label: `TX ${txHz()}` },
  ]);
}
function waterfallClick(hz) {
  if (hz < TX_MIN_HZ - 50 || hz > TX_MAX_HZ + 50) {
    setStatus('wspr-status', `WSPR transmits between ${TX_MIN_HZ} and ${TX_MAX_HZ} Hz audio (the shaded strip): click there.`);
    return;
  }
  save({ wsprTxHz: Math.round(Math.max(TX_MIN_HZ, Math.min(TX_MAX_HZ, hz))) });
  refreshBound('wsprTxHz');
}

// ---------------------------------------------------------------- WSPRnet
// "Upload spots": each decoded slot's spots (or, with none, a "listened" report) go from this
// browser to wsprnet.org, as WSJT-X sends them (wsprnet.js), 0-20 s after the decode. No relay:
// wsprnet.org allows no CORS, so the request goes 'no-cors' and its answer can't be read; the page
// says "sent", never "accepted". Live slots only (not recordings).
const appVersion = () => {
  const commit = document.getElementById('app-version')?.dataset.commit;
  return `EasyPal Next ${commit ? commit.slice(0, 7) : 'dev'}`;
};
const uploader = new SpotUploader({
  fetch: (url, init) => window.fetch(url, init),   // looked up each time (a test replaces it)
  online: () => window.navigator.onLine !== false,
  onChange: () => showNet(),
});
let netNote = '';   // why the last slot wasn't queued, if it wasn't
setInterval(() => { if (settings.wsprUpload) uploader.tick(); }, 1000);

function queueUpload(slot, list, dialHz) {
  const rx = { call: settings.callsign, grid: settings.grid, dialHz, txHz: txHz(), txPct: txEnabled ? txPct() : 0, dbm: settings.wsprDbm, version: appVersion() };
  const problem = uploadProblem(rx);
  netNote = problem ? `${utcHm(slotStart(slot))} not uploaded: ${problem}.` : '';
  if (!problem) uploader.add(slotStart(slot), slotBodies(slotStart(slot), list, rx), Math.random() * SPREAD_MS);
  showNet();
}

function showNet() {
  const el = $('wspr-net-status');
  const st = settings.wsprUpload ? uploader.state() : null;
  const problem = st && uploadProblem({ call: settings.callsign, grid: settings.grid, dialHz: currentFrequency() });
  const last = st?.last, when = last && utcHm(last.slotMs);
  const how = { sent: 'sent', accepted: 'accepted', rejected: 'refused' }[last?.result];
  // Whole sentences, each in the dictionaries (setText shows them as one line).
  setText(el, [
    !st ? '' : problem ? `WSPRnet: to upload, ${problem}.`
      : st.busy ? `WSPRnet: sending ${utcHm(st.next.slotMs)}…`
        : st.failures ? `WSPRnet: could not send (${st.error}); trying again at ${new Date(st.retryAt).toISOString().slice(11, 19)}.`
          : !last ? 'WSPRnet: each slot is sent once it is decoded.'
            : last.result === 'rejected' ? `WSPRnet: ${when} refused: ${last.reply}.`
              : last.stat ? (how === 'accepted' ? `WSPRnet: ${when} no decodes, listening report accepted.` : `WSPRnet: ${when} no decodes, listening report sent.`)
                : how === 'accepted' ? plural(last.spots, 'WSPRnet: {2} {1} spot accepted.', 'WSPRnet: {2} {1} spots accepted.', [last.spots, when])
                  : plural(last.spots, 'WSPRnet: {2} {1} spot sent.', 'WSPRnet: {2} {1} spots sent.', [last.spots, when]),
    st?.queued && !st.busy && plural(st.queued, ' {1} slot waiting.', ' {1} slots waiting.'),
    st?.dropped && ` ${st.dropped} dropped while offline.`,
    st && netNote && ` ${netNote}`,
    settings.wsprHop && !hopBands().length && ' Band hopping: pick the bands under More.',
  ]);
  el.title = settings.wsprUpload ? 'Sent: the request left this browser for wsprnet.org. The site doesn\'t let web pages read its answer, so whether it took the spots isn\'t known here; look yourself up on wsprnet.org to see them.' : '';
}
setInterval(() => { if (settings.wsprUpload && active) showNet(); }, 1000);

// ---------------------------------------------------------------- band hopping
// WSJT-X's band hopping (hopping.js): each slot's band by the coordinated schedule, or one of
// ours at random when that band isn't ours, chosen once per slot. The hop is made 115.5 s into the
// slot before, after it is decoded (114.5 s), so no slot's audio spans two bands. With CAT the
// radio is tuned; without, the page says which band to set (and doesn't record it as the dial
// until the band is picked under Band, so decodes and uploads keep the right frequency).
const HOP_AT_S = 115.5;
const hopper = new BandHopper();
const txTable = new TxTable();
let hopPlan = null;   // {slot, dial, coordinated}
let hopDone = null;   // the slot last hopped for
let hopped = null;    // the last hop made, {slot, dial, failed}: whether a hopping slot may transmit
function hopBands() { return (settings.wsprHopBands || []).filter((f) => DIALS.includes(f)); }
function hopping() { return !!settings.wsprHop && hopBands().length > 0; }
function hopFor(slot) {
  if (hopPlan?.slot !== slot) {
    const h = hopper.next(slotStart(slot), hopBands());
    hopPlan = h ? { slot, ...h } : null;
  }
  return hopPlan;
}

async function hop(slot) {
  const h = hopFor(slot);
  if (!h) return;
  const at = utcHm(slotStart(slot)), where = `${bandOf(h.dial)} (${formatFrequency(h.dial)})`;
  const made = hopped = { slot, dial: h.dial, failed: false };
  if (currentFrequency() === h.dial) return;
  if (!canTune()) {   // the band picked by hand under Band, in time, lets the slot transmit
    setStatus('wspr-status', `Band hopping: set the radio to ${where} USB for the ${at} slot, then pick it under Band.`, 'bad');
    return;
  }
  try {
    const got = await tuneTo(h.dial);
    if (got !== h.dial) { made.failed = true; setStatus('wspr-status', `Band hopping: the radio went to ${formatFrequency(got)}, not ${formatFrequency(h.dial)}.`, 'bad'); return; }
    setStatus('wspr-status', [`Hopped to ${where} for ${at}.`, !h.coordinated && ` The schedule's ${bandOf(coordinatedDial(slotStart(slot)))} isn't one of yours: picked at random.`], 'ok');
    if (settings.wsprHopTune && txEnabled && !transmitting()) {
      const pcm = tonePcm({ seconds: TUNE_SECONDS });
      sendAudio({ pcm, seconds: TUNE_SECONDS, name: 'tune-up after a hop', logName: '', kind: 'tune', noId: true, noWait: true, mode: '1500 Hz' });
    }
  } catch (err) {
    made.failed = true;
    setStatus('wspr-status', `Band hopping: could not tune the radio: ${err.message}`, 'bad');
  }
}

// The bands to hop on: a checkbox for each WSPR dial, saved as wsprHopBands.
function showHopBands() {
  const box = $('wspr-hop-bands'), on = new Set(hopBands());
  if (!box.children.length) {
    for (const f of DIALS) {
      const label = document.createElement('label');
      label.className = 'inline';
      label.title = COORDINATED.includes(f) ? `${formatFrequency(f)} USB, in the coordinated schedule`
        : `${formatFrequency(f)} USB: not in the coordinated schedule, used when the schedule's band isn't one of yours`;
      const cb = Object.assign(document.createElement('input'), { type: 'checkbox', value: String(f) });
      cb.onchange = () => save({ wsprHopBands: DIALS.filter((d) => box.querySelector(`input[value="${d}"]`).checked) });
      label.append(cb, ` ${bandOf(f)}`);
      box.append(label);
    }
  }
  for (const cb of box.querySelectorAll('input')) cb.checked = on.has(Number(cb.value));
}

// ---------------------------------------------------------------- band
// WSJT-X's WSPR dials. With CAT picking one tunes the radio; without, it records the dial set by
// hand. Moving to another band clears the list.
const mhz = (hz) => formatFrequency(hz).replace(' MHz', '');
function showBands() {
  const sel = $('wspr-band'), hz = currentFrequency();
  const known = DIALS.includes(hz);
  sel.textContent = '';
  const first = new Option(hz ? `${mhz(hz)} (not a WSPR dial)` : 'Pick…', '');
  first.hidden = known;
  sel.append(first, ...DIALS.map((f) => new Option(`${bandOf(f)} ${mhz(f)}`, String(f))));
  sel.value = known ? String(hz) : '';
  sel.title = catEnabled()
    ? 'WSPR dial frequencies (USB): picking one tunes the radio (CAT)'
    : 'WSPR dial frequencies (USB). No radio control (CAT) is set up, so this only records the dial for the decodes\' frequencies and the log: tune the radio to it by hand.';
}
$('wspr-band').onchange = async () => {
  const hz = Number($('wspr-band').value);
  if (!hz) return;
  try {
    const got = await tuneTo(hz);
    if (!canTune()) setStatus('wspr-status', `Dial set to ${formatFrequency(hz)}: tune the radio there by hand (no CAT).`);
    else if (got !== hz) setStatus('wspr-status', `The radio went to ${formatFrequency(got)}, not ${formatFrequency(hz)}.`, 'bad');
    else setStatus('wspr-status', `Radio on ${formatFrequency(got)}.`, 'ok');
  } catch (err) {
    setStatus('wspr-status', `Could not tune the radio: ${err.message}`, 'bad');
    showBands();
  }
};
onSettingsChange((c) => { if ('catRig' in c) showBands(); });
let lastBand = '';
onFrequency((hz) => {
  const band = bandOf(hz);
  if (band && lastBand && band !== lastBand && !hopping()) $('wspr-clear').click();   // hopping: one list for all bands
  if (band) lastBand = band;
  showBands();
  sendConfig();
});

// ---------------------------------------------------------------- the clock
let lastSlotTicked = null;
function clockTick() {
  if (!active) return;
  const now = correctedNow(), s = slotOf(now);
  if (s !== lastSlotTicked) {   // a line across the waterfall at each slot's start
    if (lastSlotTicked != null) markWaterfallRow(utcHm(slotStart(s)));
    lastSlotTicked = s;
  }
  const into = (now - slotStart(s)) / 1000;
  $('wspr-clock').textContent = new Date(now).toISOString().slice(11, 19);
  const idle = !isListening();
  $('wspr-panel').classList.toggle('idle', idle);
  $('wspr-idle').hidden = !idle;
  $('wspr-slot').value = into;
  $('wspr-slot').title = `${Math.floor(into)} s into the slot that began at ${utcHm(slotStart(s))} UTC; decoded 114 s in`;
  if (hopping() && into >= HOP_AT_S && hopDone !== s + 1) { hopDone = s + 1; hop(s + 1); }
  showPlan();
}
setInterval(clockTick, 250);
setInterval(txTick, 100);

// ---------------------------------------------------------------- a recording
$('wspr-file').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    setStatus('wspr-status', `Decoding ${file.name}…`);
    const samples = await decodeAudioFile(file);
    const pieces = await request({ type: 'decodeFile', samples });
    let n = 0;
    for (const { offset, list } of pieces) {
      for (const d of list.sort((a, b) => a.freqMHz - b.freqMHz)) decodeRow(d, `${file.name.replace(/\.[^.]*$/, '').slice(0, 14)} +${offset}s`);
      n += list.length;
    }
    setStatus('wspr-status', plural(pieces.length, '{2}: {3} decoded in {1} slot.', '{2}: {3} decoded in {1} slots.', [pieces.length, file.name, n]), n ? 'ok' : '');
  } catch (err) {
    setStatus('wspr-status', `${file.name}: ${err.message}`, 'bad');
  }
  e.target.value = '';
};
$('wspr-listen').onclick = () => { if (!isListening()) $('listen').click(); };   // the shell's button

onSettingsChange((c) => {
  if ('wsprDepth' in c || 'ft8ClockOffset' in c) sendConfig();
  if ('wsprTxPct' in c && txEnabled) plan(slotOf(correctedNow()));
  if (['callsign', 'grid', 'wsprDbm', 'wsprTxHz', 'wsprTxPct'].some((k) => k in c)) showTxState();
  if ('wsprTxHz' in c) showMarks();
  if (['wsprHop', 'wsprHopBands'].some((k) => k in c)) {
    hopPlan = null;
    if (txEnabled) plan(slotOf(correctedNow()));
    showHopBands();
  }
  if ('wsprUpload' in c && !settings.wsprUpload) uploader.clear();
  if (['wsprUpload', 'wsprHop', 'wsprHopBands', 'callsign', 'grid'].some((k) => k in c)) showNet();
});
onTxChange(() => showTxState());

// The power list: each dBm with the watts it stands for, as WSJT-X's.
$('wspr-dbm').append(...POWERS.map((p) => new Option(`${p} dBm · ${dbmLabel(p)}`, String(p))));

// ---------------------------------------------------------------- the mode
export default {
  id: 'wspr',
  name: 'WSPR',
  title: 'weak-signal beacons, WSJT-X compatible',
  logLabels: { tx: { wspr: 'WSPR beacon' } },
  txStatusId: 'wspr-tx-status',   // no Transmit panel: the transmitter's status shows in the beacon box
  init() {
    request({ type: 'ping' }).then(() => showHeaderState({ mode: 'wspr', ready: true, text: 'WSPR ready' }));
    refreshBound('wsprDbm');
    sendConfig();
    showTxState();
    showHopBands();
    showNet();
  },
  activate() {
    active = true;
    lastSlotTicked = null;
    sendConfig();
    $('wspr-slot').max = SLOT_MS / 1000;
    clockTick();
    showMarks();
    showBands();
    showTxState();
    showNet();
  },
  deactivate() {
    active = false;
    enableTx(false);
    nextTx = null;
    scheduled?.cancel();
    worker.postMessage({ type: 'stop' });
  },
  waterfallClick,
  waterfallHint: 'click in the shaded strip to transmit there',
  waterfallHelp: 'The radio\'s audio from 0 to 3 kHz; the shaded strip is WSPR\'s 200 Hz window, and the red mark your TX frequency (click in the strip to move it). A WSPR signal is a thin line about 6 Hz wide that lasts nearly 2 minutes; a line with the UTC time marks each slot\'s start.',
  // 200 rows a row each 600 ms: the waterfall holds one whole slot, between two slot lines.
  waterfallRowMs: SLOT_MS / 200,
  attachInput(port) { worker.postMessage({ type: 'rxPort' }, [port]); },
  signalPresent: () => false,   // the band is shared by the clock, not by waiting
  txActive(on) { worker.postMessage({ type: 'txActive', on }); },
};
