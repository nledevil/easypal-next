// RTTY:  node web/test/rtty.test.mjs [path/to/rtty.mjs]
// Checks the text helpers (what Baudot carries, callsigns in received text, the macros), then, if
// the modem has been built (modem/build-wasm/rtty.mjs, or the path given), sends text through
// fldigi's RTTY and decodes it back at 48 kHz, as the worker does (modes/rtty/receiver.js, fed in
// 100 ms blocks): letters and figures, noise, a frequency the AFC has to find, the shifts and
// speeds offered, reverse and unshift on space. Without a build that part is skipped: CI's web
// tests run before the modems are built, and its build job runs this file again with them.
import { existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { sendableText, looksLikeCall, splitWords, callIn, cleanRx, cqText, callDeText, trimText } from '../modes/rtty/text.js';
import { RttyModem, SHIFTS, BAUDS } from '../modes/rtty/receiver.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

console.log('Text');
{
  const s = sendableText('cq de n0xyz: rst 599, "ok"? 50% @home\r\nnext');
  check(s.text === 'CQ DE N0XYZ: RST 599, "OK"? 50 HOME\nNEXT', 'capitals, CR LF as a new line, figures kept');
  check(s.dropped.join('') === '%@', 'says what Baudot cannot carry');
  for (const c of ['K1ABC', 'N0XYZ', 'W1AW', 'VK4AES', '9A1AA', 'DL1SMF/P', 'EA8/G4ABC', '2E0ABC', 'K1ABC/MM']) check(looksLikeCall(c), `${c} is a callsign`);
  for (const w of ['599', '5NN', 'RST', 'TU', '73', 'QTH', 'CQ', 'DE', 'K', 'AB1', '1ABC']) check(!looksLikeCall(w), `${w} is not`);
  const words = splitWords('CQ DE K1ABC K1ABC,\nN0XYZ 599');
  check(words.map((w) => w.text).join('') === 'CQ DE K1ABC K1ABC,\nN0XYZ 599', 'words join back into the text');
  check(words.filter((w) => w.call).map((w) => w.text).join(' ') === 'K1ABC K1ABC, N0XYZ', 'callsigns marked, punctuation and all');
  check(callIn('K1ABC,') === 'K1ABC' && callIn('(W1AW)') === 'W1AW' && callIn('599') === '', 'the callsign in a word clicked');
  check(cleanRx('A\r\nB\x07C') === 'A\nBC', 'CR and the bell dropped from received text');
  check(cqText('N0XYZ').includes('CQ CQ CQ DE N0XYZ N0XYZ N0XYZ K') && callDeText('K1ABC', 'N0XYZ') === 'K1ABC DE N0XYZ ', 'macros');
  const long = 'x'.repeat(30) + '\n' + 'y'.repeat(30);
  check(trimText(long, 40) === 'y'.repeat(30), 'old text trimmed at a line start');
}

const here = dirname(fileURLToPath(import.meta.url));
const modPath = process.argv[2] || join(here, '../../modem/build-wasm/rtty.mjs');
if (!existsSync(modPath)) {
  console.log(`Round trip through the modem: skipped (no ${modPath}; build it with modem/modes/rtty/build.sh)`);
} else {
  const m = await (await import(pathToFileURL(modPath).href)).default();
  const modem = new RttyModem(m);
  let seed = 7;
  const gauss = () => {   // Box-Muller on a fixed LCG, so the test is the same every run
    const u = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) + 1) / 0x80000001;
    return Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
  };
  // The signal at half scale between 0.5 s and 1 s of silence, with Gaussian noise of this sigma
  // (0.25 is about 6 dB S/N in 3 kHz), fed to the receiver in 100 ms blocks.
  // from: keep only the text decoded after this many samples.
  const receive = (pcm, { sigma = 0.25, rxHz = 1500, from = 0 } = {}) => {
    const n = pcm.length + 72000;
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const k = i - 24000;
      x[i] = (k >= 0 && k < pcm.length ? 0.5 * pcm[k] / 29000 : 0) + sigma * gauss();
    }
    modem.reset();
    modem.setFrequency(rxHz);
    let text = '', last = null;
    for (let i = 0; i < n; i += 4800) { last = modem.push(x.subarray(i, i + 4800)); if (i >= from) text += last.text; }
    return { ...last, text: cleanRx(text) };
  };
  const roundTrip = (label, cfg, sent, { txHz = 1500, ...rx } = {}) => {
    modem.configure(cfg);
    const { pcm, echo } = modem.encode(sent, txHz);
    const got = receive(pcm, rx);
    return { ...got, pcm, echo };
  };
  const base = { shift: 170, baud: 45.45, reverse: false, usos: true, afc: true, squelch: true, squelchLevel: 10 };
  const msg = 'CQ CQ DE N0XYZ N0XYZ K\nK1ABC DE N0XYZ: RST 599 5NN, QTH 73-12/A? (OK) TU $1.50 & "HI"';

  console.log('Round trip through the modem (fldigi RTTY at 48 kHz)');
  {
    const r = roundTrip('', base, msg, { txHz: 1530, rxHz: 1500 });
    const secs = r.pcm.length / 48000;
    check(Math.abs(secs - (msg.length + 12) * 7.5 / 45.45) < 6, `45.45 baud, 7.5 bits a character: ${secs.toFixed(1)} s for ${msg.length} characters and the shifts`);
    check(r.text.includes(msg), 'letters and figures decoded through noise, 30 Hz off the receiver');
    console.log(`        got: ${JSON.stringify(r.text.trim())}`);
    check(Math.abs(r.freq - 1530) < 3, `AFC found the signal: receiver at ${r.freq.toFixed(1)} Hz`);
    check(r.metric > 50 && r.snr > 0, `signal metric ${r.metric.toFixed(0)}, s/n ${r.snr.toFixed(0)} dB`);
    const echoed = r.echo.map((e) => e.ch).join('').replace(/\r/g, '');
    check(echoed.startsWith(msg), 'the echo lists each character sent, in order');
    check(r.echo.every((e, i) => i === 0 || e.t > r.echo[i - 1].t) && r.echo.at(-1).t <= secs, 'echo times rise and fall within the audio');
  }
  {
    const fox = 'RYRYRY THE QUICK BROWN FOX 1234567890';
    const off = roundTrip('', { ...base, afc: false }, fox, { txHz: 1530, rxHz: 1500 });
    check(!off.text.includes(fox), 'without AFC, 30 Hz off does not decode cleanly');
    const on = roundTrip('', base, fox, { txHz: 1530, rxHz: 1500 });
    check(on.text.includes(fox), 'with AFC it does');
  }
  for (const shift of SHIFTS) {
    for (const baud of BAUDS) {
      const r = roundTrip('', { ...base, shift, baud }, `TEST ${shift} HZ ${baud} BD 12345 K1ABC`, { txHz: 1700, rxHz: 1700 });
      check(r.text.includes(`TEST ${shift} HZ ${baud} BD 12345 K1ABC`), `${shift} Hz shift, ${baud} baud`);
    }
  }
  {
    const r = roundTrip('', { ...base, reverse: true }, 'REVERSE 123 OK', { rxHz: 1500 });
    check(r.text.includes('REVERSE 123 OK'), 'reverse sent and received');
    modem.configure({ ...base, reverse: true });
    const { pcm } = modem.encode('REVERSE 123 OK', 1500);
    modem.configure(base);
    check(!receive(pcm).text.includes('REVERSE 123 OK'), 'reverse sent, normal received: no copy');
  }
  {
    // Unshift on space: a sender without USOS sends "1 23" as FIGS 1 space 2 3, and a USOS
    // receiver, back in letters after the space, prints "1 WE". A USOS sender sends FIGS again.
    modem.configure({ ...base, usos: false });
    const plain = modem.encode('A1 23', 1500).pcm;
    check(receive(plain).text.includes('A1 23'), 'without USOS at both ends, figures carry on after a space');
    modem.configure({ ...base, usos: true });
    check(receive(plain).text.includes('A1 WE'), 'a USOS receiver unshifts on the space');
    check(receive(modem.encode('A1 23', 1500).pcm).text.includes('A1 23'), 'a USOS sender shifts to figures again after the space');
  }
  {
    modem.configure(base);
    // fldigi's metric starts high after a reset, while its noise average builds up: from 3 s on.
    const r = receive(new Int16Array(48000 * 10), { from: 48000 * 3 });
    check(r.text.replace(/\s/g, '') === '', `noise alone: the squelch keeps the text clear (metric ${r.metric.toFixed(0)}, squelch ${base.squelchLevel})`);
    modem.configure({ ...base, squelch: false });
    const r2 = receive(new Int16Array(48000 * 10), { from: 48000 * 3 });
    check(r2.text.replace(/\s/g, '').length > 5, `squelch off: noise prints (${r2.text.replace(/\s/g, '').length} characters)`);
  }
  modem.delete();
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
