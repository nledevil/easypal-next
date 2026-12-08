// The page's languages: the part with no DOM globals, so the extractor (scripts/i18n-extract.mjs)
// and the test (test/i18n.test.mjs) use it under Node. web/i18n.js is the page's side.
//
// The page is written in English and translated at run time by its English text: a dictionary per
// language (i18n/<code>.json) maps the exact English string, with runs of white space made one
// space, to the translation. Strings made with numbers or names in them have keys with numbered
// places, "{1}", "{2}" (as the extractor writes them from `${...}`), which match anything:
// "Decoded {1} files" translates "Decoded 3 files". Nothing is marked in index.html.
//
// Plurals: the English has one string per form, picked by plural() ("{1} file" / "{1} files"),
// and the dictionary translates both. A translation may pick its own form by a number with
// {1|one=файл|few=файла|many=файлов|other=файла}: the categories are Intl.PluralRules' for the
// dictionary's language (one, two, few, many, other, zero), so Russian and Polish write their three or
// four forms, German or French none (each English form has its own translation), Japanese and Chinese
// none (both keys get the same translation).

// The languages EasyPal offered, by ISO 639-1 code, named in their own language. English is the
// source and has no file. 'user' is a dictionary the user loads (kept in this browser).
export const LANGUAGES = [
  { code: 'en', name: 'English' },
  { code: 'zh', name: '中文' },
  { code: 'da', name: 'Dansk' },
  { code: 'nl', name: 'Nederlands' },
  { code: 'fr', name: 'Français' },
  { code: 'de', name: 'Deutsch' },
  { code: 'it', name: 'Italiano' },
  { code: 'ja', name: '日本語' },
  { code: 'pl', name: 'Polski' },
  { code: 'pt', name: 'Português' },
  { code: 'ru', name: 'Русский' },
  { code: 'es', name: 'Español' },
];

// The language to use with none picked: the browser's first that we have, else English.
export function browserLanguage(prefs = []) {
  for (const p of prefs) {
    const code = String(p).toLowerCase().split(/[-_]/)[0];
    if (LANGUAGES.some((l) => l.code === code)) return code;
  }
  return 'en';
}

export const normalize = (s) => String(s).replace(/\s+/g, ' ').trim();

// Never translated, though they look like words: mode and program names, ham words.
export const KEEP = new Set(['EasyPal', 'EasyPal Next', 'HamDRM', 'QSSTV', 'fldigi', 'WSJT-X', 'Olivia', 'Contestia',
  'DominoEX', 'Hell', 'Feld Hell', 'de', 'Morse', 'NAVTEX', 'PSK Reporter', 'WSPRnet', 'Hz', 'kHz', 'MHz', 'dB', 'ms']);

// Worth a dictionary entry: has a word (two lower-case letters in a row) outside the places and
// isn't a name. strict, for string literals in scripts: also not a lone lower-case word with no
// space (an id, a setting's key, a class) nor something path- or code-like.
export function isTranslatable(s, strict = false) {
  const n = normalize(s);
  if (!n || KEEP.has(n)) return false;
  const bare = n.replace(/\{\d+\}/g, ' ').replace(/\b(?:px|KB|kB|Hz|kHz|MHz|dB|ms|wpm|de)\b/g, ' ');   // a value and its unit, "de CALL": nothing to translate
  if (!/[a-z]{2}/.test(bare)) return false;
  if (strict) {
    if (!/\s/.test(n) && !/^[A-Z]/.test(n)) return false;          // 'rx-status', 'pskSubmode'
    if (/^[\w.-]+\.(js|mjs|json|wasm|html|css|png|wav|jpg)$/i.test(n)) return false;
    if (/^(https?:|\/|\.\/|#|\.|\[)/.test(n)) return false;           // URLs, paths, selectors
    if (/[<>]|=>|\(\)|===|;$/.test(n)) return false;                  // markup or code
  }
  return true;
}

// The numbered places in a key or translation, sorted: a translation must have the key's
// ({1|one=…} counts as {1}).
export const places = (s) => (String(s).match(/\{\d+(?=[|}])/g) || []).map((p) => p + '}').sort();

// A dictionary file: { "_meta": {...}, "strings": { english: translation } }, or a bare object of
// strings (a user's own file may be either). Returns the strings with empty translations left out.
export function dictStrings(json) {
  const src = json && typeof json === 'object' && json.strings && typeof json.strings === 'object' ? json.strings : json;
  const out = {};
  if (!src || typeof src !== 'object') return out;
  for (const [k, v] of Object.entries(src)) {
    if (k === '_meta' || typeof v !== 'string' || !v.trim()) continue;
    out[normalize(k)] = v;
  }
  return out;
}

const escapeRe = (s) => s.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');

// ------------------------------------------------------------ durations
// The page writes durations in English, "3.2 s", "45 s", "3 min", "2 min 5 s" (fmtTime in ui.js is
// englishDuration). Where one is a whole text, or a value in a sentence the dictionary has, it is
// shown in the language's own units and decimal mark (Intl.NumberFormat), so no dictionary needs
// entries for "s" and "min", and English stays exactly as the script wrote it.
export const englishDuration = (s) => (s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${s.toFixed(1)} s`);

const DURATION = /^(\(?)(?:(\d+) min(?: (\d+) s)?|(\d+(?:\.(\d+))?) s)(\)?)$/;
const unitFormats = new Map();
function unit(lang, name, digits) {
  const key = `${lang}|${name}|${digits}`;
  if (!unitFormats.has(key)) {
    let f;
    try { f = new Intl.NumberFormat(lang, { style: 'unit', unit: name, unitDisplay: 'short', minimumFractionDigits: digits, maximumFractionDigits: digits }); }
    catch { f = new Intl.NumberFormat('en', { style: 'unit', unit: name, unitDisplay: 'short', minimumFractionDigits: digits, maximumFractionDigits: digits }); }
    unitFormats.set(key, f);
  }
  return unitFormats.get(key).format;
}

// A duration in seconds, in a language: formatDuration(125, 'de') is "2 Min. 5 Sek.". English
// (or no language) is fmtTime's own.
export function formatDuration(seconds, lang = 'en') {
  if (!lang || lang === 'en') return englishDuration(seconds);
  if (seconds >= 60) return `${unit(lang, 'minute', 0)(Math.floor(seconds / 60))} ${unit(lang, 'second', 0)(Math.round(seconds % 60))}`;
  return unit(lang, 'second', 1)(Number(seconds.toFixed(1)));
}

// An English duration as the page wrote it (also in brackets, "(3.2 s)"), in a language; or null if
// the text isn't one. The digits are kept as written ("45 s" stays whole, "3.0 s" keeps its tenth).
export function localizeDuration(text, lang) {
  if (!lang || lang === 'en' || typeof text !== 'string') return null;
  const m = DURATION.exec(text);
  if (!m || (m[1] === '(') !== (m[6] === ')')) return null;
  const [, open, min, sec, s, tenths, close] = m;
  const out = s != null ? unit(lang, 'second', tenths ? tenths.length : 0)(Number(s))
    : sec != null ? `${unit(lang, 'minute', 0)(Number(min))} ${unit(lang, 'second', 0)(Number(sec))}`
      : unit(lang, 'minute', 0)(Number(min));
  return open + out + close;
}

// The English form for a count: plural(n, '{1} file', '{1} files'), with n in {1}, or other values
// for the places: plural(n, '{2}: {1} file', '{2}: {1} files', [n, name]). English has one and other.
export function plural(n, one, other, values = [n]) {
  return translate(null, Number(n) === 1 ? one : other, values);
}

function pluralRules(lang) {
  try { return new Intl.PluralRules(lang || 'en'); } catch { return new Intl.PluralRules('en'); }
}

// Fill a translation's places: {2} with its value, {1|one=…|few=…|other=…} with the form for the
// number in place 1 (other, else the first, if the language has no such category).
const PLACE = /\{(\d+)(?:\|([^{}]*))?\}/g;
function fill(s, valueOf, rules) {
  return s.replace(PLACE, (p, i, forms) => {
    const v = valueOf(Number(i));
    if (forms === undefined) return v ?? p;
    if (/^\{\d+\}$/.test(v ?? '')) return `${v.slice(0, -1)}|${forms}}`;   // a key's own place (t() looks up its key): keep the choice
    const opts = {};
    let first;
    for (const f of forms.split('|')) {
      const eq = f.indexOf('=');
      if (eq < 0) continue;
      const cat = f.slice(0, eq).trim();
      opts[cat] = f.slice(eq + 1);
      if (first === undefined) first = opts[cat];
    }
    const num = Number(String(v ?? '').replace(/[\s\u00a0\u202f,']/g, ''));
    const cat = Number.isFinite(num) && v != null && v !== '' ? (rules || pluralRules('en')).select(num) : 'other';
    return opts[cat] ?? opts.other ?? first ?? '';
  });
}

// Ready for lookups: exact keys in a Map, keys with places as patterns, bucketed by the first few
// letters before the first place (so a text tries a handful, not all of them). lang: the
// dictionary's language, for its plural forms.
export function compile(strings, lang = 'en') {
  const exact = new Map(), buckets = new Map(), loose = [];
  for (const [k, v] of Object.entries(strings || {})) {
    if (!/\{\d+\}/.test(k)) { exact.set(k, v); continue; }
    const literal = k.replace(/\{\d+\}/g, '');
    if (literal.replace(/[^A-Za-z]/g, '').length < 4) continue;     // "{1} {2}" would match anything
    const names = [];
    const re = new RegExp('^' + k.split(/(\{\d+\})/).map((part) => {
      if (/^\{\d+\}$/.test(part)) { names.push(part); return '(.+?)'; }
      return escapeRe(part);
    }).join('') + '$', 's');
    const entry = { re, names, to: v };
    const head = k.split('{')[0];
    if (head.length >= 3) {
      const b = head.slice(0, 3);
      if (!buckets.has(b)) buckets.set(b, []);
      buckets.get(b).push(entry);
    } else loose.push(entry);
  }
  // Longer patterns first: "Sent {1} of {2}" before "Sent {1}".
  const byLength = (a, b) => b.re.source.length - a.re.source.length;
  for (const list of buckets.values()) list.sort(byLength);
  loose.sort(byLength);
  return { exact, buckets, loose, rules: pluralRules(lang), lang };
}

// The translation of an English text (normalized), or null.
export function lookup(dict, text) {
  if (!dict || !text) return null;
  const hit = dict.exact.get(text);
  if (hit !== undefined) return hit;
  const dur = localizeDuration(text, dict.lang);
  if (dur != null) return dur;
  for (const e of [...(dict.buckets.get(text.slice(0, 3)) || []), ...dict.loose]) {
    const m = e.re.exec(text);
    if (!m) continue;
    const values = {};
    e.names.forEach((name, i) => { values[name] = localizeDuration(m[i + 1], dict.lang) ?? m[i + 1]; });
    return fill(e.to, (i) => values[`{${i}}`], dict.rules);
  }
  return null;
}

// Translate a string made in a script: t('Send') or t('Sent {1} of {2}', [3, 7]) (the values fill
// the places in order). With no dictionary, or none for this string, the English.
export function translate(dict, english, values) {
  const s = lookup(dict, normalize(english)) ?? english;
  const value = (i) => { const v = values[i - 1]; return dict ? localizeDuration(String(v ?? ''), dict.lang) ?? v : v; };
  return values ? fill(s, value, dict?.rules) : s;
}

// ------------------------------------------------------------ the DOM walk
// Written against the few DOM properties it needs (nodeType, data, childNodes, parentNode,
// tagName, getAttribute, setAttribute, matches), so the test runs it on plain objects.
export const ATTRS = ['title', 'placeholder', 'aria-label', 'alt'];
const SKIP_ALL = new Set(['SCRIPT', 'STYLE', 'CODE', 'KBD', 'SVG', 'svg', 'CANVAS', 'NOSCRIPT', 'TEMPLATE']);
const SKIP_TEXT = new Set(['TEXTAREA', 'PRE']);

// contentSelector: containers of received text, logs and the like (the user's or the band's words):
// their text is never translated, though tooltips on and in them are; except in an element marked
// translate="yes" inside one (the page's own caption on a picture in the received text).
// shown(text): true for a text a script already made in the language shown (t()), which is left
// as it is (a German tooltip could otherwise match an English pattern such as "Format: {1}").
export function createTranslator({ contentSelector = '', shown: madeShown = () => false } = {}) {
  const textMemo = new WeakMap();   // text node -> { orig, shown }
  const attrMemo = new WeakMap();   // element -> { [attr]: { orig, shown } }
  let dict = null;

  // translate="no", a script or style: nothing in it. A content container, a textarea: not its text.
  const skipsAll = (el) => SKIP_ALL.has(el.tagName) || el.getAttribute?.('translate') === 'no';
  const rescues = (el) => el.getAttribute?.('translate') === 'yes';
  const skipsText = (el) => SKIP_TEXT.has(el.tagName) || el.isContentEditable === true
    || (!!contentSelector && typeof el.matches === 'function' && el.matches(contentSelector));

  // Shown now: our translation of the original if nothing changed it since, else what a script put.
  function next(memo, cur) {
    const orig = memo && cur === memo.shown ? memo.orig : cur;
    const n = normalize(orig);
    const tr = n && !madeShown(n) ? lookup(dict, n) : null;
    let shown = orig;
    if (tr != null) {
      const lead = orig.match(/^\s*/)[0], trail = orig.match(/\s*$/)[0];
      shown = lead + tr + (orig.trim() ? trail : '');
    }
    return { orig, shown };
  }

  function text(node) {
    const cur = node.data;
    if (cur == null) return;
    const rec = next(textMemo.get(node), cur);
    if (rec.shown === rec.orig && !textMemo.has(node)) return;   // nothing to remember
    textMemo.set(node, rec);
    if (rec.shown !== cur) node.data = rec.shown;
  }

  function attrs(el, only) {
    if (typeof el.getAttribute !== 'function') return;
    let memo = attrMemo.get(el);
    const list = only ? [only] : ATTRS.slice();
    if (!only && el.tagName === 'INPUT' && /^(button|submit|reset)$/i.test(el.getAttribute('type') || '')) list.push('value');
    for (const a of list) {
      const cur = el.getAttribute(a);
      if (cur == null) continue;
      const rec = next(memo?.[a], cur);
      if (rec.shown === rec.orig && !memo?.[a]) continue;
      if (!memo) attrMemo.set(el, (memo = {}));
      memo[a] = rec;
      if (rec.shown !== cur) el.setAttribute(a, rec.shown);
    }
  }

  // A subtree; textOff: inside a content container (text left alone, tooltips translated).
  function walk(node, textOff = false) {
    if (node.nodeType === 3) { if (!textOff) text(node); return; }
    if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return;
    if (node.nodeType === 1) {
      if (skipsAll(node)) return;
      attrs(node);
      textOff = rescues(node) ? false : textOff || skipsText(node);
    }
    for (const c of Array.from(node.childNodes || [])) walk(c, textOff);
  }

  // Where a node changed later: what its ancestors allow. 'none', 'attrs' or 'all'.
  function allowed(node) {
    let textOff = false, rescued = false;
    for (let el = node.nodeType === 1 ? node : node.parentNode; el; el = el.parentNode) {
      if (el.nodeType !== 1) continue;
      if (skipsAll(el)) return 'none';
      if (rescues(el)) rescued = true;
      if (el !== node && !rescued && skipsText(el)) textOff = true;
    }
    return textOff ? 'attrs' : 'all';
  }

  return {
    setDictionary(d) { dict = d; },
    get dictionary() { return dict; },
    // Translate (or, with no dictionary, put back) everything under root.
    translateTree(root) { walk(root); },
    // A node added or changed later (a MutationObserver's record).
    translateNode(node, attr) {
      const ok = allowed(node);
      if (ok === 'none') return;
      if (attr) { attrs(node, attr); return; }
      if (node.nodeType === 3) { if (ok === 'all') text(node); return; }
      walk(node, ok === 'attrs');
    },
    // The English a node showed (for tests and the template export).
    original(node, attr) { return attr ? attrMemo.get(node)?.[attr]?.orig ?? node.getAttribute(attr) : textMemo.get(node)?.orig ?? node.data; },
  };
}
