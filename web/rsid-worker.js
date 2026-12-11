// Runs fldigi's RSID (WebAssembly, ./wasm/rsid.mjs) off the main thread: the detector on the sound
// card's audio, across the whole passband, and the encoder for the RSID sent before an over.
//
// in:  {type:'rxPort'} + MessagePort        live 48 kHz audio from the capture worklet (a copy of the active mode's)
//      {type:'rx', samples}                  48 kHz audio from elsewhere (the tests)
//      {type:'listen', on}                   detect or not (RxID); off, the audio is dropped
//      {type:'txActive', on}                 ignore what is heard while we transmit
//      {type:'encode', id, name, hz}         -> result: Int16Array 48 kHz (empty: fldigi sends no RSID for it)
//      {type:'ping', id}                     -> result: true once the modem has loaded
// out: {type:'heard', name, hz}              an RSID: fldigi's name for it, its frequency (null: not given)
//      {type:'failed', message}              the modem did not load
//      {type:'result', id, result} | {type:'error', id, message}
import createRsid from './wasm/rsid.mjs';
import { rsidPcm } from './rsid-core.js';

const ready = createRsid();
ready.catch((err) => postMessage({ type: 'failed', message: err?.message || String(err) }));
let m = null, det = null;
let listening = false, txActive = false;

function push(samples) {
  if (!listening || txActive || !det) return;
  for (const h of det.push(samples)) {
    if (h.name === 'EOT') continue;   // fldigi's end of transmission: nothing to switch to
    postMessage({ type: 'heard', name: h.name, hz: Number.isFinite(h.hz) ? h.hz : null });
  }
}

function reply(id, fn) {
  try {
    const value = fn();
    postMessage({ type: 'result', id, result: value }, value?.buffer ? [value.buffer] : []);
  } catch (err) {
    postMessage({ type: 'error', id, message: err?.message || String(err) });
  }
}

async function handle(e) {
  const msg = e.data;
  if (!m) {
    m = await ready;
    det = new m.Detector();
  }
  switch (msg.type) {
    case 'rxPort':
      e.ports[0].onmessage = (p) => push(p.data);
      break;
    case 'rx':
      push(msg.samples);
      break;
    case 'listen':
      if (listening !== !!msg.on) det.reset();
      listening = !!msg.on;
      break;
    case 'txActive':
      txActive = !!msg.on;
      if (!txActive) det.reset();   // nothing half-heard from before our over
      break;
    case 'encode':
      reply(msg.id, () => rsidPcm(m.encode(msg.name, msg.hz)));
      break;
    case 'ping':
      reply(msg.id, () => true);
      break;
  }
}

// Messages are handled in order, each after the modem has loaded; if it did not load, a message
// asking for an answer gets the error as its answer.
let queue = Promise.resolve();
onmessage = (e) => {
  queue = queue.then(() => handle(e)).catch((err) => {
    if (e.data?.id) postMessage({ type: 'error', id: e.data.id, message: err?.message || String(err) });
    else console.error(err);
  });
};
