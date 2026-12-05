// EasyPal forms (.frm):  node web/test/forms.test.mjs
import { FORMS, formByKey, formOfName, isFormFile, formFileName, originTime, emptyValues, encodeForm, decodeForm } from '../forms.js';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
// A file as EasyPal's Writeln calls would write it: strings are ANSI text, numbers are marker bytes.
const easypal = (...lines) => {
  const out = [];
  for (const l of lines) {
    if (typeof l === 'number') out.push(l);
    else for (const ch of l) out.push(ch.charCodeAt(0));
    out.push(13, 10);
  }
  return Uint8Array.from(out);
};

console.log('Names');
{
  check(formFileName('mars', new Date(Date.UTC(2026, 11, 5, 22, 41, 7))) === 'Sat-Dec-2026-22-41-07-mars.frm', 'file name: ddd-mmm-yyyy-hh-mm-ss-<form>.frm, UTC');
  check(originTime(new Date(Date.UTC(2026, 0, 9, 3, 4, 5))) === '09 Jan 2026 03:04:05', 'Default form origin time');
  check(formOfName('Sat-Dec-2026-22-41-07-ics213-ares.frm').key === 'ics213-ares', 'ARES name');
  check(formOfName('x-ics213.frm').key === 'ics213' && formOfName('x-ics213-1.frm').key === 'ics213-1', 'ICS213 and ICS213-1 told apart');
  check(formOfName('Thu-Dec-2026-21:04:07hrs-default.frm').key === 'default', 'EasyPal\'s own TX name (with hrs)');
  check(formOfName('MARS.FRM').key === 'mars', 'any case');
  check(!isFormFile('picture.jp2') && !isFormFile('notes.txt') && !isFormFile('form.frm'), 'other files: not forms');
}

console.log('Default form, byte for byte');
{
  const v = { site: 'Club station', to: 'K1ABC', from: 'N0CALL\nPortable', inform: '', origin: '05 Dec 2026 22:41:07', text: 'Line one\nLine two' };
  const want = easypal('Club station', 0xc0, 'K1ABC\r\n', 0xc1, 'N0CALL\r\nPortable\r\n', 0xc2, '', 0xc3, '05 Dec 2026 22:41:07', 0xc4, 'Line one\r\nLine two\r\n');
  const got = encodeForm('default', v);
  check(same(got, want), 'boxes in order, a marker line between them, none after the last, memos end with an empty line');
  const back = decodeForm('x-default.frm', want).values;
  check(Object.keys(v).every((k) => back[k] === v[k]), 'decodes back to the same boxes');
}

console.log('ICS213 (ARES): marker after every box, including the last');
{
  const v = emptyValues('ics213-ares');
  Object.assign(v, { number: '12', precedence: 'PRIORITY', to: 'EOC', message: 'Need water\nand blankets', reply: 'On the way', position: 'Net control' });
  const bytes = encodeForm('ics213-ares', v);
  const n = formByKey('ics213-ares').fields.length;
  check(n === 32, '32 boxes, as EasyPal\'s form');
  check(bytes.at(-3) === 0xc0 + n - 1 && bytes.at(-2) === 13 && bytes.at(-1) === 10, 'ends with marker 0xDF on its own line');
  const back = decodeForm('Sat-Dec-2026-22-41-07-ics213-ares.frm', bytes).values;
  check(Object.keys(v).every((k) => back[k] === v[k]), 'round trip, with a two-line message');
  // As EasyPal writes it, a title padded with spaces as in its form.
  const fields = formByKey('ics213-ares').fields;
  const lines = [];
  fields.forEach((f, i) => { lines.push(f.id === 'title' ? '                                    ICS 213 (ARES VERSION)' : f.id === 'message' ? 'Hello\r\n' : f.id === 'to' ? 'Café' : ''); lines.push(0xc0 + i); });
  const ep = decodeForm('a-ics213-ares.frm', easypal(...lines)).values;
  check(ep.title.trim() === 'ICS 213 (ARES VERSION)' && ep.message === 'Hello' && ep.to === 'Café', 'an EasyPal-written file: title, memo, and Windows-1252 é');
}

console.log('ICS213: no markers, the message runs to the end');
{
  const v = { ...emptyValues('ics213'), title1: 'State of Missouri', title2: 'Incident Support Team', incidentNumber: '42', subject: 'Status', message: 'All well\n\nMore later', receivedTime: '1200' };
  const bytes = encodeForm('ics213', v);
  check(!bytes.some((b) => b >= 0xc0 && b <= 0xdf), 'no marker bytes');
  const text = new TextDecoder().decode(bytes);
  check(text.split('\r\n')[0] === 'State of Missouri' && text.split('\r\n')[15] === '1200' && text.split('\r\n')[16] === 'All well', '16 one-line boxes, then the message');
  const back = decodeForm('x-ics213.frm', bytes).values;
  check(Object.keys(v).every((k) => back[k] === v[k]), 'round trip, blank line inside the message kept');
}

console.log('All forms');
for (const form of FORMS) {
  const v = Object.fromEntries(form.fields.map((f, i) => [f.id, f.multi ? `first ${i}\nsecond ${i}` : `${f.label} ${i}`]));
  const back = decodeForm(formFileName(form.key), encodeForm(form.key, v));
  check(back.form.key === form.key && form.fields.every((f) => back.values[f.id] === v[f.id]), `${form.title}: every box comes back`);
  const empty = decodeForm(formFileName(form.key), encodeForm(form.key, {})).values;
  check(form.fields.every((f) => empty[f.id] === ''), `${form.title}: an empty form comes back empty`);
}

console.log('Text');
{
  const ansi = encodeForm('default', { to: 'Zürich – “quoted” €5' });
  check(ansi.includes(0xfc) && ansi.includes(0x80) && ansi.includes(0x93), 'Windows-1252 when it fits (ü, €, curly quotes)');
  check(decodeForm('x-default.frm', ansi).values.to === 'Zürich – “quoted” €5', '… and decodes back');
  const utf = encodeForm('default', { to: 'Москва 73 📻' });
  check(decodeForm('x-default.frm', utf).values.to === 'Москва 73 📻', 'UTF-8 otherwise, still round trips');
  check(decodeForm('x-default.frm', encodeForm('default', { to: 'a\nb', origin: 'one\ntwo' })).values.origin === 'one two', 'a line break in a one-line box becomes a space');
  check(decodeForm('x.jpg', ansi) === null, 'not a form name: null');
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
