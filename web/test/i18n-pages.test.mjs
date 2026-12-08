// The guide's and About's languages:  node web/test/i18n-pages.test.mjs
// Runs the extractor (scripts/i18n-pages.mjs) over guide.html and about.html and checks every
// dictionary in web/i18n/guide: valid, marked as a machine draft, each translation with the English
// tags (same links, <code> word for word, places), and covering at least 75% of the pages (sections
// added since stay English until translated; the extractor lists them). Then the translator on the
// extractor's stand-in DOM: units found, each one with a dictionary entry translated, and the English
// put back exactly.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractPages, reportPages, parseHtml, pageStrings, dictFile } from '../../scripts/i18n-pages.mjs';
import { LANGUAGES, proseShape, sameShape, proseKey, createProseTranslator, dictStrings } from '../i18n-core.js';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

console.log('Extractor');
const { strings } = extractPages();
{
  const keys = new Set(strings.map((s) => s.key));
  check(strings.length > 300, `finds the pages' paragraphs, items, headings and cells (${strings.length})`);
  for (const k of ['EasyPal Next user guide', 'About EasyPal Next', 'Contents', '<a href="#start">Getting started</a>', 'Credits', 'Language', 'Automatic ({1})'])
    check(keys.has(k), `has ${JSON.stringify(k)}`);
  check([...keys].some((k) => k.startsWith('Version {1}. Source code:')), "About's version is a place, so the stamped commit doesn't change the key");
  check(![...keys].some((k) => /^(Erik Sundstrup, VK4AES|GPL-3|BSD-2-Clause|K1ABC W9XYZ EN52|Tx1|B)$/.test(k)), 'no names, licences, callsigns or mode letters on their own');
  check(![...keys].some((k) => /<(ul|ol|li|p|table|tr|td|h\d|section)\b/.test(k)), 'no unit holds a block');
  const { strings: s } = pageStrings('<body><section id="x"><ul><li>Lead <b>in</b>:<ul><li>Inner item</li></ul>Tail words <i>here</i>.</li></ul><p title="A tip">Hi <span translate="no">v1</span> and <code>a&lt;b</code>.</p></section></body>');
  const got = s.map((x) => x.key);
  check(got.includes('Lead <b>in</b>:') && got.includes('Inner item') && got.includes('Tail words <i>here</i>.'), 'text beside a nested list: each run is a unit');
  check(got.includes('Hi {1} and <code>a&lt;b</code>.') && got.includes('A tip') && s.every((x) => x.where === 'x'), 'translate="no" as a place, code escaped, tooltips, section ids');
}

console.log('Shapes');
{
  const k = 'Open <b>⚙ Setup</b> and see <a href="#ft8-clock">the clock</a>, <code>web/i18n/&lt;language&gt;.json</code>.';
  check(sameShape(k, 'Siehe <a href="#ft8-clock">die Uhr</a> und öffnen Sie <b>⚙ Setup</b>, <code>web/i18n/&lt;language&gt;.json</code>.'), 'tags may move');
  check(!sameShape(k, 'Öffnen Sie <b>⚙ Setup</b> und <a href="#clock">die Uhr</a>, <code>web/i18n/&lt;language&gt;.json</code>.'), 'a changed link is refused');
  check(!sameShape(k, 'Öffnen Sie <b>⚙ Setup</b> und <a href="#ft8-clock">die Uhr</a>, <code>web/i18n/&lt;Sprache&gt;.json</code>.'), 'a changed <code> is refused');
  check(!sameShape(k, 'Öffnen Sie <b>⚙ Setup</b> <script>x</script> <a href="#ft8-clock">die Uhr</a>, <code>web/i18n/&lt;language&gt;.json</code>.'), 'an added tag is refused');
  check(proseShape('a < b') === null && !sameShape('a', 'a <img src=x onerror=y>'), 'a bare "<" or an unquoted tag is refused');
  check(sameShape('<abbr title="Signal to noise">SNR</abbr> {1}', '{1} <abbr title="Signal/Rausch">SNR</abbr>') && !sameShape('Version {1}.', 'Version.'), 'tooltips inside may be translated; places must stay');
}

console.log('Dictionaries');
{
  const r = reportPages(strings);
  for (const { code } of LANGUAGES.filter((l) => l.code !== 'en')) {
    let json = null;
    try { json = JSON.parse(readFileSync(dictFile(code), 'utf8')); } catch (err) { check(false, `${code}: ${err.message}`); continue; }
    const l = r.languages[code];
    check(json._meta?.code === code && /machine-drafted/i.test(json._meta?.status || ''), `${code}: marked as a machine draft`);
    check(l.bad.length === 0, `${code}: every translation has the English tags${l.bad.length ? ` (not: ${l.bad.slice(0, 3).map((b) => JSON.stringify(b.slice(0, 60))).join(', ')})` : ''}`);
    check(Object.values(dictStrings(json)).every((v) => !/<(script|style|iframe)|\son\w+=/i.test(v)), `${code}: no scripts or handlers`);
    const pct = (100 * l.translated) / l.total;
    check(pct >= 75, `${code}: covers ${l.translated}/${l.total} (${pct.toFixed(1)}%)`);
  }
}

console.log('Translator');
{
  const html = readFileSync(join(web, 'guide.html'), 'utf8');
  const doc = parseHtml(html);
  const body = (function find(n) { if (n.tagName === 'BODY') return n; for (const c of n.childNodes) { const f = find(c); if (f) return f; } return null; })(doc);
  const before = body.innerHTML;
  const tr = createProseTranslator({ parse: (h) => parseHtml(h) });
  tr.collect(body);
  check(tr.units.length > 300, `collects the guide's units (${tr.units.length})`);
  for (const code of ['de', 'ja', 'ru']) {
    // Every unit its dictionary has an entry for is translated; a paragraph added since (no entry
    // yet) stays English, and the extractor lists it, so the guide can change without breaking this.
    const strings = dictStrings(JSON.parse(readFileSync(dictFile(code), 'utf8')));
    const withEntry = tr.units.filter((u) => strings[u.key] != null).length;
    const n = tr.apply(strings);
    check(n > 0 && n === withEntry && body.innerHTML !== before, `${code}: every unit with an entry translated (${n}/${withEntry} of ${tr.units.length})`);
  }
  // Links and anchors: every href and id the English has, the translation has.
  const attrs = (h, a) => [...h.matchAll(new RegExp(` ${a}="([^"]*)"`, 'g'))].map((m) => m[1]).sort().join('\n');
  check(attrs(body.innerHTML, 'href') === attrs(before, 'href') && attrs(body.innerHTML, 'id') === attrs(before, 'id'), 'the same links and anchors in Russian');
  tr.apply(null);
  check(body.innerHTML === before, 'back to English: exactly the page it was');
  // A run beside a list, and a kept element filled into its place.
  const d2 = parseHtml('<li>Lead <b>in</b>:<ul><li>Inner</li></ul> Tail.</li><p>Version <span translate="no"><a href="x">abc</a></span>.</p>');
  const t2 = createProseTranslator({ parse: (h) => parseHtml(h) });
  const e2 = d2.innerHTML;
  t2.collect(d2);
  t2.apply({ 'Lead <b>in</b>:': 'Vorne <b>drin</b>:', 'Tail.': 'Ende.', 'Inner': 'Innen', 'Version {1}.': 'Fassung {1}.' });
  check(d2.innerHTML === '<li>Vorne <b>drin</b>:<ul><li>Innen</li></ul>Ende.</li><p>Fassung <span translate="no"><a href="x">abc</a></span>.</p>', 'runs and places translated');
  t2.apply({ 'Lead <b>in</b>:': 'Avant <b>dedans</b> :' });
  t2.apply(null);
  check(d2.innerHTML === e2, 'and back to English exactly, after another language');
  check(proseKey(parseHtml('<p>  Two\n   lines <b>bold</b>&nbsp;x </p>').childNodes[0]) === 'Two lines <b>bold</b>&nbsp;x', 'keys: white space collapsed, no-break space kept');
}

console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
