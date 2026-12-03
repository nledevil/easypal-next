// Push-to-talk. Methods:
//   none - nothing is keyed (play the audio into a WAV recorder, or key the radio by hand)
//   vox  - the radio keys itself on audio; nothing to do here
//   rts / dtr - a serial port line (USB interface or the radio's own USB serial port), via Web Serial
// Web Serial needs Chrome or Edge on a desktop OS, and a page served over https or localhost.
import { settings } from './settings.js';

let port = null;
let keyed = false;

export const serialSupported = 'serial' in navigator;

export function pttPortInfo() {
  if (!port) return null;
  const i = port.getInfo();
  return i.usbVendorId ? `USB ${hex(i.usbVendorId)}:${hex(i.usbProductId)}` : 'serial port';
}
const hex = (n) => n.toString(16).padStart(4, '0');

// Asks the user to pick a port (needs a click), opens it and makes sure PTT is off.
export async function choosePttPort() {
  if (!serialSupported) throw new Error('This browser has no Web Serial (use Chrome or Edge).');
  const p = await navigator.serial.requestPort();
  await closePort();
  await p.open({ baudRate: settings.pttBaud || 9600 });
  // Many systems raise RTS and DTR when a port opens, which would key some radios. Drop them now.
  await p.setSignals({ requestToSend: false, dataTerminalReady: false });
  port = p;
  port.addEventListener?.('disconnect', () => { port = null; keyed = false; });
  return pttPortInfo();
}

// Reopens a port the user already granted on an earlier visit, without asking.
export async function restorePttPort() {
  if (!serialSupported) return null;
  const ports = await navigator.serial.getPorts();
  if (ports.length !== 1) return null;   // ambiguous: let the user choose
  try {
    await ports[0].open({ baudRate: settings.pttBaud || 9600 });
    await ports[0].setSignals({ requestToSend: false, dataTerminalReady: false });
    port = ports[0];
    return pttPortInfo();
  } catch {
    return null;   // in use by another program or tab
  }
}

async function closePort() {
  if (!port) return;
  try { await port.setSignals({ requestToSend: false, dataTerminalReady: false }); } catch {}
  try { await port.close(); } catch {}
  port = null;
}

export function pttNeedsPort() {
  return settings.pttMethod === 'rts' || settings.pttMethod === 'dtr';
}

export async function setPtt(on) {
  keyed = on;
  if (!pttNeedsPort()) return;
  if (!port) {
    if (on) throw new Error('PTT: no serial port chosen. Pick one in Station setup.');
    return;
  }
  const line = settings.pttMethod === 'rts' ? 'requestToSend' : 'dataTerminalReady';
  await port.setSignals({ [line]: on });
}

export const isKeyed = () => keyed;

// Never leave the radio keyed when the page goes away.
addEventListener('pagehide', () => { if (keyed) setPtt(false); });
