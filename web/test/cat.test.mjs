// CAT protocol tests against pretend radios:  node web/test/cat.test.mjs
import { CatLink, PROTOCOLS, civFrequency, civBcd, formatFrequency } from '../cat.js';
import { FakeRadio } from './fake-radio.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const rejects = async (p) => { try { await p; return false; } catch { return true; } };

check(civFrequency(new Uint8Array([0x00, 0x00, 0x23, 0x14, 0x00])) === 14230000, 'CI-V BCD 14.230 MHz');
check(civFrequency(new Uint8Array(civBcd(144174000))) === 144174000, 'CI-V BCD both ways (144.174 MHz)');
check(formatFrequency(14230000) === '14.230 MHz' && formatFrequency(7171500) === '7.1715 MHz', 'frequency display');

const cases = [
  ['civ', { hz: 14230000 }],
  ['civ', { hz: 144500000, civAddress: 0xa2, noise: true, maxHz: 450e6 }],
  ['kenwood', { hz: 14233000 }],
  ['kenwood1', { hz: 7173000 }],
  ['yaesu', { hz: 3735000 }],
  ['yaesu', { hz: 28680000, faDigits: 8 }],   // FTDX5000 sends 8 digits
  ['yaesu5', { hz: 14230000 }],
];

for (const [proto, opt] of cases) {
  console.log(`${PROTOCOLS[proto].label}${opt.noise ? ', stray bytes on the line' : ''}`);
  const radio = new FakeRadio(proto, opt);
  let link = new CatLink(radio, proto, { civAddress: opt.civAddress ?? 0x94 });
  check(await link.readFrequency() === opt.hz, `reads ${formatFrequency(opt.hz)}`);
  await link.setPtt(true);
  check(radio.ptt === true, 'PTT on');
  // a frequency read while keyed, then unkey
  check(await link.readFrequency() === opt.hz, 'reads while keyed');
  await link.setPtt(false);
  check(radio.ptt === false, 'PTT off');
  // several commands at once go out one at a time
  const [a, b] = await Promise.all([link.readFrequency(), link.readFrequency()]);
  check(a === opt.hz && b === opt.hz, 'queued commands one at a time');
  // PTT off jumps the queue, and a PTT on still queued behind it is dropped (issue #24, C4)
  radio.log.length = 0;
  const r = await Promise.allSettled([link.readFrequency(), link.setPtt(true), link.readFrequency(), link.setPtt(false)]);
  check(r[0].status === 'fulfilled' && r[2].status === 'fulfilled' && r[1].status === 'rejected' && r[3].status === 'fulfilled' && radio.ptt === false,
    `PTT off first, the queued PTT on dropped, the reads still answered (${radio.log.join(', ')})`);
  check(!radio.log.some((c) => /^(PTT on|TX1?)$/.test(c)), 'the radio was never keyed');
  // a frequency read waiting for its answer is given up for PTT off
  if (PROTOCOLS[proto].pttReply) {
    await link.setPtt(true);
    radio.silent = true;
    const read = link.readFrequency().then(() => false, () => true);   // true: given up
    await new Promise((res) => setTimeout(res, 20));
    radio.silent = false;
    const t0 = Date.now();
    await link.setPtt(false);
    check(radio.ptt === false && Date.now() - t0 < 300 && await read, `PTT off did not wait behind an unanswered read (${Date.now() - t0} ms)`);
  }
  // tune to FT8 on 20 m and back; the radio reads back what it is on
  check(await link.setFrequency(14074000) === 14074000 && radio.hz === 14074000, 'sets 14.074 MHz and reads it back');
  check(await link.setFrequency(opt.hz) === opt.hz, `sets ${formatFrequency(opt.hz)} again`);
  if (opt.maxHz) {
    check(await link.setFrequency(144174000) === 144174000, 'sets 2 m FT8 (144.174 MHz) on a radio that has it');
    await link.setFrequency(opt.hz);
  } else {
    // a band the radio lacks: Icom refuses, the others ignore it and stay put
    const refused = await link.setFrequency(144174000).then((hz) => hz, () => 'refused');
    check(refused === 'refused' || refused === opt.hz, `a band it lacks: ${refused === 'refused' ? 'refused' : 'stays on ' + formatFrequency(refused)}`);
  }
  if (proto === 'civ') {
    let heard = 0;
    link.onFrequency = (hz) => { heard = hz; };
    radio.announce(14231500);
    await new Promise((r) => setTimeout(r, 40));
    check(heard === 14231500, 'dial change announced by the radio (transceive)');
    radio.hz = opt.hz;
    await link.close();
    const wrong = new CatLink(radio, proto, { civAddress: 0x70 });
    check(await rejects(wrong.readFrequency()), 'wrong CI-V address: no answer, error');
    await wrong.close();
    link = new CatLink(radio, proto, { civAddress: opt.civAddress ?? 0x94 });
  }
  radio.silent = true;
  check(await rejects(link.readFrequency()), 'radio off: times out with an error');
  if (PROTOCOLS[proto].pttReply) check(await rejects(link.setPtt(true)), 'radio off: PTT reports the failure');
  radio.silent = false;
  check(await link.readFrequency() === opt.hz, 'recovers when the radio answers again');
  await link.close();
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
