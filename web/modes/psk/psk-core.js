// The PSK mode's pieces that need no page: the receiver and transmitter around fldigi's modem
// (psk.mjs, built from ../../../modem/modes/psk), callsigns in received text, and the log entry.
// psk-worker.js runs the receiver and transmitter in a worker; test/psk.test.mjs runs the same
// code in Node. The modem works at 8 kHz, as in fldigi; it resamples the page's 48 kHz itself.

export const SUBMODES = {
  psk31: { id: 'psk31', name: 'PSK31', baud: 31, bw: 31.25 },
  psk63: { id: 'psk63', name: 'PSK63', baud: 63, bw: 62.5 },
  psk125: { id: 'psk125', name: 'PSK125', baud: 125, bw: 125 },
};
export const submodeOf = (id) => SUBMODES[id] || SUBMODES.psk31;

// ---------------------------------------------------------------- receive
// Characters as fldigi's receive pane shows them: CR is dropped (a line ends with CR LF), tab and
// backspace (0x08: delete the last character) kept, other control characters dropped. fldigi sends
// UTF-8, so bytes are decoded as UTF-8, across pushes.
export function cleanRx(text) {
  return text.replace(/[\x00-\x07\x0b-\x1f\x7f]/g, '');
}

export class PskRx {
  // m: the psk.mjs module. opts: { submode, hz, afc, squelch, level }
  constructor(m, opts = {}) {
    this.m = m;
    this.opts = { submode: 'psk31', hz: 1500, afc: true, squelch: true, level: 5, ...opts };
    this.decoder = new TextDecoder('utf-8');
    this.rx = null;
    this.make();
  }
  make() {
    this.rx?.delete();
    this.rx = new this.m.Receiver(submodeOf(this.opts.submode).baud);
    this.rx.setFrequency(this.opts.hz, false);
    this.apply();
  }
  apply() {
    this.rx.setAfc(!!this.opts.afc);
    this.rx.setSquelch(!!this.opts.squelch, Number(this.opts.level));
  }
  // Change settings; a new submode starts a new receiver on the same frequency.
  configure(opts) {
    const was = this.opts.submode;
    this.opts = { ...this.opts, ...opts, hz: this.rx.frequency() };
    if (opts.submode && opts.submode !== was) this.make(); else this.apply();
  }
  // Tune to hz. search: look for the signal within 25 Hz, as a click on fldigi's waterfall does.
  tune(hz, search = false) {
    this.rx.setFrequency(hz, search);
    this.opts.hz = this.rx.frequency();
  }
  // 48 kHz audio in; the text decoded from it out.
  push(samples) {
    return cleanRx(this.decoder.decode(this.rx.push(samples), { stream: true }));
  }
  // The receiver's state, as fldigi shows it: frequency (AFC moves it), signal quality 0-100 (the
  // squelch compares this), squelch open, and the status fields: S/N, and IMD (PSK31) or the phase
  // quality (PSK63, PSK125), from "S/N 23 dB", "IMD -28 dB", "Phase: 90%".
  stats() {
    const sn = this.rx.status1().match(/S\/N\s+(-?\d+)/);
    const imd = this.rx.status2().match(/IMD\s+(-?\d+)/);
    const phase = this.rx.status2().match(/Phase:\s*(\d+)%/);
    return {
      hz: Math.round(this.rx.frequency() * 10) / 10,
      metric: Math.round(this.rx.metric()),
      dcd: this.rx.dcd(),
      snr: sn ? Number(sn[1]) : null,
      imd: imd ? Number(imd[1]) : null,
      phase: phase ? Number(phase[1]) : null,   // PSK63 and PSK125: how clean the phase is, 0-100%
      status: [this.rx.status1(), this.rx.status2()].filter(Boolean).join(' · '),
    };
  }
  delete() { this.rx?.delete(); this.rx = null; }
}

// ---------------------------------------------------------------- transmit
// The text as fldigi sends it: a preamble of phase reversals, the characters in varicode, and a
// postamble of steady carrier. A new line goes out as CR LF, other characters as UTF-8.
// Returns { pcm: Int16Array 48 kHz, starts: the sample where each character of text starts going
// out (by UTF-16 index; -1 inside a character), seconds }.
export function encodePsk(m, text, submode, hz) {
  const enc = new TextEncoder();
  const bytes = [];
  const firstByte = new Array(text.length).fill(-1);
  for (let i = 0; i < text.length;) {
    const ch = String.fromCodePoint(text.codePointAt(i));
    firstByte[i] = bytes.length;
    if (ch === '\n') bytes.push(13, 10); else bytes.push(...enc.encode(ch));
    i += ch.length;
  }
  const { audio, charStarts } = m.encode(Uint8Array.from(bytes), submodeOf(submode).baud, hz);
  const pcm = new Int16Array(audio.length);
  for (let i = 0; i < audio.length; i++) pcm[i] = Math.round(Math.max(-1, Math.min(1, audio[i] / 1.08)) * 29000);
  const starts = firstByte.map((b) => (b < 0 ? -1 : charStarts[b]));
  return { pcm, starts, seconds: pcm.length / m.sampleRate };
}

export const pcmToFloat = (pcm) => Float32Array.from(pcm, (v) => v / 32768);

// ---------------------------------------------------------------- callsigns
// A word that looks like a callsign: a prefix (K, VE, 9A, E7), one digit, 1-4 letters, with an
// optional portable prefix or suffix (VE3/K1ABC, K1ABC/P). Grid squares (FN42, FN42AB), reports
// (599) and Q codes don't match.
const CALL = /^(?:[A-Z0-9]{1,4}\/)?(?:[A-Z]{1,2}|[0-9][A-Z]{1,2}|[A-Z][0-9])[0-9][A-Z]{1,4}(?:\/[A-Z0-9]{1,4})?$/;
export const isCallsign = (word) => CALL.test(String(word).toUpperCase());

// Text split into words and the gaps between them, each word marked if it is a callsign:
// [{ text, call: 'K1ABC' | null }]. Joined back, the pieces are the text.
export function splitCalls(text) {
  return text.split(/([^A-Za-z0-9/]+)/).filter((s) => s !== '').map((s) => ({ text: s, call: isCallsign(s) ? s.toUpperCase() : null }));
}

// ---------------------------------------------------------------- the log
// RST as typed: 3 digits (599), or 2 (59). Empty is allowed.
export const validRst = (s) => /^$|^[1-5][1-9][1-9]?$/.test(String(s ?? '').trim());

// A QSO for the station log (../../log.js). ADIF files PSK31 and PSK63 as MODE PSK with the
// submode (ADIF 3.1: SUBMODE PSK31, PSK63, PSK125).
export function pskLogEntry({ call, rstSent = '', rstRcvd = '', submode = 'psk31', freqHz = null, timeOn = null, time = Date.now(), opName = '', comment = '' }) {
  const sub = submodeOf(submode);
  const callsign = String(call || '').trim().toUpperCase();
  return {
    dir: 'qso', kind: 'psk', adifMode: 'PSK', adifSubmode: sub.name,
    callsign, rstSent: String(rstSent).trim(), rstRcvd: String(rstRcvd).trim(),
    time, timeOn: timeOn || time,
    name: [opName, sub.name, rstSent && `sent ${rstSent}`, rstRcvd && `received ${rstRcvd}`].filter(Boolean).join(', '),
    ...(opName ? { opName } : {}),
    ...(comment ? { note: comment } : {}),
    freqHz: freqHz || null,
  };
}

// What is wrong with a QSO before logging it, or '' if nothing.
export function checkQso({ call, rstSent, rstRcvd }) {
  const c = String(call || '').trim().toUpperCase();
  if (!c) return 'Enter their callsign in the Call box.';
  if (!/^[A-Z0-9/]+$/.test(c) || !/[0-9]/.test(c) || !/[A-Z]/.test(c)) return `"${c}" isn't a callsign.`;
  if (!validRst(rstSent) || !validRst(rstRcvd)) return 'A report is RST, like 599.';
  return '';
}
