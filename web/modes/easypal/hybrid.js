// EasyPal's hybrid mode. The picture goes to an FTP server and the radio sends only where to
// fetch it. Browsers can't speak FTP, so a relay does: the page's own server (serve.mjs) or one
// on this computer (easypal-relay.mjs), for the page on a static host such as easypal.org.
import { settings, save, onSettingsChange } from '../../settings.js';
import { hybridSender, announcedServer } from './hybrid-format.js';
import { sendAudio } from '../../transmit.js';
import { log } from '../../log.js';
import { $, setStatus } from '../../ui.js';
import { worker } from './modem.js';

// The picture goes to an FTP server and the radio sends only where to fetch it. Browsers can't
// speak FTP, so the page asks the server it came from (serve.mjs, hybrid-relay.mjs) to do it.
// EasyPal's "TX with received server": send through the server of the last hybrid picture we
// fetched, so a station without a server of its own can still answer in hybrid.
const viaReceived = () => settings.hybridVia === 'received';
export const hybridConfigured = () => viaReceived() ? !!settings.hybridLast?.host : !!settings.hybridHost.trim();
// EasyPal's "Ignore Hybrid pics in normal mode": fetch only while hybrid sending is on.
export const hybridRxOn = () => settings.hybridRx && (!settings.hybridRxOnlyHybrid || settings.txHybrid);
// The callsign goes into FTP file names, where "/" (as in N0CALL/P) would be a directory.
export const fileSafe = (call) => call.replace(/[^A-Za-z0-9]/g, '-');
const myServer = () => ({
  host: settings.hybridHost.trim(), port: 21, user: settings.hybridUser,
  password: settings.hybridPassword, directory: settings.hybridDir.trim().replace(/^\/+|\/+$/g, ''),
});
export const hybridServer = () => viaReceived() ? announcedServer(settings.hybridLast || {}) : myServer();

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

// Returns true once the announcement went out in full.
export async function transmitHybrid(p) {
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
  return true;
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
export async function fetchHybrid(req) {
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

export function showHybridVia() {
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


// Hybrid announcements are acted on only while hybrid receive is on.
const tellWorker = () => worker.postMessage({ type: 'hybrid', enabled: hybridRxOn() });
onSettingsChange((changes) => {
  if (['hybridRx', 'hybridRxOnlyHybrid', 'txHybrid'].some((k) => k in changes)) tellWorker();
  if (['txHybrid', 'hybridVia', 'hybridLast'].some((k) => k in changes)) showHybridVia();
});
export function initHybrid() {
  tellWorker();
  showHybridVia();
}
