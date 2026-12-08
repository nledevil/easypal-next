// The CW receiver and keyer: fldigi's CW modem (cw.cxx and morse.cxx, compiled to WebAssembly as
// ../../wasm/cw.mjs; see modem/modes/cw/) in a worker, through cw-engine.js. fldigi's modem runs
// at 8 kHz; the WebAssembly side resamples the page's 48 kHz audio down for the receiver and its
// own 8 kHz keying up for the transmitter, so everything here is 48 kHz.
//
// Messages in:
//   {type:'rxPort'} + MessagePort transfer   live audio: 48 kHz Float32Array blocks (~100 ms)
//   {type:'rx', samples}                     the same, sent by hand (a recording)
//   {type:'config', freq, bandwidth, matched, wpm, track, squelch, squelchOn}   any of them
//   {type:'reset'}                           forget the speed heard and any half-decoded character
//   {type:'txActive', on}                    we're transmitting: don't decode ourselves
//   {type:'stop'}                            another mode is active: stop listening
//   {type:'encode', id, text, wpm, farnsworth, hz}  -> result: Int16Array, 48 kHz
//   {type:'ping', id}                        -> result: 'ready'
// Messages out:
//   {type:'ready'} | {type:'failed', message}   the modem has loaded, or could not
//   {type:'text', text}                      characters decoded (prosigns as <AR>, <SK>, ...)
//   {type:'state', wpm, metric, level, freq, bandwidth}   about 4 times a second while listening
//   {type:'result', id, result} | {type:'error', id, message}
import createCw from '../../wasm/cw.mjs';
import { createEngine } from './cw-engine.js';

let cw = null;   // the engine, once the module has loaded
let port = null;
let lastState = 0;

function onAudio(block) {
  const text = cw.push(block);
  if (text) postMessage({ type: 'text', text });
  const now = Date.now();
  if (now - lastState > 250) {
    lastState = now;
    postMessage({ type: 'state', ...cw.state() });
  }
}

function handle(msg) {
  switch (msg.type) {
    case 'rxPort':
      port?.close();
      port = msg.port;
      port.onmessage = (e) => onAudio(e.data);
      return undefined;
    case 'rx': onAudio(msg.samples); return undefined;
    case 'config': { const c = { ...msg }; delete c.type; cw.configure(c); return undefined; }
    case 'reset': cw.reset(); return undefined;
    case 'txActive': cw.txActive(msg.on); return undefined;
    case 'stop': port?.close(); port = null; return undefined;
    case 'ping': return 'ready';
    case 'encode': return cw.encode(msg.text, msg);
    default: throw new Error(`unknown message ${msg.type}`);
  }
}

function run(e) {
  const msg = e.data;
  if (msg.type === 'rxPort') msg.port = e.ports[0];
  try {
    const result = handle(msg);
    if (msg.id != null) postMessage({ type: 'result', id: msg.id, result }, result?.buffer ? [result.buffer] : []);
  } catch (err) {
    if (msg.id != null) postMessage({ type: 'error', id: msg.id, message: err.message });
  }
}

// Messages that arrive while the module loads wait for it.
const early = [];
self.onmessage = (e) => { if (cw) run(e); else early.push(e); };
createCw().then((m) => {
  cw = createEngine(m);
  postMessage({ type: 'ready' });
  early.splice(0).forEach(run);
}, (err) => postMessage({ type: 'failed', message: String(err?.message || err) }));
