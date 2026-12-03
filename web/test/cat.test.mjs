// CAT protocol tests against pretend radios:  node web/test/cat.test.mjs
import { CatLink, PROTOCOLS, civFrequency, formatFrequency } from '../cat.js';
import { FakeRadio } from './fake-radio.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const rejects = async (p) => { try { await p; return false; } catch { return true; } };

check(civFrequency(new Uint8Array([0x00, 0x00, 0x23, 0x14, 0x00])) === 14230000, 'CI-V BCD 14.230 MHz');
check(formatFrequency(14230000) === '14.230 MHz' && formatFrequency(7171500) === '7.1715 MHz', 'frequency display');

const cases = [
  ['civ', { hz: 14230000 }],
  ['civ', { hz: 144500000, civAddress: 0xa2, noise: true }],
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
  const [a, , b] = await Promise.all([link.readFrequency(), link.setPtt(true), link.readFrequency(), link.setPtt(false)]);
  check(a === opt.hz && b === opt.hz && radio.ptt === false, 'queued commands in order');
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
