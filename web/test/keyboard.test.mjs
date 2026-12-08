// The keyboard modes' shared panel, the parts with no page:  node web/test/keyboard.test.mjs
// One callsign detector for PSK, RTTY and CW (modes/keyboard/text.js), with what each mode's own
// used to get right; the piece of the TX box sent next and where a macro goes; the QSO checks;
// and the streaming transmitter's bookkeeping (modes/keyboard/stream.js): pieces, idle, ending
// after the box has been empty a while or at once after End, and the echo. The modems' streamed
// round trips are in psk.test.mjs and rtty.test.mjs.
import { isCallsign, callIn, splitCalls, takePiece, insertAt, qsoProblem } from '../modes/keyboard/text.js';
import { TxFeeder } from '../modes/keyboard/stream.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

console.log('Callsigns');
{
  // From PSK: one-letter suffixes and digit-letter prefixes; from RTTY: three-character prefixes
  // and long portable suffixes; from CW: lower case. And the words that must not match.
  const calls = ['K1ABC', 'N0XYZ', 'W1AW', 'k1abc', 'dl1abc', 'VE3ABC', 'VK4AES', 'G4XYZ', '9A1A', 'E71A', '9A1AA', '2E0ABC', '3DA0XYZ', '4U1ITU', 'A61AB',
    'VE3/K1ABC', 'EA8/G4ABC', 'K1ABC/P', 'DL1SMF/P', 'K1ABC/MM', 'W1AW/4'];
  for (const c of calls) check(isCallsign(c), `${c} is a callsign`);
  const words = ['599', '5NN', '73', 'RST', 'TU', 'QTH', 'TNX', 'CQ', 'DE', 'de', 'pse', 'K', 'R', 'TEST', 'K1', 'AB1', '1ABC', 'ABC', 'FN42', 'FN42AB', '<AR>', 'K1ABC,', ''];
  for (const w of words) check(!isCallsign(w), `${JSON.stringify(w)} isn't`);
  check(callIn('K1ABC,') === 'K1ABC' && callIn('(w1aw)') === 'W1AW' && callIn('"N0XYZ".') === 'N0XYZ' && callIn('599') === '', 'the call in a word, punctuation dropped');
  const text = 'cq cq de K1ABC k1abc pse k\nN0XYZ: 599 <AR> (VE3/K1ABC) 5NN';
  const parts = splitCalls(text);
  check(parts.map((p) => p.text).join('') === text, 'split text joins back');
  check(JSON.stringify(parts.filter((p) => p.call).map((p) => p.call)) === '["K1ABC","K1ABC","N0XYZ","VE3/K1ABC"]', 'finds each call, in capitals, without punctuation');
}

console.log('The TX box');
{
  check(JSON.stringify(takePiece('CQ CQ de')) === '{"piece":"CQ ","rest":"CQ de"}', 'a word and the space after it');
  check(takePiece('K1A').piece === 'K1A' && takePiece('  \nX').piece === '  \nX' && takePiece('').piece === '', 'a word being typed; leading space with it; nothing');
  check(takePiece('line\nnext').piece === 'line\n', 'a new line goes with the word before it');
  check(JSON.stringify(insertAt('abc', 'K1ABC de N0XYZ ')) === '{"value":"abc K1ABC de N0XYZ ","caret":19}', 'a macro after a word gets a space');
  check(insertAt('ab cd', 'X', 3).value === 'ab Xcd' && insertAt('', '\nCQ').value === '\nCQ', 'at the cursor; no space before a new line');
}

console.log('QSO checks');
{
  check(qsoProblem({ call: '', rstSent: '599', rstRcvd: '599' }).includes('callsign'), 'a call is needed');
  check(qsoProblem({ call: 'K1A BC', rstSent: '599', rstRcvd: '599' }) !== '' && qsoProblem({ call: '599', rstSent: '599', rstRcvd: '599' }) !== '', 'a call has letters and digits only');
  check(qsoProblem({ call: 'K1ABC', rstSent: '599', rstRcvd: '57' }) === '' && qsoProblem({ call: 'K1ABC', rstSent: '699', rstRcvd: '599' }) !== '', 'RST by default: 2 or 3 digits');
  check(qsoProblem({ call: 'K1ABC', rstSent: '5NN', rstRcvd: '599' }, { rstOk: (r) => /^[1-5][1-9N][1-9N]?$/.test(r) }) === '', "a mode's own RST rule (CW's 5NN)");
}

console.log('Streaming transmitter');
{
  // A pretend modem: 100 samples a character, each starting 10 in; idle is 50 samples; the end 30.
  const modem = (log) => async (text, { finish }) => {
    log.push(finish ? 'end' : text || 'idle');
    if (finish) return { pcm: new Int16Array(30) };
    if (!text) return { pcm: new Int16Array(50) };
    return { pcm: new Int16Array(100 * text.length), starts: [...text].map((_, i) => 100 * i + 10) };
  };
  let t = 0, box = ['CQ ', 'de ', '', '', 'K1ABC'];
  const log = [];
  const f = new TxFeeder({ take: () => box.shift() ?? '', encode: modem(log), idleHoldMs: 300, now: () => t });
  const first = await f.first();
  check(first.length === 300 && log.join() === 'CQ ', 'the first piece: the first word');
  const sizes = [];
  for (let p; (p = await f.more()) !== null; t += 100) sizes.push(p.length);
  check(log.join('|') === 'CQ |de |idle|idle|K1ABC|idle|idle|idle|end', `idle while the box is empty, the end once it has been empty 300 ms: ${log.join('|')}`);
  check(f.samples === 300 + 300 + 50 + 50 + 500 + 3 * 50 + 30 && sizes.at(-1) === 30, 'all the audio counted, the end last');
  check(await f.more() === null, 'nothing after the end');
  check(f.due(9) === '' && f.due(10) === 'C' && f.due(610) === 'Q de ' && f.unsent() === 'K1ABC', 'the echo by sample: a character shows when its audio starts');
  check(f.due(Infinity) === 'K1ABC' && f.shown === 'CQ de K1ABC' && f.unsent() === '', 'all of it at the end');

  t = 0;
  box = ['73 ', 'TU'];
  const log2 = [];
  const g = new TxFeeder({ take: () => box.shift() ?? '', encode: modem(log2), idleHoldMs: 3000, now: () => t });
  await g.first();
  g.end();
  while (await g.more() !== null);
  check(log2.join('|') === '73 |TU|end', 'End: what is still in the box goes, then the end at once');

  // CW: no character starts (shown when taken), silence for idle, nothing at the end.
  t = 0;
  box = ['CQ ', '', 'K'];
  const h = new TxFeeder({
    take: () => box.shift() ?? '', idleHoldMs: 200, now: () => t,
    encode: async (text, { finish }) => (finish ? null : { pcm: new Int16Array(text ? 1000 : 0) }),
  });
  await h.first();
  const out = [];
  for (let p; (p = await h.more()) !== null; t += 100) out.push(p.length);
  check(out.join() === '0,1000,0,0', `silence while idle, then the end: no more audio (${out.join()})`);
  check(h.due(-1) === 'CQ K', 'without starts, each piece shows as soon as it is taken');

  // A lead (RTTY's waterfall text before the first piece) delays the echo.
  const k = new TxFeeder({ take: () => 'AB', encode: async () => ({ pcm: new Int16Array(500), starts: [0, 100], lead: 300 }) });
  await k.first();
  check(k.due(299) === '' && k.due(300) === 'A' && k.due(400) === 'B', 'the echo counts from after the lead');
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
