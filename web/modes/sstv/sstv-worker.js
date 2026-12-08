// The SSTV modem in a worker: QSSTV's analog SSTV receiver and transmitter (WebAssembly,
// sstv-core.js) decoding the live audio, and encoding the pictures we send.
//
// Messages in:
//   {type:'rxPort'} + MessagePort transfer   live audio: 48 kHz Float32Array blocks (~100 ms)
//   {type:'config', cfg}                     {sensitivity, autoSlant, minCompletion, mode} (sstv-core.js)
//   {type:'txActive', on}                    we're transmitting: don't decode our own signal
//   {type:'stop'}                            the receiver is off (another mode is active)
//   {type:'reset'}                           drop the picture being received
//   {type:'ping', id}                        -> result: the modem's mode table
//   {type:'encode', id, mode, rgba, width, height, call}   -> result: {pcm: Int16Array 48 kHz}
//   {type:'rx', samples, first, last}        audio from a recording, decoded as live audio is, in
//                                            100 ms pieces (live audio is ignored meanwhile); first:
//                                            its start (the receiver starts afresh), last: its end
//   {type:'push', id, samples}               -> result: what the receiver made of it (a test signal)
// Messages out:
//   {type:'rx', ...}                         after each 100 ms heard: SstvModem.push's result
//                                            (rows of the picture so far, pictures done, FSK ID...)
//   {type:'fileDone'}                        a recording has been fed through
//   {type:'result', id, result} | {type:'error', id, message}
//   {type:'failed', message}                 the modem did not load
import createSstv from '../../wasm/sstv.mjs';
import { SstvModem } from './sstv-core.js';

let modem = null;
const loaded = createSstv().then((m) => { modem = new SstvModem(m); },
  (err) => { postMessage({ type: 'failed', message: err.message || String(err) }); throw err; });
let port = null;
let txOn = false;
let fromFile = false;   // a recording is being decoded: the live audio waits

function heard(samples, file = false) {
  if (txOn || fromFile !== file) return null;
  const r = modem.push(samples);
  modem.busy = r.busy;
  const transfer = [r.rows?.buffer, ...r.done.map((d) => d.rgba.buffer)].filter(Boolean);
  postMessage({ type: 'rx', ...r }, transfer);
  return r;
}

let queue = loaded;
onmessage = (e) => { queue = queue.then(() => handle(e)); };

function handle(e) {
  const m = e.data;
  try {
    switch (m.type) {
      case 'rxPort':
        port?.close();
        port = e.ports[0];
        port.onmessage = (p) => heard(p.data);
        break;
      case 'stop':
        port?.close();
        port = null;
        break;
      case 'config':
        modem.configure(m.cfg);
        break;
      case 'reset':
        modem.reset();
        break;
      case 'txActive':
        txOn = m.on;
        if (!m.on) modem.reset();   // start clean after our own transmission
        break;
      case 'ping':
        postMessage({ type: 'result', id: m.id, result: modem.modes() });
        break;
      case 'encode': {
        const pcm = modem.encode(m.mode, m.rgba, m.width, m.height, m.call || '');
        postMessage({ type: 'result', id: m.id, result: { pcm } }, [pcm.buffer]);
        break;
      }
      case 'rx': {
        if (m.first) { fromFile = true; modem.reset(); }
        const step = 4800;
        for (let i = 0; i < m.samples.length; i += step) heard(m.samples.subarray(i, i + step), true);
        if (m.last) {
          // A recording that stops mid-picture: silence after it, so the receiver loses the sync
          // and keeps what it has (if enough lines are in), as it would on the air.
          if (modem.busy) for (let i = 0; i < 300; i++) heard(new Float32Array(step), true);
          fromFile = false;
          modem.reset();
          postMessage({ type: 'fileDone' });
        }
        break;
      }
      case 'push':
        postMessage({ type: 'result', id: m.id, result: heard(m.samples) });
        break;
    }
  } catch (err) {
    if (m.id) postMessage({ type: 'error', id: m.id, message: err.message || String(err) });
    else console.warn('sstv worker:', err);
  }
}
