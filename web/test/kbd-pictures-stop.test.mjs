// Stop part way through a picture over: node web/test/kbd-pictures-stop.test.mjs [path/to/thor.mjs]
// The shell's transmitter (transmit.js sendAudio) as the MFSK and THOR panels use it for a picture
// (modes/keyboard/pictures.js): the first piece, more() handing over the next pieces while it plays,
// and total (the whole over's seconds) for the TX status's countdown. Runs it in Node with a page
// that has just what transmit.js touches (elements by id, a status line) and a Web Audio clock of
// our own that runs 8 times faster than real time. Checks that Stop part way ends it cleanly: the
// status says "Stopped." and the countdown no longer writes over it, every piece scheduled is
// stopped and no piece is played after Stop (also when Stop lands while the next piece is being
// asked for), PTT is released, transmitting() is false, the picture is not logged; and that the
// next send then goes out in full. With the THOR modem built (modem/build-wasm/thor.mjs) the
// pieces are a real THOR 16 picture over (fldigi's), else a tone of the same length.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

// ---------------------------------------------------------------- a page, just enough
const statusLog = [];   // every text the TX status line was given: [ms, text]
const anything = () => new Proxy(function () {}, {
  get: (t, k) => (k === Symbol.toPrimitive ? () => 0 : k === 'then' ? undefined : anything()),
  apply: () => anything(),
  set: () => true,
});
class El {
  constructor(id) {
    this.id = id;
    this.style = {};
    this.dataset = {};
    this.className = '';
    this.hidden = false;
    this.disabled = false;
    this._text = '';
    // Attributes, so the status line's aria-live (polite, muted during a countdown) behaves as on the page.
    this._attrs = new Map(id === 'tx-status' ? [['aria-live', 'polite']] : []);
    const cls = new Set();
    this.classList = { contains: (c) => cls.has(c), add: (c) => cls.add(c), remove: (c) => cls.delete(c), toggle: (c, on) => ((on ?? !cls.has(c)) ? cls.add(c) : cls.delete(c)) };
  }
  get textContent() { return this._text; }
  set textContent(v) {
    this._text = String(v);
    if (this.id === 'tx-status') statusLog.push([performance.now(), this._text]);
  }
  replaceChildren(...nodes) { this.textContent = nodes.map((n) => n.textContent ?? String(n)).join(''); }
  addEventListener() {}
  hasAttribute(n) { return this._attrs.has(n); }
  getAttribute(n) { return this._attrs.get(n) ?? null; }
  removeAttribute(n) { this._attrs.delete(n); }
  setAttribute(n, v) { this._attrs.set(n, String(v)); }
  append() {}
  after() {}
  before() {}
  remove() {}
  querySelector() { return new El(''); }
  querySelectorAll() { return []; }
  getContext() { return anything(); }
  get previousElementSibling() { return null; }
}
const els = new Map();
/* global document -- the fake one set here */
globalThis.document = {
  getElementById: (id) => els.get(id) || els.set(id, new El(id)).get(id),
  createElement: () => new El(''),
  createTextNode: (text) => ({ textContent: text }),
  querySelectorAll: () => [],
  querySelector: () => null,
  documentElement: new El('html'),
  addEventListener() {},
};
globalThis.window = globalThis;
globalThis.addEventListener = () => {};
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.requestAnimationFrame = () => 0;
globalThis.indexedDB = undefined;

// Web Audio with a clock of its own, SPEED times real time; sources end on that clock.
const SPEED = 8;   // the transmitter looks for the next piece every 100 ms, under 1 s before the end: 0.8 s here
const audio = { started: [], stopped: 0, playedAfterStop: 0, stopAt: null };
class FakeContext {
  constructor({ sampleRate }) { this.sampleRate = sampleRate; this.t0 = performance.now(); this.destination = {}; this.state = 'running'; }
  get currentTime() { return (performance.now() - this.t0) / 1000 * SPEED; }
  resume() { return Promise.resolve(); }
  createGain() { return { gain: { value: 1 }, connect() {} }; }
  createAnalyser() { return { fftSize: 0, frequencyBinCount: 4096, connect() {}, getFloatFrequencyData() {} }; }
  createBuffer(ch, n, sr) { return { duration: n / sr, copyToChannel() {} }; }
  createBufferSource() {
    const ac = this;
    const src = {
      buffer: null, onended: null, ended: false,
      connect() {},
      start(at) {
        audio.started.push({ at, seconds: this.buffer.duration });
        if (audio.stopAt != null) audio.playedAfterStop++;
        const ms = Math.max(0, (at + this.buffer.duration - ac.currentTime) * 1000 / SPEED);
        this.timer = setTimeout(() => this.end(), ms);
      },
      stop() { if (!this.ended) audio.stopped++; clearTimeout(this.timer); this.end(); },
      end() { if (this.ended) return; this.ended = true; this.onended?.(); },
    };
    return src;
  }
}
globalThis.AudioContext = FakeContext;

// ---------------------------------------------------------------- the transmitter
const { settings, save } = await import('../settings.js');
save({ callsign: 'K1ABC', pttLeadMs: 0, pttTailMs: 0, waitQrm: false, cwId: false, wfId: false, pttMethod: 'none' });
const { sendAudio, stopTransmitting, transmitting } = await import('../transmit.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The pieces of a picture over: THOR 16's own when the modem is built, else a tone as long.
const here = dirname(fileURLToPath(import.meta.url));
const thorPath = process.argv[2] || join(here, '../../modem/build-wasm/thor.mjs');
const PIECE = 20 * 48000;   // pictures.js asks for 60 s at a time; 20 s here, for more pieces in less time
let overOf;
if (existsSync(thorPath)) {
  const { ThorModem } = await import('../modes/thor/thor-core.js');
  const modem = new ThorModem(await (await import(pathToFileURL(thorPath).href)).default());
  modem.configure({ submode: 'thor-16' });
  const rgb = new Uint8Array(120 * 150 * 3).map((_, i) => (i * 7) & 255);
  overOf = (avatar) => {
    const total = avatar ? modem.pictureStart({ rgb: rgb.slice(0, 59 * 74 * 3), w: 59, h: 74, avatar: true, hz: 1500 })
      : modem.pictureStart({ rgb, w: 120, h: 150, color: true, hz: 1500 });
    return { total, pull: () => modem.picturePull(PIECE), end: () => modem.pictureEnd(), what: avatar ? 'our avatar in THOR 16 (fldigi\'s "pic%A")' : 'a THOR 16 120x150 colour picture over (fldigi\'s)' };
  };
} else {
  overOf = (avatar) => {
    const total = (avatar ? 30 : 80) * 48000;
    let at = 0;
    return { total, pull: () => { const n = Math.min(PIECE, total - at); at += n; return new Int16Array(n); }, end() {}, what: `a ${total / 48000} s tone (no THOR build)` };
  };
}

// One picture send as pictures.js makes it; stopAfter: Stop after that many seconds of its audio
// (on our clock); slowPull: the worker takes this long (ms) to hand over a piece.
async function send({ stopAfter = null, slowPull = 0, avatar = false } = {}) {
  const over = overOf(avatar);
  statusLog.length = 0;
  audio.started = [];
  audio.stopped = 0;
  audio.playedAfterStop = 0;
  audio.stopAt = null;
  const pulls = { n: 0, afterStop: 0 };
  let inflight = Promise.resolve();
  const pull = () => (inflight = (async () => {
    pulls.n++;
    if (slowPull) await sleep(slowPull);
    if (audio.stopAt != null) pulls.afterStop++;
    return over.pull();
  })());
  const first = await pull();
  let ended = false;
  const more = async () => {
    if (ended) return null;
    const p = await pull();
    if (p.length) return p;
    ended = true;
    return null;
  };
  const t0 = performance.now();
  const going = sendAudio({ name: avatar ? 'my avatar in THOR 16' : 'picture 120×150 in THOR 16', mode: 'THOR 16', pcm: first, seconds: first.length / 48000, total: over.total / 48000, kind: 'thor', more, noId: true, noLog: true });
  if (stopAfter != null) {
    await sleep(stopAfter * 1000 / SPEED);
    audio.stopAt = performance.now();
    stopTransmitting();
  }
  const ok = await going;
  const stopToEnd = audio.stopAt != null ? performance.now() - audio.stopAt : null;
  // Stop doesn't wait for a piece being made (issue #24, C3); the modem finishes it before the
  // next over, as the worker does its messages in order.
  await inflight;
  over.end();
  return { ok, ms: performance.now() - t0, pulls, over, stopToEnd };
}

console.log('Stop part way through a picture over');
{
  const r = await send({ stopAfter: 30 });   // 30 s in: in the second piece
  const stoppedAt = audio.stopAt;
  check(r.ok === false, `${r.over.what}: sendAudio says it did not go out in full`);
  const before = statusLog.filter(([t]) => t < stoppedAt).map(([, s]) => s);
  check(before.some((s) => /^Transmitting picture 120×150 in THOR 16: .* left \(\d+% sent\)$/.test(s)), `the countdown ran before Stop: "${before.at(-1)}"`);
  check(statusLog.at(-1)?.[1] === 'Stopped.', `the status ends "Stopped." (last: "${statusLog.at(-1)?.[1]}")`);
  const lastText = statusLog.at(-1)[1], count = statusLog.length;
  await sleep(1500);   // three ticks' time: nothing writes over it
  check(statusLog.length === count && document.getElementById('tx-status').textContent === lastText, 'no countdown after Stop (the status stays "Stopped." 1.5 s later)');
  check(document.getElementById('tx-status').getAttribute('aria-live') === 'polite', 'the status line is announced again after Stop (aria-live back to polite)');
  check(audio.started.length >= 2 && audio.stopped >= 1, `audio: ${audio.started.length} pieces scheduled, the one playing stopped (${audio.stopped} stopped)`);
  check(audio.playedAfterStop === 0, 'no piece played after Stop');
  check(!transmitting() && document.getElementById('tx-state').textContent === 'RX', 'back to receive: transmitting() false, the header says RX');
}

console.log('Stop while the next piece is being asked for');
{
  // the worker slow (2 s a piece, 16 s on our clock): asked near the first piece's end, it is
  // still making the next when Stop comes
  const r = await send({ stopAfter: 22, slowPull: 2000 });
  check(r.ok === false && statusLog.at(-1)?.[1] === 'Stopped.', `stopped: "${statusLog.at(-1)?.[1]}"`);
  check(r.pulls.afterStop === 1 && audio.playedAfterStop === 0, `the piece that came after Stop (${r.pulls.afterStop}) was not played`);
  check(r.stopToEnd < 500, `Stop did not wait for the piece being made (${Math.round(r.stopToEnd)} ms, the worker took 2000)`);
  const count = statusLog.length;
  await sleep(1200);
  check(statusLog.length === count, 'no countdown after Stop');
  check(!transmitting(), 'transmitting() false');
}

console.log('The next send after Stop (our avatar)');
{
  const r = await send({ avatar: true });
  check(r.ok === true, `went out in full (${(r.ms / 1000).toFixed(1)} s real, ${(r.over.total / 48000).toFixed(1)} s on our clock)`);
  check(/^Sent my avatar in THOR 16 \(\d+\.\d s\)\.$/.test(statusLog.at(-1)?.[1] || ''), `the status: "${statusLog.at(-1)?.[1]}"`);
  check(audio.started.length === Math.ceil(r.over.total / PIECE) && audio.stopped === 0, `all ${audio.started.length} pieces played, none stopped`);
  check(!transmitting(), 'transmitting() false');
}

console.log('A worker error part way (the countdown and the audio end too)');
{
  statusLog.length = 0;
  audio.started = [];
  audio.stopped = 0;
  const over = overOf();
  const first = over.pull();
  const ok = await sendAudio({ name: 'picture 120×150 in THOR 16', mode: 'THOR 16', pcm: first, seconds: first.length / 48000, total: over.total / 48000, kind: 'thor', noId: true, noLog: true,
    more: async () => { throw new Error('the worker failed'); } });
  over.end();
  check(ok === false && statusLog.at(-1)?.[1] === 'the worker failed', `says why: "${statusLog.at(-1)?.[1]}"`);
  const count = statusLog.length;
  await sleep(1200);
  check(statusLog.length === count, 'no countdown after it');
  check(audio.stopped === 1, `the piece playing was stopped (${audio.stopped} stopped of ${audio.started.length})`);
  check(!transmitting(), 'transmitting() false');
}

void settings;
console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
