// EasyPal's digital repeater mode, on the page: the Repeater panel, and the repeater (repeater-core.js)
// wired to the modem, the transmitter, the received-files store and the station log.
//
// Any station can interrogate a repeater, ask for its directory and get a file from it. With
// "Act as a repeater" on, this station keeps the files it receives completely (marked in the
// received store, so the gallery and the repeater share them; size and age limits decide which are
// offered), answers those requests, answers BSRs for what it sent with a FIX by itself, and can
// send a beacon (its status as text, or a small picture: repeater-card.js). Nothing goes out by itself unless the repeater is on, and everything goes through
// sendAudio: the wait for a clear channel, the CW ID and the log. Not with hybrid sending, as in
// EasyPal. The on-air format is in repeater-format.js.
import { settings, save, addDefaults, onSettingsChange, refreshBound } from '../../settings.js';
import { allReceived, addSent } from '../../store.js';
import { SAMPLE_RATE, channel, isListening } from '../../audio.js';
import { sendAudio, transmitting, onTxChange } from '../../transmit.js';
import { log, addLogLabels } from '../../log.js';
import { $, setStatus, setText, sleep } from '../../ui.js';
import { plural } from '../../i18n.js';
import { renderPicture } from '../../picture.js';
import { encode, encodeJp2, txOptions, modeName, state } from './modem.js';
import {
  COMMANDS, encodeRequest, encodeStatus, parseRepeaterFile, isRepeaterName, keepForRepeater, beaconMinutes, exclusive, refusal,
} from './repeater-format.js';
import { RepeaterCore } from './repeater-core.js';
import {
  beaconCard, stampPicture, beaconPictureName, beaconBytes, isBeaconPicture, CARD_WIDTH, MAX_BEACON_PICTURES,
} from './repeater-card.js';

addDefaults({
  rptrOn: false,          // act as a repeater
  rptrMaxAgeDays: 7,      // offer files received in the last … days
  rptrMaxMB: 10,          // …and at most this much of them, newest first
  rptrMaxFiles: 30,
  rptrMaxSeconds: 600,    // a file longer than this on air is not sent (EasyPal's repeater limit)
  rptrBeacon: false,      // send the repeater's status every rptrBeaconMin minutes when the channel is clear
  rptrBeaconMin: 30,      // 10-60
  rptrBeaconPic: 'text',  // what the beacon sends: text (its status) | card (a picture drawn with its call) | pictures (the user's, in turn)
  rptrBeaconKB: 3,        // the beacon picture's size, 1-8 KB (JPEG 2000), which sets its airtime
  rptrBeaconPics: [],     // the user's beacon pictures: [{ name, url }] (a JPEG data URL, longer side 320)
  rptrBeaconNext: 0,      // which of them goes next
  rptrBanned: '',         // callsigns it ignores (EasyPal's banned callsigns); K1* matches K1…
  rptrAllowed: '',        // if set, only these may use it
  rptrControl: '',        // callsigns that may pause it or switch its beacon over the air
  rptrTarget: '',         // the repeater to ask (blank: any)
  rptrLastDir: null,      // the last directory heard: { from, time, files, text, foreign }
});

addLogLabels({
  rx: { rptrreq: 'Repeater request:', rptrstatus: 'Repeater status', rptrdir: 'Repeater directory' },
  tx: { rptrreq: 'Repeater request:', rptrstatus: 'Repeater', rptrbeacon: 'Repeater', rptrdir: 'Repeater', rptrfile: 'Repeater sent', rptrerr: 'Repeater could not answer' },
});

// ---------------------------------------------------------------- the panel
const panel = $('repeater-panel');
panel.innerHTML = `
  <summary><h2>Repeater</h2><span id="rptr-summary" class="hint">EasyPal's digital repeater: a station that keeps pictures and files and sends them on request.</span></summary>
  <div class="row">
    <label title="The repeater to ask, as its callsign. Blank: any repeater that hears you answers" class="inline">Repeater
      <input id="rptr-target" data-setting="rptrTarget" placeholder="any" size="10" spellcheck="false" autocomplete="off"></label>
    <button title="Ask the repeater for its status" id="rptr-ping" class="needs-tx">Interrogate</button>
    <button title="Ask the repeater for the list of files it holds" id="rptr-dir" class="needs-tx">Directory</button>
    <span id="rptr-user-status" class="status grow"></span>
  </div>
  <div id="rptr-heard" class="rptr-list"></div>
  <div id="rptr-files" class="rptr-list"></div>
  <details class="more" id="rptr-own-box">
    <summary>Be a repeater</summary>
    <label title="Keep the files received completely and answer interrogate, directory and file requests heard on the air. Not together with hybrid sending" class="inline">
      <input type="checkbox" id="rptr-on" data-setting="rptrOn"> Act as a repeater: keep files received, and answer requests on the air by itself</label>
    <p id="rptr-note" class="status"></p>
    <div class="grid">
      <label title="Files received in the last … days are offered">Offer files from the last … days <input type="number" min="1" max="90" data-setting="rptrMaxAgeDays"></label>
      <label title="The newest files that fit in this many megabytes are offered">Up to … MB <input type="number" min="1" max="500" data-setting="rptrMaxMB"></label>
      <label title="At most this many files are offered">Up to … files <input type="number" min="1" max="200" data-setting="rptrMaxFiles"></label>
      <label title="A file that would take longer than this on air is not sent (EasyPal's limit was 600 s)">Longest send, seconds <input type="number" min="30" max="1800" data-setting="rptrMaxSeconds"></label>
    </div>
    <label title="Send the repeater's status, with its callsign, every 10-60 minutes when the channel is clear" class="inline">
      <input type="checkbox" data-setting="rptrBeacon"> Beacon every <input type="number" min="10" max="60" data-setting="rptrBeaconMin" class="small" aria-label="Beacon every, minutes"> minutes when the channel is clear</label>
    <div class="row">
      <label title="A picture beacon is a small JPEG 2000 picture sent instead of the text status, as EasyPal repeaters could send pictures. Any HamDRM station shows it in its gallery" class="inline">Beacon sends
        <select data-setting="rptrBeaconPic">
          <option value="text">its status as text</option>
          <option value="card">a picture: a card with its callsign</option>
          <option value="pictures">a picture: my pictures, in turn</option>
        </select></label>
      <label title="The beacon picture's size: a bigger picture looks better but takes longer on air" class="inline">Picture up to
        <input type="number" min="1" max="8" data-setting="rptrBeaconKB" class="small"> KB</label>
    </div>
    <div class="row" id="rptr-pics-row" hidden>
      <button type="button" class="secondary" id="rptr-pic-add" title="Pictures for the beacon, sent one after another (at most 4; scaled to 320 pixels)">Add pictures…</button>
      <input type="file" id="rptr-pic-file" accept="image/*" multiple hidden aria-label="Add pictures…">
      <span id="rptr-pic-list" class="grow"></span>
    </div>
    <div class="row" id="rptr-beacon-show">
      <canvas id="rptr-beacon-preview" role="img" aria-label="Beacon preview" width="320" height="160" style="max-width: 100%; height: auto" hidden></canvas>
      <span id="rptr-beacon-air" class="hint grow"></span>
    </div>
    <div class="grid">
      <label title="Callsigns the repeater ignores, and whose files it doesn't keep. K1* matches every call starting K1">Banned callsigns <input data-setting="rptrBanned" placeholder="none" spellcheck="false" autocomplete="off"></label>
      <label title="If set, only these callsigns may use the repeater">Only these callsigns <input data-setting="rptrAllowed" placeholder="anyone" spellcheck="false" autocomplete="off"></label>
      <label title="Callsigns that may pause and resume the repeater, or switch its beacon, over the air">Remote control from <input data-setting="rptrControl" placeholder="nobody" spellcheck="false" autocomplete="off"></label>
    </div>
    <p id="rptr-own" class="status"></p>
  </details>`;

const target = () => settings.rptrTarget.trim().toUpperCase();
const utc = (ms) => new Date(ms).toISOString().slice(11, 16) + 'Z';
const kb = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

// ---------------------------------------------------------------- asking a repeater
async function sendRequest(cmd, { to = target(), file = '', control = '' } = {}) {
  if (transmitting()) return;
  const what = cmd === 'get' ? `get ${file}` : COMMANDS[cmd];
  try {
    const r = encodeRequest({ cmd, from: settings.callsign || 'N0CALL', to, file, control });
    const opts = { ...txOptions(), reedSolomon: 0 };
    const { pcm } = await encode(r.bytes, r.name, opts);
    setStatus('rptr-user-status', `Sending the ${COMMANDS[cmd]} request to ${to || 'any repeater'}…`);
    const ok = await sendAudio({ pcm, seconds: pcm.length / SAMPLE_RATE, name: `repeater request (${what})`, logName: `${what} to ${to || 'any repeater'}`, kind: 'rptrreq', mode: modeName(opts) });
    setStatus('rptr-user-status', ok ? `Asked ${to || 'any repeater'} for ${cmd === 'get' ? file : `its ${COMMANDS[cmd]}`}: the answer shows here.` : '');
  } catch (err) {
    setStatus('rptr-user-status', `Could not send the request: ${err.message}`, 'bad');
  }
}
$('rptr-ping').onclick = () => sendRequest('ping');
$('rptr-dir').onclick = () => sendRequest('dir');

const heard = [];   // statuses heard lately, newest first: { from, time, status }
function renderHeard() {
  const box = $('rptr-heard');
  box.innerHTML = '';
  for (const h of heard) {
    const row = document.createElement('div');
    row.className = 'rptr-row';
    const use = Object.assign(document.createElement('button'), { type: 'button', className: 'secondary small-btn', textContent: 'Use', title: `Ask ${h.from} from now on` });
    use.onclick = () => { save({ rptrTarget: h.from }); refreshBound('rptrTarget'); };
    if (h.picture) {
      const line = document.createElement('span');
      setText(line, [` ${utc(h.time)}: a picture beacon (in the gallery) `]);
      row.append(Object.assign(document.createElement('b'), { textContent: h.from }), line, use);
      box.append(row);
      continue;
    }
    const s = h.status;
    // Phrases, one text node each, so each is found in the dictionaries; the station's own info as sent.
    const line = document.createElement('span');
    setText(line, [plural(s.files, ' {2}: {3}, {1} file', ' {2}: {3}, {1} files', [s.files, utc(h.time), s.state]),
      s.beaconMin && `, beacon ${s.beaconMin} min`, s.mode && `, sends in ${s.mode}`,
      !s.to || s.to === '*' ? ' (beacon)' : s.snr != null ? ` (for ${s.to}, heard at ${s.snr} dB)` : ` (for ${s.to})`,
      s.info && `. ${s.info}`, ' ']);
    row.append(Object.assign(document.createElement('b'), { textContent: h.from }), line, use);
    box.append(row);
  }
}

function renderDirectory() {
  const box = $('rptr-files');
  box.innerHTML = '';
  const d = settings.rptrLastDir;
  if (!d) return;
  const from = d.from || '?', when = new Date(d.time).toISOString().slice(0, 16).replace('T', ' ');
  box.append(Object.assign(document.createElement('div'), { className: 'hint', textContent: d.foreign ? `Directory of ${from}, ${when}Z (an older repeater's format, shown as sent)`
      : plural(d.files.length, 'Directory of {2}, {3}Z: {1} file', 'Directory of {2}, {3}Z: {1} files', [d.files.length, from, when]) }));
  if (d.foreign) {
    box.append(Object.assign(document.createElement('pre'), { className: 'rptr-text', textContent: d.text }));
    return;
  }
  for (const f of d.files) {
    const row = document.createElement('div');
    row.className = 'rptr-row';
    const get = Object.assign(document.createElement('button'), { type: 'button', className: 'needs-tx small-btn', textContent: 'Get', title: `Ask ${d.from} to send ${f.name}`, disabled: transmitting() });
    get.onclick = () => sendRequest('get', { to: d.from, file: f.name });
    row.append(get, ' ', Object.assign(document.createElement('b'), { textContent: f.name }),
      ` ${kb(f.size)} · de ${f.callsign || '?'}${f.time ? ` · ${new Date(f.time).toISOString().slice(0, 16).replace('T', ' ')}Z` : ''}`);
    box.append(row);
  }
}

// ---------------------------------------------------------------- being a repeater
const core = new RepeaterCore({
  settings, now: () => Date.now(), sleep, random: Math.random,
  files: () => allReceived(),
  async encode(bytes, name, { text }) {
    const opts = { ...txOptions(), ...(text ? { reedSolomon: 0 } : {}) };
    const { pcm, transportId } = await encode(bytes, name, opts);
    return { pcm, seconds: pcm.length / SAMPLE_RATE, transportId, opts };
  },
  async send(item) {
    const ok = await sendAudio(item);
    // Kept like any file sent, so a BSR for it is answered with a FIX.
    if (ok && item.kind === 'rptrfile') {
      addSent({ transportId: item.transportId, name: item.fileName, bytes: item.bytes, opts: item.opts, time: Date.now(), repeater: true })
        .catch((err) => console.warn('not kept for FIX:', err));
    }
    showOwn();
    return ok;
  },
  transmitting,
  busy: () => transmitting() || (isListening() && channel.busy(performance.now())),
  modeName: (opts) => modeName(opts || txOptions()),
  save, log,
  beaconPicture,
});

// ---------------------------------------------------------------- the picture beacon
// The next of the user's beacon pictures, with the band giving the callsign and time. -> RGBA, or null.
async function userPicture(call, date, { advance = true } = {}) {
  const pics = settings.rptrBeaconPics || [];
  if (!pics.length) return null;
  const i = (Number(settings.rptrBeaconNext) || 0) % pics.length;
  if (advance) save({ rptrBeaconNext: (i + 1) % pics.length });
  const bmp = await createImageBitmap(await (await fetch(pics[i].url)).blob());
  const canvas = renderPicture(bmp, { maxSide: CARD_WIDTH });
  bmp.close();
  const img = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  return stampPicture(img, { call, date });
}

// The beacon picture as RGBA (no encoding): the card, or the user's next picture.
const beaconImage = ({ kind, call, date, files, state: st, advance }) =>
  (kind === 'pictures' ? userPicture(call, date, { advance }) : Promise.resolve(beaconCard({ call, date, files, state: st })));

// For the core: the picture as a .jp2 file, in the size the settings ask for.
async function beaconPicture(info) {
  const img = await beaconImage(info);
  if (!img) return null;
  const bytes = await encodeJp2(img.data, img.width, img.height, beaconBytes(settings.rptrBeaconKB));
  return { name: beaconPictureName(info.date), bytes };
}

// Show what the beacon will look like and how long it takes on air, in the station's TX mode.
let airRun = 0;
async function showBeacon() {
  const run = ++airRun;
  const kind = settings.rptrBeaconPic || 'text';
  $('rptr-pics-row').hidden = kind !== 'pictures';
  renderPictureList();
  const preview = $('rptr-beacon-preview');
  if (!state.ready || !$('rptr-own-box').open) return;
  const opts = { ...txOptions(), reedSolomon: 0 }, mode = modeName(opts), date = new Date(), call = settings.callsign || 'N0CALL';
  const limit = Number(settings.rptrMaxSeconds) || 600;
  try {
    const text = encodeStatus({ from: call, files: own.files, beaconMin: beaconMinutes(settings.rptrBeaconMin), mode, date });
    const textSec = (await encode(text.bytes, text.name, opts)).pcm.length / SAMPLE_RATE;
    if (run !== airRun) return;
    const img = kind === 'text' ? null : await beaconImage({ kind, call, date, files: own.files, state: 'on', advance: false });
    if (!img) {
      preview.hidden = true;
      setStatus('rptr-beacon-air', [kind === 'pictures' ? 'No pictures chosen yet: the beacon sends its status as text.' : '',
        `The text status takes about ${Math.round(textSec)} s on air in ${mode}.`]);
      return;
    }
    const bytes = await encodeJp2(img.data, img.width, img.height, beaconBytes(settings.rptrBeaconKB));
    const sec = (await encode(bytes, beaconPictureName(date), opts)).pcm.length / SAMPLE_RATE;
    if (run !== airRun) return;
    preview.width = img.width; preview.height = img.height;
    preview.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
    preview.hidden = false;
    setStatus('rptr-beacon-air', [
      `The beacon picture: ${img.width}×${img.height}, ${(bytes.length / 1024).toFixed(1)} KB, about ${Math.round(sec)} s on air in ${mode} (the text status: about ${Math.round(textSec)} s).`,
      sec > limit ? ` Longer than the longest send (${limit} s): the text status goes instead.` : '',
    ], sec > limit ? 'bad' : '');
  } catch (err) {
    if (run === airRun) setStatus('rptr-beacon-air', `Could not make the beacon picture: ${err.message}`, 'bad');
  }
}
let airTimer = 0;
const showBeaconSoon = () => { clearTimeout(airTimer); airTimer = setTimeout(showBeacon, 300); };
$('rptr-own-box').addEventListener('toggle', showBeaconSoon);

function renderPictureList() {
  const box = $('rptr-pic-list');
  box.innerHTML = '';
  (settings.rptrBeaconPics || []).forEach((p, i) => {
    const x = Object.assign(document.createElement('button'), { type: 'button', className: 'secondary small-btn', textContent: '×', title: `Remove ${p.name}` });
    x.setAttribute('aria-label', x.title);
    x.onclick = () => save({ rptrBeaconPics: settings.rptrBeaconPics.filter((_, j) => j !== i), rptrBeaconNext: 0 });
    box.append(Object.assign(document.createElement('span'), { textContent: ` ${p.name} ` }), x);
  });
  $('rptr-pic-add').disabled = (settings.rptrBeaconPics || []).length >= MAX_BEACON_PICTURES;
}

$('rptr-pic-add').onclick = () => $('rptr-pic-file').click();
$('rptr-pic-file').onchange = async (e) => {
  const pics = [...(settings.rptrBeaconPics || [])];
  try {
    for (const file of [...e.target.files].slice(0, MAX_BEACON_PICTURES - pics.length)) {
      const bmp = await createImageBitmap(file);
      const canvas = renderPicture(bmp, { maxSide: CARD_WIDTH });
      bmp.close();
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
      const url = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = () => reject(r.error);
        r.readAsDataURL(blob);
      });
      pics.push({ name: file.name, url });
    }
    save({ rptrBeaconPics: pics });
  } catch (err) {
    setStatus('rptr-beacon-air', `Could not use that picture: ${err.message}`, 'bad');
  }
  e.target.value = '';
};

let own = { files: 0, bytes: 0 };
async function showOwn() {
  try {
    const files = await core.offered();
    own = { files: files.length, bytes: files.reduce((n, f) => n + f.size, 0) };
  } catch { /* the store is busy: next time */ }
  const on = settings.rptrOn;
  const why = on && (!settings.callsign || !isListening());
  // Whole phrases, each in the dictionaries (setStatus shows them as one line).
  const n = own.files, size = kb(own.bytes);
  const note = core.beaconNote;
  setStatus('rptr-own', !on ? 'Off.' : [
    core.paused ? plural(n, 'On, paused by remote control: offering {1} file ({2})', 'On, paused by remote control: offering {1} files ({2})', [n, size])
      : plural(n, 'On: offering {1} file ({2})', 'On: offering {1} files ({2})', [n, size]),
    settings.rptrBeacon && (settings.rptrBeaconPic === 'text' ? `, beacon every ${beaconMinutes(settings.rptrBeaconMin)} min`
      : `, picture beacon every ${beaconMinutes(settings.rptrBeaconMin)} min`), '.',
    // Why the last beacon was the text status when a picture was asked for.
    note?.why === 'none' && ' The last beacon was the text status: no pictures chosen for it.',
    note?.why === 'long' && ` The last beacon was the text status: its picture would take ${note.seconds} s, over the ${note.limit} s limit.`,
    note?.why === 'failed' && ` The last beacon was the text status: the picture could not be made (${note.error}).`,
    !settings.callsign ? ' Set your callsign in Station setup: the repeater answers nothing without it.'
      : !isListening() ? ' Start listening, or it hears no requests.' : '',
  ], why ? 'bad' : on ? 'ok' : '');
  $('rptr-summary').textContent = !on ? 'EasyPal\'s digital repeater: a station that keeps pictures and files and sends them on request.'
    : core.paused ? plural(n, 'Repeater ON: {1} file offered, paused.', 'Repeater ON: {1} files offered, paused.')
      : plural(n, 'Repeater ON: {1} file offered.', 'Repeater ON: {1} files offered.');
  $('rptr-summary').classList.toggle('ok', on);
}

// Beacon: look every 5 s. The core waits for a clear channel and for any transmission to end.
setInterval(() => { if (core.tick()) showOwn(); }, 5000);
setInterval(showOwn, 60000);

onSettingsChange((changes) => {
  const x = exclusive(changes, settings);
  if (x) {
    save(x.off);
    for (const k of Object.keys(x.off)) refreshBound(k);
    setStatus('rptr-note', x.note);
    setStatus('tx-status', x.note);
  }
  if (changes.rptrOn) core.restart();
  if (['rptrOn', 'rptrBeacon', 'rptrBeaconMin', 'rptrBeaconPic', 'rptrMaxAgeDays', 'rptrMaxMB', 'rptrMaxFiles', 'callsign'].some((k) => k in changes)) showOwn();
  if (['rptrBeaconPic', 'rptrBeaconKB', 'rptrBeaconPics', 'rptrBeaconMin', 'rptrMaxSeconds', 'callsign', 'mode', 'qam', 'bandwidth', 'interleave'].some((k) => k in changes)) showBeaconSoon();
  if ('rptrLastDir' in changes) renderDirectory();
});
onTxChange(() => { for (const b of $('rptr-files').querySelectorAll('button')) b.disabled = transmitting(); });

// ---------------------------------------------------------------- the hooks index.js and bsr.js call
// A file received: if it is repeater traffic, deal with it here and return true (it is not shown as
// a file or a message). ctx: { snr, source } (state.source: only requests heard on the air are answered).
export function repeaterHears(msg, { snr = null, source = 'air' } = {}) {
  if (isBeaconPicture(msg.name)) {
    // A repeater's picture beacon: listed here, and shown in the gallery like any picture.
    if (source !== 'selftest' && msg.callsign) {
      heard.unshift({ from: msg.callsign.toUpperCase(), time: Date.now(), picture: true });
      heard.splice(5);
      renderHeard();
    }
    return false;
  }
  if (!isRepeaterName(msg.name)) return false;
  const p = parseRepeaterFile(msg.name, msg.data, msg.callsign);
  if (!p) return false;
  if (source === 'selftest') return true;
  if (p.type === 'request') {
    if (source === 'air' && settings.rptrOn) core.onRequest(p, { snr }).then(showOwn);
    return true;
  }
  const note = source === 'air' ? '' : source === 'recording' ? 'from a recording' : 'replayed';
  if (p.type === 'status') {
    heard.unshift({ from: p.from, time: Date.now(), status: p });
    heard.splice(5);
    renderHeard();
    log({ dir: 'rx', kind: 'rptrstatus', callsign: p.from, name: p.to === '*' ? 'beacon' : `for ${p.to}`, snr, note: [p.text, note].filter(Boolean).join(' · ') });
    if (p.to !== '*') setStatus('rptr-user-status', `${p.from} answered: ${p.text}`, 'ok');
  } else {
    save({ rptrLastDir: { from: p.from, time: Date.now(), files: p.files, text: p.foreign ? p.text.slice(0, 4000) : '', foreign: !!p.foreign } });
    log({ dir: 'rx', kind: 'rptrdir', callsign: p.from, name: p.foreign ? msg.name : `${p.files.length} files`, snr, note });
    setStatus('rptr-user-status', `Directory from ${p.from}: click Get by a file to ask for it.`, 'ok');
    $('rptr-files').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  $('repeater-panel').open = true;
  return true;
}

// Keep a file just received for the repeater? (Marks its gallery record.)
export const repeaterKeeps = (msg) => settings.rptrOn && (msg.source || state.source) === 'air' &&
  keepForRepeater(msg.name, msg.callsign, { banned: settings.rptrBanned, allowed: settings.rptrAllowed });
export const repeaterStored = () => { if (settings.rptrOn) showOwn(); };

// A BSR for a file the repeater sent: answer it with a FIX by itself, once the transmitter is free.
export function repeaterFix(sent, callsign, sendFix) {
  if (!settings.rptrOn || !sent?.repeater || core.paused || refusal(callsign, { banned: settings.rptrBanned, allowed: settings.rptrAllowed })) return false;
  (async () => {
    await sleep(1000 + Math.random() * 3000);
    while (transmitting()) await sleep(1000);
    await sendFix();
  })();
  return true;
}

renderDirectory();
showOwn();
showBeacon();
