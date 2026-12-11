// Runs the HamDRM modem (WebAssembly) off the main thread.
//
// in:  {type:'rx', samples: Float32Array, pad?, source}   48 kHz audio for the receiver; pad: flushing silence;
//                                                  source: what it is, 'recording' or 'selftest' (files from it carry this)
//      {type:'rxPort'} + MessagePort transfer      same, but straight from the capture worklet
//      {type:'resetRx'}
//      {type:'txActive', on}                           pause the receiver while we transmit
//      {type:'encode', id, bytes: Uint8Array, name, opts}      -> result: {pcm: Int16Array 48 kHz, transportId}
//            opts: mode, qam, bandwidth, interleave, protection, callsign, reedSolomon (0-4), segmentSize (a FIX in another mode),
//                  segments (FIX: only these body segments)
//      {type:'incomplete', id}                         -> result: files received in part (for a BSR)
//      {type:'makeBsr', id, transportId}               -> result: bsr.bin bytes, or null
//      {type:'encodeJp2', id, rgba, width, height, maxBytes}   -> result: Uint8Array .jp2 file
//      {type:'encodeHybrid', id, name, server, callsign}  -> result: {pcm, transportId}, the announcement
//      {type:'hybrid', enabled}                        act on hybrid announcements (default off)
//      {type:'hybridData', id, bytes: Uint8Array | null}   the file hybridRequest id asked for, or null
//      {type:'replay', id}                             decode the last reception again (EasyPal's Replay RX)
//                                                      -> result: {seconds}; its files arrive as usual
//      {type:'lastRx', id}                             -> result: Int16Array 48 kHz, the last reception, or null
//      {type:'drain', id}                              -> result: true, once everything sent before it has been
//                                                      decoded and its files and progress posted
// out: {type:'ready', sampleRate}
//      {type:'file', name, callsign, data: Uint8Array, preview?: Blob, source}   preview: PNG of a JPEG 2000 picture;
//            source: what the receiver was hearing when the file completed: 'air' (the sound card),
//            'recording', 'selftest' or 'replay'
//      {type:'progress', name, callsign, received, total, preview?: Blob, source}   file being received;
//                                                         preview: PNG of the picture so far
//      {type:'bsr', transportId, segments: Int32Array, segmentSize, fileName, callsign, mode}   someone asks for a FIX
//      {type:'hybridRequest', id, host, port, user, password, directory, remoteName, snr, source}
//            a hybrid announcement: fetch the file, then answer with hybridData
//      {type:'status', text}
//      {type:'stats', snr, sync, recording, recorded, rx, level}   recording: a reception is being kept now;
//                                                         recorded: seconds of the last one kept;
//                                                         rx: the receiver's lock stages, Receiver.state();
//                                                         level: {rms, peak, clipped} of the audio since the last stats
//      {type:'result', id, value} | {type:'error', id, message}

import createHamdrm from '../../wasm/hamdrm.mjs';
import { RxRecorder, int16ToFloat } from './rx-recorder.js';
import { InputLevel } from './rx-lights.js';

const m = await createHamdrm();
let rx = null;
let statsSamples = 0;   // audio pushed since the last stats message
let txActive = false;
let hybridEnabled = false;
// Only live sound-card audio is recorded: not recordings, self-tests or replays.
const recorder = new RxRecorder({ sampleRate: m.sampleRate });
const level = new InputLevel();   // for the IO lamp: whatever the receiver is fed, from any source

// EasyPal sends pictures as JPEG 2000, which browsers cannot show: decode them to PNG here.
async function jp2Preview(name, data) {
  if (!/\.(jp2|j2k|j2c)$/i.test(name)) return undefined;
  return jp2Png(m.decodeJp2(data));
}

async function deliverFile(f, source) {
  let preview;
  try { preview = await jp2Preview(f.name, f.data); } catch { /* show it as a plain file */ }
  postMessage({ type: 'file', name: f.name, callsign: f.callsign, data: f.data, preview, source }, [f.data.buffer]);
}

// While a file arrives, the modem reports how many segments are in and the file's first bytes
// (up to the first missing segment). A JPEG 2000 picture can be decoded from those at reduced
// quality, so it builds up on screen as EasyPal's did.
const JP2_MAGIC = [0, 0, 0, 0x0c, 0x6a, 0x50, 0x20, 0x20];
const isJp2 = (b) => b.length > 12 && JP2_MAGIC.every((v, i) => b[i] === v);
let shown = { key: '', bytes: 0 };   // the partial picture last rendered

async function onProgress(p, source) {
  const key = `${p.total}|${p.callsign}`;   // the name may arrive mid-file, so not part of the key
  if (key !== shown.key) shown = { key, bytes: 0 };
  let preview;
  // Re-render when at least 1.5 KB more has arrived (and the picture header is complete).
  if (isJp2(p.partial) && p.partial.length >= 400 && p.partial.length - shown.bytes >= 1500) {
    try {
      preview = await jp2Png(m.decodeJp2(p.partial));
      if (preview) shown.bytes = p.partial.length;
    } catch { /* not decodable yet */ }
  }
  postMessage({ type: 'progress', name: p.name, callsign: p.callsign, received: p.received, total: p.total, preview, source });
}

async function jp2Png(img) {
  if (!img) return undefined;
  const canvas = new OffscreenCanvas(img.width, img.height);
  canvas.getContext('2d').putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
  return canvas.convertToBlob({ type: 'image/png' });
}

// Progress and finished files involve async steps (PNG encoding); run them one at a time so
// the page sees them in order, never a stale preview after the finished file.
let queue = Promise.resolve();
const inOrder = (fn) => { queue = queue.then(fn).catch((err) => console.error(err)); };

// What the audio being pushed now is. The receiver's callbacks run inside rx.push(), so each file
// is tagged with the source of the audio that completed it, whatever arrives after it.
let source = 'air';
const hybridSources = new Map();   // hybrid download id -> source of the announcement

function newReceiver() {
  if (rx) rx.delete();
  rx = new m.Receiver();
  rx.setProgressCallback((p) => { const s = source; inOrder(() => onProgress(p, s)); });
  rx.setBsrCallback((b) => { const s = source; inOrder(() => postMessage({ type: 'bsr', ...b, source: s }, [b.segments.buffer])); });
  rx.setHybridEnabled(hybridEnabled);
  rx.setHybridCallback((r) => {
    hybridSources.set(r.id, source);
    postMessage({ type: 'hybridRequest', ...r, snr: rx.snr(), source });
  });
  rx.setCallbacks(
    (f) => { const s = source; inOrder(() => deliverFile(f, s)); },
    (text) => { if (text.trim()) postMessage({ type: 'status', text }); },
  );
}

// pad: silence the page adds after a recording or self-test to flush the receiver, not input,
// so the IO lamp doesn't judge it.
function pushRx(samples, live = false, pad = false, from = 'air') {
  if (txActive) return;   // our own signal coming back through the radio's monitor
  if (!rx) newReceiver();
  source = from;
  try { rx.push(samples); } finally { source = 'air'; }
  if (!pad) level.push(samples);
  if (live) recorder.push(samples, rx.frameSync());
  // Every 250 ms of audio, not of clock time: live audio comes in real time anyway, and a
  // recording or self-test, decoded many times faster, then still steps the lamps through each
  // stage instead of reporting once for the whole file.
  statsSamples += samples.length;
  if (statsSamples >= m.sampleRate / 4) {
    statsSamples = 0;
    postMessage({ type: 'stats', snr: rx.snr(), sync: rx.frameSync(), recording: recorder.active, recorded: recorder.lastSeconds,
      rx: rx.state(), level: level.read() });
  }
}

// Replay RX: a fresh receiver decodes the last reception, then carries on with live audio (so a
// file it got only part of can still be asked for with a BSR). Live audio arriving meanwhile
// waits in this worker's message queue and follows the replay.
function replay() {
  if (recorder.active) throw new Error('A reception is still being recorded: replay it when it ends.');
  const pcm = recorder.last;
  if (!pcm) throw new Error('Nothing received yet.');
  newReceiver();
  source = 'replay';
  try {
    for (let i = 0; i < pcm.length; i += 4800) rx.push(int16ToFloat(pcm.subarray(i, i + 4800)));
    rx.push(new Float32Array(m.sampleRate * 3));   // flush
  } finally {
    source = 'air';
  }
  return { seconds: recorder.lastSeconds, truncated: recorder.truncated };
}

function reply(id, fn) {
  try {
    const value = fn();
    const transfer = value?.buffer ? [value.buffer] : value?.pcm ? [value.pcm.buffer] : [];
    postMessage({ type: 'result', id, value }, transfer);
  } catch (err) {
    postMessage({ type: 'error', id, message: err?.message || String(err) });
  }
}

onmessage = (e) => {
  const msg = e.data;
  switch (msg.type) {
    case 'rx':
      pushRx(msg.samples, false, msg.pad, msg.source || 'recording');
      break;
    case 'rxPort':
      e.ports[0].onmessage = (p) => pushRx(p.data, true);
      break;
    case 'resetRx':
      newReceiver();
      break;
    case 'txActive':
      txActive = !!msg.on;
      break;
    case 'encode':
      reply(msg.id, () => m.encodeTx(msg.bytes, msg.name, msg.opts));
      break;
    case 'incomplete':
      reply(msg.id, () => (rx ? rx.incompleteFiles() : []));
      break;
    case 'makeBsr':
      reply(msg.id, () => rx?.makeBsr(msg.transportId, true) ?? null);
      break;
    case 'encodeHybrid':
      reply(msg.id, () => m.encodeHybrid(msg.name, msg.server, msg.callsign));
      break;
    case 'hybrid':
      hybridEnabled = !!msg.enabled;
      rx?.setHybridEnabled(hybridEnabled);
      break;
    case 'hybridData':
      // By id: a second announcement can arrive while the first file is still being fetched.
      // The file it delivers counts as heard from where the announcement was.
      source = hybridSources.get(msg.id) || 'air';
      hybridSources.delete(msg.id);
      try {
        if (msg.id != null) rx?.finishHybridDownload(msg.id, msg.bytes ?? null);
        else rx?.hybridDownloadFinished(msg.bytes ?? null);
      } finally {
        source = 'air';
      }
      break;
    case 'drain':
      // Messages are handled in order, so all audio sent before this has been pushed; wait for the
      // files and progress it produced to be posted too.
      queue.then(() => postMessage({ type: 'result', id: msg.id, value: true }));
      break;
    case 'replay':
      reply(msg.id, replay);
      break;
    case 'lastRx':
      reply(msg.id, () => recorder.last?.slice() ?? null);   // a copy: the reply transfers it
      break;
    case 'encodeJp2':
      reply(msg.id, () => {
        const out = m.encodeJp2(msg.rgba, msg.width, msg.height, msg.maxBytes);
        if (!out) throw new Error('JPEG 2000 encoding failed');
        return out;
      });
      break;
  }
};

newReceiver();
postMessage({ type: 'ready', sampleRate: m.sampleRate });
