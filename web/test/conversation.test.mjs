// The QSO conversation (WSJT-X's Rx Frequency pane): which messages belong, order, trimming, and
// when a new conversation starts:  node web/test/conversation.test.mjs
import { parse, newQso, step, answer } from '../modes/ft8/qso.js';
import { MAX_LINES, emptyConversation, belongs, addLine, addDecode, addSent, startsConversation, followQso } from '../modes/ft8/conversation.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const ME = 'W1AW';
const T = Date.UTC(2026, 11, 7, 18, 0, 0);
const P = 15000;
const texts = (c) => c.lines.map((l) => l.text);

console.log('What belongs');
{
  const b = (msg, dx) => belongs(parse(msg), { me: ME, dx });
  check(b('W1AW K1ABC FN42', '') === 'to-me', 'a call to us, with no QSO');
  check(b('W1AW K1ABC -12', 'N0XYZ') === 'to-me', 'a call to us from someone other than the DX');
  check(b('<W1AW> K1ABC R-05', 'K1ABC') === 'to-me', 'a hashed call to us');
  check(b('N0XYZ K1ABC RR73', 'K1ABC') === 'from-dx', 'the DX working someone else');
  check(b('CQ K1ABC FN42', 'K1ABC') === 'from-dx' && b('CQ DX K1ABC FN42', 'K1ABC') === 'from-dx', 'the DX calling CQ');
  check(b('CQ K1ABC FN42', '') === null, 'a CQ with no QSO');
  check(b('K1ABC N0XYZ -10', 'K1ABC') === null, 'someone else calling the DX');
  check(b('N0XYZ W9ABC EN52', 'K1ABC') === null, 'an unrelated QSO');
  check(b('TNX BOB 73 GL', 'K1ABC') === null, 'free text (no "from")');
  check(b('K1ABC W1AW -10', 'K1ABC') === null, 'our own message decoded (ours are added as sent)');
}

console.log('Order and trimming');
{
  let c = emptyConversation();
  c = addSent(c, { t: T + P, text: 'CQ W1AW FN31' });
  c = addDecode(c, { msg: 'W1AW K1ABC FN42', snr: -12 }, { t: T, me: ME, dx: '' });
  check(texts(c).join('|') === 'W1AW K1ABC FN42|CQ W1AW FN31', 'a late decode goes before the transmission after it');
  check(c.lines[0].snr === -12 && c.lines[0].why === 'to-me' && c.lines[1].mine && c.lines[1].snr === null, 'dB and whose line');
  const again = addDecode(c, { msg: 'W1AW K1ABC FN42', snr: -12 }, { t: T, me: ME, dx: '' });
  check(again === c, 'the same decode twice is one line');
  const other = addDecode(c, { msg: 'CQ N0XYZ EN34', snr: 0 }, { t: T, me: ME, dx: 'K1ABC' });
  check(other === c, 'a decode that does not belong changes nothing');
  let big = emptyConversation();
  for (let i = 0; i < 40; i++) big = addSent(big, { t: T + i * P, text: 'CQ W1AW FN31' });
  check(big.lines.length === MAX_LINES && big.lines[0].t === T + 10 * P, `kept to the last ${MAX_LINES} lines`);
  check(addSent(big, { t: T + 99 * P, text: 'x' }, 5).lines.length === 5, 'a smaller limit');
}

console.log('A QSO from start to end');
{
  // Answer K1ABC's CQ: the clicked CQ, our Tx1, their report (and their QSO with someone else).
  let q = null, c = emptyConversation();
  const set = (next) => { c = followQso(c, q, next); q = next; };
  set(answer('CQ K1ABC FN42', { me: ME, snr: -8, now: T }));
  check(c.gen === 1, 'clicking a CQ starts a conversation');
  c = addDecode(c, { msg: 'CQ K1ABC FN42', snr: -8 }, { t: T, me: ME, dx: q.dx });
  c = addSent(c, { t: T + P, text: 'K1ABC W1AW FN31' });
  for (const [msg, snr] of [['W1AW K1ABC -08', -9], ['N0XYZ K1ABC RR73', -9]]) {
    c = addDecode(c, { msg, snr }, { t: T + 2 * P, me: ME, dx: q.dx });
    const r = step(q, msg, { me: ME, snr, now: T + 2 * P });
    if (r.changed) set(r.qso);
  }
  check(c.gen === 1 && texts(c).length === 4 && c.lines.every((l) => l.gen === 1), 'the QSO moving on stays in one conversation');
  set({ ...q, done: true, logged: true });
  // Calling CQ afterwards is a new conversation, and the answer carries on in it.
  set(newQso({ next: 6 }));
  check(c.gen === 2 && c.lines.length === 4, 'calling CQ after a QSO starts a new one, the old lines kept');
  c = addSent(c, { t: T + 4 * P, text: 'CQ W1AW FN31' });
  const ans = 'W1AW N0XYZ EN34';
  c = addDecode(c, { msg: ans, snr: -3 }, { t: T + 5 * P, me: ME, dx: q.dx });
  set(step(q, ans, { me: ME, snr: -3, now: T + 5 * P }).qso);
  check(q.dx === 'N0XYZ' && c.gen === 2 && c.lines.slice(-2).every((l) => l.gen === 2), 'an answer to our CQ continues the CQ conversation');
  // A call to us heard while idle, then clicked: it moves into the new conversation.
  q = null;
  c = addDecode(c, { msg: 'W1AW K1ABC FN42', snr: -1 }, { t: T + 6 * P, me: ME, dx: '' });
  check(c.lines.at(-1).gen === 2, 'a call to us, before it is answered');
  set(answer('W1AW K1ABC FN42', { me: ME, snr: -1, now: T + 7 * P }));
  c = addDecode(c, { msg: 'W1AW K1ABC FN42', snr: -1 }, { t: T + 6 * P, me: ME, dx: q.dx });
  check(c.gen === 3 && c.lines.at(-1).gen === 3 && c.lines.filter((l) => l.text === 'W1AW K1ABC FN42' && l.t === T + 6 * P).length === 1, 'clicked: the same line moves to the new conversation');
  check(c.lines.slice(0, -1).every((l) => l.gen < 3), 'lines stay in order of conversation');
  set(null);
  check(c.lines.length === 0 && c.gen === 4, 'no QSO (FT8/FT4 switched): emptied');
}

console.log('When a conversation starts');
{
  const k = newQso({ dx: 'K1ABC', next: 1, timeOn: T });
  check(startsConversation(null, k), 'from nothing');
  check(!startsConversation(k, null), 'not to nothing (followQso empties instead)');
  check(startsConversation(k, newQso({ dx: 'N0XYZ', timeOn: T + P })), 'another station');
  check(startsConversation(k, newQso({ next: 6 })), 'calling CQ after a QSO');
  check(!startsConversation(newQso({ next: 6 }), newQso({ next: 6 })), 'Call CQ again while calling CQ');
  check(!startsConversation(newQso({ next: 6 }), newQso({ dx: 'K1ABC', next: 2, timeOn: T })), 'an answer to our CQ');
  check(!startsConversation(k, { ...k, next: 3, rptRcvd: -8 }), 'the same QSO moving on');
  const done = { ...k, done: true, logged: true };
  check(!startsConversation(done, { ...done, done: false, next: 5 }), 'the DX repeating RR73 after we ended it');
  check(startsConversation(done, newQso({ dx: 'K1ABC', next: 1, timeOn: T + 9 * P })), 'the same station again after the QSO ended');
}

console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
process.exit(failures ? 1 : 0);
