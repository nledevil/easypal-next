// The Hell modem in a worker: fldigi's modem (WebAssembly, hell-core.js) painting the columns it
// hears from the live audio, and encoding what we send.
//
// Messages in:
//   {type:'rxPort'} + MessagePort transfer   live audio: 48 kHz Float32Array blocks (~100 ms)
//   {type:'config', cfg}                     {submode: 'feld'|'slow'|'x5'|'x9'|'fsk245'|'fsk105'|'hell80',
//                                            reverse, squelch, squelchLevel, filterHz, rxHeight, rxWidth,
//                                            blackboard, agc, font, txWidth, pulse, idleDots}
//   {type:'freq', hz}                        listen here (fldigi's frequency for Hell)
//   {type:'txActive', on}                    we're transmitting: don't paint our own signal
//   {type:'stop'}                            the receiver is off (another mode is active)
//   {type:'ping', id}                        -> result: 'ready' (the modem has loaded)
//   {type:'encode', id, text, hz}            -> result: {pcm: Int16Array 48 kHz, starts, text}
//   {type:'txStart', id, hz}                 -> result: true; a streamed transmission starts
//   {type:'txAdd', id, text, minSamples, finish}   -> result: {pcm, starts}, its next piece
//   {type:'txEnd'}                           the streamed transmission is over (or was stopped)
//   {type:'rx', samples}                     audio from a recording, painted as live audio is
//   {type:'push', id, samples}               -> result: {cols, height, metric, level, freq} (audio
//                                               not from the sound card: a test signal)
// Messages out:
//   {type:'rx', cols, height, metric, level, freq}   after each block heard: the columns painted
//                                            (Uint8Array, height grey levels each, the bottom pixel
//                                            first; may be empty), fldigi's metric 0-100, the level
//                                            in the filter, the receiver's frequency
//   {type:'info', pixelRate, bandwidth, defaultFilter, height, font, glyphs}   after a config: the
//                                            mode's numbers and the transmit font's glyphs (space to ~)
//   {type:'reset'}                           the receiver started again (a new mode, after our transmission)
//   {type:'result', id, result} | {type:'error', id, message}
//   {type:'failed', message}                 the modem did not load
import createHell from '../../wasm/hell.mjs';
import { HellModem } from './hell-core.js';

// Messages that arrive while the modem loads wait for it, in order (a module worker drops
// messages that arrive before its handler is set, so the handler is set first).
let modem = null;
const loaded = createHell().then((m) => { modem = new HellModem(m); },
  (err) => { postMessage({ type: 'failed', message: err.message || String(err) }); throw err; });
let port = null;
let txOn = false;
let font = -1;

function heard(samples) {
  if (txOn) return null;
  const r = modem.push(samples);
  postMessage({ type: 'rx', ...r }, [r.cols.buffer]);
  return r;
}

function sendInfo() {
  const glyphs = modem.cfg.font !== font ? modem.glyphs() : undefined;
  font = modem.cfg.font;
  postMessage({ type: 'info', ...modem.info(), font, ...(glyphs ? { glyphs } : {}) });
}

let queue = loaded;
// A message asking for an answer after the modem failed to load gets the error as its answer.
onmessage = (e) => {
  queue = queue.then(() => handle(e), (err) => {
    if (e.data?.id) postMessage({ type: 'error', id: e.data.id, message: err?.message || String(err) });
    throw err;
  });
};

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
      case 'config': {
        const before = { ...modem.info(), submode: modem.cfg.submode };
        modem.configure(m.cfg);
        if (modem.cfg.submode !== before.submode || modem.info().height !== before.height) postMessage({ type: 'reset' });
        sendInfo();
        break;
      }
      case 'freq':
        modem.setFrequency(m.hz);
        break;
      case 'txActive':
        txOn = m.on;
        if (!m.on) { modem.reset(); postMessage({ type: 'reset' }); }   // start clean after our own transmission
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
      case 'push': {
        const r = txOn ? null : modem.push(m.samples);
        postMessage({ type: 'result', id: m.id, result: r });
        break;
      }
    }
  } catch (err) {
    if (m.id) postMessage({ type: 'error', id: m.id, message: err.message || String(err) });
    else console.warn('hell worker:', err);
  }
}
