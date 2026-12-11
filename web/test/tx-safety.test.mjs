// The transmitter never stays keyed (issue #24):  node web/test/tx-safety.test.mjs
// Runs the shell's transmitter (transmit.js), the radio connection (ptt.js, cat.js) and Station
// setup (station.js) in Node, on a page with just the elements they touch, a Web Audio clock of our
// own (8 times real time) and pretend radios (fake-radio.js) behind a pretend Web Serial. Checks:
//   C1 a PTT off that fails leaves the page saying PTT may still be on (not RX), drops RTS and DTR,
//      refuses to transmit, retries, and clears once the radio takes it;
//   C2 the radio-control settings are locked while transmitting, and a change made anyway (PTT
//      from CAT to None) unkeys the radio through the old CAT link before closing it;
//   C3 Stop ends a transmission whose modem never hands over the next audio, and a watchdog ends
//      it by itself, both releasing PTT;
//   C4 on pagehide PTT off goes ahead of a frequency read waiting for its answer, and the serial
//      lines are dropped at once;
//   C5 the radio isn't keyed before the chosen audio out is set, nor at all if it can't be used.
let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const within = (p, ms) => Promise.race([p.then((v) => ({ v }), (e) => ({ e })), sleep(ms).then(() => 'timeout')]);

// ---------------------------------------------------------------- a page, just enough
const anything = () => new Proxy(function () {}, {
  get: (t, k) => (k === Symbol.toPrimitive ? () => 0 : k === 'then' ? undefined : anything()),
  apply: () => anything(),
  set: () => true,
});
class El {
  constructor(id) {
    this.id = id; this.style = {}; this.dataset = {}; this.className = ''; this.hidden = false; this.disabled = false;
    this.textContent = ''; this.value = ''; this.options = []; this._attrs = new Map();
    const cls = new Set();
    this.classList = { contains: (c) => cls.has(c) || this.className.split(' ').includes(c), add: (c) => cls.add(c), remove: (c) => cls.delete(c), toggle: (c, on) => ((on ?? !cls.has(c)) ? cls.add(c) : cls.delete(c)) };
  }
  replaceChildren(...nodes) { this.textContent = nodes.map((n) => n.textContent ?? String(n)).join(''); }
  addEventListener() {}
  hasAttribute(n) { return this._attrs.has(n); }
  getAttribute(n) { return this._attrs.get(n) ?? null; }
  removeAttribute(n) { this._attrs.delete(n); }
  setAttribute(n, v) { this._attrs.set(n, String(v)); }
  toggleAttribute() {}
  append(...n) { this.options.push(...n); }
  add(o) { this.options.push(o); }
  after() {} before() {} remove() {}
  querySelector() { return new El(''); }
  querySelectorAll() { return []; }
  getContext() { return anything(); }
  get previousElementSibling() { return null; }
}
const els = new Map();
const $ = (id) => els.get(id) || els.set(id, new El(id)).get(id);
globalThis.document = {
  getElementById: $, createElement: () => new El(''), createTextNode: (text) => ({ textContent: text }),
  querySelectorAll: () => [], querySelector: () => null, documentElement: new El('html'), addEventListener() {},
};
globalThis.window = globalThis;
const pageListeners = {};
globalThis.addEventListener = (type, fn) => (pageListeners[type] ||= []).push(fn);
const fire = (type) => (pageListeners[type] || []).forEach((fn) => fn({ type }));
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.requestAnimationFrame = () => 0;
globalThis.indexedDB = undefined;
globalThis.Option = class { constructor(text, value) { this.textContent = text; this.value = value; } };

// Web Audio with a clock of its own; setSinkId takes sink.ms and fails for sink.bad.
const SPEED = 8;
const events = [];   // 'sink <id>', 'ptt on', 'ptt off', in the order they happened
const sink = { ms: 0, bad: new Set() };
class FakeContext {
  constructor({ sampleRate }) { this.sampleRate = sampleRate; this.t0 = performance.now(); this.destination = {}; this.state = 'running'; }
  get currentTime() { return (performance.now() - this.t0) / 1000 * SPEED; }
  resume() { return Promise.resolve(); }
  async setSinkId(id) {
    await sleep(sink.ms);
    if (sink.bad.has(id)) throw Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' });
    events.push(`sink ${id}`);
  }
  createGain() { return { gain: { value: 1 }, connect() {} }; }
  createAnalyser() { return { fftSize: 0, frequencyBinCount: 4096, connect() {}, getFloatFrequencyData() {} }; }
  createBuffer(ch, n, sr) { return { duration: n / sr, copyToChannel() {} }; }
  createBufferSource() {
    const ac = this;
    return {
      buffer: null, onended: null, ended: false, connect() {},
      start(at) { this.timer = setTimeout(() => this.end(), Math.max(0, (at + this.buffer.duration - ac.currentTime) * 1000 / SPEED)); },
      stop() { clearTimeout(this.timer); this.end(); },
      end() { if (this.ended) return; this.ended = true; this.onended?.(); },
    };
  }
}
// eslint-disable-next-line no-self-assign -- makes setSinkId an own property, as the browser has it
FakeContext.prototype.setSinkId = FakeContext.prototype.setSinkId;   // the browser has it
globalThis.AudioContext = FakeContext;

// Web Serial: requestPort gives the radio the test put in serial.next.
const serial = { next: null };
Object.defineProperty(globalThis.navigator, 'serial', { value: { requestPort: async () => serial.next, getPorts: async () => [] }, configurable: true });

const { FakeRadio } = await import('./fake-radio.js');
// A radio whose serial lines log what they were told, and can be made to fail.
function radioOn(protocol) {
  const r = new FakeRadio(protocol);
  r.signalCalls = [];
  r.breakSignals = false;
  const listeners = {};
  r.addEventListener = (t, fn) => { listeners[t] = fn; };
  r.unplug = () => listeners.disconnect?.();
  r.setSignals = async (s) => {
    r.signalCalls.push({ ...s });
    if (r.breakSignals) throw new Error('USB transfer failed');
    Object.assign(r.signals, s);
    const line = settings.pttMethod === 'dtr' ? 'dataTerminalReady' : 'requestToSend';
    if (line in s) events.push(s[line] ? 'ptt on' : 'ptt off');
  };
  return r;
}

// ---------------------------------------------------------------- the shell
const { settings, save } = await import('../settings.js');
save({ callsign: 'K1ABC', pttLeadMs: 0, pttTailMs: 0, waitQrm: false, cwId: false, wfId: false, pttMethod: 'none', catRig: 'none', outputDevice: '' });
const ptt = await import('../ptt.js');
const tx = await import('../transmit.js');
await import('../station.js');
if (ptt.pttLimits) ptt.pttLimits.retryMs = [100];
const { sendAudio, stopTransmitting, transmitting } = tx;
const tone = (seconds) => ({ pcm: new Int16Array(Math.round(seconds * 48000)), seconds, name: 'test tone', noId: true, noLog: true });
const status = () => $('tx-status').textContent;

async function usePort(protocol, s) {
  save(s);
  await sleep(20);   // station.js reconfigures on the change
  const r = radioOn(protocol);
  serial.next = r;
  await ptt.choosePort();
  await sleep(20);
  return r;
}

console.log('C5: the audio out is set before the radio is keyed');
{
  const radio = await usePort('kenwood', { pttMethod: 'rts', catRig: 'none' });
  sink.ms = 150;
  sink.bad.add('radio-usb');
  save({ outputDevice: 'radio-usb' });
  events.length = 0;
  const r = await within(sendAudio(tone(0.4)), 3000);
  check(r.v === false, 'a chosen audio out that cannot be used: sendAudio says it did not go out');
  check(!events.includes('ptt on') && radio.signals.requestToSend !== true, `the radio was never keyed (${events.join(', ') || 'nothing'})`);
  check(/can't be used/.test(status()), `the status says why: "${status()}"`);
  sink.bad.clear();
  save({ outputDevice: 'radio-usb2' });   // set slowly (150 ms): keying must wait for it
  events.length = 0;
  const ok = await sendAudio(tone(0.4));
  check(ok === true && events.indexOf('sink radio-usb2') >= 0 && events.indexOf('sink radio-usb2') < events.indexOf('ptt on'), `keyed only after the audio out was set (${events.join(', ')})`);
  sink.ms = 0;
  save({ outputDevice: '' });
  await sleep(20);
}

console.log('C1: a PTT off that fails');
{
  const radio = await usePort('kenwood', { pttMethod: 'rts', catRig: 'none' });
  const going = sendAudio(tone(1.6));
  await sleep(50);
  radio.breakSignals = true;
  const from = radio.signalCalls.length;
  const r = await within(going, 3000);
  check(r !== 'timeout', 'the transmission ended');
  check(ptt.isKeyed() === true, 'isKeyed() stays true: the radio may still be transmitting');
  check(radio.signalCalls.slice(from).some((s) => s.requestToSend === false && s.dataTerminalReady === false), 'both serial lines were told to drop');
  check($('tx-state').textContent !== 'RX' && /bad/.test($('tx-state').className), `the header does not say RX: "${$('tx-state').textContent}"`);
  check($('ptt-release').hidden === false, 'a Release PTT button shows');
  check(/PTT may still be on/.test(status()), `the status says so: "${status()}"`);
  const before = radio.signalCalls.length;
  const again = await within(sendAudio(tone(0.2)), 1000);
  check(again.v === false && !radio.signalCalls.slice(before).some((s) => s.requestToSend === true), 'a new transmission is refused, nothing keyed');
  radio.breakSignals = false;
  await sleep(400);   // the retry (100 ms here)
  check(ptt.isKeyed() === false && radio.signals.requestToSend === false, 'a retry released it once the line works again');
  check($('tx-state').textContent === 'RX' && $('ptt-release').hidden, 'the header says RX again, the button is gone');
  check(await sendAudio(tone(0.2)) === true && radio.signals.requestToSend === false, 'transmitting works again');
}

console.log('C2: radio control while transmitting');
{
  const radio = await usePort('kenwood', { catRig: 'kenwood', pttMethod: 'cat' });
  const going = sendAudio(tone(2.4));
  await sleep(80);
  check(radio.ptt === true, 'keyed by CAT');
  const locked = ['ptt-method', 'cat-rig', 'ptt-port', 'serial-baud', 'output-device'].filter((id) => $(id).disabled);
  check(locked.length === 5, `PTT method, radio type, port, baud and audio out are disabled (${locked.join(', ')})`);
  save({ pttMethod: 'none' });   // changed anyway (another tab, or a script)
  await sleep(150);
  check(radio.ptt === false, 'the change unkeyed the radio through the old CAT link first');
  await within(going, 3000);
  check(radio.ptt === false && !ptt.isKeyed(), 'still unkeyed at the end');
  check(!$('ptt-method').disabled && !$('cat-rig').disabled, 'the controls are enabled again');
}

console.log('C3: Stop, and a modem that never answers');
{
  const radio = await usePort('kenwood', { catRig: 'kenwood', pttMethod: 'cat' });
  const hung = { ...tone(0.4), more: () => new Promise(() => {}) };
  const going = sendAudio(hung);
  await sleep(150);
  check(radio.ptt === true && transmitting(), 'keyed, waiting for the next audio');
  stopTransmitting();
  const r = await within(going, 1000);
  check(r !== 'timeout' && r.v === false, 'Stop ended it at once');
  check(radio.ptt === false && !transmitting(), 'PTT released');
  if (tx.txLimits) tx.txLimits.moreMs = 400;
  const going2 = sendAudio({ ...tone(0.4), more: () => new Promise(() => {}) });
  const r2 = await within(going2, 3000);
  check(r2 !== 'timeout' && r2.v === false, 'with no Stop, a watchdog ends it');
  check(/stopped answering/.test(status()), `the status says why: "${status()}"`);
  check(radio.ptt === false && !transmitting(), 'PTT released');
}

console.log('C4: the page going away');
{
  const radio = await usePort('civ', { catRig: 'civ', pttMethod: 'cat', civAddress: 0x94 });
  await ptt.setPtt(true);
  check(radio.ptt === true, 'keyed by CI-V');
  radio.silent = true;   // a frequency read now waits the full 600 ms for its answer
  ptt.readFrequencyNow().catch(() => {});
  await sleep(30);
  radio.silent = false;
  const t0 = performance.now();
  fire('pagehide');
  while (radio.ptt && performance.now() - t0 < 1000) await sleep(5);
  const ms = performance.now() - t0;
  check(radio.ptt === false && ms < 200, `PTT off went ahead of the waiting read (${Math.round(ms)} ms)`);
  await sleep(700);

  const rts = await usePort('kenwood', { catRig: 'none', pttMethod: 'rts' });
  await ptt.setPtt(true);
  rts.signalCalls.length = 0;
  fire('pagehide');   // nothing awaited: the lines must be told at once
  check(rts.signalCalls.some((s) => s.requestToSend === false), 'RTS dropped synchronously on pagehide');
  await sleep(50);
  check(!ptt.isKeyed(), 'released');
}

save({ pttMethod: 'none', catRig: 'none', outputDevice: '' });
console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
