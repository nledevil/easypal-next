// A pretend radio behind a pretend serial port, for testing cat.js without hardware.
// It has the readable/writable streams of a Web Serial port and answers like the real radios:
//   civ:      echoes every frame (shared bus), acks PTT and a frequency set (05) with FB, answers
//             03 with the frequency, and can announce a dial change unasked (transceive, command 00).
//   kenwood*, yaesu: text; TX/RX and FA<digits>; get no answer, FA; gets FA<digits>;
//   yaesu5:   5-byte commands; PTT and a frequency set (01) get one status byte, 03 gets 4 BCD bytes + mode.
// maxHz: the radio's top frequency; a set above it is refused (CI-V FA) or ignored.
// Works in Node 18+ and in the browser.
export class FakeRadio {
  constructor(protocol, { hz = 14230000, civAddress = 0x94, faDigits = protocol === 'yaesu' ? 9 : 11, noise = false, maxHz = 54e6 } = {}) {
    this.maxHz = maxHz;
    this.protocol = protocol;
    this.hz = hz;
    this.civAddress = civAddress;
    this.faDigits = faDigits;
    this.noise = noise;           // send a stray byte before each reply
    this.ptt = false;
    this.log = [];                // commands received, for checks
    this.silent = false;          // pretend the radio is off
    this.pending = new Uint8Array(0);
    this.stream = null;
    this.writable = new WritableStream({ write: (chunk) => this.hear(new Uint8Array(chunk)) });
    this.signals = {};
  }

  // Like Web Serial: once a reader cancels the stream, the next access gives a fresh one.
  get readable() {
    if (!this.stream) {
      this.stream = new ReadableStream({
        start: (c) => { this.out = c; },
        cancel: () => { this.stream = null; this.out = { enqueue() {} }; },
      });
    }
    return this.stream;
  }

  // Web Serial port surface used by ptt.js
  async open() {}
  async close() {}
  async setSignals(s) { Object.assign(this.signals, s); }
  getInfo() { return { usbVendorId: 0x10c4, usbProductId: 0xea60 }; }

  send(bytes) {
    if (this.silent) return;
    // arrive later and in two pieces, like a real UART; one reply after another, never mixed
    const later = (ms) => new Promise((r) => setTimeout(r, ms));
    this.line = (this.line || Promise.resolve()).then(async () => {
      await later(5);
      const cut = Math.max(1, bytes.length >> 1);
      if (this.noise) this.out.enqueue(new Uint8Array([0x00]));
      this.out.enqueue(bytes.slice(0, cut));
      await later(3);
      if (cut < bytes.length) this.out.enqueue(bytes.slice(cut));
    });
  }
  sendText(s) { this.send(new TextEncoder().encode(s)); }

  hear(chunk) {
    const b = new Uint8Array(this.pending.length + chunk.length);
    b.set(this.pending); b.set(chunk, this.pending.length);
    this.pending = b;
    if (this.protocol === 'civ') this.hearCiv();
    else if (this.protocol === 'yaesu5') this.hearYaesu5();
    else this.hearText();
  }

  hearCiv() {
    for (;;) {
      const end = this.pending.indexOf(0xfd);
      if (end < 0) return;
      const f = this.pending.slice(0, end + 1);
      this.pending = this.pending.slice(end + 1);
      this.send(f);   // the bus echo
      const [, , to, from, cmd, ...rest] = f;
      if (to !== this.civAddress) continue;
      const reply = (body) => this.send(new Uint8Array([0xfe, 0xfe, from, this.civAddress, ...body, 0xfd]));
      if (cmd === 0x1c && rest[0] === 0x00) {
        this.ptt = rest[1] === 1;
        this.log.push(this.ptt ? 'PTT on' : 'PTT off');
        reply([0xfb]);
      } else if (cmd === 0x03) {
        this.log.push('read freq');
        reply([0x03, ...civBcd(this.hz)]);
      } else if (cmd === 0x05 && rest.length === 6) {
        const hz = civHz(rest.slice(0, 5));
        this.log.push(`set ${hz}`);
        if (hz > this.maxHz) reply([0xfa]);
        else { this.hz = hz; reply([0xfb]); }
      } else {
        reply([0xfa]);
      }
    }
  }

  // The dial moved: an Icom with CI-V transceive on tells everyone.
  announce(hz) {
    this.hz = hz;
    this.send(new Uint8Array([0xfe, 0xfe, 0x00, this.civAddress, 0x00, ...civBcd(hz), 0xfd]));
  }

  hearText() {
    for (;;) {
      const end = this.pending.indexOf(0x3b);
      if (end < 0) return;
      const cmd = new TextDecoder().decode(this.pending.slice(0, end));
      this.pending = this.pending.slice(end + 1);
      this.log.push(cmd);
      const set = /^FA(\d+)$/.exec(cmd);
      if (cmd === 'FA') this.sendText('FA' + String(this.hz).padStart(this.faDigits, '0') + ';');
      else if (set && set[1].length === this.faDigits) { if (Number(set[1]) <= this.maxHz) this.hz = Number(set[1]); }
      else if (/^TX[01]?$/.test(cmd) && !(this.protocol === 'yaesu' && cmd === 'TX0')) this.ptt = true;
      else if (cmd === 'RX' || (this.protocol === 'yaesu' && cmd === 'TX0')) this.ptt = false;
      else this.sendText('?;');
    }
  }

  hearYaesu5() {
    while (this.pending.length >= 5) {
      const c = this.pending.slice(0, 5);
      this.pending = this.pending.slice(5);
      if (c[4] === 0x08 || c[4] === 0x88) {
        const on = c[4] === 0x08;
        this.log.push(on ? 'PTT on' : 'PTT off');
        this.send(new Uint8Array([this.ptt === on ? 0xf0 : 0x00]));
        this.ptt = on;
      } else if (c[4] === 0x01) {
        const tens = [...c.slice(0, 4)].reduce((a, b) => a * 100 + (b >> 4) * 10 + (b & 15), 0);
        this.log.push(`set ${tens * 10}`);
        if (tens * 10 <= this.maxHz) this.hz = tens * 10;
        this.send(new Uint8Array([0x00]));
      } else if (c[4] === 0x03) {
        this.log.push('read freq');
        const d = String(Math.round(this.hz / 10)).padStart(8, '0');
        const bcd = [0, 2, 4, 6].map((i) => (Number(d[i]) << 4) | Number(d[i + 1]));
        this.send(new Uint8Array([...bcd, 0x01]));   // mode 01 = USB
      }
    }
  }
}

function civHz(bytes) {
  let hz = 0;
  for (let i = bytes.length - 1; i >= 0; i--) hz = hz * 100 + (bytes[i] >> 4) * 10 + (bytes[i] & 15);
  return hz;
}

function civBcd(hz) {
  const d = String(hz).padStart(10, '0');
  const out = [];
  for (let i = 8; i >= 0; i -= 2) out.push((Number(d[i]) << 4) | Number(d[i + 1]));
  return out;   // least significant byte first
}
