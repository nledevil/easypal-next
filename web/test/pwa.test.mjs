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

  // The worker itself, with a fake cache and network: install, then the guide in de online and offline.
  const origin = 'https://easypal.example', base = `${origin}/app/`;
  const store = new Map(), handlers = {}, fetched = [];
  let online = true, version = 1, broken = '';
  const reqUrl = (r) => (typeof r === 'string' ? new URL(r, base).href : r.url);
  const response = (url) => ({ ok: true, status: 200, type: 'basic', url, body: `${url} v${version}`, clone() { return { ...this }; } });
  const cache = {
    addAll: async (reqs) => { for (const r of reqs) store.set(reqUrl(r), await fakeFetch(r)); },
    put: async (r, res) => { store.set(reqUrl(r), res); },
    delete: async (r) => store.delete(reqUrl(r)),
    keys: async () => [...store.keys()].map((url) => ({ url })),
    match: async (r) => store.get(reqUrl(r).split('?')[0]),
  };
  const fakeFetch = async (r) => {
    const url = reqUrl(r);
    fetched.push(url);
    if (!online || url === broken) throw new TypeError('Failed to fetch');
    return response(url);
  };
  class FakeRequest { constructor(u) { this.url = new URL(u, base).href; this.method = 'GET'; this.mode = 'cors'; } }
  const self = { registration: {}, addEventListener: (type, fn) => { handlers[type] = fn; }, skipWaiting: async () => {}, clients: { claim: async () => {} } };
  const worker = { self, caches: { open: async () => cache }, fetch: fakeFetch, Request: FakeRequest, URL, location: new URL(base) };
  const install = async () => { let p; handlers.install({ waitUntil: (x) => { p = x; } }); await p; };
  const get = async (path) => { let p; handlers.fetch({ request: new FakeRequest(path), respondWith: (x) => { p = x; } }); return p; };
  vm.runInNewContext(sw, worker);

  await install();
  check(!fetched.some((u) => u.includes('/i18n/guide/')) && store.has(`${base}i18n/de.json`) && store.has(`${base}i18n-pages.js`), 'install fetches no guide dictionary (the app\'s own and i18n-pages.js, yes)');
  const de = `${base}i18n/guide/de.json`;
  check((await get('i18n/guide/de.json')).body === `${de} v1` && store.get(de)?.body === `${de} v1`, 'the guide in de online: from the network, and saved');
  online = false;
  check((await get('i18n/guide/de.json')).body === `${de} v1`, 'offline: de from the saved copy');
  let failed = false;
  try { await get('i18n/guide/es.json'); } catch { failed = true; }
  check(failed, 'offline, a language never used fails, so the guide stays English (i18n-pages.js falls back)');
  // A new version: the saved de refreshed, es still not fetched; offline during it, the old copy stays.
  online = true; version = 2; fetched.length = 0;
  await install();
  check(store.get(de)?.body === `${de} v2` && !fetched.some((u) => u.endsWith('/guide/es.json')) && !store.has(`${base}i18n/guide/es.json`), 'a new version refreshes the saved de, fetches no other');
  version = 3; broken = de;
  await install();
  check(store.get(de)?.body === `${de} v2` && store.get(`${base}app.js`)?.body.endsWith('v3'), 'a failed refresh keeps the saved copy (and the install goes on)');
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
