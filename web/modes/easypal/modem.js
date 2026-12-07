// The EasyPal mode's modem: QSSTV's HamDRM in WebAssembly, run in hamdrm-worker.js. This holds
// the worker, its requests, and the receiver state the rest of the mode reads.
import { settings } from '../../settings.js';

export const worker = new Worker(new URL('./hamdrm-worker.js', import.meta.url), { type: 'module' });
const pending = new Map();          // request id -> {resolve, reject}
const fileWaiters = [];             // resolvers waiting for the next received file
let nextId = 1;

export const state = {
  ready: false,                                // the modem has loaded
  stats: { snr: 0, sync: false, rx: null, level: null, time: 0 },     // latest from the receiver
  source: 'air',   // what the receiver hears: 'air' (sound card), 'recording' (a file being decoded), 'replay' (Replay RX) or 'selftest'
};

// The worker's messages, other than replies to requests: index.js sets these.
//   ready, file, progress, bsr, status, stats, hybridRequest, failed
export const handlers = {};

worker.onmessage = (e) => {
  const msg = e.data;
  switch (msg.type) {
    case 'ready':
      state.ready = true;
      break;
    case 'file':
      handlers.file?.(msg);
      fileWaiters.splice(0).forEach((r) => r(msg));
      return;
    case 'stats':
      state.stats = { snr: msg.snr, sync: msg.sync, rx: msg.rx, level: msg.level, time: performance.now() };
      break;
    case 'result':
      pending.get(msg.id)?.resolve(msg.value);
      pending.delete(msg.id);
      return;
    case 'error':
      pending.get(msg.id)?.reject(new Error(msg.message));
      pending.delete(msg.id);
      return;
  }
  handlers[msg.type]?.(msg);
};
worker.onerror = (e) => {
  console.error(e);
  handlers.failed?.(e);
};

export function request(msg, transfer = []) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ ...msg, id }, transfer);
  });
}
// -> { pcm: Int16Array, transportId }
export const encode = (bytes, name, opts) => request({ type: 'encode', bytes, name, opts });
export const encodeJp2 = (rgba, width, height, maxBytes) => request({ type: 'encodeJp2', rgba, width, height, maxBytes });

export function nextFile(timeoutMs) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('no file decoded')), timeoutMs);
    fileWaiters.push((f) => { clearTimeout(t); resolve(f); });
  });
}

// The receiver's SNR for the log, or null.
export const snrNow = () => (state.stats.snr > 0 ? Math.round(state.stats.snr * 10) / 10 : null);

export function txOptions() {
  return {
    mode: settings.mode, qam: settings.qam, bandwidth: settings.bandwidth,
    interleave: settings.interleave, protection: 0, callsign: settings.callsign || 'N0CALL',
    reedSolomon: settings.reedSolomon,
  };
}

// EasyPal and QSSTV put a UTC timestamp in front of every name they send. Transport IDs are a
// hash of the name, so this keeps two stations' "photo.jp2" apart.
export function stamp(name) {
  return new Date().toISOString().replace(/\D/g, '').slice(2, 14) + '-' + name;
}

export const modeName = (o) => ['A', 'B', 'E'][o.mode] + '/' + [4, 16, 64][o.qam] + '-QAM/' + ['2.3', '2.5'][o.bandwidth] + ' kHz';
