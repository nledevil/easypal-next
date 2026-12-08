// FSQ and IFKP:  node web/test/fsq.test.mjs [path/to/fsq.mjs]
// Checks the helpers (the submodes and their timing, what can be sent, FSQCALL's CRC, reading the
// parser's messages, whom an over is for, which answers the page sends, the heard list, the ADIF
// mode and the log entry), then, if the modem has been built (modem/build-wasm/fsq.mjs, or the
// path given), sends text through fldigi's FSQ and IFKP and decodes it back at 48 kHz, as the
// worker does (modes/fsq/fsq-core.js, fed in 100 ms blocks): the CRC against fldigi's crc8.h, the
// submodes' numbers and airtime against fldigi's modems, round trips at every speed through noise
// and off frequency (and the lowest S/N each copies at), streamed overs decoded back exactly,
// FSQCALL's triggers through fldigi's parser (? @ # allcall, an over for another station), an
// answer heard back by the station that asked, and the squelch on noise. Without a build that part
// is skipped, as the other modes' tests do.
import { existsSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { FsqModem, sendable, prepare, toBytes } from '../modes/fsq/fsq-core.js';
import { SUBMODES, DEFAULT_SUBMODE, modeOf, isSubmode, isIfkp, modeName, timing, airtime, adifMode, qsoEntry, cqText, callDeText } from '../modes/fsq/fsq-modes.js';
import { crc8, header, fsqCall, readDirected, addressedTo, autoReply, gather, triggerName, HeardList, SavedFiles } from '../modes/fsq/fsqcall.js';
import { toAdif, loggable } from '../log-format.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

console.log('Submodes and timing');
{
  check(SUBMODES.filter((s) => s.family === 'fsq').map((s) => s.fsqBaud).join() === '2,3,4.5,6' && SUBMODES.filter(isIfkpS).length === 3, 'fldigi\'s FSQ speeds 2, 3, 4.5, 6 and IFKP 0.5, 1.0, 2.0');
  check(isSubmode(DEFAULT_SUBMODE) && modeOf('junk').id === 'fsq-4.5' && !isSubmode('fsq-1.5'), 'the default, FSQ 4.5 (fldigi\'s), for anything unknown');
  const f = timing('fsq-3'), i = timing('ifkp-1.0');
  check(Math.abs(f.baud - 2.93) < 0.01 && Math.abs(f.spacing - 8.789) < 0.001 && f.bandwidth === 290, 'FSQ 3: 2.93 symbols a second, tones 8.79 Hz apart, 290 Hz wide (fldigi\'s numbers)');
  check(Math.abs(i.baud - 3.906) < 0.001 && i.bandwidth === 386, 'IFKP 1.0: 3.91 symbols a second, 386 Hz wide (fldigi\'s numbers)');
  check(Math.abs(timing('fsq-6').baud - 5.86) < 0.01 && Math.abs(timing('ifkp-0.5').baud - 1.953) < 0.001, 'FSQ 6 is 5.86 symbols a second, IFKP 0.5 1.95');
  check(modeName('fsq-4.5') === 'FSQ 4.5' && isIfkp('ifkp-2.0') && !isIfkp('fsq-2'), 'names');
}
function isIfkpS(s) { return s.family === 'ifkp'; }

console.log('What can be sent');
{
  const s = sendable('Hi\tthere 73 °±£×÷ € Grüße\r\nok');
  check(s.text === 'Hi there 73 °±£×÷  Gre\nok' && s.dropped.join('') === '€üß', `printable ASCII, a new line and £ ° ± × ÷; a tab as a space; others left out and listed (${JSON.stringify(s.text)})`);
  check([...toBytes('a°')].join() === '97,176' && prepare('a\r\nb') === 'a\nb', 'sent as ISO 8859-1 bytes; CR LF as LF');
}

console.log('FSQCALL');
{
  // CRC8, polynomial 7, init 0 (fldigi's crc8.h): known values, checked against fldigi's own code below
  check(crc8('') === '00' && crc8('a') === '20' && crc8('123456789') === 'f4', 'CRC8: "" 00, "a" 20, "123456789" f4 (CRC-8/SMBUS check value)');
  check(header('k1abc') === `k1abc:${crc8('k1abc')}` && fsqCall('N0XYZ', true) === 'n0xyz' && fsqCall('N0XYZ', false) === 'N0XYZ', 'the header is our call, a colon and its CRC; lower case as an option');
  const q = readDirected('k1abc:?\n');
  check(q.from === 'k1abc' && q.trigger === '?' && q.text === '', 'reads fldigi\'s "k1abc:?" as a ? from k1abc');
  const m = readDirected('k1abc: hello there\n');
  check(m.trigger === ' ' && m.text === 'hello there', 'and "k1abc: hello there" as a message');
  const h = readDirected('k1abc:#[notes] meet at 5\n\n');
  check(h.trigger === '#' && h.text === '[notes] meet at 5', 'and "k1abc:#[notes] meet at 5" as a message to save');
  check(addressedTo('k1abc:f3n0xyz?', 'n0xyz') && addressedTo('k1abc:f3w1aw n0xyz hi', 'n0xyz') && !addressedTo('k1abc:f3allcall#hi', 'n0xyz') &&
    !addressedTo('k1abc:f3k9zzz hi n0xyz', 'n0xyz') && !addressedTo('k1abc:f3N0XYZ?', 'n0xyz'), 'whom an over is for: its leading calls only, exactly (n0xyz is not N0XYZ)');
  check(autoReply({ trigger: '?', reply: 'k1abc snr=-3 db', forUs: true }) === 'k1abc snr=-3 db', 'answers a ? with fldigi\'s S/N answer');
  check(autoReply({ trigger: '@', reply: 'k1abc FN42', grid: 'FN42' }) === 'k1abc FN42' && autoReply({ trigger: '@', reply: 'k1abc ', grid: '' }) === null, 'answers @ with the grid, not without one');
  check(autoReply({ trigger: '#', reply: 'k1abc ack', forUs: true }) === 'k1abc ack' && autoReply({ trigger: '#', reply: 'k1abc ack', forUs: false }) === null, 'acks a # for us, not an allcall #');
  check(['&', '$', '^', '*', '!', '~', '>', '<', ';', '|', ' '].every((t) => autoReply({ trigger: t, reply: 'x', forUs: true, grid: 'FN42' }) === null), 'never answers & $ ^ * ! ~ > < ; | or a message');
  check(triggerName('?') === 'S/N query' && triggerName('#') === 'message to save', 'trigger names');
  const g = gather([{ kind: 'heard', a: 'k1abc', b: '9 db' }, { kind: 'reply', a: 'k1abc snr=9 db', b: '' }, { kind: 'dir', a: 'k1abc:?\n', b: '' }], ' \nk1abc:f3n0xyz?  ', 'n0xyz');
  check(g.heard[0].call === 'k1abc' && g.directed.length === 1 && g.directed[0].reply === 'k1abc snr=9 db' && g.directed[0].forUs, 'pairs a directed line with fldigi\'s answer and whom the over named');
  const list = new HeardList();
  list.add('k1abc', '9 db', 1000);
  list.add('W1AW', '-3 db', 5000);
  list.add('k1abc', '12 db', 9000);
  check(list.list().map((x) => `${x.call} ${x.snr}`).join() === 'k1abc 12 dB,W1AW -3 dB' && list.find('K1ABC') === 'k1abc', 'the heard list: latest first, the call as sent, its S/N');
  list.age(1, 9000 + 61000);
  check(list.list().length === 0, 'aging forgets stations not heard lately');
  const saved = new SavedFiles();
  saved.add('k1abc.txt', 'one\n');
  saved.add('k1abc.txt', 'two\n');
  check(saved.list()[0].text === 'one\ntwo\n', '# messages to the same file are appended, as fldigi does');
}

console.log('Log');
{
  check(adifMode('fsq-3').mode === 'MFSK' && adifMode('fsq-3').submode === 'FSQCALL', 'FSQ: ADIF MFSK, SUBMODE FSQCALL');
  check(adifMode('ifkp-1.0').mode === 'MFSK' && adifMode('ifkp-1.0').submode === '', 'IFKP: ADIF MFSK alone (ADIF 3.1.6 has no IFKP)');
  const t0 = Date.UTC(2026, 11, 8, 18, 0, 15), t1 = t0 + 300000;
  const e = qsoEntry({ call: 'k1abc', rstSent: '599', rstRcvd: '579', timeOn: t0, now: t1, dialHz: 3582000, audioHz: 1500, submode: 'fsq-4.5' });
  check(loggable(e, 'N0XYZ') && e.mode === 'FSQ 4.5', 'a QSO is a log record, its mode text the submode');
  const adif = toAdif([e], { myCall: 'N0XYZ', myGrid: 'FN42' });
  for (const fld of ['<CALL:5>K1ABC', '<MODE:4>MFSK', '<SUBMODE:7>FSQCALL', '<RST_RCVD:3>579', '<FREQ:8>3.583500']) check(adif.includes(fld), `ADIF ${fld}`);
  const ik = toAdif([qsoEntry({ call: 'W1AW', now: t1, submode: 'ifkp-1.0' })], { myCall: 'N0XYZ' });
  check(ik.includes('<MODE:4>MFSK') && !ik.includes('SUBMODE'), 'IFKP: MODE MFSK, no SUBMODE');
  check(cqText('N0XYZ') === 'cq cq cq de n0xyz n0xyz k\n' && callDeText('K1ABC', 'N0XYZ') === 'k1abc de n0xyz ', 'macros, in lower case (a capital takes two symbols)');
}

const here = dirname(fileURLToPath(import.meta.url));
const modPath = process.argv[2] || join(here, '../../modem/build-wasm/fsq.mjs');
if (!existsSync(modPath)) {
  console.log(`Round trip through the modem: skipped (no ${modPath}; build it with modem/modes/fsq/build.sh)`);
} else {
  const m = await (await import(pathToFileURL(modPath).href)).default();
  const modem = new FsqModem(m);
  let seed = 7;
  const gauss = () => {   // Box-Muller on mulberry32 from a fixed seed, so the test is the same every run
    const u = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (((t ^ (t >>> 14)) >>> 0) + 1) / 4294967297;
    };
    return Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
  };
  // The signal at a quarter scale after 3 s of noise, then 4 s of noise (the receiver's FFT runs a
  // symbol behind), at this S/N: the signal's power against the noise's in 3000 Hz (white noise at
  // 48 kHz spreads over 24 kHz). Fed to the receiver in 100 ms blocks on rxHz, as the station
  // `me` (its call and grid). Returns the text, the parser's messages (gathered as the worker
  // does), the saved files and the highest metric.
  const LEAD = 3 * 48000;
  const receive = (pcm, { snr = null, rxHz = 1500, tail = 4, me = 'n0xyz', grid = 'FN42', cfg = {} } = {}) => {
    const sig = Float32Array.from(pcm, (v) => 0.25 * v / 32768);
    let p = 0;
    for (const v of sig) p += v * v;
    p /= sig.length || 1;
    const sigma = snr === null ? 0 : Math.sqrt(p / 10 ** (snr / 10) * 24000 / 3000);
    const n = sig.length + LEAD + Math.round(48000 * tail);
    modem.configure({ myCall: me, myQth: grid, ...cfg });
    modem.reset();
    modem.setFrequency(rxHz);
    let text = '', metric = 0, over = '';
    const heard = [], directed = [], files = [];
    const block = new Float32Array(4800);
    for (let i = 0; i < n; i += 4800) {
      for (let j = 0; j < 4800; j++) {
        const k = i + j - LEAD;
        block[j] = (k >= 0 && k < sig.length ? sig[k] : 0) + sigma * gauss();
      }
      const r = modem.push(block);
      text += r.text;
      over = (over + r.text).slice(-600);
      const g = gather(r.events, over, me);
      heard.push(...g.heard);
      directed.push(...g.directed);
      files.push(...r.files);
      if (i >= LEAD) metric = Math.max(metric, r.metric);
    }
    return { text, heard, directed, files, metric };
  };
  // A whole over from `from` (as the modem sends it), on txHz.
  const send = (text, { submode = 'fsq-4.5', from = 'k1abc', txHz = 1500, cfg = {} } = {}) => {
    modem.configure({ submode, myCall: from, ...cfg });
    return modem.encode(text, txHz);
  };

  console.log('fldigi\'s CRC (crc8.h, in the wasm) against ours');
  {
    const words = ['', 'a', 'k1abc', 'n0xyz', 'W1AW', 'allcall', 'cqcqcq', '123456789', 'vk2/k1abc/p', '°±£'];
    for (let i = 0; i < 200; i++) words.push(Array.from({ length: 1 + (i % 15) }, (_, j) => String.fromCharCode(32 + ((i * 31 + j * 17) % 95))).join(''));
    const bad = words.filter((w) => modem.crc(w) !== crc8(w) && !/[^\x20-\x7e]/.test(w));
    check(bad.length === 0, `${words.length} strings, the same CRC as fldigi's${bad.length ? ` (differ: ${bad.slice(0, 3).map((w) => JSON.stringify(w)).join(' ')})` : ''}`);
  }

  console.log('The submodes against fldigi\'s modems, and the airtime');
  for (const s of SUBMODES) {
    modem.configure({ submode: s.id, myCall: 'k1abc' });
    const info = modem.info(), t = timing(s.id);
    const enc = modem.encode('n0xyz Hello 73 °', 1500);
    const at = airtime('n0xyz Hello 73 °', { submode: s.id, myCall: 'k1abc' });
    check(info.sampleRate === t.sampleRate && info.symlen === t.symlen && Math.abs(info.bandwidth - t.bandwidth) < 0.01 && enc.pcm.length === at.samples48k,
      `${s.name}: ${t.sampleRate} Hz, ${t.symlen} samples a symbol, ${t.bandwidth.toFixed(1)} Hz wide; airtime() ${at.seconds.toFixed(2)} s is the audio's length`);
  }

  console.log('Round trips at 48 kHz through noise and off frequency, and the lowest S/N copied (in 3000 Hz, default squelch)');
  const lowest = {};
  let sign = 1;
  for (const s of SUBMODES) {
    const ifk = s.family === 'ifkp';
    const off = sign * (ifk ? 50 : 30);
    sign = -sign;
    const cfg = ifk ? { freqLock: false, squelchLevel: 25 } : { squelchLevel: 20 };
    // IFKP's squelch opens a few symbols into an over (fldigi's s/n averages 32 of them), later
    // the weaker the signal, so its first characters are lost, as in fldigi: words go first.
    const msg = ifk ? 'ryry ryry n0xyz de k1abc the quick brown fox 73' : 'n0xyz the quick brown fox 73';
    const want = ifk ? 'de k1abc the quick brown fox 73' : msg;
    const ok = (snr) => {
      const enc = send(msg, { submode: s.id, txHz: 1500 + off, cfg });
      const r = receive(enc.pcm, { snr, rxHz: 1500, cfg: { submode: s.id, ...cfg } });
      if (process.env.DEBUG) console.log(snr, JSON.stringify(r.text), r.heard);
      return ifk ? r.text.includes(want) && r.heard.some((h) => h.call === 'k1abc')
        : r.directed.some((d) => d.from === 'k1abc' && d.text === 'the quick brown fox 73') && r.heard.some((h) => h.call === 'k1abc');
    };
    const first = ok(0);
    check(first, `${s.name}, ${off > 0 ? '+' : ''}${off} Hz off, 0 dB: copied${ifk ? '' : ', the directed message and the heard station through fldigi\'s parser'}`);
    let lo = first ? 0 : null;
    for (let snr = -2; first && snr >= -20 && ok(snr); snr -= 2) lo = snr;
    lowest[s.name] = lo;
  }
  console.log(`    lowest S/N copied: ${Object.entries(lowest).map(([k, v]) => `${k} ${v} dB`).join(', ')}`);
  check(lowest['FSQ 3'] <= -8 && lowest['FSQ 4.5'] <= -8 && lowest['IFKP 1.0'] <= -6, '    FSQ 3 and 4.5 copy at -8 dB or below, IFKP 1.0 at -6 dB');

  console.log('Characters');
  {
    const text = 'n0xyz Mixed Case, 0123456789 .,;:!?@#$%&*()+-=/\'"<>[]{}|~^_` °±£×÷\nnext line';
    const r = receive(send(text, { submode: 'fsq-3' }).pcm, { snr: 10, cfg: { submode: 'fsq-3' } });
    if (process.env.DEBUG) console.log(JSON.stringify(r.text));
    check(r.text.includes(`k1abc:${crc8('k1abc')}${text}`), `FSQ: all of its alphabet and a new line: ${JSON.stringify(r.text.slice(r.text.indexOf('k1abc:')).trim())}`);
    const i = receive(send(text, { submode: 'ifkp-2.0' }).pcm, { snr: 10, cfg: { submode: 'ifkp-2.0' } });
    check(i.text.includes(text), 'IFKP: the same');
  }

  console.log('FSQCALL through fldigi\'s parser (FSQ 4.5, 0 dB)');
  {
    const rx = (text, me = 'n0xyz') => receive(send(text).pcm, { snr: 0, me });
    const q = rx('n0xyz?');
    const d = q.directed[0];
    check(q.directed.length === 1 && d.from === 'k1abc' && d.trigger === '?' && /^k1abc snr=-?\d+ db$/.test(d.reply) && d.forUs, `? : from k1abc, fldigi's answer "${d?.reply}"`);
    const a = rx('n0xyz@').directed[0];
    check(a?.trigger === '@' && a.reply === 'k1abc FN42', `@ : fldigi's answer "${a?.reply}" (our grid)`);
    const h = rx('n0xyz#[notes] meet at 5');
    check(h.directed[0]?.trigger === '#' && h.directed[0].reply === 'k1abc ack' && h.directed[0].forUs, '# : fldigi saves it and answers "ack"');
    check(h.files.length === 1 && h.files[0].name === 'notes.txt' && /^Received: \d{8}, \d{6}\n meet at 5\n/.test(h.files[0].text), `    saved as notes.txt, as fldigi writes it: ${JSON.stringify(h.files[0]?.text)}`);
    const h2 = rx('n0xyz# no name given');
    check(h2.files[0]?.name === 'k1abc.txt', '    without a [name]: the sender\'s call, k1abc.txt');
    const all = rx('allcall#hi everyone');
    check(all.directed[0]?.trigger === '#' && !all.directed[0].forUs && autoReply({ ...all.directed[0], grid: 'FN42' }) === null, 'allcall # : printed and saved, not acked by the page');
    const msg = rx('n0xyz w1aw hello both');
    check(msg.directed[0]?.trigger === ' ' && msg.directed[0].text === 'hello both' && !msg.directed[0].reply, 'a message to two calls (ours among them): printed, no answer');
    const other = rx('k9zzz hello');
    check(other.directed.length === 0 && other.heard[0]?.call === 'k1abc' && other.text.includes('k9zzz hello'), 'an over for another station: in the monitor text and the heard list only');
    const plain = rx('hello world');
    check(plain.directed.length === 0 && plain.text.includes(`k1abc:${crc8('k1abc')}hello world`), 'an over for nobody in particular: plain received text');
    const upper = rx('N0XYZ?');
    check(upper.directed.length === 0, 'calls match exactly: N0XYZ? is not for n0xyz (fldigi\'s rule)');
    const amp = rx('n0xyz&').directed[0];
    check(amp?.trigger === '&' && amp.reply && autoReply({ ...amp, grid: 'FN42' }) === null, `& : fldigi would answer "${amp?.reply}"; the page does not`);
    const fast = rx('n0xyz>');
    check(fast.directed[0]?.trigger === '>' && modem.info().symlen === timing('fsq-4.5').symlen, '> : fldigi would go faster; the speed stays the page\'s');
  }

  console.log('An answer, heard back by the station that asked');
  {
    const q = receive(send('n0xyz?').pcm, { snr: 3 }).directed[0];
    const reply = autoReply({ ...q, grid: 'FN42' });
    // n0xyz sends fldigi's answer; k1abc hears it as a message for it from n0xyz
    const back = receive(send(reply, { from: 'n0xyz' }).pcm, { snr: 3, me: 'k1abc' });
    const d = back.directed[0];
    check(d?.from === 'n0xyz' && d.trigger === ' ' && /^snr=-?\d+ db$/.test(d.text) && back.heard[0]?.call === 'n0xyz', `k1abc reads "${d?.from}: ${d?.text}"`);
    const at = receive(send('n0xyz@').pcm, { snr: 3, grid: 'QTH FN42' }).directed[0];
    const back2 = receive(send(autoReply({ ...at, grid: 'FN42' }), { from: 'n0xyz' }).pcm, { snr: 3, me: 'k1abc' }).directed[0];
    check(back2?.text === 'QTH FN42', `and the QTH answer: "${back2?.from}: ${back2?.text}"`);
  }

  console.log('Squelch');
  for (const [submode, level] of [['fsq-4.5', 20], ['ifkp-1.0', 25]]) {
    const noise = (cfg) => {
      modem.configure({ submode, squelchLevel: level, ...cfg });
      modem.reset();
      seed = 3;
      let text = '';
      for (let s = 0; s < 30 * 10; s++) text += modem.push(Float32Array.from({ length: 4800 }, () => 0.1 * gauss())).text;
      return text.replace(/\s/g, '');
    };
    const on = noise({ squelch: true }), off = noise({ squelch: false });
    check(on.length <= 20, `${modeName(submode)}: 30 s of noise, squelch on (${level}): ${on.length} characters printed (${JSON.stringify(on)})`);
    check(off.length >= 20, `    squelch off: noise prints (${off.length} characters)`);
  }

  console.log('Streamed transmission');
  for (const submode of ['fsq-3', 'fsq-6', 'ifkp-1.0']) {
    modem.configure({ submode, myCall: 'k1abc', freqLock: true });
    modem.txStart(1500);
    const pieces = ['n0xyz ', '', '', 'hello ', '', 'from ', 'k1abc\n', 'k'];
    const parts = [], starts = [];
    let at = 0, eachStart = true;
    for (const p of pieces) {
      const r = modem.txAdd(prepare(p), { minSamples: p ? 0 : 24000 });
      eachStart &&= r.starts.length === p.length && r.starts.every((x) => x >= 0 && x < r.pcm.length);
      r.starts.forEach((x) => starts.push(at + x));
      parts.push(r.pcm);
      at += r.pcm.length;
    }
    const end = modem.txAdd('', { finish: true });
    parts.push(end.pcm);
    modem.txEnd();
    const pcm = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
    let k = 0;
    for (const p of parts) { pcm.set(p, k); k += p.length; }
    const sent = pieces.join('');
    check(eachStart && starts.every((x, i) => i === 0 || x > starts[i - 1]) && starts.at(-1) < pcm.length, `${modeName(submode)}: a start for each character, in order, within the audio`);
    const got = receive(pcm, { snr: 6, cfg: { submode } });
    if (isIfkp(submode)) {
      check(got.text.includes(sent), `    typed in ${pieces.length} pieces with idle between, decoded back exactly: ${JSON.stringify(got.text)}`);
    } else {
      check(got.text.includes(`k1abc:${crc8('k1abc')}${sent}`) && got.directed[0]?.text === 'hello from k1abc\nk',
        `    typed in ${pieces.length} pieces with idle between (which prints nothing), decoded back exactly, one message: ${JSON.stringify(got.directed[0]?.text)}`);
    }
    let jump = 0;
    for (let i = 2; i < pcm.length; i++) jump = Math.max(jump, Math.abs(pcm[i] - 2 * pcm[i - 1] + pcm[i - 2]));
    check(jump < 0.16 * 29000, `    no click where the pieces join (largest second difference ${(jump / 29000).toFixed(4)} of full scale)`);
  }
  modem.delete();
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
