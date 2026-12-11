// The MFSK modem in a worker: fldigi's modem (WebAssembly, mfsk-core.js) decoding the live audio,
// and encoding what we send.
//
// Messages in:
//   {type:'rxPort'} + MessagePort transfer   live audio: 48 kHz Float32Array blocks (~100 ms)
//   {type:'config', cfg}                     {submode: 'MFSK16'…, reverse, afc, squelch, squelchLevel}
//   {type:'freq', hz, search, id}            decode here (fldigi's frequency for the mode: the
//                                            middle of the tones); the AFC starts again. search (a
//                                            waterfall click): first look for a signal near hz in
//                                            the last 8 s heard and tune to its middle.
//                                            -> result (with an id): where the receiver is now
//   {type:'txActive', on}                    we're transmitting: don't decode our own signal
//   {type:'stop'}                            the receiver is off (another mode is active)
//   {type:'ping', id}                        -> result: 'ready' (the modem has loaded)
//   {type:'encode', id, text, hz}            -> result: {pcm: Int16Array 48 kHz, echo: [{t, ch}], text}
//   {type:'txStart', id, hz}                 -> result: true; a streamed transmission starts
//   {type:'txAdd', id, text, minSamples, finish}   -> result: {pcm, starts}, its next piece
//   {type:'txEnd'}                           the streamed transmission is over (or was stopped)
//   {type:'picTx', id, rgb, w, h, color, spp, hz}   -> result: the length (48 kHz) of a picture over
//                                            (fldigi's), 0 if the submode sends none
//   {type:'picPull', id, max}                -> result: {pcm: Int16Array}, its next piece (empty: the end)
//   {type:'picEnd'}                          drop it
//   {type:'rx', samples}                     audio from a recording, decoded as live audio is
//   {type:'push', id, samples}               -> result: {text, freq, metric, snr} (audio not from
//                                               the sound card: a test signal)
// Messages out:
//   {type:'rx', text, freq, metric, snr}     after each block heard: text decoded (may be ''), the
//                                            receiver's frequency (the AFC moves it), signal
//                                            metric 0-100, and fldigi's s/n (dB); pic: a picture's
//                                            new rows (../keyboard/pictures-core.js PictureFeed) or null
//   {type:'result', id, result} | {type:'error', id, message}
//   {type:'failed', message}                 the modem did not load
import createMfsk from '../../wasm/mfsk.mjs';
import { MfskModem } from './mfsk-core.js';

// Messages that arrive while the modem loads wait for it, in order (a module worker drops
// messages that arrive before its handler is set, so the handler is set first).
let modem = null;
const loaded = createMfsk().then((m) => { modem = new MfskModem(m); },
  (err) => { postMessage({ type: 'failed', message: err.message || String(err) }); throw err; });
let port = null;
let txOn = false;

function heard(samples) {
  if (txOn) return null;
  const r = modem.push(samples);
  postMessage({ type: 'rx', ...r });
  return r;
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
      case 'config':
        modem.configure(m.cfg);
        break;
      case 'freq': {
        const hz = modem.setFrequency(m.hz, !!m.search);
        if (m.id) postMessage({ type: 'result', id: m.id, result: hz });
        break;
      }
      case 'txActive':
        txOn = m.on;
        if (!m.on) modem.reset();   // start clean after our own transmission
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
      case 'picTx':
        postMessage({ type: 'result', id: m.id, result: modem.pictureStart({ rgb: m.rgb, w: m.w, h: m.h, color: m.color, spp: m.spp, hz: m.hz }) });
        break;
      case 'picPull': {
        const pcm = modem.picturePull(m.max);
        postMessage({ type: 'result', id: m.id, result: { pcm } }, [pcm.buffer]);
        break;
      }
      case 'picEnd':
        modem.pictureEnd();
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
    else console.warn('mfsk worker:', err);
  }
}
