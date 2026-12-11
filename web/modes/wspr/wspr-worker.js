// The WSPR receiver, in a worker: live audio is cut into 2-minute slots by the clock, brought down
// to 12 kHz, and each slot decoded by WSJT-X's wsprd (wspr.mjs, WebAssembly; see
// modem/modes/wspr/) after its 114 s of audio are in. It also encodes beacon messages.
//
// Messages in:
//   {type:'rxPort'} + MessagePort transfer   live audio: 48 kHz Float32Array blocks (~100 ms)
//   {type:'config', dialHz, depth, clockOffset}   clockOffset: seconds added to Date.now()
//   {type:'txActive', on}                    we're transmitting: don't decode this slot
//   {type:'stop'}                            the receiver is off (another mode is active)
//   {type:'ping', id}                        -> result: 'ready' (the decoder has loaded)
//   {type:'encode', id, message}             -> result: Uint8Array(162) channel symbols, or null
//   {type:'decodeFile', id, samples}         -> result: [{offset (s), list}] for each 2-minute piece of a recording
// Messages out:
//   {type:'decoding', slot}                  a slot's decode has started
//   {type:'decodes', slot, list, ms, audioSeconds, dialHz, dialSteady}   list: wspr.mjs decode() results;
//                                            dialHz: the dial at the slot's start, which they were decoded with;
//                                            dialSteady: it was known then and didn't change during the slot's audio
//   {type:'result', id, result} | {type:'error', id, message}
import createWspr from '../../wasm/wspr.mjs';
import { Decimator, decimate } from './signal.js';
import { RX_RATE, RX_SECONDS, DECODE_AT_MS, MIN_AUDIO_SEC, slotOf, slotStart } from './wspr.js';
import { DialTrack } from '../../dial-track.js';

// Loaded without a top-level await: a message posted to the worker while that await was pending
// would find no handler and be lost. Requests wait for it instead.
let wspr = null;
const loaded = createWspr({ print: () => {}, printErr: (t) => console.warn('wsprd:', t) }).then((m) => { wspr = m; });

const IN_RATE = 48000;
const RING = RX_RATE * 130;    // the last 130 s, at 12 kHz
const cfg = { dialHz: 0, depth: 3, clockOffset: 0 };
const dials = new DialTrack();   // the dial over time (corrected clock), so each slot has its own

// ---------------------------------------------------------------- live audio, with its times
// As the FT8 receiver: each block's sample count is exact, when it was heard is not. t0 (the
// wall time of sample 0) is the lowest recent upper bound, creeping up slowly to follow the sound
// card's clock and restarting after a gap.
const ring = new Float32Array(RING);
let total = 0;           // 12 kHz samples received
let totalIn = 0;         // 48 kHz samples received
let t0 = null;
let port = null;
let decimator = new Decimator();
let txSlots = new Set();
let lastDecoded = 0;
let txOn = false;

function onAudio(block) {
  const now = Date.now();
  const d = decimator.push(block);
  for (let i = 0; i < d.length; i++) ring[(total + i) % RING] = d[i];
  total += d.length;
  totalIn += block.length;
  const bound = now - (totalIn / IN_RATE) * 1000;
  if (t0 === null || Math.abs(bound - t0) > 1000) t0 = bound;
  else if (bound < t0) t0 = bound;
  else t0 += (bound - t0) * 0.002;
}

// The 12 kHz samples heard from corrected time startMs, for sec seconds (zeros where we have
// none), and how many seconds of it are real audio.
function samplesFrom(startMs, sec) {
  const out = new Float32Array(Math.round(sec * RX_RATE));
  if (t0 === null) return { out, real: 0 };
  const first = Math.round(((startMs - cfg.clockOffset * 1000 - t0) / 1000) * RX_RATE);
  let real = 0;
  for (let i = 0; i < out.length; i++) {
    const k = first + i;
    if (k < 0 || k >= total || k < total - RING) continue;
    out[i] = ring[k % RING];
    real++;
  }
  return { out, real: real / RX_RATE };
}

const now = () => Date.now() + cfg.clockOffset * 1000;

function tick() {
  if (!port || t0 === null || !wspr) return;
  const t = now(), s = slotOf(t);
  if (txOn) txSlots.add(s);
  if (t - slotStart(s) < DECODE_AT_MS || s <= lastDecoded) return;
  lastDecoded = s;
  if (txSlots.has(s)) return;   // we were on the air: all we'd hear is ourselves
  const { out, real } = samplesFrom(slotStart(s), RX_SECONDS);
  if (real < MIN_AUDIO_SEC) return;   // started listening part way through
  postMessage({ type: 'decoding', slot: s });
  const t1 = performance.now();
  let list = [];
  // The dial the slot was heard on, not the one now: a hop or a retune after the slot's audio
  // but before this decode would otherwise put every spot on the wrong band.
  const { hz: dialHz, steady: dialSteady } = dials.period(slotStart(s), slotStart(s) + RX_SECONDS * 1000);
  try {
    list = wspr.decode(out, { dialHz, depth: cfg.depth, time: slotStart(s) });
  } catch (err) {
    console.warn('WSPR decode failed:', err);
  }
  postMessage({ type: 'decodes', slot: s, list, ms: Math.round(performance.now() - t1), audioSeconds: Math.round(real), dialHz, dialSteady });
  if (txSlots.size > 8) txSlots = new Set([...txSlots].filter((x) => x >= s - 2));
}
setInterval(tick, 250);

// A recording: decode each 2 minutes from its start (WSJT-X saves one file per slot, starting on
// the even minute, so a saved slot decodes right).
function decodeFile({ samples }) {
  const all = decimate(samples), per = RX_RATE * 120, out = [];
  for (let o = 0; o < all.length; o += per) {
    const piece = all.subarray(o, o + RX_SECONDS * RX_RATE);
    if (piece.length < RX_RATE * MIN_AUDIO_SEC) break;
    const list = wspr.decode(piece, { dialHz: cfg.dialHz, depth: cfg.depth, time: Date.now() });
    out.push({ offset: Math.round(o / RX_RATE), list });
  }
  return out;
}

globalThis.onmessage = (e) => {
  const msg = e.data;
  switch (msg.type) {
    case 'rxPort':
      port?.close();
      port = e.ports[0];
      port.onmessage = (p) => onAudio(p.data);
      t0 = null;
      total = 0;
      totalIn = 0;
      decimator = new Decimator();
      lastDecoded = slotOf(now()) - 1;   // the slot under way decodes if enough of it is heard
      break;
    case 'stop':
      port?.close();
      port = null;
      t0 = null;
      break;
    case 'config':
      for (const k of ['dialHz', 'depth', 'clockOffset']) if (msg[k] != null) cfg[k] = msg[k];
      if (msg.dialHz != null) dials.set(msg.dialHz, now());
      break;
    case 'txActive':
      txOn = !!msg.on;
      txSlots.add(slotOf(now()));
      break;
    case 'ping':
    case 'encode':
    case 'decodeFile':
      loaded.then(() => {
        const result = msg.type === 'ping' ? 'ready' : msg.type === 'encode' ? wspr.encode(msg.message) : decodeFile(msg);
        postMessage({ type: 'result', id: msg.id, result });
      }).catch((err) => postMessage({ type: 'error', id: msg.id, message: err.message || String(err) }));
      break;
  }
};
