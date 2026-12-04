// Operating aids, as on EasyPal's main window: Tune, CW ID, "Wait TX while QRM" and the station
// log's ADIF export. No browser APIs, so the tests run in Node.

export const SAMPLE_RATE = 48000;

// HamDRM audio averages about -15 dBFS (RMS 0.14-0.175, peaks 13-15 dB higher; measured on the
// encoder's output in modes A, B and E). Tune and CW ID use the same average level, so the radio's
// power meter shows what a picture will go out at.
export const DRM_RMS = 0.175;
const TONE_AMP = DRM_RMS * Math.SQRT2;   // a sine with that RMS

const ramp = (n, i) => 0.5 - 0.5 * Math.cos((Math.PI * i) / n);   // raised cosine, 0..1

// A steady tone, Int16 PCM. Ramped in and out so it doesn't click.
export function tonePcm({ seconds = 10, hz = 1500, sampleRate = SAMPLE_RATE, amp = TONE_AMP } = {}) {
  const n = Math.round(seconds * sampleRate);
  const edge = Math.round(0.01 * sampleRate);
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const env = Math.min(1, i < edge ? ramp(edge, i) : 1, n - 1 - i < edge ? ramp(edge, n - 1 - i) : 1);
    pcm[i] = Math.round(32767 * amp * env * Math.sin((2 * Math.PI * hz * i) / sampleRate));
  }
  return pcm;
}

export const MORSE = {
  A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---',
  K: '-.-', L: '.-..', M: '--', N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-',
  U: '..-', V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..',
  0: '-----', 1: '.----', 2: '..---', 3: '...--', 4: '....-', 5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.',
  '/': '-..-.', '?': '..--..', '.': '.-.-.-', ',': '--..--', '=': '-...-', '+': '.-.-.', '-': '-....-',
};

// Text -> on/off keying in dot units (PARIS timing: dot 1, dash 3, gap 1, letter 3, word 7).
// -> [{ on: boolean, units }]. Characters Morse has no code for are left out.
export function morseElements(text) {
  const out = [];
  const gap = (units) => {
    const last = out[out.length - 1];
    if (!last) return;                     // no gap before the first element
    if (!last.on) last.units = Math.max(last.units, units);
    else out.push({ on: false, units });
  };
  for (const word of text.toUpperCase().split(/\s+/).filter(Boolean)) {
    gap(7);
    for (const ch of word) {
      const code = MORSE[ch];
      if (!code) continue;
      gap(3);
      for (const el of code) {
        gap(1);
        out.push({ on: true, units: el === '.' ? 1 : 3 });
      }
    }
  }
  return out;
}

// Morse as audio. Each element is shaped with 5 ms raised-cosine edges, so the signal stays narrow.
export function morsePcm(text, { wpm = 20, hz = 1500, sampleRate = SAMPLE_RATE, amp = TONE_AMP } = {}) {
  const unit = Math.round((1.2 / wpm) * sampleRate);   // dot length in samples
  const edge = Math.min(Math.round(0.005 * sampleRate), Math.floor(unit / 2));
  const els = morseElements(text);
  const total = els.reduce((s, e) => s + e.units * unit, 0);
  const pcm = new Int16Array(total);
  let pos = 0;
  for (const e of els) {
    const n = e.units * unit;
    if (e.on) {
      for (let i = 0; i < n; i++) {
        const env = i < edge ? ramp(edge, i) : n - 1 - i < edge ? ramp(edge, n - 1 - i) : 1;
        const t = pos + i;
        pcm[t] = Math.round(32767 * amp * env * Math.sin((2 * Math.PI * hz * t) / sampleRate));
      }
    }
    pos += n;
  }
  return pcm;
}

// Several Int16 pieces with silence between them, as one transmission.
export function joinPcm(parts, gapSeconds = 0.5, sampleRate = SAMPLE_RATE) {
  const gap = Math.round(gapSeconds * sampleRate);
  const list = parts.filter((p) => p && p.length);
  const out = new Int16Array(list.reduce((s, p) => s + p.length, 0) + gap * Math.max(0, list.length - 1));
  let pos = 0;
  list.forEach((p, i) => {
    if (i) pos += gap;
    out.set(p, pos);
    pos += p.length;
  });
  return out;
}

// "Wait TX while QRM": is someone already on the channel? Fed every ~100 ms with the in-band audio
// power (dB) and whether the modem has frame sync. The noise floor is a low percentile of the last
// 2 minutes, so it follows band noise and the receiver's gain without a setting, while a station
// that has been sending for a minute still counts as a signal, not as noise.
export class ChannelMonitor {
  constructor({ windowMs = 120000, marginDb = 10, holdMs = 3000 } = {}) {
    Object.assign(this, { windowMs, marginDb, holdMs });
    this.samples = [];         // { t, db }
    this.lastBusy = -Infinity;
    this.lastSync = -Infinity;
    this.reason = '';
  }

  // db: in-band power in dB (any reference); sync: the modem is locked to a HamDRM signal.
  update(t, db, sync) {
    if (Number.isFinite(db)) this.samples.push({ t, db });
    while (this.samples.length && this.samples[0].t < t - this.windowMs) this.samples.shift();
    if (sync) { this.lastSync = t; this.lastBusy = t; this.reason = 'a HamDRM signal'; return; }
    const floor = this.floor();
    if (floor != null && Number.isFinite(db) && db > floor + this.marginDb) {
      this.lastBusy = t;
      this.reason = `a signal ${Math.round(db - floor)} dB over the noise`;
    }
  }

  floor() {
    if (this.samples.length < 20) return null;   // ~2 s of history before judging level
    const sorted = this.samples.map((s) => s.db).sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length * 0.1)];
  }

  // Busy now, or within the last holdMs (a pause between words or transmissions isn't "clear").
  busy(t) { return t - this.lastBusy < this.holdMs; }

  // Forget the level history, e.g. after our own transmission, which the receiver heard too.
  reset() { this.samples = []; this.lastBusy = -Infinity; this.reason = ''; }
}

// Mean power in dB of the bins between loHz and hiHz of a dBFS spectrum (AnalyserNode output).
export function bandPowerDb(spectrumDb, hzPerBin, loHz = 300, hiHz = 2700) {
  const a = Math.max(0, Math.floor(loHz / hzPerBin)), b = Math.min(spectrumDb.length - 1, Math.ceil(hiHz / hzPerBin));
  let sum = 0, n = 0;
  for (let i = a; i <= b; i++) {
    if (Number.isFinite(spectrumDb[i])) { sum += 10 ** (spectrumDb[i] / 10); n++; }
  }
  return n ? 10 * Math.log10(sum / n) : -Infinity;
}

// ---------------------------------------------------------------- station log
// Entries: { time (ms), dir: 'rx' | 'tx', kind, callsign, name, snr, freqHz, mode, seconds, note,
//            source: 'recording' for a file decoded from a recording rather than off the air }
//   kind: picture | file | hybrid | bsr | fix | receipt | tune | id
// ADIF has no HamDRM mode; QSSTV and most loggers file digital SSTV under SSTV.

const adifField = (tag, value) => {
  if (value == null || value === '') return '';
  const s = String(value);
  return `<${tag}:${new TextEncoder().encode(s).length}>${s} `;
};

export function bandOf(hz) {
  const mhz = hz / 1e6;
  const bands = [[1.8, 2, '160m'], [3.5, 4, '80m'], [5.06, 5.45, '60m'], [7, 7.3, '40m'], [10.1, 10.15, '30m'],
    [14, 14.35, '20m'], [18.068, 18.168, '17m'], [21, 21.45, '15m'], [24.89, 24.99, '12m'], [28, 29.7, '10m'],
    [50, 54, '6m'], [144, 148, '2m'], [420, 450, '70cm']];
  return bands.find(([lo, hi]) => mhz >= lo && mhz <= hi)?.[2] || '';
}

// Only entries that name another station make a log record: pictures and files received from it,
// BSRs it sent, and hybrid receipts (it fetched our picture). Not files decoded from a recording.
export function loggable(e, myCall = '') {
  return !!e.callsign && e.callsign.toUpperCase() !== myCall.toUpperCase() && e.source !== 'recording' &&
    ['picture', 'file', 'hybrid', 'bsr', 'receipt'].includes(e.kind);
}

export function toAdif(entries, { myCall = '', program = 'EasyPal Next', version = '0.1' } = {}) {
  const head = `Station log exported by ${program}\n` + adifField('ADIF_VER', '3.1.4') + adifField('PROGRAMID', program) +
    adifField('PROGRAMVERSION', version) + '<EOH>\n';
  const recs = entries.filter((e) => loggable(e, myCall)).map((e) => {
    const d = new Date(e.time).toISOString();
    const what = { picture: 'received picture', file: 'received file', hybrid: 'received hybrid picture', bsr: 'BSR for', receipt: 'received our picture' }[e.kind];
    return adifField('CALL', e.callsign.toUpperCase()) +
      adifField('QSO_DATE', d.slice(0, 10).replace(/-/g, '')) + adifField('TIME_ON', d.slice(11, 19).replace(/:/g, '')) +
      adifField('MODE', 'SSTV') +
      (e.freqHz ? adifField('FREQ', (e.freqHz / 1e6).toFixed(6)) + adifField('BAND', bandOf(e.freqHz)) : '') +
      (e.snr != null && Number.isFinite(e.snr) ? adifField('RST_RCVD', `${Math.round(e.snr)}`) : '') +
      adifField('STATION_CALLSIGN', myCall.toUpperCase()) +
      adifField('COMMENT', `HamDRM ${what} ${e.name || ''}`.trim() + (e.mode ? `, ${e.mode}` : '')) + '<EOR>\n';
  });
  return head + recs.join('');
}

const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCsv(entries) {
  const cols = ['time', 'dir', 'kind', 'callsign', 'name', 'snr', 'freqHz', 'mode', 'seconds', 'note'];
  return cols.join(',') + '\n' + entries.map((e) => cols.map((c) => csvCell(c === 'time' ? new Date(e.time).toISOString() : e[c])).join(',')).join('\n') + '\n';
}
