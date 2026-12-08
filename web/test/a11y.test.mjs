// Accessibility, what can be checked without a browser:  node web/test/a11y.test.mjs
// 1. index.html (the shell, every mode's panel, the dialogs) and the HTML the scripts write in
//    template strings: every form control has an accessible name (a <label> round it or for it,
//    aria-label, aria-labelledby; a button its text, and a button of only a symbol, ↺ or ×, an
//    aria-label), no id is used twice, status lines are polite live regions and the streaming
//    received text is not one.
// 2. style.css: the theme colours (light, and dark from prefers-color-scheme) meet WCAG AA, 4.5:1
//    for text against the backgrounds they are shown on, and white text on the button fills.
// A plain tag scanner, not a full HTML parser: enough for this page's markup.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(join(web, f), 'utf8');
let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

// ---------------------------------------------------------------- markup
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const attrsOf = (s) => {
  const a = {};
  for (const m of s.matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) a[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  return a;
};

// Elements, with parent links and their text: [{ tag, attrs, parent, text, start }].
export function parse(html) {
  html = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  const root = { tag: '#root', attrs: {}, parent: null, text: '', kids: [] };
  const all = [];
  let cur = root;
  const re = /<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+)/g;
  for (const m of html.matchAll(re)) {
    if (m[4] != null) { for (let e = cur; e; e = e.parent) e.text += m[4]; continue; }
    const tag = m[2].toLowerCase();
    if (m[1]) {   // a closing tag: up to the element it closes
      let e = cur;
      while (e !== root && e.tag !== tag) e = e.parent;
      if (e !== root) cur = e.parent;
      continue;
    }
    const el = { tag, attrs: attrsOf(m[3]), parent: cur, text: '', kids: [] };
    cur.kids.push(el);
    all.push(el);
    if (!VOID.has(tag) && !/\/\s*$/.test(m[3])) cur = el;
  }
  return all;
}

const CONTROL = (e) => ['select', 'textarea', 'button'].includes(e.tag) || (e.tag === 'input' && e.attrs.type !== 'hidden');
const LABELABLE = (e) => CONTROL(e) || e.tag === 'meter' || e.tag === 'progress' || e.tag === 'output';
const descendants = (e) => e.kids.flatMap((k) => [k, ...descendants(k)]);
const hasLetters = (s) => /[\p{L}\p{N}]/u.test(s.replace(/\$\{[^}]*\}/g, 'x'));

// Why a control has no accessible name, or '' if it has one.
export function unnamed(el, labelFor) {
  const a = el.attrs;
  if (a['aria-label']?.trim() || a['aria-labelledby']) return '';
  if (a.id && labelFor.has(a.id)) return '';
  for (let p = el.parent; p; p = p.parent) {
    if (p.tag === 'label') {
      // A label names only the first control inside it; a second needs its own.
      const first = descendants(p).find(LABELABLE);
      return first === el ? (hasLetters(p.text) ? '' : 'its label has no text') : 'a second control inside another\'s label';
    }
  }
  if (el.tag === 'button') return hasLetters(el.text) ? '' : el.text.trim() ? `only "${el.text.trim()}": needs an aria-label` : 'no text';
  if (el.tag === 'input' && ['button', 'submit', 'reset'].includes(a.type) && a.value) return '';
  if (el.tag === 'input' && a.type === 'image' && a.alt) return '';
  return 'no label, aria-label or aria-labelledby';
}

const describe = (e) => `<${e.tag}${['id', 'type', 'data-setting', 'data-part', 'class'].filter((k) => e.attrs[k] != null).map((k) => ` ${k}="${e.attrs[k]}"`).join('')}>`;

function checkMarkup(name, html) {
  const els = parse(html);
  const labelFor = new Set(els.filter((e) => e.tag === 'label' && e.attrs.for).map((e) => e.attrs.for));
  const bad = els.filter(CONTROL).map((e) => [e, unnamed(e, labelFor)]).filter(([, why]) => why);
  check(bad.length === 0, `${name}: every control has an accessible name${bad.length ? `\n         ${bad.map(([e, why]) => `${describe(e)}: ${why}`).join('\n         ')}` : ''}`);
  return els;
}

console.log('index.html');
const page = read('index.html');
{
  check(/<html lang="en">/.test(page), 'the page states its language (i18n.js sets it to the one picked)');
  const els = checkMarkup('index.html', page);
  // Inside <template> a clone is made per mode: its ids would repeat, so it must have none.
  const inTemplate = (e) => { for (let p = e.parent; p; p = p.parent) if (p.tag === 'template') return true; return false; };
  const ids = els.filter((e) => e.attrs.id != null).map((e) => e.attrs.id);
  const dups = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
  check(dups.length === 0, `no id used twice${dups.length ? ` (${dups.join(', ')})` : ''}`);
  const templIds = els.filter((e) => inTemplate(e) && e.attrs.id != null).map((e) => e.attrs.id);
  check(templIds.length === 0, `no id inside a <template>${templIds.length ? ` (${templIds.join(', ')})` : ''}`);
  const refs = els.flatMap((e) => ['for', 'aria-labelledby', 'aria-describedby'].flatMap((k) => (e.attrs[k] || '').split(/\s+/).filter(Boolean)));
  const dangling = refs.filter((r) => !ids.includes(r));
  check(dangling.length === 0, `every for / aria-labelledby / aria-describedby points at an id${dangling.length ? ` (${dangling.join(', ')})` : ''}`);
  const imgs = els.filter((e) => e.tag === 'img' && e.attrs.alt == null);
  check(imgs.length === 0, 'every <img> has alt');
  const canv = els.filter((e) => e.tag === 'canvas' && !e.attrs['aria-label'] && !e.attrs.title && !e.attrs['aria-hidden']);
  check(canv.length === 0, `every canvas is named (aria-label) or hidden${canv.length ? ` (${canv.map(describe).join(', ')})` : ''}`);
  const status = els.filter((e) => /(^|\s)status(\s|$)/.test(e.attrs.class || '') && e.attrs.role !== 'alert');
  const quiet = status.filter((e) => e.attrs['aria-live'] !== 'polite');
  check(status.length >= 15 && quiet.length === 0, `status lines are polite live regions (${status.length})${quiet.length ? `: not ${quiet.map(describe).join(', ')}` : ''}`);
  const rx = els.find((e) => e.attrs['data-part'] === 'rx');
  check(rx?.attrs['aria-live'] === 'off' && rx.attrs.tabindex === '0', 'the keyboard modes\' received text is not read as it streams in (aria-live off), and can be reached to read');
  const wf = els.find((e) => e.attrs.id === 'waterfall');
  check(wf?.attrs['aria-describedby'] === 'wf-keys' && /arrows tune/.test(els.find((e) => e.attrs.id === 'wf-keys')?.text || ''), 'the waterfall says how to tune it from the keyboard');
  check(!/outline\s*:\s*(none|0)\b/.test(read('style.css') + readdirSync(join(web, 'modes'), { recursive: true }).filter((f) => f.endsWith('.css')).map((f) => read(`modes/${f}`)).join('')),
    'no stylesheet takes the focus outline away');
  check(/:focus-visible\s*\{[^}]*outline:\s*2px solid/.test(read('style.css')), 'a visible focus ring on every control (:focus-visible)');
}

console.log('HTML written by the scripts');
{
  const files = [...readdirSync(web).filter((f) => f.endsWith('.js')), ...readdirSync(join(web, 'modes'), { recursive: true }).filter((f) => f.endsWith('.js') && !f.includes('vendor')).map((f) => `modes/${f}`)];
  let n = 0;
  for (const f of files) {
    const src = read(f);
    for (const m of src.matchAll(/`([^`]*<(?:input|select|textarea|button)\b[^`]*)`/g)) { checkMarkup(`${f} (template string)`, m[1]); n++; }
  }
  check(n >= 3, `found the scripts' markup (${n} template strings)`);
  // Buttons made with createElement and only a symbol for text: they need an aria-label.
  const symbolOnly = [];
  for (const f of files) {
    const src = read(f);
    for (const m of src.matchAll(/textContent\s*[:=]\s*'([^'\p{L}\p{N}]{1,2})'/gu)) {
      const near = src.slice(Math.max(0, m.index - 300), m.index + 300);
      if (/button/.test(near) && !/aria-label/.test(near)) symbolOnly.push(`${f}: '${m[1]}'`);
    }
  }
  check(symbolOnly.length === 0, `buttons of only a symbol have an aria-label${symbolOnly.length ? ` (${symbolOnly.join(', ')})` : ''}`);
}

// ---------------------------------------------------------------- colours
const hex = (h) => { h = h.replace('#', ''); if (h.length === 3) h = [...h].map((c) => c + c).join(''); return h.match(/../g).map((x) => parseInt(x, 16)); };
const lum = (rgb) => {
  const [r, g, b] = rgb.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
// color-mix(in srgb, fg p%, bg): the backgrounds of highlighted rows.
const mix = (a, b, p) => a.map((v, i) => Math.round(v * p + b[i] * (1 - p)));

console.log('Colour contrast (WCAG AA)');
{
  const css = read('style.css');
  const vars = (block) => Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  const light = vars(css.match(/:root\s*\{([^}]*)\}/)[1]);
  const dark = { ...light, ...vars(css.match(/@media \(prefers-color-scheme: dark\)\s*\{\s*:root\s*\{([^}]*)\}/)[1]) };
  for (const [name, t] of [['light', light], ['dark', dark]]) {
    const c = (v) => { let x = t[v]; while (/^var\(--/.test(x)) x = t[x.slice(6, -1)]; return hex(x); };
    const low = [];
    const need = (fg, bg, min, what) => { const r = contrast(fg, bg); if (r < min) low.push(`${what} ${r.toFixed(2)}`); return r; };
    // Text colours on the page and in panels: status lines (ok, bad), the "Wait" pill (warn), hints and
    // labels (muted), links and secondary buttons (accent).
    for (const fg of ['text', 'muted', 'accent', 'ok', 'bad', 'warn']) for (const bg of ['bg', 'panel']) need(c(fg), c(bg), 4.5, `${fg} on ${bg}`);
    // White text on the filled buttons, the selected mode tab, TX, Stop, the wefax Manual button.
    for (const fill of ['accent-fill', 'bad-fill', 'ok-fill']) need([255, 255, 255], c(fill), 4.5, `white on ${fill}`);
    // Highlighted rows: FT8's "to me" (bad at 18%) and the hovered row (accent at 15%).
    need(c('text'), mix(c('bad'), c('panel'), 0.18), 4.5, 'text on a "to me" row');
    need(c('muted'), mix(c('accent'), c('panel'), 0.15), 4.5, 'muted on a hovered row');
    // UI parts (3:1): the lamps' dots and pill borders against the panel, the focus ring.
    for (const fg of ['ok', 'bad', 'warn', 'accent']) need(c(fg), c('panel'), 3, `${fg} as a UI part`);
    check(low.length === 0, `${name} theme: text 4.5:1, UI parts 3:1${low.length ? ` (under: ${low.join(', ')})` : ''}`);
  }
  check(contrast([255, 255, 255], [0, 0, 0]) > 20.9 && Math.abs(contrast(hex('#767676'), hex('#ffffff')) - 4.54) < 0.01, 'the contrast formula (white/black 21, #767676 on white 4.54)');
}


// Text and lines over the waterfall: the picture under them can be any colour of audio.js's palette
// (dark blue .. blue .. cyan .. yellow .. white), so each palette colour is tried.
console.log('Over the waterfall');
{
  const css = read('style.css');
  const stops = JSON.parse(read('audio.js').match(/const stops = (\[\[[^;]*\]\]);/)[1]);
  const palette = Array.from({ length: 256 }, (_, i) => {
    const x = Math.min(0.999, i / 255) * (stops.length - 1), k = Math.floor(x), t = x - k;
    return stops[k].map((v, j) => Math.round(v + (stops[k + 1][j] - v) * t));
  });
  check(palette.length === 256 && palette[0].join() === '0,0,32' && palette[255][1] > 250, 'the palette from audio.js (dark blue to white)');
  const rule = (sel) => css.match(new RegExp(`(?:^|\\n)${sel.replace(/[.*]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] || '';
  const rgba = (v) => { const m = v?.match(/rgba?\(([^)]*)\)/); if (m) { const n = m[1].split(',').map(Number); return [n.slice(0, 3), n[3] ?? 1]; } return v ? [hex(v.trim()), 1] : null; };
  const over = ([fg, a], bg) => bg.map((v, i) => Math.round(fg[i] * a + v * (1 - a)));
  const prop = (block, p) => block.match(new RegExp(`(?:^|[;\\s])${p}:\\s*([^;]+)`))?.[1]?.trim();
  // Each mark kind with a coloured line: its line and its tint.
  const kinds = [...css.matchAll(/\n\.wf-mark\.([\w-]+)\s*\{([^}]*)\}/g)].filter(([, , b]) => /border-color:\s*#/.test(b))
    .map(([, k, b]) => ({ k, line: hex(prop(b, 'border-color')), tint: rgba(prop(b, 'background')) }));
  check(kinds.length >= 4, `the marks' colours (${kinds.map((x) => x.k).join(', ')})`);
  for (const sel of ['.wf-mark span', '.wf-row-label']) {
    const b = rule(sel);
    const fg = hex(prop(b, 'color') || '#000'), back = rgba(prop(b, 'background'));
    let worst = Infinity;
    for (const p of palette) for (const tint of [null, ...(sel === '.wf-row-label' ? [] : kinds.map((x) => x.tint))]) {
      const under = tint ? over(tint, p) : p;
      worst = Math.min(worst, contrast(fg, back ? over(back, under) : under));
    }
    check(worst >= 4.5, `${sel}: text 4.5:1 over every waterfall colour (worst ${worst.toFixed(2)}${back ? `, on ${Math.round(back[1] * 100)}% backing` : ', no backing'})`);
  }
  // A line is seen if it, or the black edge outside it, stands out from the picture at 3:1, and the
  // line stands out from its edge.
  const edge = /box-shadow:\s*-1px 0 #000, 1px 0 #000/.test(rule('.wf-mark'));
  check(edge, 'the marks\' lines have a black edge outside them');
  const weak = [];
  for (const { k, line } of kinds) {
    let worst = Infinity;
    for (const p of palette) worst = Math.min(worst, Math.max(contrast(line, p), edge ? contrast([0, 0, 0], p) : 0));
    if (worst < 3 || contrast(line, [0, 0, 0]) < 3) weak.push(`${k} ${worst.toFixed(2)}`);
  }
  check(weak.length === 0, `each mark's line or its edge 3:1 against every waterfall colour${weak.length ? ` (under: ${weak.join(', ')})` : ''}`);
}

console.log('Keyboard alternatives');
{
  // ui.js enlargeable(): the keyboard modes' pictures, on fake elements.
  const { enlargeable } = await import('../ui.js');
  const fake = () => {
    const attrs = {}, cls = new Set(), handlers = [];
    return {
      attrs, handlers, onclick: null,
      setAttribute: (k, v) => { attrs[k] = String(v); }, hasAttribute: (k) => k in attrs,
      classList: { toggle: (c, on) => (on ?? !cls.has(c)) ? cls.add(c) : cls.delete(c), contains: (c) => cls.has(c) },
      addEventListener: (t, f) => handlers.push(f),
      click() { this.onclick?.(); },
    };
  };
  const fig = fake(), cv = fake();
  enlargeable(fig, cv);
  const key = (k) => { const e = { key: k, target: cv, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} }; for (const f of cv.handlers) f.call(cv, e); return e; };
  check(cv.tabIndex === 0 && cv.attrs.role === 'button' && cv.ariaLabel && cv.attrs['aria-pressed'] === 'false', 'a picture to enlarge is a named toggle button in the tab order');
  key('Enter');
  check(fig.classList.contains('big') && cv.attrs['aria-pressed'] === 'true', 'Enter enlarges it');
  const esc = key('Escape');
  check(!fig.classList.contains('big') && cv.attrs['aria-pressed'] === 'false' && esc.defaultPrevented, 'Escape makes it small again');
  key(' ');
  cv.click();
  check(!fig.classList.contains('big') && !key('Escape').defaultPrevented, 'Space and a click toggle it; Escape when small is left to others');
  const pics = read('modes/keyboard/pictures.js');
  check(!/\.onclick\s*=\s*\(\)\s*=>\s*fig\.classList\.toggle/.test(pics) && (pics.match(/enlargeable\(fig, /g) || []).length === 2, 'the received and the sent pictures both use it (no click-only toggle left)');
  // The weather fax picture's alignment: buttons, grouped and named, and its value read when it moves.
  const els = parse(page);
  const align = els.find((e) => e.attrs.id === 'wefax-align');
  check(align?.attrs['aria-live'] === 'polite' && align.parent.attrs.role === 'group' && align.parent.attrs['aria-label'] === 'Align', 'the fax picture\'s Align: a named group, its value polite');
  // The mode tabs and the part they control: <main>, named by the selected tab.
  const app = read('app.js');
  check(els.some((e) => e.tag === 'main' && e.attrs.id === 'mode-view') && /b\.id = `mode-tab-\$\{m\.id\}`/.test(app) && /aria-controls', 'mode-view'/.test(app)
    && /\$\('mode-view'\)\.setAttribute\('aria-labelledby', `mode-tab-\$\{m\.id\}`\)/.test(app), 'each mode tab controls <main id="mode-view">, which the selected tab names');
}

console.log('Forced colours (Windows contrast themes)');
{
  const css = read('style.css');
  const i = css.indexOf('@media (forced-colors: active)');
  let block = '';
  if (i >= 0) { let depth = 0, j = css.indexOf('{', i); const from = j; for (; j < css.length; j++) { if (css[j] === '{') depth++; else if (css[j] === '}' && --depth === 0) break; } block = css.slice(from + 1, j); }
  check(block.length > 0, 'style.css has a forced-colors block');
  const has = (sel, what) => { const r = new RegExp(`${sel.replace(/[.*[\]()=]/g, '\\$&')}[^{]*\\{[^}]*${what}`); return r.test(block) || [...block.matchAll(/([^{}]+)\{([^}]*)\}/g)].some(([, s, b]) => s.split(',').map((x) => x.trim()).includes(sel) && new RegExp(what).test(b)); };
  check(has(':focus-visible', 'outline:[^;]*Highlight'), 'the focus ring is Highlight');
  check(has('button:disabled', 'GrayText') && has('.button.disabled', 'GrayText') && has('button:disabled', 'opacity:\\s*1'), 'disabled controls are GrayText (not just faded)');
  // Every state the themes show with a fill alone has a system colour here.
  const fills = ['.tabs button[aria-selected="true"]', '.setups button[aria-pressed=true]', '#wefax-manual[aria-pressed=true]', '.fx-open.on', 'button.active', '#tx-state.bad',
    'table.ft8-list tr.to-me td', '.ft8-conv li.to-me', 'table.navtex-list tr.selected td'];
  const missing = fills.filter((s) => !has(s, 'background:\\s*Highlight'));
  check(missing.length === 0, `picked, on and highlighted states use Highlight${missing.length ? ` (not: ${missing.join(', ')})` : ''}`);
  check(has('.pill.ok', 'border-width') && has('.pill', 'CanvasText'), 'the status pills keep a border, thicker for a state');
  check(['good', 'warn', 'bad'].every((s) => has(`.lamp[data-state=${s}]::before`, 'background')) && has('.lamp::before', 'forced-color-adjust:\\s*none'), 'EasyPal\'s lamps: outline, filled, Highlight, Mark');
  check(has('.wf-marks', 'forced-color-adjust:\\s*none') && has('.wf-rows', 'forced-color-adjust:\\s*none'), 'the waterfall\'s marks and labels keep their colours over the picture');
  const unknown = [...block.matchAll(/:\s*[^;{}]*\b(\w+)\s*[;}]/g)].map((m) => m[1]).filter((w) => /^[A-Z]/.test(w) && !['Canvas', 'CanvasText', 'Highlight', 'HighlightText', 'GrayText', 'ButtonText', 'ButtonFace', 'Mark', 'MarkText', 'LinkText', 'AccentColor', 'AccentColorText'].includes(w));
  check(unknown.length === 0, `only system colours there${unknown.length ? ` (${unknown.join(', ')})` : ''}`);
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
