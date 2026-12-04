// Text overlay helpers in picture.js:  node web/test/picture.test.mjs
import { expandTemplate, fitFontPx, wrapLines, layoutText, airName } from '../picture.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const date = new Date(Date.UTC(2026, 11, 3, 21, 34, 39));
console.log('Template');
check(eq(expandTemplate('{call}', { call: 'N0CALL' }), ['N0CALL']), 'callsign');
check(eq(expandTemplate('de {call}  {date} {time}\nUR 5/9', { call: 'K1ABC', date }), ['de K1ABC 2026-12-03 21:34Z', 'UR 5/9']),
  'date and time in UTC, two lines, spaces collapsed');
check(eq(expandTemplate('{call} {freq}', { call: 'K1ABC', freqHz: 14233000 }), ['K1ABC 14.233 MHz']), 'frequency');
check(eq(expandTemplate('{call} {freq}', { call: 'K1ABC' }), ['K1ABC']), 'no frequency known: left out');
check(eq(expandTemplate('{nope} {call}', { call: 'X1' }), ['{nope} X1']), 'unknown fields are left as written');
check(eq(expandTemplate('\n\n  \n'), []), 'blank template: nothing to draw');
check(expandTemplate('1\n2\n3\n4\n5\n6').length === 4, 'at most 4 lines');

console.log('Fitting');
const measure = (t, px) => t.length * px * 0.6;   // a pretend font: each character 0.6 em wide
check(fitFontPx(['N0CALL'], 600, 40, measure) === 40, 'short text keeps the wanted size');
const px = fitFontPx(['a much longer line of text here', 'short'], 300, 40, measure);
check(px < 40 && measure('a much longer line of text here', px) <= 300, `long line scaled down to fit (${px} px)`);
check(fitFontPx(['x'.repeat(500)], 100, 40, measure) === 8, 'never below the minimum');

const words = 'de N0CALL a long line of greetings to everybody on the band';
const wrapped = wrapLines([words], 300, 30, measure);
check(wrapped.length > 1 && wrapped.join(' ') === words && wrapped.every((l) => measure(l, 30) <= 300), `wraps at word breaks: ${JSON.stringify(wrapped)}`);
check(eq(wrapLines(['supercalifragilistic'], 50, 30, measure), ['supercalifragilistic']), 'a word wider than the line stays whole');
const lay = layoutText([words], 400, 30, measure);
check(lay.px === 30 && lay.lines.length <= 4, `long line: wrapped, full size kept (${lay.lines.length} lines at ${lay.px} px)`);
const lay2 = layoutText([words.repeat(4)], 300, 30, measure);
check(lay2.lines.length <= 4 && lay2.px < 30 && lay2.lines.every((l) => measure(l, lay2.px) <= 300), `very long text: 4 lines at ${lay2.px} px`);
const lay3 = layoutText(['supercalifragilisticexpialidocious'], 300, 30, measure);
check(lay3.lines.length === 1 && measure(lay3.lines[0], lay3.px) <= 300, 'one long word: smaller, not split');

console.log('Names');
check(airName('Mein Foto (1).png', 'jp2') === 'Mein_Foto_1.jp2' && airName('Ünïcödé.jpg', 'jp2') === 'Unicode.jp2', 'air names');

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
