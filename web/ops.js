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
//   kind: picture | file | hybrid | bsr | fix | receipt | tune | id | message (text: the message)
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
// A completed QSO (FT8, FT4: dir 'qso') is a log record too.
export function loggable(e, myCall = '') {
  return !!e.callsign && e.callsign.toUpperCase() !== myCall.toUpperCase() && e.source !== 'recording' &&
    (e.dir === 'qso' || ['picture', 'file', 'hybrid', 'bsr', 'receipt', 'message', 'form'].includes(e.kind));
}

export function toAdif(entries, { myCall = '', myGrid = '', program = 'EasyPal Next', version = '0.1' } = {}) {
  const head = `Station log exported by ${program}\n` + adifField('ADIF_VER', '3.1.4') + adifField('PROGRAMID', program) +
    adifField('PROGRAMVERSION', version) + '<EOH>\n';
  const recs = entries.filter((e) => loggable(e, myCall)).map((e) => {
    const d = new Date(e.time).toISOString();
    if (e.dir === 'qso') return adifQso(e, myCall, myGrid);
    const what = { picture: 'received picture', file: 'received file', hybrid: 'received hybrid picture', bsr: 'BSR for', receipt: 'received our picture', message: 'text message' }[e.kind];
    return adifField('CALL', e.callsign.toUpperCase()) +
      adifField('QSO_DATE', d.slice(0, 10).replace(/-/g, '')) + adifField('TIME_ON', d.slice(11, 19).replace(/:/g, '')) +
      adifField('MODE', 'SSTV') +
      (e.freqHz ? adifField('FREQ', (e.freqHz / 1e6).toFixed(6)) + adifField('BAND', bandOf(e.freqHz)) : '') +
      (e.snr != null && Number.isFinite(e.snr) ? adifField('RST_RCVD', `${Math.round(e.snr)}`) : '') +
      adifField('STATION_CALLSIGN', myCall.toUpperCase()) +
      adifField('COMMENT', (e.kind === 'message' ? `HamDRM ${what}` : `HamDRM ${what} ${e.name || ''}`.trim()) + (e.mode ? `, ${e.mode}` : '')) + '<EOR>\n';
  });
  return head + recs.join('');
}

// A QSO with reports both ways, as WSJT-X logs it: MODE FT8 (FT4: MODE MFSK, SUBMODE FT4),
// RST_SENT/RCVD in dB, the grids, the date and time on and off (e.time is the time off), and the
// name and comment from the Log QSO dialog.
function adifQso(e, myCall, myGrid) {
  const date = (t) => new Date(t).toISOString().slice(0, 10).replace(/-/g, '');
  const time = (t) => new Date(t).toISOString().slice(11, 19).replace(/:/g, '');
  const on = e.timeOn || e.time;
  return adifField('CALL', e.callsign.toUpperCase()) +
    (e.grid ? adifField('GRIDSQUARE', e.grid) : '') +
    adifField('MODE', e.adifMode || e.kind.toUpperCase()) + (e.adifSubmode ? adifField('SUBMODE', e.adifSubmode) : '') +
    (e.rstSent ? adifField('RST_SENT', e.rstSent) : '') + (e.rstRcvd ? adifField('RST_RCVD', e.rstRcvd) : '') +
    adifField('QSO_DATE', date(on)) + adifField('TIME_ON', time(on)) + adifField('QSO_DATE_OFF', date(e.time)) + adifField('TIME_OFF', time(e.time)) +
    (e.freqHz ? adifField('FREQ', (e.freqHz / 1e6).toFixed(6)) + adifField('BAND', bandOf(e.freqHz)) : '') +
    (e.opName ? adifField('NAME', e.opName) : '') + (e.note ? adifField('COMMENT', e.note) : '') +
    adifField('STATION_CALLSIGN', myCall.toUpperCase()) + (myGrid ? adifField('MY_GRIDSQUARE', myGrid) : '') + '<EOR>\n';
}

const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCsv(entries) {
  const cols = ['time', 'dir', 'kind', 'callsign', 'name', 'snr', 'freqHz', 'mode', 'seconds', 'note', 'text'];
  return cols.join(',') + '\n' + entries.map((e) => cols.map((c) => csvCell(c === 'time' ? new Date(e.time).toISOString() : e[c])).join(',')).join('\n') + '\n';
}

// ---------------------------------------------------------------- text messages
// EasyPal's "Send Text" goes out as an ordinary file whose name ends in "-chat.chat"; EasyPal and
// QSSTV show a received .chat or .txt file as a message instead of a picture. The EasyPal binary
// builds the name from FormatDateTime('ddd-dd-mmm-yyy-hh-mm') and puts "de <call>" in the text.
// We add seconds to the name: the transport ID is a hash of the name, and two messages in the same
// minute must not look like one file to a receiver. Receivers go by the ".chat" suffix only.
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n) => String(n).padStart(2, '0');

export const MAX_MESSAGE = 2000;   // characters

export function chatFileName(date = new Date()) {
  const d = date;
  return `${DAYS[d.getUTCDay()]}-${two(d.getUTCDate())}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()}-` +
    `${two(d.getUTCHours())}-${two(d.getUTCMinutes())}-${two(d.getUTCSeconds())}-chat.chat`;
}

export const isMessageFile = (name) => /\.(chat|txt)$/i.test(name || '');

// "de CALL" line, then the text, CRLF line ends (EasyPal is a Windows program). Plain ASCII stays
// ASCII; anything else goes as UTF-8, which old EasyPal shows as odd characters.
export function encodeMessage(callsign, text) {
  const body = `de ${callsign}\r\n${text.replace(/\r?\n/g, '\r\n').trimEnd()}\r\n`;
  return new TextEncoder().encode(body);
}

// Bytes -> text. UTF-8 if it is valid UTF-8, else Windows-1252 (what EasyPal, a Delphi 7 program,
// writes). A first line "de <the sender's call>" is dropped: the page shows the callsign anyway.
export function decodeMessage(bytes, callsign = '') {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder('windows-1252').decode(bytes);
  }
  text = text.replace(/\r\n?/g, '\n').replace(/\0+$/, '').trim();
  const first = text.split('\n', 1)[0].trim();
  if (/^de\s+\S+$/i.test(first) && (!callsign || first.slice(3).trim().toUpperCase() === callsign.toUpperCase())) {
    text = text.slice(text.indexOf('\n') + 1 || text.length).trim();
  }
  return text;
}

// ---------------------------------------------------------------- waterfall scale and marks
// The waterfall shows 0 to 3 kHz across its width. A click or hover at x of a width-pixel
// waterfall is at wfHz Hz; a mark at hz, bw Hz wide, sits at wfBox's left and width (in %).
export const WF_MAX_HZ = 3000;
export const wfHz = (x, width) => Math.max(0, Math.min(WF_MAX_HZ, (x / width) * WF_MAX_HZ));
export function wfBox(hz, bw = 0) {
  const pct = (f) => Math.max(0, Math.min(100, (f / WF_MAX_HZ) * 100));
  const left = pct(hz);
  return { left, width: Math.max(0, pct(hz + bw) - left) };
}

// ---------------------------------------------------------------- waterfall brightness
// Each waterfall pixel's colour comes from its level in dBFS, as WSJT-X's Wide Graph "Gain" and
// "Zero": Zero (dB) moves the whole picture brighter or darker, Gain (dB) widens or narrows the
// range of levels between dark and white, so weak signals stand out (more gain) or strong ones
// don't saturate (less). Gain 0 spans 70 dB; each 10 dB of gain halves the span.
// With floorDb (the noise floor from spectrumFloorDb) the bottom follows the band noise instead of
// the fixed -110 dBFS, so the picture looks alike however loud the radio's audio is.
export const WF_FLOOR_DB = -110;   // fixed bottom of the colour range (Zero 0, no auto)
export const WF_SPAN_DB = 70;      // its width at Gain 0: -110..-40 dBFS
export const WF_NOISE_ABOVE = 15;  // auto: the noise floor sits this far (at Gain 0) above the bottom, a dark blue
export function wfLevels({ gain = 0, zero = 0, floorDb = null } = {}) {
  const span = WF_SPAN_DB / 2 ** (gain / 10);
  const bottom = Number.isFinite(floorDb) ? floorDb - WF_NOISE_ABOVE * (span / WF_SPAN_DB) : WF_FLOOR_DB;
  return { lo: bottom - zero, scale: 255 / span };
}
// A level (dBFS) -> colour index 0..255 (0 the darkest), with wfLevels' { lo, scale }.
export function wfIndex(db, { lo, scale }) {
  const i = (db - lo) * scale;
  return i >= 255 ? 255 : i > 0 ? i | 0 : 0;   // -Infinity (silence) and NaN go dark
}
// The noise level of one dBFS spectrum (AnalyserNode output), per bin: a low percentile of the bins
// between loHz and hiHz. Signals only raise the bins they sit on, so with an FT8 band more than
// half full this is still the noise between them (the channel monitor's in-band power is not: a
// steady carrier raises it). null for silence.
export function spectrumFloorDb(spectrumDb, hzPerBin, loHz = 300, hiHz = 2700, pct = 0.2) {
  const a = Math.max(0, Math.floor(loHz / hzPerBin)), b = Math.min(spectrumDb.length - 1, Math.ceil(hiHz / hzPerBin));
  const v = [];
  for (let i = a; i <= b; i++) if (Number.isFinite(spectrumDb[i])) v.push(spectrumDb[i]);
  if (v.length < (b - a + 1) / 2) return null;
  v.sort((x, y) => x - y);
  return v[Math.floor(v.length * pct)];
}

// ---------------------------------------------------------------- text in the waterfall
// EasyPal's "Waterfall Text" (fldigi calls it Video ID): audio whose spectrum draws a picture on
// every waterfall that tunes it. A bitmap's columns are frequencies across loHz..hiHz, its rows
// are moments in time. Waterfalls put the newest line on top, so the bottom row goes out first
// and the picture reads upright once it has scrolled in.
//   bitmap: { width, height, data: Float32Array (row-major, 0..1) }
export function waterfallPcm(bitmap, { loHz = 600, hiHz = 2400, rowSeconds = 0.12, sampleRate = SAMPLE_RATE, rms = DRM_RMS } = {}) {
  const { width, height, data } = bitmap;
  const n = Math.round(rowSeconds * sampleRate);
  const fade = Math.round(Math.min(0.02, rowSeconds / 4) * sampleRate);   // crossfade between rows
  const out = new Float32Array(n * height);
  const step = width > 1 ? (hiHz - loHz) / (width - 1) : 0;
  const freq = Array.from({ length: width }, (_, x) => loHz + x * step);
  // Schroeder phases (pi x^2 / width): with many columns on at once the sum stays close to its
  // average instead of piling up into peaks the radio would have to clip.
  const phase0 = Array.from({ length: width }, (_, x) => (Math.PI * x * x) / width);
  const level = (row, x) => (row >= 0 && row < height ? data[row * width + x] : 0);
  for (let r = 0; r < height; r++) {
    const row = height - 1 - r;                  // bottom row first
    const prev = height - r;                     // the row sent before this one (or none)
    const next = height - 2 - r;                 // the row sent after it (or none)
    for (let x = 0; x < width; x++) {
      const a = level(row, x);
      const ap = level(prev, x), an = level(next, x);
      if (!a && !ap && !an) continue;
      const w = (2 * Math.PI * freq[x]) / sampleRate;
      for (let i = 0; i < n; i++) {
        // Amplitude eases from the previous row's level into this one's over `fade` samples,
        // so a pixel switching on or off makes no click.
        let amp = a;
        if (i < fade) amp = ap + (a - ap) * (0.5 - 0.5 * Math.cos((Math.PI * i) / fade));
        else if (i >= n - fade && next < 0) amp = a * (0.5 + 0.5 * Math.cos((Math.PI * (i - (n - fade))) / fade));
        if (!amp) continue;
        const t = r * n + i;
        out[t] += amp * Math.sin(w * t + phase0[x]);
      }
    }
  }
  // Scale to the same average power as a HamDRM signal, peaks clipped to the int16 range.
  let sum = 0;
  for (const v of out) sum += v * v;
  const now = Math.sqrt(sum / out.length) || 1;
  const k = rms / now;
  const pcm = new Int16Array(out.length);
  for (let i = 0; i < out.length; i++) pcm[i] = Math.max(-32767, Math.min(32767, Math.round(out[i] * k * 32767)));
  return pcm;
}

// ---------------------------------------------------------------- hybrid
// Hybrid files are named "de_<call>-<n>-<name>" (EasyPal; "/" in the call is sent as "-").
// Returns the sender's callsign, or '' if the name isn't in that form.
export function hybridSender(remoteName) {
  const m = /^\.?de_(.+?)-\d+-./i.exec(remoteName || '');
  return m ? m[1].toUpperCase() : '';
}

// The server an announcement named, in the form our own server setting takes: the announcement's
// directory ends in HybridFiles1, which the relay adds back itself.
export function announcedServer(req) {
  return {
    host: String(req.host || ''), port: Number(req.port) || 21,
    user: String(req.user || ''), password: String(req.password || ''),
    directory: String(req.directory || '').replace(/^\/+|\/+$/g, '').replace(/\/?HybridFiles1$/i, ''),
  };
}

// ---------------------------------------------------------------- BSR / FIX
// The mode a FIX goes out in, as EasyPal's BSR menu sets it:
//  - 'auto' ("BSR Mode Automatic", EasyPal's default): the mode the BSR names, which is the mode
//    the asking station received the file in; our original mode if the BSR names none.
//  - 'user' ("BSR Mode User Select"): our current TX mode, except that a FIX may not use a higher
//    QAM than the request; then it goes out as 'auto' does ("FIX will be sent in AUTO mode").
// Reed-Solomon coding stays as sent: the segments asked for are segments of the coded file.
// requested: the BSR's mode or null; sent: the original send's options; mine: our TX options.
const MODE_KEYS = ['mode', 'qam', 'bandwidth', 'interleave', 'protection'];
const pickMode = (o) => Object.fromEntries(MODE_KEYS.map((k) => [k, Number(o?.[k]) || 0]));
// segmentSize: the BSR's segment size; the FIX cuts the file the same way, so in another mode the
// numbers it asks for still mean the same bytes.
export function fixMode(bsrMode, requested, sent, mine, segmentSize = 0) {
  const asked = pickMode(requested || sent);
  let mode = asked, note = '';
  if (bsrMode === 'user') {
    const own = pickMode(mine);
    if (own.qam > asked.qam) note = `${[4, 16, 64][own.qam]}-QAM is higher than the BSR's ${[4, 16, 64][asked.qam]}-QAM, so the FIX goes in the BSR's mode`;
    else mode = own;
  }
  return { opts: { ...sent, ...mode, ...(segmentSize > 0 ? { segmentSize } : {}) }, note };
}
