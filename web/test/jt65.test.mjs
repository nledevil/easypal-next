// JT65 and JT9:  node web/test/jt65.test.mjs [path/to/jt65.mjs] [seeds]
// Checks the timing and dials, the JT message sequence (RRR and 73, no RR73; JT65's shorthand
// RO/RRR/73 and OOO), the log entry, then, if the JT modem has been built (modem/build-wasm/jt65.mjs,
// or the path given), sends messages through the page's own path: jt65.mjs's encoder, jt.js's
// 48 kHz FSK, white noise at a set S/N in 2500 Hz, a frequency offset and drift, jt.js's 48 -> 12 kHz
// decimator and the decoder, as the worker runs them. It prints how many decode at each S/N, next to
// WSJT-X's published thresholds (JT65A -25 dB, JT9 -27 dB, 50% decoded). Without a build the modem
// part is skipped (CI's web tests run before the modems are built).
import { existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { PROTOCOLS, DIALS, JT65_SUBMODES, signalWidth, isEven, slotOf, txSlot } from '../modes/ft8/slots.js';
import { parse, step, sent, messages, newQso, answer } from '../modes/ft8/qso.js';
import { draftFromQso, logEntry } from '../modes/ft8/logentry.js';
import { belongs } from '../modes/ft8/conversation.js';
import { JT, jtTones, jtPcm, jtDecode, jtSpacing } from '../modes/ft8/jt.js';
import { WORKED_KINDS } from '../modes/ft8/worked.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const SR = 48000;

console.log('Timing and dials');
{
  const j65 = PROTOCOLS.jt65, j9 = PROTOCOLS.jt9;
  check(Math.abs(j65.txMs - 126 * 4096 / 11.025) < 1 && Math.abs(j9.txMs - 85 * 576) < 1, 'JT65A 126 symbols of 4096/11025 s (46.8 s), JT9-1 85 of 0.576 s (49.0 s)');
  check(j65.periodMs === 60000 && j9.periodMs === 60000 && j65.txDelayMs === 1000 && j9.txDelayMs === 1000, '1-minute periods, transmissions 1 s in');
  check(j65.txDelayMs + j65.txMs < j65.decodeAtMs && j9.txDelayMs + j9.txMs < j9.decodeAtMs && j9.decodeAtMs <= 52000, 'decoded after the transmission is over, at 50 s');
  check(Math.abs(1 / JT.jt65.symbolSec - 2.6917) < 1e-3 && Math.abs(1 / JT.jt9.symbolSec - 1.7361) < 1e-3, 'tone spacings 2.69 and 1.74 Hz');
  check(DIALS.jt65.includes(14076000) && DIALS.jt65.includes(7076000) && DIALS.jt9.includes(14078000) && DIALS.jt9.includes(7078000), 'WSJT-X dials: JT65 14.076, 7.076; JT9 14.078, 7.078');
  check(Math.abs(jtSpacing('jt65', 'B') - 5.3833) < 1e-3 && Math.abs(jtSpacing('jt65', 'C') - 10.7666) < 1e-3 && jtSpacing('jt9', 'C') === 1 / JT.jt9.symbolSec, 'JT65B and C: tones 5.38 and 10.77 Hz apart (JT9 has no submodes)');
  check(signalWidth(j65, 'A').bw === 177 && signalWidth(j65, 'B').bw === 355 && signalWidth(j65, 'C').bw === 711 && signalWidth(j9, 'C').bw === j9.bandwidthHz,
    'JT65A, B, C 177, 355, 711 Hz wide (WSJT-X: 178, 355, 711)');
  check(Object.values(JT65_SUBMODES).map((x) => `${x.nsubmode}${x.mode65}`).join() === '01,12,24', "WSJT-X's nsubmode 0-2, mode65 = 2**nsubmode");
  const t = Date.UTC(2026, 11, 8, 18, 0, 30);
  check(isEven(slotOf(t, 60000)) && txSlot(t, false, 3000, 60000) === slotOf(t, 60000) + 1, 'even minutes are the 1st period');
}

console.log('Messages and sequence');
{
  const jt = messages({ me: 'N0XYZ', myGrid: 'EN61', dx: 'K1ABC', rptSent: -15, style: 'jt' });
  check(jt[2] === 'K1ABC N0XYZ -15' && jt[3] === 'K1ABC N0XYZ R-15' && jt[4] === 'K1ABC N0XYZ RRR' && jt[5] === 'K1ABC N0XYZ 73', 'JT: Tx4 RRR, no RR73');
  check(messages({ me: 'N0XYZ', dx: 'K1ABC', rptSent: 3, style: 'jt' })[2] === 'K1ABC N0XYZ -01' && messages({ me: 'N0XYZ', dx: 'K1ABC', rptSent: -40, style: 'jt' })[2] === 'K1ABC N0XYZ -30', 'JT reports -01 to -30');
  const sh = messages({ me: 'N0XYZ', myGrid: 'EN61', dx: 'K1ABC', style: 'sh' });
  check(sh[2] === 'K1ABC N0XYZ EN61 OOO' && sh[3] === 'RO' && sh[4] === 'RRR' && sh[5] === '73', 'Sh: OOO, RO, RRR, 73');
  check(parse('RRR').kind === 'short' && parse('RO').what === 'RO' && parse('73').what === '73', 'shorthand messages parse');
  const o = parse('N0XYZ K1ABC FN42 OOO');
  check(o.kind === 'std' && o.ooo && o.grid === 'FN42', 'an OOO message parses');

  // Calling CQ, JT style: they answer, we send -15, they R-12, we RRR (not the end), they 73, we 73: logged.
  const opt = { me: 'N0XYZ', snr: -15, now: 1 };
  let q = newQso({ next: 6 });
  q = step(q, 'N0XYZ K1ABC FN42', opt).qso;
  check(q.dx === 'K1ABC' && q.next === 2, 'an answer to our CQ: Tx2');
  q = sent(q, 2, 'jt').qso;
  q = step(q, 'N0XYZ K1ABC R-12', opt).qso;
  check(q.next === 4 && q.rptRcvd === -12, 'R-12: Tx4 (RRR)');
  let s = sent(q, 4, 'jt');
  check(!s.log && !s.qso.done, 'RRR sent: not over yet');
  q = step(s.qso, 'N0XYZ K1ABC 73', opt).qso;
  check(q.next === 5 && !q.done, 'their 73: send ours');
  s = sent(q, 5, 'jt');
  check(s.log && s.qso.done, '73 sent: logged');

  // Answering a CQ with Sh: Tx1, they OOO, we RO, they RRR, we 73.
  q = answer('CQ K1ABC FN42', { me: 'N0XYZ', snr: -20, now: 1 });
  q = step(q, 'N0XYZ K1ABC FN42 OOO', opt).qso;
  check(q.next === 3 && q.rptRcvd === 'O', 'OOO: send RO');
  q = sent(q, 3, 'sh').qso;
  q = step(q, 'RRR', opt).qso;
  check(q.next === 5, 'RRR heard (no calls: the DX on our frequency): send 73');
  s = sent(q, 5, 'sh');
  check(s.log && s.qso.done, '73 sent: logged');
  check(step(newQso({ next: 6 }), 'RRR', opt).changed === false, 'a shorthand message while calling CQ changes nothing');
  check(belongs(parse('RRR'), { me: 'N0XYZ', dx: 'K1ABC' }) === 'from-dx', 'in the QSO conversation');

  const e = logEntry(draftFromQso({ ...s.qso, rptSent: -20 }, { kind: 'jt65', freqHz: 14076000, now: 2 }));
  check(e.adifMode === 'JT65' && e.kind === 'jt65' && e.rstRcvd === 'O' && e.rstSent === '-20', 'logged as ADIF mode JT65, report O');
  const eb = logEntry(draftFromQso(s.qso, { kind: 'jt65', submode: 'B' })), ec = logEntry(draftFromQso(s.qso, { kind: 'jt65', submode: 'C' }));
  check(eb.adifMode === 'JT65' && eb.adifSubmode === 'JT65B' && ec.adifSubmode === 'JT65C' && eb.kind === 'jt65' && !('adifSubmode' in e),
    'JT65B and JT65C: ADIF mode JT65 with SUBMODE JT65B / JT65C (JT65A: plain JT65)');
  check(!('adifSubmode' in logEntry(draftFromQso(s.qso, { kind: 'jt9', submode: 'B' }))), 'no submode for JT9');
  check(logEntry(draftFromQso(s.qso, { kind: 'jt9' })).adifMode === 'JT9' && WORKED_KINDS.includes('jt65') && WORKED_KINDS.includes('jt9'), 'JT9 too; both count as worked');
}

const here = dirname(fileURLToPath(import.meta.url));
const wasm = process.argv[2] || join(here, '../../modem/build-wasm/jt65.mjs');
if (!existsSync(wasm)) {
  console.log(`\nSkipped the modem part: ${wasm} isn't built (modem/modes/jt65/build.sh).`);
} else {
  const m = await (await import(pathToFileURL(wasm).href)).default();
  const SEEDS = Number(process.argv[3]) || 3;

  console.log('Encoder');
  {
    const cq = jtTones(m, 'cq k1abc fn42', 'jt65');
    check(cq.sent === 'CQ K1ABC FN42' && cq.itype === 1 && cq.tones.length === 126, 'CQ K1ABC FN42: 126 tones');
    check(cq.tones.filter((x) => x === 0).length === 63 && cq.tones.every((x) => x === 0 || (x >= 2 && x <= 65)), 'half of them the sync tone, the rest 2-65');
    const r = jtTones(m, 'RRR', 'jt65');
    check(r.itype === 7 && r.tones.every((x, i) => x === (Math.floor(i / 4) % 2 ? 30 : 0)), 'RRR: shorthand, tones 0 and 30 by fours');
    const ooo = jtTones(m, 'K1ABC N0XYZ FN42 OOO', 'jt65');
    check(ooo.sent === 'K1ABC N0XYZ FN42 OOO', 'an OOO message');
    const ft = jtTones(m, 'TNX BOB 73 GL GOOD', 'jt65');
    check(ft.itype === 6 && ft.sent === 'TNX BOB 73 GL', 'free text: cut to 13 characters, and says so');
    // JT65B and C: the same tones, 2 and 4 times as far apart (RRR's 2nd tone, 30 spacings up, by Goertzel).
    const at = (pcm, from, n, f) => { let re = 0, im = 0; for (let i = from; i < from + n; i++) { re += pcm[i] * Math.cos(2 * Math.PI * f * i / SR); im += pcm[i] * Math.sin(2 * Math.PI * f * i / SR); } return Math.hypot(re, im); };
    const seg = Math.round(4 * SR * JT.jt65.symbolSec), peakOf = (sub) => {
      const pcm = jtPcm(r.tones, 1000, 'jt65', SR, { submode: sub });
      let best = 0, bestHz = 0;
      for (let f = 1000; f <= 1400; f += 0.5) { const v = at(pcm, seg + 2000, seg - 4000, f); if (v > best) { best = v; bestHz = f; } }
      return bestHz;
    };
    check(Math.abs(peakOf('A') - 1080.75) < 1 && Math.abs(peakOf('B') - 1161.5) < 1 && Math.abs(peakOf('C') - 1323) < 1, 'RRR at 1000 Hz: its upper tone at 1081, 1161 and 1323 Hz in A, B and C');
    const j9 = jtTones(m, 'K1ABC N0XYZ -15', 'jt9');
    check(j9.tones.length === 85 && j9.tones.every((x) => x >= 0 && x <= 8) && j9.sent === 'K1ABC N0XYZ -15', 'JT9: 85 tones of 9');
  }

  // A minute: noise of unit variance at 48 kHz (so 2500/24000 of it in 2500 Hz) and the message
  // 1 s in at snr dB, hz, drifting drift Hz over the transmission.
  let seed = 1;
  const rand = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 2 ** 32; };
  const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
  function minute(proto, msg, { snr, hz, drift = 0, bend = 0, dt = 0, submode = 'A' }) {
    const out = new Float32Array(SR * 52);
    for (let i = 0; i < out.length; i++) out[i] = gauss();
    const pcm = jtPcm(jtTones(m, msg, proto).tones, hz, proto, SR, { drift, bend, submode });
    const amp = Math.sqrt((2 * 2500) / (SR / 2)) * 10 ** (snr / 20) / 29000, at = Math.round((1 + dt) * SR);
    for (let i = 0; i < pcm.length && at + i < out.length; i++) out[at + i] += pcm[i] * amp;
    return out;
  }

  let wrong = 0;
  function trial(proto, msg, snrs, opts = {}) {
    const row = [];
    for (const snr of snrs) {
      let ok = 0, snrSum = 0, worst = 0;
      for (let k = 0; k < SEEDS; k++) {
        seed = 1000 * (snr + 100) + k + 1;
        const hz = 1000 + 300 * k + 7.3, drift = opts.drift != null ? (k % 2 ? 1 : -1) * opts.drift : k % 2 ? 1.5 : -1;
        const list = jtDecode(m, minute(proto, msg, { snr, hz, drift, bend: opts.bend, dt: 0.3 * (k - 1), submode: opts.submode }), proto, { rxHz: hz, depth: 3, ...opts });
        for (const d of list) if (d.msg !== msg) { wrong++; console.log(`    wrong decode at ${snr} dB: "${d.msg}"`); }
        const d = list.find((x) => x.msg === msg && Math.abs(x.freq - hz) < 5);
        if (d) { ok++; snrSum += d.snr; worst = Math.max(worst, Math.abs(d.snr - snr)); }
      }
      row.push({ snr, ok, reported: ok ? Math.round(snrSum / ok) : null, mean: ok ? snrSum / ok : null, worst });
    }
    console.log(`  ${proto}${opts.submode ?? ''} "${msg}" (${SEEDS} each, drift ${opts.drift ?? 'up to 1.5'} Hz${opts.bend ? `, bent ${opts.bend} Hz` : ''}): ` + row.map((r) => `${r.snr} dB ${r.ok}/${SEEDS}${r.reported != null ? ` (reads ${r.reported})` : ''}`).join(', '));
    return row;
  }

  // The reported S/N, where every one decoded (at the threshold only the lucky ones do, and read high):
  // on average within 1 dB of the S/N sent, and none more than 2 dB off.
  const reads = (rows, what) => {
    const full = rows.filter((r) => r.ok === SEEDS);
    check(full.length > 0 && full.every((r) => Math.abs(r.mean - r.snr) <= 1 && r.worst <= 2),
      `${what}: reports its S/N within 1 dB (${full.map((r) => `${r.snr} reads ${r.mean.toFixed(1)}`).join(', ')})`);
  };

  console.log('JT65A decodes (WSJT-X: -25 dB)');
  const t0 = performance.now();
  const cq = trial('jt65', 'CQ K1ABC FN42', [-20, -23, -24, -25, -26]);
  check(cq[0].ok === SEEDS && cq[1].ok === SEEDS, 'CQ K1ABC FN42: every one at -20 and -23 dB');
  reads(cq.slice(0, 3), 'CQ K1ABC FN42');
  const rpt = trial('jt65', 'K1ABC N0XYZ -15', [-20, -23, -25]);
  check(rpt[0].ok === SEEDS && rpt[1].ok === SEEDS, 'K1ABC N0XYZ -15: every one at -20 and -23 dB');
  reads(rpt.slice(0, 2), 'K1ABC N0XYZ -15');
  const rrr = trial('jt65', 'RRR', [-10, -18, -24, -27, -29], { shorthand: true });
  check(rrr[2].ok === SEEDS && rrr[3].ok === SEEDS, 'RRR (Sh on): every one at -24 and -27 dB');
  reads(rrr.slice(0, 4), 'RRR (Sh on), -10 to -27 dB');
  const ro = trial('jt65', 'RO', [-14, -26], { shorthand: true });
  reads(ro, 'RO (Sh on)');
  const ooo = trial('jt65', 'K1ABC N0XYZ FN42 OOO', [-22], { shorthand: true });
  check(ooo[0].ok === SEEDS, 'an OOO message (Sh on) at -22 dB');
  console.log(`  (${Math.round((performance.now() - t0) / 1000)} s)`);

  // JT65B and C: the A tests again (WSJT-X: B -24 dB, C -23; theirs are for EME, with Doppler
  // spread; here the signal is clean, so B and C come out about where A does).
  for (const [submode, published] of [['B', -24], ['C', -23]]) {
    console.log(`JT65${submode} decodes (WSJT-X: ${published} dB)`);
    const t1 = performance.now();
    const cqs = trial('jt65', 'CQ K1ABC FN42', [-20, -23, -24, -25], { submode });
    check(cqs[0].ok === SEEDS && cqs[1].ok === SEEDS, `JT65${submode} CQ K1ABC FN42: every one at -20 and -23 dB`);
    reads(cqs.slice(0, 2), `JT65${submode} CQ K1ABC FN42`);
    const rs = trial('jt65', 'K1ABC N0XYZ -15', [-22], { submode });
    check(rs[0].ok === SEEDS, `JT65${submode} K1ABC N0XYZ -15: every one at -22 dB`);
    const sh = trial('jt65', 'RRR', [-18, -24], { submode, shorthand: true });
    check(sh[0].ok === SEEDS && sh[1].ok === SEEDS, `JT65${submode} RRR (Sh on): every one at -18 and -24 dB`);
    reads(sh, `JT65${submode} RRR (Sh on)`);
    const sh2 = trial('jt65', '73', [-22], { submode, shorthand: true });
    check(sh2[0].ok === SEEDS, `JT65${submode} 73 (Sh on): every one at -22 dB`);
    console.log(`  (${Math.round((performance.now() - t1) / 1000)} s)`);
  }

  // Drift. A straight drift the decoder fits (WSJT-X's DF and drift) whatever the spacing, and its
  // sync search (no drift there) limits all three alike. A bent one it can't fit: what is left
  // smears the tones, and B's and C's wider spacing takes more of that.
  console.log('JT65 drift, -20 dB');
  {
    const bent = (submode, bend) => trial('jt65', 'CQ K1ABC FN42', [-20], { submode, bend })[0].ok;
    const a6 = bent('A', 6), b6 = bent('B', 6), c6 = bent('C', 6), a12 = bent('A', 12), b12 = bent('B', 12), c12 = bent('C', 12);
    check(b6 === SEEDS && c6 === SEEDS && a12 === 0 && b12 + c12 > a12,
      `a 6 Hz bend: B ${b6}/${SEEDS}, C ${c6}/${SEEDS} (A ${a6}); 12 Hz: A ${a12}, B ${b12}, C ${c12}`);
    const straight = ['A', 'B', 'C'].map((submode) => trial('jt65', 'CQ K1ABC FN42', [-20], { submode, drift: 12 })[0].ok);
    check(straight.every((n) => n === SEEDS), `a straight 12 Hz drift: every one in A, B and C (${straight.join(', ')})`);
  }

  console.log('JT9-1 decodes (WSJT-X: -27 dB)');
  const j9 = trial('jt9', 'K1ABC N0XYZ -15', [-22, -25, -26, -27, -28]);
  check(j9[0].ok === SEEDS && j9[1].ok === SEEDS, 'K1ABC N0XYZ -15: every one at -22 and -25 dB');
  reads(j9.slice(0, 2), 'K1ABC N0XYZ -15');
  const j9cq = trial('jt9', 'CQ K1ABC FN42', [-10, -14, -18, -24, -26]);
  check(j9cq[3].ok === SEEDS, 'CQ K1ABC FN42 at -24 dB');
  reads(j9cq.slice(0, 4), 'CQ K1ABC FN42, -10 to -24 dB');

  console.log('Noise only');
  {
    let n = 0;
    for (let k = 0; k < 3; k++) {
      seed = 777 + k;
      const z = new Float32Array(SR * 52);
      for (let i = 0; i < z.length; i++) z[i] = gauss();
      n += jtDecode(m, z, 'jt65', { rxHz: 1200, shorthand: true }).length + jtDecode(m, z, 'jt9', { rxHz: 1200 }).length;
      n += jtDecode(m, z, 'jt65', { rxHz: 1200, shorthand: true, submode: 'B' }).length + jtDecode(m, z, 'jt65', { rxHz: 1200, shorthand: true, submode: 'C' }).length;
    }
    check(n === 0, 'three minutes of noise: nothing decoded, JT65A/B/C (with Sh) or JT9');
  }
  check(wrong === 0, 'no wrong decodes');
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
