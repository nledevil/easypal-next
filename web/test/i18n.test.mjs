// The page's languages:  node web/test/i18n.test.mjs
// Runs the extractor (scripts/i18n-extract.mjs) over index.html and the scripts and checks every
// dictionary in web/i18n: valid, marked as a machine draft, its places ({1}…) the English ones, and
// covering at least 90% of the page (strings added since show in English until translated; the
// extractor lists them). Then the translator, on plain objects standing in for the DOM: text,
// tooltips and patterns translated, received text and translate="no" left alone, and the English
// put back exactly.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractAll, report, extractHtml, extractJs } from '../../scripts/i18n-extract.mjs';
import { LANGUAGES, compile, dictStrings, lookup, translate, createTranslator, browserLanguage, isTranslatable } from '../i18n-core.js';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

console.log('Extractor');
{
  const strings = extractAll();
  check(strings.size > 800, `finds the page's English strings (${strings.size})`);
  for (const s of ['Start listening', 'Station setup', 'Send', 'Log QSO', 'Received text', 'Language', 'Export template'])
    check(strings.has(s), `has "${s}"`);
  check(![...strings.keys()].some((s) => /^(FT8|PSK31|HamDRM|K1ABC|W1AW)$/.test(s)), 'no mode names or callsigns on their own');
  check(![...strings.keys()].some((s) => /<!DOCTYPE|=>|\$\{/.test(s)), 'no markup or code');
  const got = [];
  extractHtml('<p title="A tip">Hello <b>there</b> world<textarea>typed</textarea><span translate="no">Keep me</span></p><input type="button" value="Press it">', (s) => got.push(s.trim()));
  check(['A tip', 'Hello', 'there', 'world', 'Press it'].every((s) => got.includes(s)) && !got.includes('typed') && !got.includes('Keep me'), 'HTML: text, tooltips and button values; not textarea or translate="no"');
  const js = [];
  extractJs("// setStatus('x', 'In a comment')\nsetStatus('rx-status', `Decoded ${n} files`);\nel.title = ok ? 'Ready to go' : 'Not ready';\nconst s = 'el.textContent = \"Inside a string\"';", (s, strict) => { if (isTranslatable(s, strict)) js.push(s); });
  check(js.includes('Decoded {1} files') && js.includes('Ready to go') && js.includes('Not ready'), 'scripts: status lines with places, both sides of a choice');
  check(!js.includes('In a comment') && !js.includes('Inside a string') && !js.includes('rx-status'), 'scripts: not comments, ids or sinks inside strings');

  const r = report(strings);
  for (const { code } of LANGUAGES.filter((l) => l.code !== 'en')) {
    const l = r.languages[code];
    check(l.file && l.translated / l.total >= 0.9, `${code}: ${l.translated}/${l.total} translated`);
  }
}

console.log('Dictionaries');
for (const f of readdirSync(join(web, 'i18n')).filter((f) => f.endsWith('.json'))) {
  let json;
  try { json = JSON.parse(readFileSync(join(web, 'i18n', f), 'utf8')); } catch (e) { check(false, `${f}: ${e.message}`); continue; }
  check(/machine-drafted/i.test(json._meta?.status || '') && /review/i.test(json._meta.status), `${f}: marked as a machine draft needing review`);
  const bad = Object.entries(json.strings).filter(([k, v]) => {
    const kp = k.match(/\{\d+\}/g) || [];
    return typeof v !== 'string' || !v.trim() || (v.match(/\{\d+\}/g) || []).some((p) => !kp.includes(p));
  });
  check(bad.length === 0, `${f}: every translation non-empty, with only the English's places${bad.length ? ` (${bad.slice(0, 3).map(([k]) => k).join(' | ')})` : ''}`);
}

console.log('Lookups');
{
  const d = compile(dictStrings({ _meta: {}, strings: { Send: 'Senden', 'Decoded {1} files in {2}': '{2}: {1} Dateien', '{1} entr{2}': 'Einträge: {1}', 'Sent {1}': 'Gesendet {1}', 'Sent {1} of {2}': '{1} von {2} gesendet', Empty: '' } }));
  check(lookup(d, 'Send') === 'Senden', 'exact');
  check(lookup(d, 'Decoded 3 files in 2 s') === '2 s: 3 Dateien', 'a pattern, places moved');
  check(lookup(d, '5 entries') === 'Einträge: 5', 'a place left out (an English plural ending)');
  check(lookup(d, 'Sent 3 of 7') === '3 von 7 gesendet', 'the longer pattern first');
  check(lookup(d, 'Empty') === null && lookup(d, 'Unknown') === null, 'no entry, or an empty one: none');
  check(translate(d, 'Sent {1} of {2}', [3, 7]) === '3 von 7 gesendet' && translate(null, 'Sent {1}', [4]) === 'Sent 4', 't() with values, and with no dictionary');
  check(browserLanguage(['de-AT', 'en']) === 'de' && browserLanguage(['sv', 'pt-BR']) === 'pt' && browserLanguage(['sv']) === 'en', 'the browser\'s language, else English');
}

console.log('Translating a page (no DOM)');
{
  // Just enough of the DOM: elements and text nodes.
  const text = (data) => ({ nodeType: 3, data, parentNode: null });
  const el = (tagName, attrs = {}, children = [], cls = '') => {
    const e = { nodeType: 1, tagName, attrs: { ...attrs }, childNodes: [], parentNode: null, className: cls,
      getAttribute(a) { return a in this.attrs ? this.attrs[a] : null; },
      setAttribute(a, v) { this.attrs[a] = String(v); },
      matches(sel) { return sel.split(',').some((s) => s.trim() === '.' + this.className); } };
    for (const c of children) { c.parentNode = e; e.childNodes.push(c); }
    return e;
  };
  const label = text('  Start listening '), status = text('Decoded 3 files in 2 s'), rx = text('Send'), keep = text('Send'), area = text('Send');
  const rxBox = el('DIV', { title: 'Received text' }, [rx], 'kbd-rx');
  const button = el('BUTTON', { title: 'Send it' }, [label]);
  const root = el('MAIN', {}, [button, el('SPAN', {}, [status]), rxBox, el('SPAN', { translate: 'no', title: 'Send it' }, [keep]), el('TEXTAREA', { placeholder: 'Send it' }, [area])]);
  const tr = createTranslator({ contentSelector: '.kbd-rx' });
  tr.setDictionary(compile({ 'Start listening': 'Empfang starten', 'Send it': 'Senden', Send: 'Senden', 'Received text': 'Empfangener Text', 'Decoded {1} files in {2}': '{2}: {1} Dateien' }));
  tr.translateTree(root);
  check(label.data === '  Empfang starten ', 'text translated, its spaces kept');
  check(button.attrs.title === 'Senden', 'tooltip translated');
  check(status.data === '2 s: 3 Dateien', 'a status line by its pattern');
  check(rx.data === 'Send' && rxBox.attrs.title === 'Empfangener Text', 'received text left alone; its box\'s tooltip translated');
  check(keep.data === 'Send' && root.childNodes[3].attrs.title === 'Send it', 'translate="no": nothing in it');
  check(area.data === 'Send' && root.childNodes[4].attrs.placeholder === 'Senden', 'a textarea: its text left, its placeholder translated');

  // A script changes things later (the MutationObserver's records).
  status.data = 'Decoded 5 files in 9 s'; tr.translateNode(status);
  check(status.data === '9 s: 5 Dateien', 'a changed status line translated again');
  button.attrs.title = 'Something new'; tr.translateNode(button, 'title');
  check(button.attrs.title === 'Something new', 'a new tooltip with no entry stays');
  const added = text('Send'); rx.parentNode.childNodes.push(added); added.parentNode = rxBox; tr.translateNode(added);
  check(added.data === 'Send', 'text added inside received text left alone');
  tr.translateNode(label);
  check(label.data === '  Empfang starten ', 'translating again changes nothing');

  // Another language, then English: the English comes back exactly.
  tr.setDictionary(compile({ 'Start listening': 'Начать приём' }));
  tr.translateTree(root);
  check(label.data === '  Начать приём ' && button.attrs.title === 'Something new', 'switching language starts from the English');
  tr.setDictionary(null);
  tr.translateTree(root);
  check(label.data === '  Start listening ' && status.data === 'Decoded 5 files in 9 s' && rxBox.attrs.title === 'Received text'
    && root.childNodes[4].attrs.placeholder === 'Send it', 'back to English: every original restored');
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
