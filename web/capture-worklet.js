// AudioWorklet that forwards microphone/line-in audio to the modem worker in ~100 ms
// chunks, resampled to 48 kHz if the AudioContext runs at another rate.

const TARGET_RATE = 48000;
const CHUNK = 4800;

class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.out = null;                       // MessagePort to the modem worker
    this.taps = [];                        // ports that get a copy (audio.js addInputTap)
    this.buf = new Float32Array(CHUNK);
    this.fill = 0;
    this.step = sampleRate / TARGET_RATE;  // input samples per output sample
    this.pos = 0;                          // fractional read position into the current block
    this.prev = 0;                         // last sample of the previous block, for interpolation
    this.port.onmessage = (e) => {
      if (e.data === 'port') this.out = e.ports[0];
      if (e.data === 'tap') this.taps.push(e.ports[0]);
    };
  }

  emit(v) {
    this.buf[this.fill++] = v;
    if (this.fill === CHUNK) {
      for (const t of this.taps) t.postMessage(this.buf.slice());
      if (this.out) this.out.postMessage(this.buf, [this.buf.buffer]);
      this.buf = new Float32Array(CHUNK);
      this.fill = 0;
    }
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    if (this.step === 1) {
      for (let i = 0; i < ch.length; i++) this.emit(ch[i]);
    } else {
      // Linear interpolation; fine for a 2.5 kHz-wide signal at these rates.
      while (this.pos < ch.length) {
        const i = Math.floor(this.pos), frac = this.pos - i;
        const a = i === 0 ? this.prev : ch[i - 1];
        const b = ch[i];
        this.emit(a + (b - a) * frac);
        this.pos += this.step;
      }
      this.pos -= ch.length;
      this.prev = ch[ch.length - 1];
    }
    return true;
  }
}

registerProcessor('capture', CaptureProcessor);
