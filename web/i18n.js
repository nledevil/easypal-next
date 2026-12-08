// The page in other languages (EasyPal's: Chinese, Danish, Dutch, French, German, Italian,
// Japanese, Polish, Portuguese, Russian, Spanish, and a user-defined one).
//
// Nothing in index.html is marked: the page is translated where it is shown, by its English text
// (i18n-core.js). A walk over the page at start, and a MutationObserver for everything made later
// (mode panels, dialogs, status lines, the tour), swap each English text, tooltip, placeholder and
// aria-label for the dictionary's, and remember the English, so going back to English is exact.
// Received text, logs and decodes (CONTENT below) are never translated, and neither are
// callsigns, grids, mode names or frequencies, which no dictionary has. Strings that never reach
// the page (confirm(), prompt(), the window's title, the printed pages) go through t(), and so do
// tooltips of several lines (the Setups line's), set again when the language changes and marked
// with asShown() so the translator leaves them alone. A line put together from
// several sentences is set as one text node each (setText in ui.js), so each is found on its own.
//
// Dictionaries: i18n/<code>.json, fetched when picked (and kept offline by sw.js). "User-defined"
// is a file the user loads, kept in this browser; "Export template" saves every English string
// to fill in. The choice is the setting `language`: '' follows the browser.
import { settings, save } from './settings.js';
import { LANGUAGES, ATTRS, browserLanguage, compile, dictStrings, translate, createTranslator, normalize, isTranslatable, plural } from './i18n-core.js';

// plural(n, '{1} file', '{1} files'): the English form for a count, translated where it is shown.
export { plural };

const USER_KEY = 'easypal-next.i18n.user';
// The band's and the user's words: text in these is left as it is (tooltips are still translated).
const CONTENT = ['.kbd-rx', '#ft8-list tbody', '#ft8-conv', '#ft8-msgs', '#wspr-list tbody', '#navtex-text', '#navtex-list tbody',
  '#navtex-message', '#log tbody', '#messages', '#gallery figcaption b', '#gallery figcaption span', '#rx-now-info', '#bsr-list b', '[contenteditable]'].join(', ');

// Texts a script made in the language shown with t() and put on the page itself (a tooltip of
// several translated lines): asShown(text) marks one, so the translator leaves it alone.
const made = new Set();
export function asShown(text) {
  if (made.size > 200) made.clear();
  made.add(normalize(text));
  return text;
}
const tr = createTranslator({ contentSelector: CONTENT, shown: (n) => made.has(n) });
let current = 'en', observer = null, userMeta = null;
const changeListeners = new Set();

// A string a script makes, in the language shown: t(english), or with values for its places,
// t(english, [3, 7]) for "Sent {1} of {2}".
export const t = (english, values) => translate(tr.dictionary, english, values);
export const language = () => current;
export function onLanguageChange(fn) { changeListeners.add(fn); }

function userDictionary() {
  try { return JSON.parse(localStorage.getItem(USER_KEY) || 'null'); } catch { return null; }
}

async function fetchDictionary(code) {
  const res = await fetch(`i18n/${code}.json`);
  if (!res.ok) throw new Error(`i18n/${code}.json: ${res.status}`);
  return res.json();
}

// The code to use for a setting: a language we have, the user's own if loaded, else the browser's.
export function pick(setting = settings.language) {
  if (setting === 'user') return userDictionary() ? 'user' : browserLanguage(navigator.languages || [navigator.language]);
  if (LANGUAGES.some((l) => l.code === setting)) return setting;
  return browserLanguage(navigator.languages || [navigator.language]);
}

function observe(on) {
  if (!on) { observer?.disconnect(); return; }
  if (!observer) {
    observer = new window.MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'characterData') tr.translateNode(r.target);
        else if (r.type === 'attributes') tr.translateNode(r.target, r.attributeName);
        else for (const n of r.addedNodes) tr.translateNode(n);
      }
    });
  }
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}

let loading = 0;
export async function setLanguage(code) {
  const mine = ++loading;
  let json = null;
  try {
    json = code === 'en' ? null : code === 'user' ? userDictionary() : await fetchDictionary(code);
  } catch (err) {
    console.warn('language not available:', err);
    showLanguageStatus(`Could not load the dictionary: ${err.message}`, 'bad');
    json = null; code = 'en';
  }
  if (mine !== loading) return;   // picked another meanwhile
  current = code;
  userMeta = code === 'user' ? json?._meta || null : null;
  observe(false);
  tr.setDictionary(json ? compile(dictStrings(json), code === 'user' ? userMeta?.code : code) : null);
  tr.translateTree(document.body);   // with no dictionary: puts the English back
  if (json) observe(true);
  document.documentElement.lang = code === 'user' ? (userMeta?.code || 'und') : code;
  changeListeners.forEach((fn) => fn(code));
}

// ------------------------------------------------------------ Station setup's picker
function showLanguageStatus(text, kind = '') {
  const el = document.getElementById('language-status');
  if (!el) return;
  el.textContent = text;
  el.className = 'status ' + kind;
}

function fillPicker() {
  const sel = document.getElementById('language');
  if (!sel) return;
  const auto = LANGUAGES.find((l) => l.code === browserLanguage(navigator.languages || [navigator.language]));
  sel.replaceChildren(
    new Option(`Automatic (${auto.name})`, ''),
    ...LANGUAGES.map((l) => Object.assign(new Option(l.name, l.code), { lang: l.code, translate: false })),
  );
  const user = userDictionary();
  if (user) sel.append(new Option(user._meta?.language ? `User-defined: ${user._meta.language}` : 'User-defined', 'user'));
  sel.value = settings.language && [...sel.options].some((o) => o.value === settings.language) ? settings.language : '';
}

// Every English string the page has now (its templates too) and every one the dictionaries know,
// with the user's translations where they gave them: a file to fill in.
async function exportTemplate() {
  const strings = new Set();
  const add = (s) => { const n = normalize(s || ''); if (isTranslatable(n)) strings.add(n); };
  const visit = (node) => {
    if (node.nodeType === 3) { add(tr.original(node)); return; }
    if (node.nodeType !== 1 && node.nodeType !== 11) return;
    if (node.nodeType === 1) {
      if (/^(SCRIPT|STYLE|TEXTAREA|PRE|CODE|CANVAS)$/.test(node.tagName) || node.getAttribute('translate') === 'no') return;
      if (node.matches(CONTENT)) { for (const a of ATTRS) if (node.hasAttribute(a)) add(tr.original(node, a)); return; }
      for (const a of ATTRS) if (node.hasAttribute(a)) add(tr.original(node, a));
      if (node.tagName === 'TEMPLATE') visit(node.content);
    }
    for (const c of node.childNodes) visit(c);
  };
  visit(document.body);
  try { for (const k of Object.keys(dictStrings(await fetchDictionary('de')))) strings.add(k); } catch { /* offline with no copy */ }
  const mine = dictStrings(userDictionary() || {});
  const out = {
    _meta: {
      language: userMeta?.language || '', code: userMeta?.code || '',
      note: 'EasyPal Next user-defined language. Put the translation after each English string; leave one empty to keep the English. Keep {1}, {2}… (numbers, names) where they belong. Load it in Station setup > Language.',
    },
    strings: Object.fromEntries([...strings].sort((a, b) => a.localeCompare(b, 'en')).map((k) => [k, mine[k] || ''])),
  };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 1) + '\n'], { type: 'application/json' }));
  a.download = 'easypal-next-language.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  showLanguageStatus(t(plural(strings.size, 'Saved {1} string to fill in.', 'Saved {1} strings to fill in.')));
}

async function loadUserFile(file) {
  try {
    const json = JSON.parse(await file.text());
    const n = Object.keys(dictStrings(json)).length;
    if (!n) throw new Error(t('no translations in it'));
    const keep = json.strings ? json : { strings: json };
    localStorage.setItem(USER_KEY, JSON.stringify(keep));
    save({ language: 'user' });
    fillPicker();
    await setLanguage('user');
    showLanguageStatus(t(plural(n, 'Loaded {1} translation from {2}.', 'Loaded {1} translations from {2}.', [n, file.name])), 'ok');
  } catch (err) {
    showLanguageStatus(t('Could not use that file: {1}', [err.message]), 'bad');
  }
}

function initPicker() {
  const sel = document.getElementById('language');
  if (!sel) return;
  fillPicker();
  sel.onchange = () => { save({ language: sel.value }); setLanguage(pick(sel.value)); showLanguageStatus(''); };
  const file = document.getElementById('language-file');
  if (file) file.onchange = () => { if (file.files[0]) loadUserFile(file.files[0]); file.value = ''; };
  // Its label is the button (the input is hidden): Enter and Space open the file picker too.
  const pickFile = file?.closest('label');
  if (pickFile) pickFile.addEventListener('keydown', (e) => { if (e.target === pickFile && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); file.click(); } });
  const exp = document.getElementById('language-export');
  if (exp) exp.onclick = exportTemplate;
}

if (typeof document !== 'undefined' && typeof window.MutationObserver !== 'undefined') {
  initPicker();
  setLanguage(pick());
}
