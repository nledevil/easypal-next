// The FT8, FT4, JT65 and JT9 receiver, in a worker so a deep decode (about half a second, JT65
// a second or two) never holds up the page. FT8 and FT4 decode with ft8ts (vendor/ft8ts.js, a
// TypeScript port of WSJT-X's FT8 and FT4; GPL-3); JT65 and JT9 with jt65.mjs (a C port of WSJT-X's
// decoders, modem/modes/jt65), loaded the first time either is used (jt.js has the audio side).
// It decodes one protocol at a time, the one the config names (FT8 by default).
//
// Messages in:
//   {type:'rxPort'} + MessagePort transfer   live audio: 48 kHz Float32Array blocks (~100 ms)
//   {type:'config', proto, myCall, depth, clockOffset, rxHz, shorthand, submode}   proto 'ft8' | 'ft4' | 'jt65' | 'jt9';
//                                            clockOffset: seconds added to Date.now(); rxHz, shorthand, submode
//                                            ('A' | 'B' | 'C'): JT65/JT9 (jt.js)
//                                            vhf: JT65's VHF features, null or {avg, deep, ap}; qsoProgress
//                                            (WSJT-X's nQSOProgress, for AP)
//   {type:'jtContext', myCall, hisCall, hisGrid, calls}   JT65 deep search and AP: the calls they use
//                                            (calls: [[call, grid], ...], for WSJT-X's CALL3.TXT)
//   {type:'clearAvg'}                        JT65: empty the average (WSJT-X's "Clear Avg") -> an 'avg' message
//   {type:'txActive', on}                    we're transmitting: don't decode this period
//   {type:'stop'}                            the receiver is off (another mode is active)
//   {type:'ping', id, proto}                 -> result: 'ready' (the decoder has loaded)
//   {type:'check', id, text}                 -> result: the text a receiver will decode from it
//   {type:'tones', id, text}                 -> result: JT65/JT9 {tones, sent, itype} or null (can't be sent)
//   {type:'decodeFile', id, samples}         -> result: [{offset (s), list}] for each period of a recording
// Messages out:
//   {type:'decodes', proto, slot, list: [{freq, dt, snr, msg, ap, flags?, doubt?, nsum?}], ms, audioSeconds, avg?}
//                                            avg: JT65 with averaging, {saved, nsum} (periods saved, and
//                                            how many the last average took)
//   {type:'avg', saved, nsum}                after clearAvg
//   {type:'result', id, result} | {type:'error', id, message}
import { HashCallBook, FT8History } from './vendor/ft8ts.js';
import { onAir, decode } from './signal.js';
import { PROTOCOLS, slotOf, slotStart } from './slots.js';
import { jtTones, jtDecode } from './jt.js';

const SR = 48000;
const RING = SR * 60;         // the last 60 s of audio (JT65 and JT9 decode 52 s)

let jtModule = null;
const jt = () => (jtModule ??= import('../../wasm/jt65.mjs').then((m) => m.default()));

const book = new HashCallBook();
let history = new FT8History();   // FT8 only: last period's decodes, for a7 decoding
const cfg = { proto: 'ft8', myCall: '', depth: 3, clockOffset: 0, rxHz: 0, shorthand: false, submode: 'A', vhf: null, qsoProgress: 0 };
let jtContext = '';         // the last JT65 context given to the module (JSON), and one waiting to be
let jtContextNext = null;   // given before the next decode
// JT65's VHF features for a decode: the context first, if it changed.
function jtVhf(m) {
  if (cfg.proto !== 'jt65' || !cfg.vhf) return {};
  if (jtContextNext && jtContextNext !== jtContext) { m.context65(JSON.parse(jtContextNext)); jtContext = jtContextNext; }
  return { vhf: cfg.vhf, qsoProgress: cfg.qsoProgress };
}
const P = () => PROTOCOLS[cfg.proto];

// ---------------------------------------------------------------- live audio, with its times
// Each block's sample count is known exactly; when it was heard is not (blocks arrive late by a
// varying amount). t0 is the wall time of sample 0: each block gives an upper bound on it, and the
// lowest recent one is the best guess; it creeps up slowly to follow the sound card's clock, and
// restarts after a gap (a suspended tab, a new input).
const ring = new Float32Array(RING);
let total = 0;            // samples received
let t0 = null;            // Date.now() of sample 0
let port = null;
let txSlots = new Set();
let lastDecoded = 0;
let txOn = false;

function onAudio(block) {
  const now = Date.now();
  for (let i = 0; i < block.length; i++) ring[(total + i) % RING] = block[i];
  total += block.length;
  const bound = now - (total / SR) * 1000;
  if (t0 === null || Math.abs(bound - t0) > 1000) t0 = bound;
  else if (bound < t0) t0 = bound;
  else t0 += (bound - t0) * 0.002;
}

// The samples heard from corrected time startMs, for ms milliseconds (zeros where we have none),
// and how many seconds of it are real audio.
function samplesFrom(startMs, ms) {
  const out = new Float32Array(Math.round((ms / 1000) * SR));
  if (t0 === null) return { out, real: 0 };
  const first = Math.round(((startMs - cfg.clockOffset * 1000 - t0) / 1000) * SR);
  let real = 0;
  for (let i = 0; i < out.length; i++) {
    const k = first + i;
    if (k < 0 || k >= total || k < total - RING) continue;
    out[i] = ring[k % RING];
    real++;
  }
  return { out, real: real / SR };
}

const now = () => Date.now() + cfg.clockOffset * 1000;

let busy = false;   // a JT decode under way (asynchronous: the module may still be loading)
function tick() {
  if (!port || t0 === null || busy) return;
  const p = P(), t = now(), s = slotOf(t, p.periodMs);
  if (txOn) txSlots.add(s);
  if (t - slotStart(s, p.periodMs) < p.decodeAtMs || s <= lastDecoded) return;
  lastDecoded = s;
  if (txSlots.has(s)) return;   // we were on the air: all we'd hear is ourselves
  const { out, real } = samplesFrom(slotStart(s, p.periodMs), p.windowMs);
  if (real < p.minAudioSec) return;   // started listening part way through
  if (p.jt) { busy = true; decodeJt(p, s, out, real).finally(() => { busy = false; }); return; }
  const t1 = performance.now();
  let list = [];
  try {
    const opts = { sampleRate: SR, depth: cfg.depth, hashCallBook: book };
    if (cfg.proto === 'ft8') Object.assign(opts, { history, slotStart: new Date(slotStart(s, p.periodMs)) });
    list = decode(out, opts, cfg.proto);
  } catch (err) {
    console.warn(`${p.name} decode failed:`, err);
  }
  postMessage({ type: 'decodes', proto: cfg.proto, slot: s, list: list.map(clean), ms: Math.round(performance.now() - t1), audioSeconds: real });
  if (txSlots.size > 8) txSlots = new Set([...txSlots].filter((x) => x >= s - 2));
}
setInterval(tick, 100);

async function decodeJt(p, s, out, real) {
  let list = [], avg = null;
  const t1 = performance.now();
  try {
    const m = await jt();
    list = jtDecode(m, out, p.id, { rxHz: cfg.rxHz, depth: cfg.depth, shorthand: cfg.shorthand, submode: cfg.submode, ...jtVhf(m), utc: s });
    if (p.id === 'jt65' && cfg.vhf?.avg) avg = m.avgInfo65();
  } catch (err) {
    console.warn(`${p.name} decode failed:`, err);
  }
  postMessage({ type: 'decodes', proto: p.id, slot: s, list: list.map(clean), ms: Math.round(performance.now() - t1), audioSeconds: real, ...(avg ? { avg } : {}) });
}

const clean = (d) => ({
  freq: Math.round(d.freq), dt: Math.round(d.dt * 10) / 10, snr: Math.round(d.snr), msg: d.msg.trim(), ap: d.ap || 0,
  ...(d.flags ? { flags: d.flags, doubt: !!d.doubt, nsum: d.nsum } : {}),
});

// ---------------------------------------------------------------- requests
// A recording: decode each period from its start (WSJT-X saves one file per period, so a saved
// period decodes right; a longer recording may cut signals between pieces). JT65's VHF features
// apply, but not averaging: the average belongs to the periods heard live.
async function decodeFile({ samples }) {
  const p = P(), per = Math.round(SR * p.periodMs / 1000), win = Math.round(SR * p.windowMs / 1000), out = [];
  const fileBook = new HashCallBook();
  if (cfg.myCall) fileBook.save(cfg.myCall);
  for (let o = 0; o < samples.length; o += per) {
    let piece = samples.subarray(o, o + win);
    if (piece.length < SR * p.minAudioSec) break;
    if (piece.length < win) { const z = new Float32Array(win); z.set(piece); piece = z; }
    const list = p.jt ? await jt().then((m) => {
      const v = jtVhf(m);
      return jtDecode(m, piece, p.id, { rxHz: cfg.rxHz, depth: cfg.depth, shorthand: cfg.shorthand, submode: cfg.submode, ...v, ...(v.vhf ? { vhf: { ...v.vhf, avg: false } } : {}) });
    })
      : decode(piece, { sampleRate: SR, depth: cfg.depth, hashCallBook: fileBook }, cfg.proto);
    out.push({ offset: Math.round((o / SR) * 10) / 10, list: list.map(clean) });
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
      lastDecoded = slotOf(now(), P().periodMs);   // the period under way is only part heard
      break;
    case 'stop':
      port?.close();
      port = null;
      t0 = null;
      break;
    case 'config':
      if (msg.myCall && msg.myCall !== cfg.myCall) book.save(msg.myCall);
      if (msg.proto && msg.proto !== cfg.proto && PROTOCOLS[msg.proto]) {
        cfg.proto = msg.proto;
        history = new FT8History();
        txSlots = new Set();
        lastDecoded = slotOf(now(), P().periodMs);   // periods are counted differently now
      }
      Object.assign(cfg, {
        myCall: msg.myCall ?? cfg.myCall, depth: msg.depth ?? cfg.depth, clockOffset: msg.clockOffset ?? cfg.clockOffset,
        rxHz: msg.rxHz ?? cfg.rxHz, shorthand: msg.shorthand ?? cfg.shorthand, submode: msg.submode ?? cfg.submode,
        vhf: msg.vhf !== undefined ? msg.vhf : cfg.vhf, qsoProgress: msg.qsoProgress ?? cfg.qsoProgress,
      });
      break;
    case 'jtContext':
      jtContextNext = JSON.stringify({ myCall: msg.myCall || '', hisCall: msg.hisCall || '', hisGrid: msg.hisGrid || '', calls: msg.calls || [] });
      break;
    case 'clearAvg':
      jt().then((m) => { m.clearAvg65(); postMessage({ type: 'avg', ...m.avgInfo65() }); }, () => {});
      break;
    case 'txActive':
      txOn = !!msg.on;
      txSlots.add(slotOf(now(), P().periodMs));
      break;
    case 'ping':
    case 'check':
    case 'tones':
    case 'decodeFile':
      answer(msg).then(
        (result) => postMessage({ type: 'result', id: msg.id, result }),
        (err) => postMessage({ type: 'error', id: msg.id, message: err.message || String(err) }),
      );
      break;
  }
};

// A request's answer. JT65 and JT9 messages go through the JT encoder: what it will send is its
// unpacked message (free text cut to 13 characters, an unknown prefix dropped).
async function answer(msg) {
  const proto = msg.proto && PROTOCOLS[msg.proto] ? msg.proto : cfg.proto;
  const isJt = !!PROTOCOLS[proto].jt;
  switch (msg.type) {
    case 'ping': if (isJt) await jt(); return 'ready';
    case 'check': return isJt ? jtTones(await jt(), msg.text, proto)?.sent ?? '' : onAir(msg.text);
    case 'tones': { const r = jtTones(await jt(), msg.text, proto); return r && { tones: Array.from(r.tones), sent: r.sent, itype: r.itype }; }
    default: return decodeFile(msg);
  }
}
