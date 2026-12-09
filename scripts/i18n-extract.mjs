#!/usr/bin/env node
// The page's English strings, and what each language's dictionary lacks.
//
//   node scripts/i18n-extract.mjs                 counts per language
//   node scripts/i18n-extract.mjs --missing de    the strings de.json lacks (one per line)
//   node scripts/i18n-extract.mjs --list          every English string, with where it is
//   node scripts/i18n-extract.mjs --json          { strings: [...], languages: { de: { missing, stale } } }
//
// Strings come from web/index.html (text, title, placeholder, aria-label, alt, <option> text, the
// templates) and from the scripts: t('…'), setStatus(id, '…'), setText(el, '…' or [sentences]),
// plural(n, 'one form', 'other form'), setTxStatus('…'), .textContent /
// .title / .placeholder = '…', object properties title/text/label/textContent/placeholder/
// waterfallHelp/waterfallHint: '…', confirm/alert/prompt('…'), new Option('…'), sentences returned
// (return 'Whole sentence.', or a choice of them, or a list of them for setText), and HTML built
// in innerHTML / insertAdjacentHTML templates. `${...}` in a template becomes a numbered place,
// {1}, {2}, which the page matches against anything (i18n-core.js). It is a heuristic: a string
// made up some other way (joined with +, or kept in a variable first) is not found, and is then
// simply shown in English; so lines made of several sentences are given to setStatus / setText as
// an array of whole sentences, each found here and shown in its own text node.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalize, isTranslatable, dictStrings, LANGUAGES } from '../web/i18n-core.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(root, 'web');

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', ndash: '–', mdash: '—', middot: '·', times: '×', deg: '°', rarr: '→', larr: '←' };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
  return ENTITIES[e.toLowerCase()] ?? m;
});

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style']);
const NO_TEXT = new Set(['textarea', 'pre', 'code', 'kbd', 'svg', 'canvas', 'noscript', 'title']);
const ATTRS = ['title', 'placeholder', 'aria-label', 'alt'];

// The strings in a piece of HTML. add(string, strictness) collects them.
export function extractHtml(html, add) {
  html = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<![^>]*>/g, '');
  const stack = [];   // { tag, noText, skip }
  const state = () => stack[stack.length - 1] || { noText: false, skip: false };
  const re = /<(\/?)([a-zA-Z][\w-]*)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>/g;
  let last = 0, m;
  while ((m = re.exec(html))) {
    const between = html.slice(last, m.index);
    if (!state().skip && !state().noText) add(decode(between));
    last = re.lastIndex;
    const [, close, rawTag, attrText] = m;
    const tag = rawTag.toLowerCase();
    if (close) {
      const i = stack.map((s) => s.tag).lastIndexOf(tag);
      if (i >= 0) stack.length = i;
      continue;
    }
    const attrs = {};
    for (const a of attrText.matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) attrs[a[1].toLowerCase()] = decode(a[2] ?? a[3] ?? a[4] ?? '');
    const parent = state();
    const skip = parent.skip || attrs.translate === 'no' || RAW.has(tag);
    if (!skip) {
      for (const a of ATTRS) if (attrs[a]) add(attrs[a]);
      if (tag === 'input' && /^(button|submit|reset)$/i.test(attrs.type || '') && attrs.value) add(attrs.value);
    }
    if (RAW.has(tag)) {   // skip to its end
      const end = html.toLowerCase().indexOf(`</${tag}`, re.lastIndex);
      re.lastIndex = last = end < 0 ? html.length : end;
      continue;
    }
    if (VOID.has(tag) || m[4]) continue;
    stack.push({ tag, skip, noText: parent.noText || NO_TEXT.has(tag) });
  }
  if (!state().skip && !state().noText) add(decode(html.slice(last)));
}

// ------------------------------------------------------------ scripts
// Read the JS literal at i (after white space): { value, end } with `${...}` as {1}, {2}…, or null.
function literalAt(src, i) {
  while (/\s/.test(src[i])) i++;
  const q = src[i];
  if (q !== "'" && q !== '"' && q !== '`') return null;
  let out = '', n = 0;
  for (let j = i + 1; j < src.length; j++) {
    const c = src[j];
    if (c === '\\') {
      const e = src[++j];
      out += e === 'n' ? '\n' : e === 't' ? '\t' : e === 'u' ? String.fromCodePoint(parseInt(src.slice(j + 1, j + 5), 16)) + ((j += 4), '') : e;
      continue;
    }
    if (c === q) return { value: out, end: j + 1 };
    if (q === '`' && c === '$' && src[j + 1] === '{') {
      j = skipExpr(src, j + 2, '}') ; out += `{${++n}}`;
      continue;
    }
    if (q !== '`' && c === '\n') return null;
    out += c;
  }
  return null;
}

// From i to the closing bracket `until` at depth 0 (returns its index), skipping strings.
function skipExpr(src, i, until) {
  let depth = 0;
  for (; i < src.length; i++) {
    const c = src[i];
    if (c === "'" || c === '"' || c === '`') { const l = literalAt(src, i); if (l) { i = l.end - 1; continue; } }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) return i;
      depth--;
    } else if (depth === 0 && until === ',' && (c === ',' || c === ';' || c === '\n')) return i;
  }
  return i;
}

// Every literal in the expression starting at i (up to , ) ; or a new line at depth 0).
function literalsIn(src, i, endAt = ',') {
  const end = skipExpr(src, i, endAt);
  const out = [];
  for (let j = i; j < end; j++) {
    const c = src[j];
    if (c === "'" || c === '"' || c === '`') {
      const l = literalAt(src, j);
      if (l) { out.push(l.value); j = l.end - 1; }
    }
  }
  return out;
}

const SINKS = [
  // [pattern ending where the expression starts, the expression ends at]
  [/\bt\(\s*/g, ','],
  [/\b(?:confirm|alert|prompt)\(\s*/g, ','],
  [/\bsetTxStatus\(\s*/g, ','],
  [/\bnew Option\(\s*/g, ','],
  [/\.(?:textContent|innerText|title|placeholder|ariaLabel|alt)\s*=(?!=)\s*/g, ','],
  [/(?:^|[\s{,(])(?:title|text|label|textContent|placeholder|waterfallHelp|waterfallHint|hint|help|note|button)\s*:\s*/gm, ','],
];
const HTML_SINKS = /(?:\.innerHTML\s*=(?!=)|\.outerHTML\s*=(?!=)|insertAdjacentHTML\(\s*'[\w-]+'\s*,)\s*/g;

// The source with comments blanked out, and where strings and regular expressions are (so a sink
// named in a comment or inside a string isn't taken for one).
function mask(src) {
  const inStr = new Uint8Array(src.length);
  let out = '', i = 0;
  while (i < src.length) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { const e = src.indexOf('\n', i); const end = e < 0 ? src.length : e; out += ' '.repeat(end - i); i = end; continue; }
    if (c === '/' && d === '*') { const e = src.indexOf('*/', i + 2); const end = e < 0 ? src.length : e + 2; out += src.slice(i, end).replace(/[^\n]/g, ' '); i = end; continue; }
    if (c === "'" || c === '"' || c === '`') {
      const l = literalAt(src, i);
      const end = l ? l.end : i + 1;
      inStr.fill(1, i, end); out += src.slice(i, end); i = end; continue;
    }
    if (c === '/' && /[(,=:[!&|?{};]\s*$|^\s*$|return\s*$/.test(out.slice(-20).split('\n').pop())) {   // a regular expression
      let j = i + 1, cls = false;
      for (; j < src.length && src[j] !== '\n'; j++) {
        if (src[j] === '\\') { j++; continue; }
        if (src[j] === '[') cls = true; else if (src[j] === ']') cls = false; else if (src[j] === '/' && !cls) break;
      }
      inStr.fill(1, i, j + 1); out += src.slice(i, j + 1); i = j + 1; continue;
    }
    out += c; i++;
  }
  return { code: out, inStr };
}

export function extractJs(raw, add) {
  const { code: src, inStr } = mask(raw);
  const matches = (re) => [...src.matchAll(re)].filter((m) => !inStr[m.index + m[0].length - 1] && !inStr[m.index]);
  for (const [re, endAt] of SINKS) {
    for (const m of matches(re)) for (const s of literalsIn(src, m.index + m[0].length, endAt)) add(s, true);
  }
  // setStatus(id, text) and setText(el, text): the text, the second argument (a string or an array).
  // plural(n, one, other, values): both forms.
  for (const [re, from, count] of [[/\b(?:setStatus|setText)\(\s*/g, 1, 1], [/\bplural\(\s*/g, 1, 2]]) {
    for (const m of matches(re)) {
      let at = m.index + m[0].length;
      for (let skip = 0; skip < from; skip++) {
        const comma = skipExpr(src, at, ',');
        if (src[comma] !== ',') { at = -1; break; }
        at = comma + 1;
      }
      for (let k = 0; at >= 0 && k < count; k++) {
        const end = skipExpr(src, at, ',');
        for (const s of literalsIn(src, at, ',')) add(s, true);
        if (src[end] !== ',') break;
        at = end + 1;
      }
    }
  }
  // A list of sentences returned for setText (a keyboard mode's note(), a tour step's text()),
  // not one joined up there.
  for (const m of matches(/\breturn\s+(?:!?[\w.]+(?:\(\))?\s*\?\s*''\s*:\s*)?(?=\[)/g)) {
    const at = m.index + m[0].length, close = skipExpr(src, at + 1, ']');
    if (/^\s*(?:\.\w+\([^()]*\)\s*)*\.join\(/.test(src.slice(close + 1, close + 80))) continue;
    for (const s of literalsIn(src, at, ',')) add(s, true);
  }
  // A sentence returned for the page: return 'Whole sentence.' or a choice of them (a tooltip, a
  // reason shown in a status line); only literals that read as one (a capital first, a space in
  // it), not ids or keys.
  for (const m of matches(/\breturn\s+(?=[`'"(]|[\w.!]+\s*\?)/g)) {
    for (const s of literalsIn(src, m.index + m[0].length, ',')) if (/^[A-Z][^]* /.test(s.trim()) && !/^(CQ |EasyPal Next \{)/.test(s.trim())) add(s, true);   // not a CQ call sent on the air, nor the program's name
  }
  for (const m of matches(HTML_SINKS)) {
    for (const s of literalsIn(src, m.index + m[0].length, ',')) extractHtml(s, (x) => add(x, false));
  }
}

// ------------------------------------------------------------ the page
function scripts(dir) {
  const out = [];
  for (const f of readdirSync(dir, { recursive: true })) {
    const p = String(f);
    if (!/\.m?js$/.test(p) || /(^|\/)(vendor|test|node_modules|i18n)\//.test(p)) continue;
    if (/(^|\/)(sw|serve|i18n-core|hybrid-relay|local-relay|ftp-client|winlink\/proposal|winlink\/session)\.m?js$|-worker\.js$|worklet\.js$/.test(p)) continue;
    out.push(join(dir, p));
  }
  return out.sort();
}

export function extractAll() {
  const strings = new Map();   // english -> Set(files)
  const adder = (file) => (s, strict = false) => {
    const n = normalize(s);
    if (!isTranslatable(n, strict)) return;
    if (!strings.has(n)) strings.set(n, new Set());
    strings.get(n).add(file);
  };
  extractHtml(readFileSync(join(web, 'index.html'), 'utf8'), adder('index.html'));
  for (const f of scripts(web)) extractJs(readFileSync(f, 'utf8'), adder(relative(web, f)));
  return strings;
}

export function loadDictionary(code) {
  const f = join(web, 'i18n', `${code}.json`);
  if (!existsSync(f)) return null;
  return JSON.parse(readFileSync(f, 'utf8'));
}

export function report(strings = extractAll()) {
  const languages = {};
  for (const { code } of LANGUAGES) {
    if (code === 'en') continue;
    const json = loadDictionary(code);
    const dict = json ? dictStrings(json) : {};
    const missing = [...strings.keys()].filter((k) => !(k in dict));
    const stale = Object.keys(dict).filter((k) => !strings.has(k));
    languages[code] = { file: !!json, total: strings.size, translated: strings.size - missing.length, missing, stale };
  }
  return { strings: [...strings.keys()], languages };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const strings = extractAll();
  const r = report(strings);
  if (args.includes('--json')) console.log(JSON.stringify(r, null, 1));
  else if (args.includes('--list')) for (const [k, files] of strings) console.log(`${JSON.stringify(k)}\t${[...files].join(' ')}`);
  else if (args.includes('--missing')) {
    const code = args[args.indexOf('--missing') + 1];
    for (const k of r.languages[code]?.missing || []) console.log(JSON.stringify(k));
  } else {
    console.log(`${strings.size} English strings (index.html and the scripts)`);
    for (const [code, l] of Object.entries(r.languages)) {
      const pct = l.total ? Math.round((100 * l.translated) / l.total) : 0;
      console.log(`  ${code}  ${l.file ? `${l.translated}/${l.total} (${pct}%)` : 'no file'}` +
        `${l.missing.length && l.file ? `, ${l.missing.length} missing (--missing ${code})` : ''}${l.stale.length ? `, ${l.stale.length} no longer on the page` : ''}`);
    }
  }
}
