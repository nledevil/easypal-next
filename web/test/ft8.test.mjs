// FT8 and FT4: the slot clock, the QSO sequence, ft8ts at 48 kHz, and the worker's live receiver on a
// simulated clock:  node web/test/ft8.test.mjs
import { encodeFT8, decodeFT8, decodeFT4, HashCallBook } from '../modes/ft8/vendor/ft8ts.js';
import { PROTOCOLS, DIALS, txHzFor, slotOf, slotStart, isEven, txSlot, utcLabel, clockError } from '../modes/ft8/slots.js';
import { parse, answer, step, sent, messages, newQso, fmtReport, grid4 } from '../modes/ft8/qso.js';
import { encode, encodePcm, onAir, sameText } from '../modes/ft8/signal.js';
import { bandOf } from '../log-format.js';
import { baseCall, isWorkedEntry, workedIndex, addWorked, workedStatus, workedTitle } from '../modes/ft8/worked.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const SR = 48000;
const T = Date.UTC(2026, 11, 6, 18, 0, 0);   // 18:00:00 UTC, the start of a 1st period

// Deterministic noise, so a failure can be repeated.
let seed = 12345;
const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32);
const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
const tx = (msg, hz) => encodeFT8(msg, { sampleRate: SR, samplesPerSymbol: SR * 0.16, baseFrequency: hz });
// A 6.048 s FT4 decode window (from a period's start) with signals as period() takes them.
function period4(signals, noise = 0.02) {
  const out = new Float32Array(Math.round(SR * 6.048));
  for (let i = 0; i < out.length; i++) out[i] = gauss() * noise;
  for (const s of signals) {
    const w = encode(s.msg, s.hz, SR, 'ft4'), at = Math.round((0.5 + (s.dt || 0)) * SR);
    for (let i = 0; i < w.length && at + i < out.length; i++) if (at + i >= 0) out[at + i] += w[i] * (s.amp ?? 0.05);
  }
  return out;
}
// A 15 s period: signals [{msg, hz, dt, amp}] over white noise of the given RMS.
function period(signals, noise = 0.02) {
  const out = new Float32Array(SR * 15);
  for (let i = 0; i < out.length; i++) out[i] = gauss() * noise;
  for (const s of signals) {
    const w = tx(s.msg, s.hz), at = Math.round((0.5 + (s.dt || 0)) * SR);
    for (let i = 0; i < w.length && at + i < out.length; i++) if (at + i >= 0) out[at + i] += w[i] * (s.amp ?? 0.05);
  }
  return out;
}

console.log('Slots');
{
  check(isEven(slotOf(T)) && !isEven(slotOf(T + 15000)) && isEven(slotOf(T + 30000)), ':00 and :30 are the 1st period, :15 and :45 the 2nd');
  check(utcLabel(T + 15000) === '18:00:15', 'UTC label');
  check(txSlot(T + 200, true, 1500) === slotOf(T), 'joins the current period 0.2 s in');
  check(txSlot(T + 2000, true, 1500) === slotOf(T) + 2, 'too late for this one: the next 1st period');
  check(txSlot(T + 200, false, 1500) === slotOf(T) + 1, 'the next 2nd period');
  check(txSlot(T + 16000, true) === slotOf(T) + 2, 'from inside a 2nd period');
  check(clockError([0.1, 0.2]) === null, 'too few stations to judge the clock');
  check(clockError([0.9, 1.1, 1.0, -0.4, 1.2]) === 1.0, 'median DT');
  const P4 = PROTOCOLS.ft4.periodMs;
  check(P4 === 7500 && slotStart(slotOf(T + 8000, P4), P4) === T + 7500, 'FT4: 7.5 s periods');
  check(isEven(slotOf(T + 15000, P4)) && !isEven(slotOf(T + 22500, P4)), 'FT4: :00, :15, :30, :45 are the 1st period');
  check(txSlot(T + 600, true, 700, P4) === slotOf(T, P4) && txSlot(T + 800, true, 700, P4) === slotOf(T, P4) + 2, 'FT4: joins 0.6 s late, not 0.8 s');
  check(txSlot(T + 100, false, 700, P4) === slotOf(T, P4) + 1, 'FT4: the next 2nd period, 7.5 s on');
  check(txHzFor(1234.6, 50) === 1235 && txHzFor(80, 50) === 200 && txHzFor(2990, 50) === 2950 && txHzFor(2990, 83.3) === 2917, 'TX frequency from a waterfall click: kept inside 200 Hz to 3 kHz');
  for (const p of ['ft8', 'ft4']) {
    const bands = DIALS[p].map(bandOf);
    check(bands.every(Boolean) && new Set(bands).size === bands.length, `${p.toUpperCase()} dials: one per band, each inside its band (${bands.join(' ')})`);
  }
  check(DIALS.ft8.includes(14074000) && DIALS.ft4.includes(14080000) && !DIALS.ft4.some((f) => DIALS.ft8.includes(f)), 'FT8 and FT4 dials differ (20 m: 14.074 and 14.080)');
}

console.log('Messages');
{
  check(parse('CQ K1ABC FN42').kind === 'cq' && parse('CQ K1ABC FN42').grid === 'FN42', 'CQ with a grid');
  check(parse('CQ POTA K1ABC FN42').what === 'POTA', 'directed CQ');
  check(parse('CQ K1ABC').from === 'K1ABC', 'CQ without a grid');
  check(parse('N0XYZ K1ABC -07').report === -7, 'report');
  check(parse('N0XYZ K1ABC R+03').rReport === 3, 'R report');
  check(parse('N0XYZ K1ABC RR73').rr73 && !parse('N0XYZ K1ABC RR73').grid, 'RR73 is not a grid');
  check(parse('N0XYZ <K1ABC> 73').s73, '73 from a hashed call');
  check(parse('TNX FOR QSO 73').kind === 'other', 'free text');
  check(fmtReport(-7) === '-07' && fmtReport(3) === '+03' && fmtReport(-60) === '-50', 'report format');
  check(grid4('fn42ab') === 'FN42' && grid4('XX99') === '', 'grid to 4 characters');
  const m = messages({ me: 'N0XYZ', myGrid: 'EN61', dx: 'K1ABC', rptSent: -12 });
  check(m[1] === 'K1ABC N0XYZ EN61' && m[2] === 'K1ABC N0XYZ -12' && m[3] === 'K1ABC N0XYZ R-12' && m[4] === 'K1ABC N0XYZ RR73' && m[5] === 'K1ABC N0XYZ 73' && m[6] === 'CQ N0XYZ EN61', 'Tx1 to Tx6');
  for (const n of [1, 2, 3, 4, 5, 6]) {
    let ok = true;
    try { tx(m[n], 1000); } catch { ok = false; }
    check(ok, `Tx${n} encodes`);
  }
}

console.log('QSO: answering a CQ');
{
  const me = 'N0XYZ', o = { me, now: 1 };
  let q = answer('CQ K1ABC FN42', { ...o, snr: -9 });
  check(q.dx === 'K1ABC' && q.dxGrid === 'FN42' && q.next === 1, 'click a CQ: Tx1 to them');
  q = step(q, 'W1AW K1ABC -05', { ...o, snr: -9 }).qso;
  check(q.next === 1, 'their report to someone else changes nothing');
  let r = step(q, 'N0XYZ K1ABC -11', { ...o, snr: -8 });
  check(r.changed && r.qso.next === 3 && r.qso.rptRcvd === -11 && r.qso.rptSent === -8, 'their report: Tx3 with ours');
  q = sent(r.qso, 3).qso;
  r = step(q, 'N0XYZ K1ABC RR73', { ...o, snr: -8 });
  check(r.qso.next === 5, 'RR73: Tx5');
  const s = sent(r.qso, 5);
  check(s.log && s.qso.done, 'sending 73 completes and logs it');
  check(!sent(s.qso, 5).log, 'logged once');
}

console.log('QSO: calling CQ');
{
  const me = 'N0XYZ', o = { me, now: 1 };
  let q = newQso({ next: 6 });
  check(!step(q, 'CQ K1ABC FN42', { ...o, snr: 0 }).changed, 'another CQ changes nothing');
  let r = step(q, 'N0XYZ K1ABC FN42', { ...o, snr: -14 });
  check(r.qso.dx === 'K1ABC' && r.qso.next === 2 && r.qso.rptSent === -14, 'an answer: Tx2 with our report');
  q = sent(r.qso, 2).qso;
  check(!step(q, 'N0XYZ W1AW FN31', { ...o, snr: -3 }).changed, 'a second caller is not taken over the first');
  r = step(q, 'N0XYZ K1ABC R-10', { ...o, snr: -12 });
  check(r.qso.next === 4 && r.qso.rptRcvd === -10 && r.qso.rptSent === -14, 'R report: Tx4, our report unchanged');
  let s = sent(r.qso, 4);
  check(s.log && s.qso.done, 'RR73 sent: logged, TX stops');
  r = step(s.qso, 'N0XYZ K1ABC R-10', { ...o, snr: -12 });
  check(r.qso.next === 4 && !r.qso.done, 'they repeat R-10 (missed our RR73): send it again');
  s = sent(r.qso, 4);
  check(!s.log && s.qso.done, '... without logging twice');
  r = step(s.qso, 'N0XYZ K1ABC 73', { ...o, snr: -12 });
  check(r.qso.done, 'their 73: done');
}

console.log('What goes on the air');
{
  const pcm = encodePcm('CQ N0XYZ EN61', 1500);
  check(pcm instanceof Int16Array && Math.abs(pcm.length / SR - 12.64) < 0.01, `48 kHz audio, ${(pcm.length / SR).toFixed(2)} s`);
  check(onAir('K1ABC N0XYZ RR73') === 'K1ABC N0XYZ RR73', 'a standard message as it is');
  check(onAir('TNX BOB 73 GL') === 'TNX BOB 73 GL', 'free text of 13 characters');
  check(onAir('THIS IS FAR TOO LONG FOR FT8') !== 'THIS IS FAR TOO LONG FOR FT8', `too long: cut to "${onAir('THIS IS FAR TOO LONG FOR FT8')}"`);
  check(!sameText(onAir('K1ABC N0CALL -07'), 'K1ABC N0CALL -07'), `a report after a non-standard call is lost ("${onAir('K1ABC N0CALL -07')}")`);
  check(sameText(' cq  k1abc fn42', 'CQ K1ABC FN42'), 'compare by words');
}

console.log('ft8ts at 48 kHz');
{
  const p = period([
    { msg: 'CQ K1ABC FN42', hz: 1200, amp: 0.02 },
    { msg: 'N0XYZ W1AW R-07', hz: 1800, dt: 0.3, amp: 0.01 },
    { msg: 'CQ DX JA1XYZ PM95', hz: 600, dt: -0.2, amp: 0.004 },
  ], 0.03);
  const t1 = performance.now();
  const got = decodeFT8(p, { sampleRate: SR, depth: 3, hashCallBook: new HashCallBook() });
  const ms = performance.now() - t1;
  const has = (m) => got.find((d) => d.msg.trim() === m);
  const cq = has('CQ K1ABC FN42');
  check(cq && Math.abs(cq.freq - 1200) < 5 && Math.abs(cq.dt) < 0.1, `CQ at 1200 Hz, DT ${cq?.dt?.toFixed(2)}`);
  const rr = has('N0XYZ W1AW R-07');
  check(rr && Math.abs(rr.dt - 0.3) < 0.1, `R-07 at DT ${rr?.dt?.toFixed(2)} (sent +0.3)`);
  check(has('CQ DX JA1XYZ PM95'), `the weak one, ${has('CQ DX JA1XYZ PM95')?.snr} dB`);
  check(got.length === 3, `no false decodes (${got.length})`);
  console.log(`    (${ms.toFixed(0)} ms at depth 3)`);
}

console.log('FT4 at 48 kHz');
{
  const w = encode('CQ K1ABC FN42', 1200, SR, 'ft4');
  check(w.length === SR * 5.04, `a transmission is 5.04 s (${(w.length / SR).toFixed(3)})`);
  check(encodePcm('CQ K1ABC FN42', 1200, SR, 'ft4').length === w.length, '16-bit audio for the transmitter');
  const got = decodeFT4(period4([
    { msg: 'CQ K1ABC FN42', hz: 1200, dt: 0 },
    { msg: 'N0XYZ W1AW R-07', hz: 1800, dt: 0.2 },
    { msg: 'K1ABC N0XYZ RR73', hz: 600, dt: -0.1, amp: 0.02 },
  ]), { sampleRate: SR, depth: 3 });
  const has = (m) => got.find((d) => d.msg.trim() === m);
  check(has('CQ K1ABC FN42') && Math.abs(has('CQ K1ABC FN42').freq - 1200) < 10, 'CQ at 1200 Hz');
  check(has('N0XYZ W1AW R-07') && Math.abs(has('N0XYZ W1AW R-07').dt - 0.25) < 0.1, `R-07 at DT ${has('N0XYZ W1AW R-07')?.dt?.toFixed(2)} (sent +0.2; FT4 reads its ramp-up symbol as +0.05)`);
  check(has('K1ABC N0XYZ RR73'), 'RR73');
  check(got.length === 3, `no false decodes (${got.length})`);
}

console.log('The worker, on a simulated clock');
{
  // The worker reads Date.now, sets an interval and talks with postMessage: give it fakes.
  let now = T - 3000;
  const realNow = Date.now;
  Date.now = () => now;
  const ticks = [];
  const realSetInterval = globalThis.setInterval;
  globalThis.setInterval = (fn) => { ticks.push(fn); return 0; };
  const out = [];
  globalThis.postMessage = (m) => out.push(m);
  await import('../modes/ft8/ft8-worker.js');
  globalThis.setInterval = realSetInterval;
  const send = (data, ports = []) => globalThis.onmessage({ data, ports });
  const settle = () => new Promise((r) => setTimeout(r, 0));   // requests are answered asynchronously
  send({ type: 'config', myCall: 'N0XYZ', depth: 2, clockOffset: 0 });

  // A fake audio port: blocks arrive late by 20-80 ms, and our sound card is 3 s into a period
  // that won't decode (only part heard); the next one carries a reply to us.
  const port = { onmessage: null, close() {} };
  send({ type: 'rxPort' }, [port]);
  const audio = new Float32Array(SR * 33);
  audio.set(period([{ msg: 'N0XYZ K1ABC -11', hz: 1500, dt: 0, amp: 0.03 }]), SR * 3);       // 18:00:00
  audio.set(period([{ msg: 'CQ W1AW FN31', hz: 900, dt: 0, amp: 0.03 }]), SR * 18);            // 18:00:15
  const t0 = now;
  for (let i = 0; i < audio.length; i += 4800) {
    now = t0 + ((i + 4800) / SR) * 1000 + 20 + rand() * 60;
    port.onmessage({ data: audio.slice(i, i + 4800) });
    ticks.forEach((f) => f());
  }
  const dec = out.filter((m) => m.type === 'decodes');
  check(dec.length === 2, `two periods decoded (${dec.map((d) => utcLabel(slotStart(d.slot))).join(', ')})`);
  const a = dec.find((d) => d.slot === slotOf(T)), b = dec.find((d) => d.slot === slotOf(T) + 1);
  check(a?.list.some((d) => d.msg === 'N0XYZ K1ABC -11' && Math.abs(d.dt) < 0.15), `18:00:00: N0XYZ K1ABC -11, DT ${a?.list[0]?.dt}`);
  check(b?.list.some((d) => d.msg === 'CQ W1AW FN31'), '18:00:15: CQ W1AW FN31');

  // Our clock 1 s fast: the stations' DT says so.
  out.length = 0;
  send({ type: 'txActive', on: false });
  now = T + 30000;
  send({ type: 'config', clockOffset: -1 });   // corrected: the same audio now lines up 1 s later
  send({ type: 'check', id: 8, text: 'K1ABC N0XYZ R-07' });
  await settle();
  check(out.find((m) => m.id === 8)?.result === 'K1ABC N0XYZ R-07', 'check: a standard message goes out whole');
  send({ type: 'decodeFile', id: 9, samples: audio.subarray(SR * 3) });
  await settle();
  const file = out.find((m) => m.id === 9)?.result;
  check(file?.length === 2 && file[0].list[0]?.msg === 'N0XYZ K1ABC -11' && file[1].list[0]?.msg === 'CQ W1AW FN31', 'a recording decodes period by period');

  // Switched to FT4: 7.5 s periods, decoded 6.2 s in, tagged FT4.
  out.length = 0;
  send({ type: 'config', proto: 'ft4', clockOffset: 0 });
  now = T + 60000 - 2000;
  send({ type: 'rxPort' }, [port]);
  const a4 = new Float32Array(SR * 18);
  a4.set(period4([{ msg: 'N0XYZ K1ABC R+02', hz: 1000, amp: 0.03 }]), SR * 2);              // 18:01:00.0
  a4.set(period4([{ msg: 'CQ TEST W1AW FN31', hz: 1400, amp: 0.03 }]), SR * 9.5);           // 18:01:07.5
  const s0 = now;
  for (let i = 0; i < a4.length; i += 4800) {
    now = s0 + ((i + 4800) / SR) * 1000 + 20 + rand() * 60;
    port.onmessage({ data: a4.slice(i, i + 4800) });
    ticks.forEach((f) => f());
  }
  const d4 = out.filter((m) => m.type === 'decodes');
  const P4 = PROTOCOLS.ft4.periodMs, first = slotOf(T + 60000, P4);
  check(d4.length === 2 && d4.every((d) => d.proto === 'ft4'), `FT4: two periods decoded (${d4.map((d) => utcLabel(slotStart(d.slot, P4))).join(', ')})`);
  check(d4.find((d) => d.slot === first)?.list.some((d) => d.msg === 'N0XYZ K1ABC R+02'), '18:01:00: N0XYZ K1ABC R+02');
  check(d4.find((d) => d.slot === first + 1)?.list.some((d) => d.msg === 'CQ TEST W1AW FN31'), '18:01:07.5: CQ TEST W1AW FN31');
  out.length = 0;
  send({ type: 'decodeFile', id: 10, samples: a4.subarray(SR * 2) });
  await settle();
  const f4 = out.find((m) => m.id === 10)?.result;
  check(f4?.[0]?.list[0]?.msg === 'N0XYZ K1ABC R+02' && f4?.[1]?.offset === 7.5 && f4[1].list[0]?.msg === 'CQ TEST W1AW FN31', 'FT4: a recording decodes in 7.5 s pieces');
  Date.now = realNow;
}

console.log('Worked before');
{
  check(baseCall('K1ABC') === 'K1ABC' && baseCall('k1abc/p') === 'K1ABC' && baseCall('VE3/K1ABC') === 'K1ABC', 'base call: K1ABC/P and VE3/K1ABC are K1ABC');
  check(baseCall('<K1ABC>') === 'K1ABC' && baseCall('W1AW/7') === 'W1AW' && baseCall('KH6/K1A') === 'K1A' && baseCall('K1ABC/MM') === 'K1ABC', 'base call: hashed <K1ABC>, W1AW/7, KH6/K1A, K1ABC/MM');
  check(baseCall('<...>') === '' && baseCall('') === '' && baseCall('DX') === '', 'not a call: unresolved hash, empty, a word');
  const qso = (callsign, kind, freqHz) => ({ dir: 'qso', kind, callsign, freqHz });
  const entries = [
    qso('K1ABC/P', 'ft8', 14074000),                       // 20m, portable
    qso('N0XYZ', 'ft4', 7047500),                          // 40m, FT4 counts too
    qso('W1AW', 'ft8', null),                              // no dial logged
    { dir: 'rx', kind: 'picture', callsign: 'K9EEE', freqHz: 14233000 },   // HamDRM: doesn't count
    { dir: 'tx', kind: 'ft8', callsign: '' },
  ];
  check(isWorkedEntry(entries[0]) && isWorkedEntry(entries[1]) && !isWorkedEntry(entries[3]) && !isWorkedEntry(entries[4]), 'FT8 and FT4 QSOs count, HamDRM pictures and transmissions don\'t');
  const ix = workedIndex(entries, bandOf);
  check(ix.size === 3 && !ix.has('K9EEE'), 'index has the three stations worked');
  check(workedStatus(ix, 'K1ABC', '20m') === 'worked' && workedStatus(ix, 'VE3/K1ABC', '20m') === 'worked' && workedStatus(ix, '<K1ABC>', '20m') === 'worked', 'K1ABC worked on 20m, under any portable form');
  check(workedStatus(ix, 'K1ABC', '40m') === 'other' && workedStatus(ix, 'N0XYZ', '20m') === 'other', 'worked on another band: other');
  check(workedStatus(ix, 'N0XYZ', '40m') === 'worked' && workedStatus(ix, 'N0XYZ', '') === 'worked', 'N0XYZ worked on 40m; band unknown: worked');
  check(workedStatus(ix, 'W1AW', '20m') === 'other' && workedStatus(ix, 'W1AW') === 'worked', 'a QSO with no dial: not "on this band", but worked');
  check(workedStatus(ix, 'K9EEE', '20m') === 'new' && workedStatus(ix, 'W9XYZ/P', '20m') === 'new', 'never worked: new');
  check(workedStatus(ix, '<...>', '20m') === '', 'an unresolved hash has no status');
  addWorked(ix, qso('VE3/K9EEE', 'ft8', 14074000), bandOf);
  check(workedStatus(ix, 'K9EEE', '20m') === 'worked', 'a QSO logged later is added to the index');
  check(workedIndex(entries, bandOf, ['ft4']).size === 1, 'per mode, if wanted: FT4 only has N0XYZ');
  check(workedTitle('new').startsWith('New') && workedTitle('other', '40m').includes('40m') && workedTitle('') === '', 'tooltips');
}

console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
process.exit(failures ? 1 : 0);
