// Service worker: keeps a copy of the page and the modem so EasyPal Next opens without a network
// (in the field, or when the internet is down during an emergency net).
// Each release has a cache of its own, named by its version, which scripts/deploy-web.sh stamps
// below (the commit): so sw.js changes with every release, which is how the browser finds a new
// one. A released worker serves the page from its own copy first, so a page keeps running one
// version until it is reloaded, even when a later one is on the server (no mix of old and new
// modules, workers or wasm). A new worker installs beside it and waits: the page shows "New version
// available" (update.js) and the swap happens only when the user reloads; the old cache is deleted
// once the new worker takes over. Unstamped (the dev server, VERSION 'dev'), it is network first,
// so edits show at once. Network first, a server error (5xx) or a network that hasn't answered in
// NET_TIMEOUT_MS (a captive portal) gets the saved copy when there is one; error responses are never
// saved. Nothing is cached for the hybrid relay (/hybrid/), which needs the network.
const VERSION = 'dev';
const PREFIX = 'easypal-next';
const CACHE = `${PREFIX}-${VERSION}`;
const NET_TIMEOUT_MS = 4000;
const ours = (name) => name === PREFIX || name.startsWith(`${PREFIX}-`);   // 'easypal-next' was the one cache before #32
// Everything the page needs, saved on install. test/pwa.test.mjs checks this against the page.
const FILES = [
  './', 'index.html', 'about.html', 'guide.html', 'style.css', 'manifest.webmanifest',
  // the shell
  'app.js', 'update.js', 'ui.js', 'tour.js', 'audio.js', 'transmit.js', 'log.js', 'gallery.js', 'station.js', 'capture-worklet.js',
  'cat.js', 'forms.js', 'log-format.js', 'ops.js', 'picture.js', 'picture-effects.js', 'ptt.js', 'settings.js', 'store.js',
  'pskreporter.js', 'pskreporter-ui.js', 'relay.js', 'print.js', 'webpage.js', 'webpage-core.js',
  'mailbox.js', 'winlink/store.js', 'winlink/compose.js', 'winlink/message.js', 'winlink/mid.js',
  // the page's languages (i18n.js): the dictionaries are fetched when picked
  'i18n.js', 'i18n-core.js', 'i18n/zh.json', 'i18n/da.json', 'i18n/nl.json', 'i18n/fr.json', 'i18n/de.json', 'i18n/it.json',
  'i18n/ja.json', 'i18n/pl.json', 'i18n/pt.json', 'i18n/ru.json', 'i18n/es.json',
  // the guide and About pages' languages; their dictionaries (i18n/guide/<code>.json, 2.3 MB in all)
  // are saved on demand (ON_DEMAND below), English needs none
  'i18n-pages.js',
  // the EasyPal mode
  'modes/easypal/index.js', 'modes/easypal/defaults.js', 'modes/easypal/modem.js', 'modes/easypal/file-waiters.js', 'modes/easypal/hybrid.js',
  'modes/easypal/bsr.js', 'modes/easypal/fix-mode.js', 'modes/easypal/hybrid-format.js', 'modes/easypal/resend.js',
  'modes/easypal/messages.js', 'modes/easypal/messages-format.js', 'modes/easypal/forms-panel.js',
  'modes/easypal/setups.js', 'modes/easypal/setups-panel.js', 'modes/easypal/effects-panel.js', 'modes/easypal/wf-picture.js',
  'modes/easypal/hamdrm-worker.js', 'modes/easypal/rx-recorder.js', 'modes/easypal/rx-lights.js', 'wasm/hamdrm.mjs', 'wasm/hamdrm.wasm',
  'modes/easypal/repeater.js', 'modes/easypal/repeater-core.js', 'modes/easypal/repeater-card.js', 'modes/easypal/repeater-format.js',
  'modes/ft8/index.js', 'modes/ft8/defaults.js', 'modes/ft8/slots.js', 'modes/ft8/qso.js', 'modes/ft8/signal.js', 'modes/ft8/worked.js', 'modes/ft8/conversation.js',
  'modes/ft8/logentry.js', 'modes/ft8/log-dialog.js', 'modes/ft8/freetext.js', 'modes/ft8/ft8-worker.js', 'modes/ft8/vendor/ft8ts.js',
  // the keyboard modes' shared panel (PSK, RTTY, CW)
  'modes/keyboard/panel.js', 'modes/keyboard/text.js', 'modes/keyboard/stream.js', 'modes/keyboard/keyboard.css',
  'modes/keyboard/pictures.js', 'modes/keyboard/pictures-core.js',
  // RSID, fldigi's mode identifier (RxID and TxID)
  'rsid.js', 'rsid-core.js', 'rsid-worker.js', 'worker-client.js', 'wasm/rsid.mjs', 'wasm/rsid.wasm',
  // the PSK mode
  'modes/psk/index.js', 'modes/psk/defaults.js', 'modes/psk/psk-core.js', 'modes/psk/psk-worker.js', 'modes/psk/psk.css', 'wasm/psk.mjs', 'wasm/psk.wasm',
  // the CW mode
  'modes/cw/index.js', 'modes/cw/defaults.js', 'modes/cw/text.js', 'modes/cw/cw-engine.js', 'modes/cw/cw-worker.js', 'wasm/cw.mjs', 'wasm/cw.wasm',
  // the RTTY mode
  'modes/rtty/index.js', 'modes/rtty/defaults.js', 'modes/rtty/text.js', 'modes/rtty/receiver.js', 'modes/rtty/rtty-worker.js', 'wasm/rtty.mjs', 'wasm/rtty.wasm',
  // the MFSK mode
  'modes/mfsk/index.js', 'modes/mfsk/defaults.js', 'modes/mfsk/mfsk-core.js', 'modes/mfsk/mfsk-worker.js', 'wasm/mfsk.mjs', 'wasm/mfsk.wasm',
  // the Olivia mode (Olivia and Contestia)
  'modes/olivia/index.js', 'modes/olivia/defaults.js', 'modes/olivia/olivia-core.js', 'modes/olivia/olivia-worker.js', 'wasm/olivia.mjs', 'wasm/olivia.wasm',
  // the THOR mode (THOR and DominoEX)
  'modes/thor/index.js', 'modes/thor/defaults.js', 'modes/thor/thor-core.js', 'modes/thor/thor-worker.js', 'wasm/thor.mjs', 'wasm/thor.wasm',
  // the MT63 mode
  'modes/mt63/index.js', 'modes/mt63/defaults.js', 'modes/mt63/mt63-core.js', 'modes/mt63/mt63-worker.js', 'wasm/mt63.mjs', 'wasm/mt63.wasm',
  // the Hell mode (Feld Hell and its relatives)
  'modes/hell/index.js', 'modes/hell/defaults.js', 'modes/hell/hell-core.js', 'modes/hell/raster.js', 'modes/hell/hell-worker.js', 'modes/hell/hell.css', 'wasm/hell.mjs', 'wasm/hell.wasm',
  // the FSQ mode (FSQ and IFKP)
  'modes/fsq/index.js', 'modes/fsq/defaults.js', 'modes/fsq/fsq-core.js', 'modes/fsq/fsq-modes.js', 'modes/fsq/fsqcall.js', 'modes/fsq/fsq-worker.js', 'modes/fsq/fsq.css', 'wasm/fsq.mjs', 'wasm/fsq.wasm',
  // the SSTV mode
  'modes/sstv/index.js', 'modes/sstv/defaults.js', 'modes/sstv/sstv-core.js', 'modes/sstv/sstv-worker.js', 'modes/sstv/sstv.css', 'wasm/sstv.mjs', 'wasm/sstv.wasm',
  // the WSPR mode
  'modes/ft8/jt.js', 'wasm/jt65.mjs', 'wasm/jt65.wasm',
  'modes/wspr/index.js', 'modes/wspr/defaults.js', 'modes/wspr/wspr.js', 'modes/wspr/signal.js', 'modes/wspr/wspr-worker.js', 'modes/wspr/wsprnet.js', 'modes/wspr/hopping.js', 'dial-track.js', 'wasm/wspr.mjs', 'wasm/wspr.wasm',
  // the weather fax and NAVTEX mode
  'modes/wefax/index.js', 'modes/wefax/defaults.js', 'modes/wefax/wefax-core.js', 'modes/wefax/wefax-worker.js', 'wasm/wefax.mjs', 'wasm/wefax.wasm',
  // the licence texts and third-party notices (about.html links them)
  'licenses/THIRD-PARTY-NOTICES.txt', 'licenses/GPL-3.0.txt', 'winlink/VENDORED.md',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png',
];
// Saved only once used: the fetch below keeps a copy of each one fetched online, so the guide works
// offline in every language used online before. A new version (install) carries the copies already
// saved over into its cache, refreshed; the rest stay on the server. test/pwa.test.mjs checks this.
const ON_DEMAND = /\/i18n\/guide\/[a-z]{2}\.json$/;

// The network, with the saved copy (saved(), maybe undefined) for a server error or a slow answer.
// A response that is not ok is never saved; one that arrives after the timeout is still saved.
async function networkFirst(req, cache, saved) {
  const net = fetch(req).then((res) => {
    if (res.ok && res.type === 'basic') cache.put(req, res.clone()).catch(() => {});
    return res;
  });
  let timer;
  const slow = new Promise((resolve) => { timer = setTimeout(() => resolve('slow'), NET_TIMEOUT_MS); });
  try {
    const first = await Promise.race([net, slow]);
    if (first === 'slow') {
      const copy = await saved();
      if (copy) { net.catch(() => {}); return copy; }
    }
    const res = await net;
    return res.status >= 500 ? (await saved()) || res : res;
  } catch (err) {
    const copy = await saved();
    if (copy) return copy;
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function respond(req) {
  const cache = await caches.open(CACHE);
  const saved = async () => (await cache.match(req, { ignoreSearch: true }))
    || (req.mode === 'navigate' ? cache.match('./') : undefined);
  // A release: its own copy first (the version this page started with), the network for the rest.
  if (VERSION !== 'dev') {
    const copy = await cache.match(req, { ignoreSearch: true });
    if (copy) return copy;
  }
  return networkFirst(req, cache, saved);
}

if (typeof self !== 'undefined' && self.registration) {
  self.addEventListener('install', (event) => {
    // cache: 'reload' skips the HTTP cache, so the saved copy is the deployed one. No skipWaiting():
    // with a page open on the old version, this one waits for the page to ask (update.js).
    event.waitUntil(caches.open(CACHE).then(async (cache) => {
      await cache.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })));
      // Caught mid-upload (the server still has the last release's page): fail, the browser tries again later.
      const page = VERSION !== 'dev' && await (await cache.match('index.html'))?.text();
      if (page !== false && !page?.includes(`data-commit="${VERSION}"`)) throw new Error(`index.html is not version ${VERSION}`);
      // The on-demand files an earlier version saved, carried over: this version's copy, or (offline
      // or failing) the old one; gone from the server (404), dropped.
      // Newest first (caches.keys() lists them in the order made).
      const old = (await caches.keys()).filter((n) => ours(n) && n !== CACHE).reverse();
      for (const name of old) {
        const prev = await caches.open(name);
        const saved = (await prev.keys()).filter((r) => ON_DEMAND.test(new URL(r.url).pathname));
        await Promise.all(saved.map(async (r) => {
          if (await cache.match(r)) return;
          const res = await fetch(r.url, { cache: 'reload' }).catch(() => null);
          if (res?.ok) return cache.put(r, res);
          if (res?.status === 404) return;
          const copy = await prev.match(r);
          if (copy) await cache.put(r, copy);
        }));
      }
    }));
  });
  // Taking over: the other versions' caches go (until now the pages still open on them used them).
  self.addEventListener('activate', (event) => event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => ours(n) && n !== CACHE).map((n) => caches.delete(n)));
    await self.clients.claim();
  })()));
  // The page's Reload (update.js): the waiting worker takes over, and the page reloads.
  self.addEventListener('message', (event) => {
    if (event.data?.type === 'skip-waiting') self.skipWaiting();
  });

  self.addEventListener('fetch', (event) => {
    const req = event.request;
    const url = new URL(req.url);
    if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/hybrid/')) return;
    event.respondWith(respond(req));
  });
}
