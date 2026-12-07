// EasyPal's five receive lamps: IO, Time, Frame, FAC, MSC. Operators tune by them: each stage of
// the HamDRM receiver's lock needs the one before it, so the first lamp that stays grey says what
// is wrong (no audio, no signal found, a signal too weak to decode...).
//
// The receiver's stages come from the modem (Receiver.state(), the same flags QSSTV's DRM status
// panel polls); IO comes from the audio the receiver is fed, measured in the worker by InputLevel.
// lampStates() is plain data so it can be tested in Node; showLamps() puts it on the page.

// A block of audio counts as clipping when this many samples are at full scale: one stray sample
// is not worth a red lamp, a run of them means the radio or sound card is overdriven.
const CLIP_LEVEL = 0.98;
const CLIP_SAMPLES = 3;
// Under -60 dBFS RMS: digital silence, a muted or wrong input. HamDRM decodes at low levels, but
// not from nothing.
const QUIET_RMS = 0.001;

// Measures what the receiver is being fed between two stats messages.
export class InputLevel {
  constructor() { this.reset(); }
  reset() { this.sumSq = 0; this.n = 0; this.peak = 0; this.clipped = 0; }
  push(samples) {
    for (let i = 0; i < samples.length; i++) {
      const a = Math.abs(samples[i]);
      this.sumSq += a * a;
      if (a > this.peak) this.peak = a;
      if (a >= CLIP_LEVEL) this.clipped++;
    }
    this.n += samples.length;
  }
  // { rms, peak, clipped } since the last read, or null if nothing arrived; starts a new window.
  read() {
    const out = this.n ? { rms: Math.sqrt(this.sumSq / this.n), peak: this.peak, clipped: this.clipped } : null;
    this.reset();
    return out;
  }
}

// Tooltips: what each lamp means. The current reading is added under it.
export const LAMPS = [
  { id: 'io', label: 'IO', title: 'IO: audio is reaching the receiver at a usable level. Amber: silent or very quiet (check the input device and the radio\'s audio level). Red: clipping (turn the input down).' },
  { id: 'time', label: 'Time', title: 'Time: the receiver has found a HamDRM signal and its symbol timing (and so the mode, A, B or E).' },
  { id: 'frame', label: 'Frame', title: 'Frame: the receiver has found where each transmission frame starts.' },
  { id: 'fac', label: 'FAC', title: 'FAC: the Fast Access Channel, which describes the signal (bandwidth, QAM, interleave), decodes with a good checksum. Amber: it is there but failing its checksum, a weak or distorted signal.' },
  { id: 'msc', label: 'MSC', title: 'MSC: the Main Service Channel, the picture or file data itself, decodes with a good checksum. Amber: data is arriving but failing its checksum, so segments are being lost.' },
];

// stats: { level: {rms, peak, clipped} | null, rx: {timeSync, frameSync, fac, msc} | null }, or null
// when nothing recent arrived. -> { io: {state, note}, time: ..., ... }, state: 'idle', 'good',
// 'warn' (seen but failing) or 'bad'.
export function lampStates(stats) {
  const idle = (note) => ({ state: 'idle', note });
  const out = {};
  const lv = stats?.level;
  if (!lv) out.io = idle('no audio');
  else if (lv.clipped >= CLIP_SAMPLES) out.io = { state: 'bad', note: 'clipping' };
  else if (lv.rms < QUIET_RMS) out.io = { state: 'warn', note: 'silent or very quiet' };
  else out.io = { state: 'good', note: `${(20 * Math.log10(lv.rms)).toFixed(0)} dBFS` };

  // Each stage counts only while the one before it holds, as on QSSTV's and EasyPal's panels:
  // the modem's FAC/MSC flags keep their last value after the signal goes.
  const rx = stats?.rx;
  out.time = rx?.timeSync ? { state: 'good', note: 'locked' } : idle('searching');
  out.frame = !rx?.timeSync ? idle('waiting for Time') : rx.frameSync ? { state: 'good', note: 'locked' } : idle('searching');
  if (!rx?.timeSync || !rx.frameSync) out.fac = idle('waiting for Frame');
  else if (rx.fac === 1) out.fac = { state: 'good', note: 'decoding' };
  else if (rx.fac === 0) out.fac = { state: 'warn', note: 'checksum failing' };
  else out.fac = idle('waiting');
  if (out.fac.state !== 'good') out.msc = idle('waiting for FAC');
  else if (rx.msc === 1) out.msc = { state: 'good', note: 'decoding' };
  else if (rx.msc === 2) out.msc = { state: 'good', note: 'decoding (a segment already received)' };
  else if (rx.msc === 0) out.msc = { state: 'warn', note: 'checksum failing' };
  else out.msc = idle('waiting');   // -1: no packet yet since the signal was found
  return out;
}

// Puts the states on the lamps (#lamp-io etc.), each with its tooltip and current reading.
export function showLamps(states) {
  for (const lamp of LAMPS) {
    const el = document.getElementById(`lamp-${lamp.id}`);
    if (!el) continue;
    const s = states[lamp.id];
    el.dataset.state = s.state;
    el.title = `${lamp.title}\nNow: ${s.note}.`;
  }
}
