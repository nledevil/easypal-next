// FT8/FT4 free text in Tx5: the 13-character check, the character set (checked against ft8ts itself),
// and a typed Tx5 through a QSO:  node web/test/freetext.test.mjs
import { FREE_TEXT_CHARS, FREE_TEXT_MAX, normalize, isFreeText, checkFreeText, freeTextWarning, freeTextCount, customTx5 } from '../modes/ft8/freetext.js';
import { messages, newQso, answer, step, sent } from '../modes/ft8/qso.js';
import { onAir, sameText } from '../modes/ft8/signal.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

console.log('Free text or a standard message');
{
  check(isFreeText('TNX 73 GL') && isFreeText('tnx fer qso') && isFreeText('PSE QSY 7074'), 'free text');
  check(!isFreeText('K1ABC W1AW 73') && !isFreeText('K1ABC W1AW RR73') && !isFreeText('K1ABC W1AW -12') && !isFreeText('CQ W1AW FN31'), 'standard messages are not free text');
  check(!isFreeText('') && !isFreeText('   '), 'nothing is not free text');
  check(isFreeText('TNX73 GL') && isFreeText('W1AW 73') && isFreeText('CQ TEST'), 'words that only look like calls: free text');
  check(!isFreeText('VE3/K1ABC W1AW RR73') && !isFreeText('<K1ABC> W1AW 73') && !isFreeText('K1ABC/P 3DA0XYZ R-09') && !isFreeText('CQ POTA W1AW FN31'), 'portable, hashed and directed calls: standard');
  check(normalize('  tnx   73  gl ') === 'TNX 73 GL', 'upper case, single spaces, trimmed');
  // A prefix and a suffix both (#28 D3): no call FT8 can carry, so not a standard message.
  check(isFreeText('PJ4/K1ABC/P W1AW FN42') && isFreeText('CQ PJ4/K1ABC/P'), 'PJ4/K1ABC/P is not a call FT8 carries: free text');
  check(freeTextWarning('PJ4/K1ABC/P W1AW FN42') === 'FT8 free text is at most 13 characters: it goes out as "PJ4/K1ABC/P W".', '... and the warning says what goes out');
  check(sameText(onAir('PJ4/K1ABC/P W1AW FN42'), 'PJ4/K1ABC/P W'), 'as ft8ts really sends it (the round trip index.js checks before sending)');
  check(!sameText(onAir('VE3/K1ABC W1AW FN42'), 'VE3/K1ABC W1AW FN42'), 'a round trip that differs, which index.js won\'t send without "Send as shown"');
}

console.log('The 13-character check');
{
  const ok = checkFreeText('TNX 73 GL');
  check(ok.free && ok.ok && ok.length === 9 && freeTextCount('TNX 73 GL') === '9/13' && freeTextWarning('TNX 73 GL') === '', 'TNX 73 GL: 9 of 13, fine');
  const max = checkFreeText('TNX FER QSO 7');
  check(max.length === 13 && max.ok, 'exactly 13 is fine');
  const long = checkFreeText('TNX FER QSO 73 GL');
  check(long.tooLong && !long.ok && long.sent === 'TNX FER QSO 7' && freeTextCount('TNX FER QSO 73 GL') === '17/13', 'over 13: cut to the first 13');
  check(freeTextWarning('TNX FER QSO 73 GL', 'FT4') === 'FT4 free text is at most 13 characters: it goes out as "TNX FER QSO 7".', 'the warning says so, and what goes out');
  const bad = checkFreeText('TNX, 73 GL!');
  check(!bad.ok && !bad.tooLong && bad.bad.join('') === ',!' && bad.sent === 'TNX  73 GL', 'characters FT8 can\'t carry go out as spaces');
  check(freeTextWarning('TNX, 73 GL!').startsWith('It can\'t carry "," "!"'), 'the warning names them');
  check(checkFreeText('K1ABC W1AW RR73').ok && freeTextCount('K1ABC W1AW RR73') === '' && freeTextWarning('VE3/K1ABC W1AW RR73') === '', 'standard messages have no limit here (19 characters)');
  check(FREE_TEXT_MAX === 13 && FREE_TEXT_CHARS.length === 42, '42 characters, 13 at most');
}

console.log('Against ft8ts: what a receiver decodes');
{
  // The set and the limit are ft8ts's (FTALPH, packFreeText): every character on its own...
  const lost = [...FREE_TEXT_CHARS.trim()].filter((c) => !sameText(onAir(`TEST${c}X`), `TEST${c}X`));
  check(lost.length === 0, `all ${FREE_TEXT_CHARS.length - 1} characters besides space go out as typed${lost.length ? ` (not: ${lost.join(' ')})` : ''}`);
  for (const t of ['TNX73 GL', 'W1AW 73', 'TNX 73 GL', 'TNX FER QSO 7', 'TNX FER QSO 73 GL', 'TNX, 73 GL!', 'GL OM :) 73', 'hi_there@qth']) {
    const c = checkFreeText(t), got = onAir(normalize(t));
    check(sameText(got, c.sent) && c.ok === sameText(got, normalize(t)), `"${t}": predicted "${c.sent}", ft8ts sends "${got}"`);
  }
}

console.log('Tx5 in a QSO');
{
  const std = messages({ me: 'W1AW', myGrid: 'FN31', dx: 'K1ABC', rptSent: -5 });
  check(std[5] === 'K1ABC W1AW 73', 'the standard Tx5');
  check(messages({ me: 'W1AW', dx: 'K1ABC', tx5: ' tnx  73 gl ' })[5] === 'TNX 73 GL' && messages({ me: 'W1AW', dx: 'K1ABC', tx5: '' })[5] === 'K1ABC W1AW 73', 'typed text replaces it; empty is the standard one');
  check(customTx5('', std[5]) === '' && customTx5('k1abc  w1aw 73', std[5]) === '' && customTx5('tnx 73', std[5]) === 'TNX 73', 'typing the standard text, or nothing, is the standard Tx5');
  check(newQso().tx5 === '', 'a new QSO has the standard Tx5');
  // Answering a CQ, with Tx5 typed along the way: it stays through the QSO.
  const opt = { me: 'W1AW', snr: -8, now: 1000 };
  let q = answer('CQ K1ABC FN42', opt);
  q = { ...q, tx5: 'TNX 73 GL' };
  q = step(q, 'W1AW K1ABC -11', opt).qso;
  q = sent(q, 3).qso;
  q = step(q, 'W1AW K1ABC RR73', opt).qso;
  check(q.next === 5 && q.tx5 === 'TNX 73 GL' && messages({ me: 'W1AW', dx: q.dx, tx5: q.tx5 })[5] === 'TNX 73 GL', 'kept through the QSO; after their RR73 Tx5 is the typed text');
  const r = sent(q, 5);
  check(r.log && r.qso.done && r.qso.logged, 'sending free text as Tx5 ends the QSO and logs it, as the standard 73 does');
  // A new station: the standard Tx5 again.
  const cq = step(newQso({ next: 6, tx5: 'TNX 73 GL' }), 'W1AW N0XYZ FN20', opt).qso;
  check(cq.dx === 'N0XYZ' && cq.tx5 === '', 'an answer to our CQ starts a new QSO with the standard Tx5');
  check(answer('CQ N0XYZ FN20', opt).tx5 === '', 'answering a CQ does too');
}

console.log(failures ? `\n${failures} FAILED` : '\nAll passed');
process.exit(failures ? 1 : 0);
