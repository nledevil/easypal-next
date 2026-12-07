// Keeps the sound-card audio of the last reception, so it can be decoded again (EasyPal's
// "Replay RX") or saved as a WAV file.
//
// A reception starts when the modem finds HamDRM sync and ends once sync has been gone for
// `tail` seconds. The `preRoll` seconds before the sync are kept too, since the modem needs some
// audio to find the signal. A "reception" with under `minSync` seconds of sync is dropped, and the
// previous one kept: noise can give a moment of false sync, and so can sync left over from a
// recording or self-test the receiver decoded just before. A real transmission lasts far longer.
// Audio is stored as 16-bit samples; a reception is capped at `maxSeconds` (8 minutes at 48 kHz
// is 46 MB).
//
//   const rec = new RxRecorder({ sampleRate: 48000 });
//   rec.push(samples, rx.frameSync());   // Float32Array, after each block of live audio
//   rec.active                           // a reception is being recorded now
//   rec.last                             // Int16Array of the last finished reception, or null
//   rec.lastSeconds

export class RxRecorder {
  constructor({ sampleRate = 48000, preRoll = 5, tail = 5, minSync = 3, maxSeconds = 480 } = {}) {
    this.sampleRate = sampleRate;
    this.preRollSamples = Math.round(preRoll * sampleRate);
    this.tailSamples = Math.round(tail * sampleRate);
    this.maxSamples = Math.round(maxSeconds * sampleRate);
    this.minSyncSamples = Math.round(minSync * sampleRate);
    this.preRoll = [];        // Int16Array chunks, newest last, about preRollSamples in all
    this.preRollLength = 0;
    this.chunks = null;       // the reception being recorded, or null
    this.length = 0;
    this.sinceSync = 0;       // samples since sync was last seen
    this.synced = 0;          // samples with sync in the reception being recorded
    this.last = null;
    this.truncated = false;   // the last reception hit maxSeconds
  }

  get active() { return this.chunks !== null; }
  get lastSeconds() { return this.last ? this.last.length / this.sampleRate : 0; }

  push(samples, sync) {
    const chunk = toInt16(samples);
    if (!this.chunks) {
      if (sync) {
        this.chunks = this.preRoll;
        this.length = this.preRollLength;
        this.preRoll = [];
        this.preRollLength = 0;
        this.sinceSync = 0;
        this.synced = 0;
      } else {
        this.preRoll.push(chunk);
        this.preRollLength += chunk.length;
        while (this.preRoll.length > 1 && this.preRollLength - this.preRoll[0].length >= this.preRollSamples) {
          this.preRollLength -= this.preRoll.shift().length;
        }
        return;
      }
    }
    const room = this.maxSamples - this.length;
    this.chunks.push(room < chunk.length ? chunk.subarray(0, room) : chunk);
    this.length += Math.min(room, chunk.length);
    this.sinceSync = sync ? 0 : this.sinceSync + chunk.length;
    if (sync) this.synced += chunk.length;
    if (this.length >= this.maxSamples) this.finish(true);
    else if (this.sinceSync >= this.tailSamples) this.finish(false);
  }

  finish(truncated) {
    if (this.synced < this.minSyncSamples) {   // a moment of false sync: keep the last reception
      this.chunks = null;
      this.length = 0;
      return;
    }
    const out = new Int16Array(this.length);
    let at = 0;
    for (const c of this.chunks) { out.set(c, at); at += c.length; }
    this.last = out;
    this.truncated = truncated;
    this.chunks = null;
    this.length = 0;
  }
}

function toInt16(f) {
  const out = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(f[i] * 32767)));
  return out;
}

export function int16ToFloat(pcm) {
  const f = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) f[i] = pcm[i] / 32768;
  return f;
}
