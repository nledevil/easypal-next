// Offline copy and install:  node web/test/pwa.test.mjs
// Checks that sw.js saves every file the page loads (a missing one would break the page offline,
// silently), that the manifest's icons exist at the sizes it states, and that the page links them.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(join(web, f), 'utf8');
let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

const sw = read('sw.js');

// sw.js itself in node:vm (as deploy-web.sh stamps it with `version`), with fake caches and network.
function fakeWorld({ timeoutMs } = {}) {
  const origin = 'https://easypal.example', base = `${origin}/app/`;
  const caches = new Map(), fetched = [], hung = [];
  const reqUrl = (r) => (typeof r === 'string' ? new URL(r, base).href : r.url);
  const w = {
    base, fetched, online: true, version: 1, broken: '', status: 200, hang: false, pageCommit: null,
    response(url, status = 200, tag = `v${w.version}`) {
      const body = url.endsWith('/index.html') && w.commit ? `<p data-commit="${w.pageCommit ?? w.commit}"> ${url} ${tag}` : `${url} ${tag}`;
      return { ok: status >= 200 && status < 300, status, type: 'basic', url, body, clone() { return { ...this }; }, text: async () => body };
    },
    cache(name) { if (!caches.has(name)) caches.set(name, new Map()); return caches.get(name); },
    names: () => [...caches.keys()],
    saved: (version, path) => caches.get(`easypal-next-${version}`)?.get(new URL(path, base).href),
    release() { for (const go of hung.splice(0)) go(); },
  };
  const fakeFetch = async (r) => {
    const url = reqUrl(r);
    fetched.push(url);
    if (w.hang) await new Promise((go) => hung.push(go));
    if (!w.online || url === w.broken) throw new TypeError('Failed to fetch');
    return w.response(url, w.status);
  };
  const cacheApi = (store) => ({
    addAll: async (reqs) => {
      for (const r of reqs) { const res = await fakeFetch(r); if (!res.ok) throw new TypeError('bad status'); store.set(reqUrl(r), res); }
    },
    put: async (r, res) => { store.set(reqUrl(r), res); },
    delete: async (r) => store.delete(reqUrl(r)),
    keys: async () => [...store.keys()].map((url) => ({ url })),
    match: async (r) => store.get(reqUrl(r).split('?')[0]),
  });
  class FakeRequest { constructor(u, mode = 'cors') { this.url = new URL(u, base).href; this.method = 'GET'; this.mode = mode; } }
  w.load = (version) => {
    w.commit = version === 'dev' ? null : version;
    let src = sw.replace(/^const VERSION = 'dev';$/m, `const VERSION = '${version}';`);
    if (timeoutMs) src = src.replace(/^const NET_TIMEOUT_MS = \d+;$/m, `const NET_TIMEOUT_MS = ${timeoutMs};`);
    const handlers = {};
    const worker = { skipped: 0, claimed: 0 };
    const self = {
      registration: {}, addEventListener: (type, fn) => { handlers[type] = fn; },
      skipWaiting: async () => { worker.skipped++; }, clients: { claim: async () => { worker.claimed++; } },
    };
    const api = {
      open: async (name) => cacheApi(w.cache(name)),
      keys: async () => [...caches.keys()],
      delete: async (name) => caches.delete(name),
    };
    vm.runInNewContext(src, { self, caches: api, fetch: fakeFetch, Request: FakeRequest, URL, location: new URL(base), setTimeout, clearTimeout });
    const wait = (type, extra = {}) => { let p; handlers[type]({ waitUntil: (x) => { p = x; }, ...extra }); return p; };
    worker.install = () => wait('install');
    worker.activate = () => wait('activate');
    worker.message = (data) => handlers.message({ data });
    worker.get = (path, mode) => { let p; handlers.fetch({ request: new FakeRequest(path, mode), respondWith: (x) => { p = x; } }); return p; };
    return worker;
  };
  return w;
}
const files = JSON.parse(sw.match(/const FILES = (\[[^\]]*\])/)[1].replace(/\/\/.*$/gm, '').replace(/'/g, '"').replace(/,\s*\]/, ']'));

console.log('Service worker file list');
{
  // The page: every .html, .css and .js deployed (the modes' too), except the service worker itself.
  const modes = readdirSync(join(web, 'modes'), { recursive: true }).map((f) => `modes/${f}`).filter((f) => f.endsWith('.js'));
  const page = [...readdirSync(web).filter((f) => /\.(html|css|js|webmanifest)$/.test(f) && f !== 'sw.js'), ...modes];
  const icons = readdirSync(join(web, 'icons')).map((f) => `icons/${f}`);
  const missing = [...page, ...icons].filter((f) => !files.includes(f));
  check(missing.length === 0, `saves every page file and icon${missing.length ? ` (missing: ${missing.join(', ')})` : ''}`);
  check(files.includes('./') && files.includes('wasm/hamdrm.mjs') && files.includes('wasm/hamdrm.wasm'), 'saves the start URL and the modem');
  const stale = files.filter((f) => f !== './' && !f.startsWith('wasm/') && !existsSync(join(web, f)));
  check(stale.length === 0, `lists no file that doesn't exist${stale.length ? ` (${stale.join(', ')})` : ''}`);
  // Every module the page imports, and everything loaded by URL, is in the list.
  const refs = new Set();
  // Paths are relative to the file that loads them (a worklet or the service worker by URL from the page).
  for (const f of page.filter((p) => p.endsWith('.js'))) {
    for (const m of read(f).matchAll(/(?:from |import |import\(|new URL\(|register\()'(\.{0,2}\/?[^']+)'/g)) {
      refs.add(normalize(join(dirname(f), m[1])).replace(/\\/g, '/'));
    }
  }
  // Download links (the hybrid relay) are files to save, not part of the page.
  for (const m of read('index.html').matchAll(/(?:src|href)="([^"#:]+)"(?! download)/g)) refs.add(m[1]);
  refs.delete('sw.js');
  const unsaved = [...refs].filter((r) => !files.includes(r));
  check(unsaved.length === 0, `everything the page loads is saved${unsaved.length ? ` (not saved: ${unsaved.join(', ')})` : ''}`);
  check(/pathname\.includes\('\/hybrid\/'\)/.test(sw) && /req\.method !== 'GET'/.test(sw), 'the hybrid relay and non-GET requests are left to the network');
}

console.log('Guide dictionaries, saved on demand');
{
  // sw.js's own lists, by running it with no service worker around it.
  const { FILES: listed, ON_DEMAND } = vm.runInNewContext(`${sw}\n;({ FILES, ON_DEMAND })`, { URL });
  const guides = readdirSync(join(web, 'i18n/guide')).filter((f) => f.endsWith('.json')).map((f) => `i18n/guide/${f}`);
  check(guides.length === 11 && guides.every((f) => ON_DEMAND.test(`/app/${f}`)), `the ${guides.length} guide dictionaries are on demand`);
  check(!listed.some((f) => f.startsWith('i18n/guide/')) && listed.includes('i18n-pages.js'), 'none is saved up front; i18n-pages.js is');
  check(listed.filter((f) => /^i18n\/[a-z]+\.json$/.test(f)).length === 11 && !listed.some((f) => ON_DEMAND.test(`/app/${f}`)), "the app's own dictionaries are still saved up front");
  // deploy-web.sh uploads them all (it stages the whole i18n folder, and checks the guide's are there).
  const deploy = readFileSync(join(web, '../scripts/deploy-web.sh'), 'utf8');
  check(/cp -R "\$root\/web\/i18n" "\$stage\/i18n"/.test(deploy) && /i18n\/guide\/\*\.json/.test(deploy), 'deploy uploads the guide dictionaries and checks they are staged');

  // The worker itself, with fake caches and network: install, then the guide in de online and offline.
  const w = fakeWorld();
  const { base } = w;
  let v1 = w.load('dev');
  await v1.install();
  check(!w.fetched.some((u) => u.includes('/i18n/guide/')) && w.saved('dev', 'i18n/de.json') && w.saved('dev', 'i18n-pages.js'), 'install fetches no guide dictionary (the app\'s own and i18n-pages.js, yes)');
  const de = `${base}i18n/guide/de.json`;
  check((await v1.get('i18n/guide/de.json')).body === `${de} v1` && w.saved('dev', 'i18n/guide/de.json')?.body === `${de} v1`, 'the guide in de online: from the network, and saved');
  w.online = false;
  check((await v1.get('i18n/guide/de.json')).body === `${de} v1`, 'offline: de from the saved copy');
  let failed = false;
  try { await v1.get('i18n/guide/es.json'); } catch { failed = true; }
  check(failed, 'offline, a language never used fails, so the guide stays English (i18n-pages.js falls back)');
  // A new version: the saved de carried over refreshed, es still not fetched; offline during it, the old copy.
  w.online = true; w.version = 2; w.fetched.length = 0;
  const v2 = w.load('aaa2');
  await v2.install();
  check(w.saved('aaa2', 'i18n/guide/de.json')?.body === `${de} v2` && !w.fetched.some((u) => u.endsWith('/guide/es.json')) && !w.saved('aaa2', 'i18n/guide/es.json'), 'a new version carries the saved de over, refreshed, and fetches no other');
  w.version = 3; w.broken = de;
  const v3 = w.load('aaa3');
  await v3.install();
  check(w.saved('aaa3', 'i18n/guide/de.json')?.body === `${de} v2` && w.saved('aaa3', 'app.js')?.body.endsWith('v3'), 'a failed refresh carries the saved copy over (and the install goes on)');
}

console.log('Versions: a cache per release, swapped only when the page asks (#32)');
{
  const deploy = readFileSync(join(web, '../scripts/deploy-web.sh'), 'utf8');
  check(/^const VERSION = 'dev';$/m.test(sw) && deploy.includes("s/^const VERSION = 'dev';/const VERSION = '$commit';/"), "sw.js is 'dev' here; deploy-web.sh stamps the commit into it (so it changes with each release)");
  const w = fakeWorld();
  const v1 = w.load('aaa1');
  await v1.install();
  check(w.names().join() === 'easypal-next-aaa1', 'a release saves into a cache named by its version');
  check(v1.skipped === 0, 'install does not skip waiting (a page open on the last version keeps it)');
  await v1.activate();
  check(v1.claimed === 1, 'activating takes over the pages (first install)');
  w.version = 2;
  const v2 = w.load('aaa2');
  await v2.install();
  check(w.names().sort().join() === 'easypal-next-aaa1,easypal-next-aaa2' && v2.skipped === 0, 'the next release installs beside it and waits; the old cache stays');
  check((await v1.get('modes/psk/psk-worker.js')).body.endsWith('v1'), 'a page on the old version still gets the old version\'s files, though the server has the new');
  v2.message({ type: 'something else' });
  check(v2.skipped === 0, 'other messages do not swap it');
  v2.message({ type: 'skip-waiting' });
  check(v2.skipped === 1, 'the page\'s Reload makes the waiting worker take over');
  await v2.activate();
  check(w.names().join() === 'easypal-next-aaa2', 'taking over deletes the other versions\' caches');
  // The cache before versions (one, 'easypal-next'): its guide dictionaries carried over, then it goes.
  const w2 = fakeWorld();
  w2.cache('easypal-next').set(`${w2.base}i18n/guide/fr.json`, w2.response(`${w2.base}i18n/guide/fr.json`, 200, 'old'));
  w2.online = true; w2.version = 5;
  const v5 = w2.load('aaa5');
  await v5.install(); await v5.activate();
  check(w2.names().join() === 'easypal-next-aaa5' && w2.saved('aaa5', 'i18n/guide/fr.json')?.body.endsWith('v5'), "the old single cache 'easypal-next': its guide dictionaries carried over, then deleted");
  // Caught mid-upload: the server's page is still the last release's.
  const w3 = fakeWorld();
  w3.pageCommit = 'aaa1';
  let refused = false;
  try { await w3.load('aaa2').install(); } catch { refused = true; }
  check(refused, 'a release whose index.html is another version\'s (mid-upload) fails to install, to be tried again');
}

console.log('Network first (dev): server errors and slow networks get the saved copy (#32)');
{
  const w = fakeWorld({ timeoutMs: 50 });
  const v = w.load('dev');
  await v.install();
  const app = `${w.base}app.js`;
  w.version = 2;
  check((await v.get('app.js')).body === `${app} v2`, 'online: the network\'s copy');
  w.status = 503;
  const r503 = await v.get('app.js');
  check(r503.status === 200 && r503.body === `${app} v2`, 'a 503: the saved copy, not the error');
  check(w.saved('dev', 'app.js')?.body === `${app} v2`, 'the error response is not saved over it');
  check((await v.get('index.html', 'navigate')).status === 200, 'a navigation on a 500-type error opens the saved page');
  const nav = await v.get('?call=K1ABC', 'navigate');
  check(nav.status === 200 && nav.url === w.base, 'a navigation with a query: the saved start page');
  const fresh = await v.get('not-saved.js');
  check(fresh.status === 503, 'a 503 for a file never saved is passed on');
  w.status = 404;
  check((await v.get('app.js')).status === 404 && w.saved('dev', 'app.js')?.status === 200, 'a 404 is passed on (not a server failure) and not saved');
  w.status = 200; w.hang = true;
  let t0 = Date.now();
  const slow = await v.get('app.js');
  check(slow.body === `${app} v2` && Date.now() - t0 < 1000, 'a network that hangs (captive portal): the saved copy after the timeout');
  let settled = false;
  v.get('never-saved.js').then(() => { settled = true; }, () => { settled = true; });
  await new Promise((r) => setTimeout(r, 150));
  check(!settled, 'with no saved copy it keeps waiting for the network');
  w.release();
  await new Promise((r) => setTimeout(r, 10));
  check(settled, '…and answers when the network does');
  w.hang = false;
  // A release: its own copy first; the network (with the same fallback) only for what it hasn't saved.
  const wr = fakeWorld({ timeoutMs: 50 });
  const r = wr.load('bbb1');
  await r.install();
  wr.version = 2; wr.fetched.length = 0;
  check((await r.get('app.js')).body.endsWith('v1') && wr.fetched.length === 0, 'a release serves its own saved files without the network');
  check((await r.get('i18n/guide/ja.json')).body.endsWith('v2') && wr.saved('bbb1', 'i18n/guide/ja.json'), 'and fetches (and saves) what it has not');
}

console.log('Manifest and icons');
{
  const man = JSON.parse(read('manifest.webmanifest'));
  check(man.name === 'EasyPal Next' && man.start_url === './' && man.display === 'standalone', 'name, start URL relative (works under /app/), standalone');
  for (const icon of man.icons) {
    if (icon.type === 'image/svg+xml') { check(/^<svg [^>]*viewBox="0 0 512 512"/.test(read(icon.src)), `${icon.src}: an SVG`); continue; }
    const png = readFileSync(join(web, icon.src));
    const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
    check(png.subarray(1, 4).toString() === 'PNG' && `${w}x${h}` === icon.sizes, `${icon.src}: PNG ${w}x${h}, as stated`);
  }
  check(man.icons.some((i) => i.purpose === 'maskable') && man.icons.some((i) => i.sizes === '512x512' && !i.purpose), 'a maskable icon and a plain 512 px one (both needed to install on Android)');
  const html = read('index.html');
  check(html.includes('rel="manifest" href="manifest.webmanifest"') && html.includes('rel="apple-touch-icon"'), 'index.html links the manifest and an Apple touch icon');
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
