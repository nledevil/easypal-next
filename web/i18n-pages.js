// The user guide and the About page in the app's language (guide.html, about.html load this).
//
// They follow the app's setting `language` ('' = the browser's), and have a small Language list at
// the top that changes it for the app too. Each paragraph, list item, heading and table cell is
// translated whole by its English HTML (i18n-core.js, "pages of prose") from i18n/guide/<code>.json,
// fetched only here, so the app's own dictionaries stay small. A paragraph the dictionary lacks
// (added since) stays English; scripts/i18n-pages.mjs lists them. Going back to English puts the
// page's own nodes back, so it is exactly what it was.
import { LANGUAGES, browserLanguage, dictStrings, normalize, createProseTranslator } from './i18n-core.js';

const SETTINGS = 'easypal-next.settings', USER = 'easypal-next.i18n.user';
const read = (key) => { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; } };
const browser = () => browserLanguage(navigator.languages || [navigator.language]);

// The app's choice: a language we have; the user's own dictionary is for the app only, so its
// language if we have that, else the browser's.
function pick(setting) {
  if (setting === 'user') setting = read(USER)?._meta?.code || '';
  return LANGUAGES.some((l) => l.code === setting) ? setting : browser();
}

const template = document.createElement('template');
const tr = createProseTranslator({ parse: (html) => { template.innerHTML = html; return template.content; } });
const english = { title: document.title };
let strings = null, picker = null, label = null, loading = 0;
const say = (english) => strings?.[normalize(english)] ?? english;

async function setLanguage(code) {
  const mine = ++loading;
  let json = null;
  if (code !== 'en') {
    try {
      const res = await fetch(`i18n/guide/${code}.json`);
      if (!res.ok) throw new Error(`${res.status}`);
      json = await res.json();
    } catch (err) { console.warn(`guide language ${code} not available:`, err); code = 'en'; }
  }
  if (mine !== loading) return;
  strings = json ? dictStrings(json) : null;
  tr.apply(strings);
  document.title = say(english.title);
  document.documentElement.lang = code;
  if (label) {
    label.textContent = say('Language');
    picker.options[0].textContent = say('Automatic ({1})').replace('{1}', LANGUAGES.find((l) => l.code === browser()).name);
  }
}

function addPicker() {
  const header = document.querySelector('header');
  if (!header) return;
  const box = document.createElement('label');
  box.className = 'page-language';
  box.setAttribute('translate', 'no');   // its words are set here
  label = document.createElement('span');
  picker = document.createElement('select');
  picker.append(new Option('Automatic', ''), ...LANGUAGES.map((l) => Object.assign(new Option(l.name, l.code), { lang: l.code })));
  const saved = read(SETTINGS)?.language || '';
  picker.value = [...picker.options].some((o) => o.value === saved) ? saved : '';
  picker.onchange = () => {
    const s = read(SETTINGS) || {};
    s.language = picker.value;
    localStorage.setItem(SETTINGS, JSON.stringify(s));
    setLanguage(pick(picker.value));
  };
  box.append(label, ' ', picker);
  header.append(box);   // not in the .row beside it: that is a unit, replaced when translated
}

tr.collect(document.body);   // the English page, before anything changes it
addPicker();
const first = pick(read(SETTINGS)?.language || '');
setLanguage(first).then(() => {
  // A link to a section (guide.html#ft8): the text above it changed length, so go there again.
  if (first !== 'en' && window.location.hash) document.getElementById(decodeURIComponent(window.location.hash.slice(1)))?.scrollIntoView();
});
// The app changed it in another tab.
window.addEventListener('storage', (e) => {
  if (e.key !== SETTINGS) return;
  const s = read(SETTINGS)?.language || '';
  if (picker) picker.value = [...picker.options].some((o) => o.value === s) ? s : '';
  setLanguage(pick(s));
});
