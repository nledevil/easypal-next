// Runs fldigi's PSK modem (WebAssembly, ../../wasm/psk.mjs) off the main thread: the receiver on
// the sound card's audio, and the transmitter's encoding. The modem resamples 48 kHz to its 8 kHz.
//
// in:  {type:'config', submode, hz, afc, squelch, level}   receiver settings (a new submode restarts it)
//      {type:'tune', hz, search}         move the receiver; search: find the signal near hz (a waterfall click)
//      {type:'rxPort'} + MessagePort      live 48 kHz audio from the capture worklet
//      {type:'rx', samples}               48 kHz audio from elsewhere (a recording)
//      {type:'txActive', on}              ignore what the receiver hears while we transmit; afterwards a
//                                         fresh receiver on the same frequency
//      {type:'encode', id, text, submode, hz}   -> result: {pcm: Int16Array 48 kHz, starts, seconds}
//      {type:'txStart', id, submode, hz}  -> result: true; a streamed transmission starts (psk-core.js PskTxStream)
//      {type:'txAdd', id, text, minSamples, finish}   -> result: {pcm, starts}, its next piece
//      {type:'txEnd'}                     the streamed transmission is over (or was stopped)
//      {type:'ping', id}                  -> result: true once the modem has loaded
// out: {type:'text', text}                characters decoded (\b: delete the last one)
//      {type:'stats', hz, metric, dcd, snr, imd, status}   every 200 ms of audio
//      {type:'failed', message}             the modem did not load
//      {type:'result', id, result} | {type:'error', id, message}
import createPsk from '../../wasm/psk.mjs';
import { PskRx, PskTxStream, encodePsk } from './psk-core.js';

const ready = createPsk();
ready.catch((err) => postMessage({ type: 'failed', message: err?.message || String(err) }));
let m = null, rx = null;
let config = { submode: 'psk31', hz: 1500, afc: true, squelch: true, level: 5 };
let txActive = false;
let stream = null;   // PskTxStream
let statsSamples = 0;

function push(samples) {
  if (txActive || !rx) return;
  const text = rx.push(samples);
  if (text) postMessage({ type: 'text', text });
  statsSamples += samples.length;
  if (statsSamples >= m.sampleRate / 5) {
    statsSamples = 0;
    postMessage({ type: 'stats', ...rx.stats() });
  }
}

function reply(id, fn) {
  try {
    const value = fn();
    postMessage({ type: 'result', id, result: value }, value?.pcm ? [value.pcm.buffer] : []);
  } catch (err) {
    postMessage({ type: 'error', id, message: err?.message || String(err) });
  }
}

async function handle(e) {
  const msg = e.data;
  if (!m) {
    m = await ready;
    rx = new PskRx(m, config);
  }
  switch (msg.type) {
    case 'config':
      config = { ...config, ...msg };
      delete config.type;
      rx.configure(config);
      postMessage({ type: 'stats', ...rx.stats() });
      break;
    case 'tune':
      rx.tune(msg.hz, !!msg.search);
      postMessage({ type: 'stats', ...rx.stats() });
      break;
    case 'rxPort':
      e.ports[0].onmessage = (p) => push(p.data);
      break;
    case 'rx':
      push(msg.samples);
      break;
    case 'txActive':
      if (txActive && !msg.on) rx.reset();   // after our own transmission: start clean, same frequency
      txActive = !!msg.on;
      break;
    case 'encode':
      reply(msg.id, () => encodePsk(m, msg.text, msg.submode, msg.hz));
      break;
    case 'txStart':
      stream?.delete();
      reply(msg.id, () => { stream = new PskTxStream(m, msg.submode, msg.hz); return true; });
      break;
    case 'txAdd':
      reply(msg.id, () => {
        if (!stream) throw new Error('no transmission');
        return stream.add(msg.text, { minSamples: msg.minSamples, finish: msg.finish });
      });
      break;
    case 'txEnd':
      stream?.delete();
      stream = null;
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
