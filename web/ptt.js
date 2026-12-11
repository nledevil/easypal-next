// The radio connection: push-to-talk and CAT (frequency readout).
// PTT methods:
//   none - nothing is keyed (play the audio into a WAV recorder, or key the radio by hand)
//   vox  - the radio keys itself on audio; nothing to do here
//   rts / dtr - a serial port line (USB interface or the radio's own USB serial port)
//   cat  - a CAT command (see cat.js), on the port chosen for radio control
// Serial goes through Web Serial: Chrome or Edge on a desktop OS, on https or localhost.
import { settings, save } from './settings.js';
import { CatLink, PROTOCOLS } from './cat.js';

let port = null;
let link = null;      // CatLink when a CAT protocol is chosen and the port is open
// keyed: the radio may be transmitting. Set before PTT on is sent (it may get out even if the call
// fails), cleared only once PTT off went out without an error. keyedVia: how it was keyed (method,
// port, link), so it is released the same way even if the settings or the port changed since.
// stuck: the error of a PTT off that failed; while set, the radio may still be on the air, the page
// says so loudly, retries, and refuses to key again (issue #24).
let keyed = false;
let keyedVia = null;
let keying = null;    // a PTT on in progress
let releasing = null; // a PTT off in progress
let stuck = null;
let retryTimer = null;
let retries = 0;
const pttListeners = new Set();
// How long a PTT command may take before it counts as failed (a serial write that never ends).
export const pttLimits = { commandMs: 2000, retryMs: [1000, 2000, 4000, 5000] };
let pollTimer = null;
let pollGen = 0;      // a poll still in flight from an older link must not start a new loop
const freqListeners = new Set();
let lastFreq = 0;

export const serialSupported = 'serial' in navigator;
export const catProtocols = PROTOCOLS;

export function portInfo() {
  if (!port) return null;
  const i = port.getInfo();
  return i.usbVendorId ? `USB ${hex(i.usbVendorId)}:${hex(i.usbProductId)}` : 'serial port';
}
const hex = (n) => n.toString(16).padStart(4, '0');

export const catEnabled = () => settings.catRig !== 'none' && !!PROTOCOLS[settings.catRig];
export const needsPort = () => settings.pttMethod === 'rts' || settings.pttMethod === 'dtr' || settings.pttMethod === 'cat' || catEnabled();

// Asks the user to pick a port (needs a click) and opens it with PTT off.
export async function choosePort() {
  if (!serialSupported) throw new Error('This browser has no Web Serial (use Chrome or Edge).');
  const p = await navigator.serial.requestPort();
  await releaseBeforeChange();
  await closePort();
  await openPort(p);
  return portInfo();
}

// Reopens a port the user already granted on an earlier visit, without asking.
export async function restorePort() {
  if (!serialSupported) return null;
  const ports = await navigator.serial.getPorts();
  if (ports.length !== 1) return null;   // ambiguous: let the user choose
  try {
    await openPort(ports[0]);
    return portInfo();
  } catch {
    return null;   // in use by another program or tab
  }
}

// Settings changed (baud, protocol, address): reopen the same port with them.
// While keyed, the radio is released first, the way it was keyed (the old method and link): if
// that fails, the port stays as it is, so the retries can still reach the radio.
export async function reconfigure() {
  await releaseBeforeChange();
  if (!port) return;
  const p = port;
  await closePort();
  if (needsPort()) await openPort(p);
}

async function releaseBeforeChange() {
  if (!keyed || !canRelease()) return;   // the old port is gone: a new one is how to reach the radio again
  try {
    await releasePtt();
  } catch (err) {
    throw new Error(`PTT may still be on (${err.message}), so the radio connection was not changed.`, { cause: err });
  }
}

async function openPort(p) {
  await p.open({ baudRate: settings.pttBaud || 9600 });
  // Many systems raise RTS and DTR when a port opens, which would key some radios. Drop them now.
  await p.setSignals({ requestToSend: false, dataTerminalReady: false });
  port = p;
  // Unplugged: nothing can be sent to it now. If it was keyed through it, the page keeps saying PTT
  // may still be on (an interface in the radio may hold the line) until the radio is reached again.
  port.addEventListener?.('disconnect', () => {
    if (port !== p) return;
    stopPolling(); link = null; port = null;
    if (keyed && keyedVia?.port === p) setStuck(new Error('the radio\'s port was unplugged'));
    setFrequency(settings.dialHz || 0);
  });
  if (catEnabled()) {
    link = new CatLink(port, settings.catRig, { civAddress: settings.civAddress });
    link.onFrequency = setFrequency;
    startPolling();
  }
  // Still keyed from before (the port went away, or was closed): release through the new link.
  if (stuck && (keyedVia?.method === 'cat' ? link : true)) {
    keyedVia = { ...keyedVia, port, link: keyedVia?.method === 'cat' ? link : null };
    releasePtt().catch(() => {});
  }
}

async function closePort() {
  stopPolling();
  if (link) { await link.close(); link = null; }
  if (!port) return;
  try { await port.setSignals({ requestToSend: false, dataTerminalReady: false }); } catch {}
  try { await port.close(); } catch {}
  port = null;
  setFrequency(settings.dialHz || 0);
}

// PTT on or off. On is refused while a release failed (stuck). Off releases the way it was keyed.
export async function setPtt(on) {
  if (!on) return releasePtt();
  if (stuck) throw new Error(`PTT may still be on (${stuck.message}): not keying again until it is released.`);
  if (releasing) await releasing.catch(() => {});
  const m = settings.pttMethod;
  if (m === 'none' || m === 'vox') { keyed = true; keyedVia = { method: m }; changed(); return; }
  if (!port) throw new Error('PTT: no serial port chosen. Pick one in Station setup.');
  if (m === 'cat' && !link) throw new Error('PTT by CAT: choose the radio type under Radio control.');
  keyed = true;
  keyedVia = { method: m, port, link: m === 'cat' ? link : null };
  changed();
  const p = keying = hardware(keyedVia, true);
  try { await p; } finally { if (keying === p) keying = null; }
}

// Sends PTT off the way the radio was keyed. Resolves when the radio was told; rejects (and keeps
// retrying in the background, with the page showing PTT may still be on) when it could not be.
export function releasePtt() {
  if (!keyed) return Promise.resolve();
  if (!releasing) {
    releasing = doRelease().finally(() => { releasing = null; });
  }
  return releasing;
}

async function doRelease() {
  if (keying) await keying.catch(() => {});   // a CAT PTT on still queued is dropped by the off (cat.js)
  const via = keyedVia || { method: 'none' };
  try {
    if (via.method === 'none' || via.method === 'vox') {
      // nothing was keyed by the page
    } else if (!via.port || (via.method === 'cat' && !via.link)) {
      throw new Error('the radio\'s port is closed');
    } else {
      await hardware(via, false);
    }
  } catch (err) {
    dropLines(via.port);
    setStuck(err);
    throw err;
  }
  keyed = false;
  keyedVia = null;
  retries = 0;
  clearTimeout(retryTimer);
  retryTimer = null;
  stuck = null;
  changed();
}

// A PTT command, given up as failed if it takes too long.
function hardware(via, on) {
  let timer;
  const call = via.method === 'cat'
    ? via.link.setPtt(on)
    : via.port.setSignals({ [via.method === 'rts' ? 'requestToSend' : 'dataTerminalReady']: on });
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('the radio did not take the PTT command in time')), pttLimits.commandMs); });
  return Promise.race([call, late]).finally(() => clearTimeout(timer));
}

// Both serial control lines down, at once and without waiting: with RTS/DTR PTT that unkeys the
// radio; with CAT it does no harm.
function dropLines(p) {
  try { p?.setSignals({ requestToSend: false, dataTerminalReady: false })?.catch?.(() => {}); } catch { /* port gone */ }
}

function setStuck(err) {
  stuck = err;
  changed();
  clearTimeout(retryTimer);
  const wait = pttLimits.retryMs[Math.min(retries++, pttLimits.retryMs.length - 1)];
  retryTimer = setTimeout(() => { retryTimer = null; if (stuck && canRelease()) releasePtt().catch(() => {}); }, wait);   // a port that went away: retried when it is back (openPort)
}

// The operator says the radio is in receive (checked on the radio itself) when the page can no
// longer reach it, the port having gone: clears the warning so the page can transmit again.
export function forgetStuckPtt() {
  clearTimeout(retryTimer);
  retryTimer = null;
  retries = 0;
  stuck = null;
  keyed = false;
  keyedVia = null;
  changed();
}

export const isKeyed = () => keyed;
// The error of a failed PTT off, while the radio may still be transmitting; else null.
export const pttStuck = () => stuck;
// Whether a release can reach the radio now (its port, and for CAT its link, still open).
export const canRelease = () => !!keyedVia && (keyedVia.method === 'none' || keyedVia.method === 'vox' || (!!keyedVia.port && (keyedVia.method !== 'cat' || !!keyedVia.link)));
// fn({ keyed, stuck }) whenever either changes.
export function onPttChange(fn) { pttListeners.add(fn); }
function changed() { pttListeners.forEach((fn) => fn({ keyed, stuck })); }

// ---------------------------------------------------------------- frequency
export function onFrequency(fn) { freqListeners.add(fn); fn(lastFreq); }
// Called once settings are loaded: the hand-set dial, until CAT reports one.
export function initFrequency() { if (!link && settings.dialHz) setFrequency(settings.dialHz); }
export const currentFrequency = () => lastFreq;
function setFrequency(hz) {
  if (hz === lastFreq) return;
  lastFreq = hz;
  freqListeners.forEach((fn) => fn(hz));
}

// Asks for the frequency every 2 s. A few misses in a row clear the display.
function startPolling() {
  stopPolling();
  const gen = pollGen;
  let misses = 0;
  const poll = async () => {
    if (!link || gen !== pollGen) return;
    try {
      setFrequency(await link.readFrequency());
      misses = 0;
    } catch {
      if (++misses >= 3) setFrequency(0);   // the radio stopped answering: show no dial rather than an old one
    }
    if (link && gen === pollGen) pollTimer = setTimeout(poll, 2000);
  };
  poll();
}
function stopPolling() { clearTimeout(pollTimer); pollTimer = null; pollGen++; }

// Puts the radio on hz (a band picked in the page). With CAT, the radio is tuned and the dial read
// back. Without it the page can't tune anything: hz is taken as the dial the operator set by hand,
// shown and logged until CAT reports one. Returns the dial frequency now.
export async function tuneTo(hz) {
  if (link) {
    const got = await link.setFrequency(hz);
    setFrequency(got);
    return got;
  }
  save({ dialHz: hz });
  setFrequency(hz);
  return hz;
}
// Whether tuneTo() reaches the radio, or only records the dial.
export const canTune = () => !!link;

// Reads the frequency once, for the station-setup test.
export async function readFrequencyNow() {
  if (!link) throw new Error('Choose the radio type and a port first.');
  const hz = await link.readFrequency();
  setFrequency(hz);
  return hz;
}

// Never leave the radio keyed when the page goes away. The page may be gone before any of this
// reaches the radio, so it starts everything at once, without waiting: the control lines dropped,
// and CAT's PTT off sent ahead of anything queued (cat.js). Nothing here can be guaranteed (a
// crash or power cut skips it): the guide recommends the radio's own transmit time-out timer.
export function releaseNow() {
  if (!keyed) return;
  const via = keyedVia || {};
  releasePtt().catch(() => {});   // starts the PTT off at once (CAT: ahead of the queue)
  dropLines(via.port || port);
}
globalThis.addEventListener?.('pagehide', releaseNow);
globalThis.addEventListener?.('beforeunload', releaseNow);
