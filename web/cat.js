// CAT (computer-aided transceiver) protocols: key the radio and read its frequency over a serial
// port. No browser APIs here apart from the streams in CatLink, so the protocol code runs in Node too.
//
//   civ        Icom CI-V: binary frames FE FE <to> <from> <cmd> [sub] [data] FD. PTT is command
//              1C 00, which the IC-7300, IC-705, IC-9700, IC-7610, IC-7100, IC-7851 and later have;
//              older Icoms have no PTT command (use RTS/DTR for those).
//   kenwood    Kenwood and Elecraft text commands: "TX;" "RX;" "FA;" -> "FA00014230000;".
//   kenwood1   As kenwood, but "TX1;": TS-590, TS-890 and TS-2000 then take audio from the rear
//              data input or USB instead of the microphone.
//   yaesu      Newer Yaesu text commands (FT-991, FT-710, FTDX10, FTDX101): "TX1;" "TX0;" "FA;".
//   yaesu5     Older Yaesu 5-byte binary commands (FT-817, FT-818, FT-857, FT-897).

export const CONTROLLER = 0xe0;   // the CI-V address computers use

const bcdByte = (b) => (b >> 4) * 10 + (b & 15);
const text = (s) => new TextEncoder().encode(s);

// Each protocol: commands for PTT, a frequency read and a frequency set (the VFO A dial, in Hz),
// which reply each one gets, and a parser that takes one message off the front of the received bytes.
//   parse(buf, expect) -> null (need more bytes) | { consumed, msg }
//   msg: { kind: 'ack' | 'nak' | 'freq' | 'echo' | 'other', hz? }
export const PROTOCOLS = {
  civ: {
    label: 'Icom CI-V',
    baud: 19200,
    ptt: (on, o) => civFrame(o.civAddress, [0x1c, 0x00, on ? 1 : 0]),
    pttReply: 'ack',
    freq: (o) => civFrame(o.civAddress, [0x03]),
    setFreq: (hz, o) => civFrame(o.civAddress, [0x05, ...civBcd(hz)]),
    setFreqReply: 'ack',
    parse: parseCiv,
  },
  kenwood: {
    label: 'Kenwood / Elecraft (TX;)',
    baud: 9600,
    ptt: (on) => text(on ? 'TX;' : 'RX;'),
    pttReply: null,   // no answer to TX/RX
    freq: () => text('FA;'),
    setFreq: (hz, o) => text(`FA${digits(hz, o.faDigits || 11)};`),   // no answer; as many digits as the radio's own FA replies
    setFreqReply: null,
    parse: parseText,
  },
  kenwood1: {
    label: 'Kenwood TS-590/890/2000 (TX1;, rear or USB audio)',
    baud: 9600,
    ptt: (on) => text(on ? 'TX1;' : 'RX;'),
    pttReply: null,
    freq: () => text('FA;'),
    setFreq: (hz, o) => text(`FA${digits(hz, o.faDigits || 11)};`),
    setFreqReply: null,
    parse: parseText,
  },
  yaesu: {
    label: 'Yaesu FT-991, FT-710, FTDX10, FTDX101',
    baud: 38400,
    ptt: (on) => text(on ? 'TX1;' : 'TX0;'),
    pttReply: null,
    freq: () => text('FA;'),
    setFreq: (hz, o) => text(`FA${digits(hz, o.faDigits || 9)};`),   // 9 digits, the FTDX5000 and FT-950 8
    setFreqReply: null,
    parse: parseText,
  },
  yaesu5: {
    label: 'Yaesu FT-817, FT-818, FT-857, FT-897',
    baud: 4800,
    ptt: (on) => new Uint8Array([0, 0, 0, 0, on ? 0x08 : 0x88]),
    pttReply: 'ack',   // one status byte
    freq: () => new Uint8Array([0, 0, 0, 0, 0x03]),
    // 4 BCD bytes, most significant first, in 10 Hz, then command 01. The radios answer with one
    // byte or nothing, by model and firmware: send it and let that byte go by (settleMs).
    setFreq: (hz) => new Uint8Array([...bcdBytes(Math.round(hz / 10), 4).reverse(), 0x01]),
    setFreqReply: null,
    settleMs: 150,
    parse: parseYaesu5,
  },
};

const digits = (n, width) => String(Math.round(n)).padStart(width, '0');

// n as `count` BCD bytes, least significant first.
function bcdBytes(n, count) {
  const d = digits(n, count * 2);
  const out = [];
  for (let i = count * 2 - 2; i >= 0; i -= 2) out.push((Number(d[i]) << 4) | Number(d[i + 1]));
  return out;
}
// Icom frequency data: 5 BCD bytes in Hz, least significant first.
export const civBcd = (hz) => bcdBytes(hz, 5);

export function civFrame(to, body) {
  return new Uint8Array([0xfe, 0xfe, to & 0xff, CONTROLLER, ...body, 0xfd]);
}

// Icom frequency data: 4 or 5 BCD bytes, least significant first, in Hz.
export function civFrequency(data) {
  let hz = 0;
  for (let i = data.length - 1; i >= 0; i--) hz = hz * 100 + bcdByte(data[i]);
  return hz;
}

function parseCiv(buf) {
  let start = -1;
  for (let i = 0; i + 1 < buf.length; i++) if (buf[i] === 0xfe && buf[i + 1] === 0xfe) { start = i; break; }
  if (start < 0) return buf.length > 1 ? { consumed: buf.length - 1, msg: { kind: 'other' } } : null;
  if (start > 0) return { consumed: start, msg: { kind: 'other' } };   // noise before a frame
  let p = 2;
  while (p < buf.length && buf[p] === 0xfe) p++;   // some radios send extra preamble bytes
  const end = buf.indexOf(0xfd, p);
  if (end < 0) return null;
  const f = buf.subarray(p, end);   // to, from, cmd, ...
  const consumed = end + 1;
  if (f.length < 3) return { consumed, msg: { kind: 'other' } };
  const [to, from, cmd] = f;
  // CI-V is a shared bus: the interface hears our own command back.
  if (from === CONTROLLER) return { consumed, msg: { kind: 'echo' } };
  if (to !== CONTROLLER && to !== 0x00) return { consumed, msg: { kind: 'other' } };   // between other devices
  if (cmd === 0xfb) return { consumed, msg: { kind: 'ack' } };
  if (cmd === 0xfa) return { consumed, msg: { kind: 'nak' } };
  // 03: reply to a frequency read; 00: the radio announcing a new frequency (CI-V transceive).
  if ((cmd === 0x03 || cmd === 0x00) && (f.length === 7 || f.length === 8)) {
    return { consumed, msg: { kind: 'freq', hz: civFrequency(f.subarray(3)) } };
  }
  return { consumed, msg: { kind: 'other' } };
}

function parseText(buf) {
  const end = buf.indexOf(0x3b);   // ';'
  if (end < 0) return buf.length > 64 ? { consumed: buf.length, msg: { kind: 'other' } } : null;
  const s = new TextDecoder().decode(buf.subarray(0, end)).replace(/^[\s\0]+/, '');
  const consumed = end + 1;
  if (s === '?' || s === 'E' || s === 'O') return { consumed, msg: { kind: 'nak' } };
  const m = /^FA(\d{8,11})$/.exec(s);
  if (m) return { consumed, msg: { kind: 'freq', hz: Number(m[1]), digits: m[1].length } };
  return { consumed, msg: { kind: 'other' } };
}

// The 5-byte Yaesu protocol has no framing: a reply is just the next few bytes.
function parseYaesu5(buf, expect) {
  if (expect === 'freq') {
    if (buf.length < 5) return null;
    let tens = 0;   // 4 BCD bytes, most significant first, in units of 10 Hz; then the mode byte
    for (let i = 0; i < 4; i++) tens = tens * 100 + bcdByte(buf[i]);
    return { consumed: 5, msg: { kind: 'freq', hz: tens * 10 } };
  }
  if (!buf.length) return null;
  if (expect === 'ack') return { consumed: 1, msg: { kind: 'ack' } };   // 00 done, F0 already in that state
  return { consumed: buf.length, msg: { kind: 'other' } };
}

// A serial connection to one radio. port: a Web Serial port (or anything with the same
// readable/writable streams), already open. Commands go one at a time.
export class CatLink {
  constructor(port, protocol, opts = {}) {
    this.port = port;
    this.proto = PROTOCOLS[protocol];
    if (!this.proto) throw new Error(`Unknown CAT protocol ${protocol}`);
    this.opts = opts;
    this.buf = new Uint8Array(0);
    this.waiter = null;
    this.queue = Promise.resolve();
    this.onFrequency = null;   // (hz) for frequencies the radio announces by itself
    this.closed = false;
    this.reading = this.readLoop();
  }

  async readLoop() {
    while (!this.closed && this.port.readable) {
      try {
        this.reader = this.port.readable.getReader();
      } catch {
        return;   // someone else is reading this port
      }
      let ended = false;
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) { ended = true; break; }   // cancelled by close(), or the port closed
          this.receive(value);
        }
      } catch {
        // a break or framing error: Web Serial then offers a fresh stream, so carry on
        await new Promise((r) => setTimeout(r, 50));
      } finally {
        this.reader.releaseLock();
      }
      if (ended || this.closed) break;
    }
  }

  receive(bytes) {
    const b = new Uint8Array(this.buf.length + bytes.length);
    b.set(this.buf);
    b.set(bytes, this.buf.length);
    this.buf = b;
    for (;;) {
      const r = this.proto.parse(this.buf, this.waiter?.expect);
      if (!r) break;
      this.buf = this.buf.slice(r.consumed);
      const { msg } = r;
      if (msg.digits) this.faDigits = msg.digits;   // a frequency set uses the same width
      if (this.waiter && (msg.kind === this.waiter.expect || msg.kind === 'nak')) {
        const w = this.waiter;
        this.waiter = null;
        clearTimeout(w.timer);
        w.done(msg);
      } else if (msg.kind === 'freq') {
        this.onFrequency?.(msg.hz);   // unasked: the dial moved (CI-V transceive)
      }
      if (!this.buf.length) break;
    }
  }

  // One write at a time: an urgent command (PTT off) may come while a queued one is writing.
  write(bytes) {
    const go = async () => {
      const w = this.port.writable.getWriter();
      try { await w.write(bytes); } finally { w.releaseLock(); }
    };
    const p = (this.writing || Promise.resolve()).then(go, go);
    this.writing = p.catch(() => {});
    return p;
  }

  // Sends a command; if a reply is expected, waits for it. Returns the reply message or null.
  // urgent: jump the queue (PTT off): a command waiting for its reply (a frequency poll) is given
  // up, this one is sent at once, and the queued ones wait until it is done.
  command(bytes, expect, timeoutMs = 600, { urgent = false, skip = null } = {}) {
    const run = async () => {
      if (!urgent) while (this.urgent) await this.urgent;   // an urgent command first
      if (this.closed) throw new Error('The radio port is closed.');
      if (skip?.()) throw new Error('Cancelled.');
      this.buf = new Uint8Array(0);
      if (!expect) { await this.write(bytes); return null; }
      const reply = new Promise((resolve, reject) => {
        this.waiter = {
          expect,
          done: (msg) => (msg.kind === 'nak' ? reject(new Error('The radio refused the command.')) : resolve(msg)),
          fail: reject,
          timer: setTimeout(() => {
            if (this.waiter?.done === done) this.waiter = null;
            reject(new Error('No answer from the radio. Check the CAT settings, baud rate and port.'));
          }, timeoutMs),
        };
        const { done } = this.waiter;
      });
      await this.write(bytes);
      return reply;
    };
    if (urgent) {
      const w = this.waiter;
      if (w) { this.waiter = null; clearTimeout(w.timer); w.fail(new Error('Interrupted by PTT off.')); }
      const p = run();
      const settled = this.urgent = p.catch(() => {}).then(() => { if (this.urgent === settled) this.urgent = null; });
      return p;
    }
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  // PTT off is urgent: it goes before queued commands. A PTT on still queued when a later PTT
  // command comes is dropped, so an on can never follow the off that was meant to end it.
  async setPtt(on) {
    const seq = this.pttSeq = (this.pttSeq || 0) + 1;
    await this.command(this.proto.ptt(on, this.opts), this.proto.pttReply, 600,
      on ? { skip: () => this.pttSeq !== seq } : { urgent: true });
  }

  // Tunes the radio, then reads the dial back: the radio may round it or refuse a band it lacks.
  async setFrequency(hz) {
    if (this.proto.parse === parseText) {
      if (!this.faDigits) await this.readFrequency();   // learn the radio's FA width
      if (String(Math.round(hz)).length > this.faDigits) throw new Error(`The radio can't be set to ${formatFrequency(hz)}.`);
    }
    await this.command(this.proto.setFreq(hz, { ...this.opts, faDigits: this.faDigits }), this.proto.setFreqReply);
    if (this.proto.settleMs) await new Promise((r) => setTimeout(r, this.proto.settleMs));
    return this.readFrequency();
  }

  async readFrequency() {
    const msg = await this.command(this.proto.freq(this.opts), 'freq');
    return msg.hz;
  }

  async close() {
    this.closed = true;
    try { await this.reader?.cancel(); } catch {}
    await this.reading.catch(() => {});
  }
}

export function formatFrequency(hz) {
  if (!hz) return '';
  return (hz / 1e6).toFixed(hz % 1000 ? 4 : 3) + ' MHz';
}
