// Offline copy and install:  node web/test/pwa.test.mjs
// Checks that sw.js saves every file the page loads (a missing one would break the page offline,
// silently), that the manifest's icons exist at the sizes it states, and that the page links them.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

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
