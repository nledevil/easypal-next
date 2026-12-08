// The FSQ and IFKP modem in a worker: fldigi's modems (WebAssembly, fsq-core.js) decoding the
// live audio, FSQCALL's parser's messages gathered, and encoding what we send.
//
// Messages in:
//   {type:'rxPort'} + MessagePort transfer   live audio: 48 kHz Float32Array blocks (~100 ms)
//   {type:'config', cfg}                     {submode: 'fsq-4.5'|'ifkp-1.0'|…, squelch, squelchLevel,
//                                            myCall, myQth, lowercase, freqLock}
//   {type:'freq', hz}                        decode here (the middle of the tones)
//   {type:'txActive', on}                    we're transmitting: don't decode our own signal
//   {type:'stop'}                            the receiver is off (another mode is active)
//   {type:'ping', id}                        -> result: 'ready' (the modem has loaded)
//   {type:'encode', id, text, hz}            -> result: {pcm: Int16Array 48 kHz, echo, text, dropped}
//   {type:'txStart', id, hz}                 -> result: true; a streamed transmission starts
//   {type:'txAdd', id, text, minSamples, finish}   -> result: {pcm, starts}, its next piece
//   {type:'txEnd'}                           the streamed transmission is over (or was stopped)
//   {type:'rx', samples}                     audio from a recording, decoded as live audio is
//   {type:'push', id, samples}               -> result: as the 'rx' message below (a test signal)
// Messages out:
//   {type:'rx', text, metric, snr, open, freq, heard, directed, files}   after each block heard:
//       text decoded (may be ''); heard: [{call, snr}] stations heard; directed: [{from, trigger,
//       text, reply, delayed, forUs}] FSQCALL messages for us (or allcall), with what fldigi would
//       answer and whether the over named our call; files: [{name, text}] '#' messages saved
//   {type:'result', id, result} | {type:'error', id, message}
//   {type:'failed', message}                 the modem did not load
import createFsq from '../../wasm/fsq.mjs';
import { FsqModem } from './fsq-core.js';
import { gather, fsqCall } from './fsqcall.js';

let modem = null;
const loaded = createFsq().then((m) => { modem = new FsqModem(m); },
  (err) => { postMessage({ type: 'failed', message: err.message || String(err) }); throw err; });
let port = null;
let txOn = false;
let heardText = '';   // the last of what was heard, to see whom an over was for

function heard(samples) {
  if (txOn) return null;
  const r = modem.push(samples);
  heardText = (heardText + r.text).slice(-600);
  const { heard: calls, directed } = gather(r.events, heardText, fsqCall(modem.cfg.myCall, modem.cfg.lowercase));
  const out = { type: 'rx', text: r.text, metric: r.metric, snr: r.snr, open: r.open, freq: r.freq, heard: calls, directed, files: r.files };
  postMessage(out);
  return out;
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
      case 'freq':
        modem.setFrequency(m.hz);
        break;
      case 'txActive':
        txOn = m.on;
        if (!m.on) { modem.reset(); heardText = ''; }   // start clean after our own transmission
        break;
      case 'ping':
        postMessage({ type: 'result', id: m.id, result: 'ready' });
        break;
      case 'encode': {
        const result = modem.encode(m.text, m.hz);
        postMessage({ type: 'result', id: m.id, result }, [result.pcm.buffer]);
        break;
      }
      case 'txStart':
        modem.txStart(m.hz);
        postMessage({ type: 'result', id: m.id, result: true });
        break;
      case 'txAdd': {
        const result = modem.txAdd(m.text, { minSamples: m.minSamples, finish: m.finish });
        postMessage({ type: 'result', id: m.id, result }, [result.pcm.buffer]);
        break;
      }
      case 'txEnd':
        modem.txEnd();
        break;
      case 'rx':
        heard(m.samples);
        break;
      case 'push':
        postMessage({ type: 'result', id: m.id, result: heard(m.samples) });
        break;
    }
  } catch (err) {
    if (m.id) postMessage({ type: 'error', id: m.id, message: err.message || String(err) });
    else console.warn('fsq worker:', err);
  }
}
