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
let keyed = false;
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
export async function reconfigure() {
  if (!port) return;
  const p = port;
  await closePort();
  if (needsPort()) await openPort(p);
}

async function openPort(p) {
  await p.open({ baudRate: settings.pttBaud || 9600 });
  // Many systems raise RTS and DTR when a port opens, which would key some radios. Drop them now.
  await p.setSignals({ requestToSend: false, dataTerminalReady: false });
  port = p;
  port.addEventListener?.('disconnect', () => { stopPolling(); link = null; port = null; keyed = false; setFrequency(settings.dialHz || 0); });
  if (catEnabled()) {
    link = new CatLink(port, settings.catRig, { civAddress: settings.civAddress });
    link.onFrequency = setFrequency;
    startPolling();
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

export async function setPtt(on) {
  keyed = on;
  const m = settings.pttMethod;
  if (m === 'none' || m === 'vox') return;
  if (!port) {
    if (on) throw new Error('PTT: no serial port chosen. Pick one in Station setup.');
    return;
  }
  if (m === 'cat') {
    if (!link) throw new Error('PTT by CAT: choose the radio type under Radio control.');
    await link.setPtt(on);
    return;
  }
  const line = m === 'rts' ? 'requestToSend' : 'dataTerminalReady';
  await port.setSignals({ [line]: on });
}

export const isKeyed = () => keyed;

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

// Never leave the radio keyed when the page goes away.
addEventListener('pagehide', () => { if (keyed) setPtt(false); });
