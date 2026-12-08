#!/usr/bin/env node
// The user guide's and the About page's English, and what each language's guide dictionary lacks.
//
//   node scripts/i18n-pages.mjs                  counts per language
//   node scripts/i18n-pages.mjs --missing de     what i18n/guide/de.json lacks, by section (one JSON string per line)
//   node scripts/i18n-pages.mjs --template de    the same as a JSON object to fill in ({ english: "" })
//   node scripts/i18n-pages.mjs --json           { strings: [...], languages: { de: { missing, bad, stale } } }
//
// The pages are translated a block at a time (i18n-core.js, "pages of prose"): each paragraph,
// list item, heading or table cell is one string, its inner HTML, and its translation keeps its tags.
// The keys are read here from the files with a small HTML parser that builds plain objects shaped
// like the DOM's nodes, and written out by the same code the page uses (proseWalk, proseKey), so
// they are the page's. A paragraph added later shows in English until it is translated; this lists it.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANGUAGES, normalize, dictStrings, proseWalk, sameShape, PAGE_STRINGS } from '../web/i18n-core.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(root, 'web');
export const PAGES = ['guide.html', 'about.html'];

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', ndash: '–', mdash: '—', middot: '·', times: '×', deg: '°', rarr: '→', larr: '←', copy: '©' };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
  return ENTITIES[e.toLowerCase()] ?? m;
});
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style', 'textarea', 'title']);

// A node as the translator needs it (and the test's stand-in for the page).
class Node {
  constructor(nodeType, tagName = '', data = '') {
    Object.assign(this, { nodeType, tagName, data, attributes: [], childNodes: [], parentNode: null });
  }
  getAttribute(name) { const a = this.attributes.find((x) => x.name === name); return a ? a.value : null; }
  setAttribute(name, value) { const a = this.attributes.find((x) => x.name === name); if (a) a.value = String(value); else this.attributes.push({ name, value: String(value) }); }
  appendChild(n) { n.parentNode?.removeChild(n); n.parentNode = this; this.childNodes.push(n); return n; }
  removeChild(n) { const i = this.childNodes.indexOf(n); if (i >= 0) this.childNodes.splice(i, 1); n.parentNode = null; return n; }
  replaceChild(n, old) { const i = this.childNodes.indexOf(old); n.parentNode?.removeChild(n); this.childNodes[i] = n; n.parentNode = this; old.parentNode = null; return old; }
  insertBefore(n, ref) { n.parentNode?.removeChild(n); const i = ref ? this.childNodes.indexOf(ref) : -1; this.childNodes.splice(i < 0 ? this.childNodes.length : i, 0, n); n.parentNode = this; return n; }
  replaceChildren(...nodes) { for (const c of this.childNodes) c.parentNode = null; this.childNodes = []; for (const n of nodes) this.appendChild(n); }
  cloneNode(deep) {
    const c = new Node(this.nodeType, this.tagName, this.data);
    c.attributes = this.attributes.map((a) => ({ ...a }));
    if (deep) for (const k of this.childNodes) c.appendChild(k.cloneNode(true));
    return c;
  }
  get textContent() { return this.nodeType === 3 ? this.data : this.childNodes.map((c) => c.textContent).join(''); }
  // The HTML of what it holds, as written in the file (for the tests' "English exactly").
  get innerHTML() {
    return this.childNodes.map((n) => (n.nodeType === 3 ? n.data.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      : `<${n.tagName.toLowerCase()}${n.attributes.map((a) => ` ${a.name}="${a.value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`).join('')}>${VOID.has(n.tagName.toLowerCase()) ? '' : `${n.innerHTML}</${n.tagName.toLowerCase()}>`}`)).join('');
  }
}

// A document (or a piece of HTML) as plain objects: elements, text (entities decoded), no comments.
// It trusts the file's closing tags, as ours are all written out; an unmatched one closes up to its
// opening tag.
export function parseHtml(html) {
  const doc = new Node(9);
  const stack = [doc];
  const top = () => stack[stack.length - 1];
  const re = /<!--[\s\S]*?-->|<!doctype[^>]*>|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>/gi;
  let at = 0, m;
  const text = (s) => { if (s) top().appendChild(new Node(3, '', decode(s))); };
  while ((m = re.exec(html))) {
    text(html.slice(at, m.index));
    at = re.lastIndex;
    if (m[1]) {
      const tag = m[1].toUpperCase();
      const i = stack.map((n) => n.tagName).lastIndexOf(tag);
      if (i > 0) stack.length = i;
    } else if (m[2]) {
      const el = new Node(1, m[2].toUpperCase());
      for (const a of (m[3] || '').matchAll(/([^\s=>/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/g)) {
        const v = a[2] == null ? '' : /^["']/.test(a[2]) ? a[2].slice(1, -1) : a[2];
        el.attributes.push({ name: a[1].toLowerCase(), value: decode(v) });
      }
      top().appendChild(el);
      const tag = m[2].toLowerCase();
      if (RAW.has(tag)) {
        const end = html.toLowerCase().indexOf(`</${tag}`, at);
        const body = html.slice(at, end < 0 ? html.length : end);
        if (body) el.appendChild(new Node(3, '', tag === 'title' || tag === 'textarea' ? decode(body) : body));
        re.lastIndex = at = end < 0 ? html.length : html.indexOf('>', end) + 1;
      } else if (!VOID.has(tag)) stack.push(el);
    }
  }
  text(html.slice(at));
  return doc;
}

const find = (node, tag) => {
  if (node.tagName === tag) return node;
  for (const c of node.childNodes) { const f = find(c, tag); if (f) return f; }
  return null;
};

// The strings of a page: { key, page, where (the section's id), kind: 'html' | 'text' }, in order,
// and the elements with their own text beside blocks (mixed: each run of it is a string of its own).
export function pageStrings(html, page = '') {
  const doc = parseHtml(html);
  const out = [], mixed = [];
  const where = (el) => { for (let e = el; e; e = e.parentNode) { const id = e.getAttribute?.('id'); if (id && e.tagName === 'SECTION') return id; } return ''; };
  const title = find(doc, 'TITLE');
  if (title) out.push({ key: normalize(title.textContent), page, where: 'title', kind: 'text' });
  proseWalk(find(doc, 'BODY') || doc, {
    unit: (u, key) => out.push({ key, page, where: where(u.run ? u.el : u), kind: 'html' }),
    attr: (el, name, key) => out.push({ key, page, where: where(el), kind: 'text' }),
    mixed: (el) => mixed.push({ page, where: where(el), text: normalize(el.textContent).slice(0, 80) }),
  });
  return { strings: out, mixed };
}

// Every string of both pages (and the language picker's), each once, in page order.
export function extractPages() {
  const seen = new Map(), mixed = [];
  for (const page of PAGES) {
    const r = pageStrings(readFileSync(join(web, page), 'utf8'), page);
    for (const s of r.strings) if (!seen.has(s.key)) seen.set(s.key, s);
    mixed.push(...r.mixed);
  }
  for (const key of PAGE_STRINGS) if (!seen.has(key)) seen.set(key, { key, page: 'i18n-pages.js', where: 'picker', kind: 'text' });
  return { strings: [...seen.values()], mixed };
}

export const dictFile = (code) => join(web, 'i18n', 'guide', `${code}.json`);

// Per language: translated, total, missing (in page order), bad (tags not the English's), stale.
export function reportPages(strings = extractPages().strings) {
  const languages = {};
  for (const { code } of LANGUAGES) {
    if (code === 'en') continue;
    const file = dictFile(code);
    if (!existsSync(file)) { languages[code] = { file: false, translated: 0, total: strings.length, missing: strings.map((s) => s.key), bad: [], stale: [] }; continue; }
    const dict = dictStrings(JSON.parse(readFileSync(file, 'utf8')));
    const keys = new Set(strings.map((s) => s.key));
    const bad = strings.filter((s) => s.kind === 'html' && dict[s.key] != null && !sameShape(s.key, dict[s.key])).map((s) => s.key);
    const missing = strings.filter((s) => dict[s.key] == null).map((s) => s.key);
    languages[code] = { file: true, translated: strings.length - missing.length - bad.length, total: strings.length, missing, bad, stale: Object.keys(dict).filter((k) => !keys.has(k)) };
  }
  return { strings: strings.map((s) => s.key), languages };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const { strings, mixed } = extractPages();
  const r = reportPages(strings);
  const lang = (flag) => { const c = args[args.indexOf(flag) + 1]; if (!r.languages[c]) { console.error(`no such language: ${c}`); process.exit(1); } return r.languages[c]; };
  if (args.includes('--json')) console.log(JSON.stringify(r, null, 1));
  else if (args.includes('--missing')) {
    const l = lang('--missing'), want = new Set([...l.missing, ...l.bad]);
    let section = null;
    for (const s of strings.filter((x) => want.has(x.key))) {
      if (s.page + s.where !== section) { section = s.page + s.where; console.log(`# ${s.page} ${s.where}`); }
      console.log(JSON.stringify(s.key));
    }
  } else if (args.includes('--template')) {
    const l = lang('--template'), want = new Set([...l.missing, ...l.bad]);
    console.log(JSON.stringify(Object.fromEntries(strings.filter((x) => want.has(x.key)).map((s) => [s.key, ''])), null, 1));
  } else {
    console.log(`${strings.length} English strings (guide.html, about.html: paragraphs, items, headings, cells, tooltips)`);
    for (const [code, l] of Object.entries(r.languages)) {
      const pct = ((100 * l.translated) / l.total).toFixed(1);
      console.log(`  ${code}  ${l.file ? `${l.translated}/${l.total} (${pct}%)` : 'no file'}` +
        `${l.missing.length ? `, ${l.missing.length} missing` : ''}${l.bad.length ? `, ${l.bad.length} with tags unlike the English` : ''}${l.stale.length ? `, ${l.stale.length} stale` : ''}`);
    }
    console.log('Missing strings of one language: --missing <code>; to fill in: --template <code>');
  }
}
