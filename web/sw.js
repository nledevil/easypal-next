// Service worker: keeps a copy of the page and the modem so EasyPal Next opens without a network
// (in the field, or when the internet is down during an emergency net).
// Network first: online, every file comes from the server (through the browser's normal HTTP
// cache), so a new version is used as soon as it is deployed, and the copy is refreshed. Offline,
// the saved copy is used. Nothing is cached for the hybrid relay (/hybrid/), which needs the network.
const CACHE = 'easypal-next';
// Everything the page needs, saved on install. test/pwa.test.mjs checks this against the page.
const FILES = [
  './', 'index.html', 'about.html', 'guide.html', 'style.css', 'manifest.webmanifest',
  // the shell
  'app.js', 'ui.js', 'tour.js', 'audio.js', 'transmit.js', 'log.js', 'gallery.js', 'station.js', 'capture-worklet.js',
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
  'rsid.js', 'rsid-core.js', 'rsid-worker.js', 'wasm/rsid.mjs', 'wasm/rsid.wasm',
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
// Saved only once used: the network-first fetch below keeps a copy of each one fetched online, so the
// guide works offline in every language used online before. A new version (install) refreshes the
// copies already saved, as it does FILES; the rest stay on the server. test/pwa.test.mjs checks this.
const ON_DEMAND = /\/i18n\/guide\/[a-z]{2}\.json$/;

if (typeof self !== 'undefined' && self.registration) {
  self.addEventListener('install', (event) => {
    // cache: 'reload' skips the HTTP cache, so the saved copy is the deployed one.
    event.waitUntil(caches.open(CACHE)
      .then(async (cache) => {
        await cache.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })));
        // The on-demand files saved by an earlier version: this version's copy (best effort: offline
        // or failing, the old copy stays; gone from the server, it goes).
        const saved = (await cache.keys()).filter((r) => ON_DEMAND.test(new URL(r.url).pathname));
        await Promise.all(saved.map((r) => fetch(r.url, { cache: 'reload' })
          .then((res) => (res.ok ? cache.put(r, res) : res.status === 404 && cache.delete(r)))
          .catch(() => {})));
      })
      .then(() => self.skipWaiting()));
  });
  self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

  self.addEventListener('fetch', (event) => {
    const req = event.request;
    const url = new URL(req.url);
    if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/hybrid/')) return;
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      try {
        const res = await fetch(req);
        if (res.ok && res.type === 'basic') cache.put(req, res.clone()).catch(() => {});
        return res;
      } catch (err) {
        const saved = await cache.match(req, { ignoreSearch: true });
        if (saved) return saved;
        if (req.mode === 'navigate') {
          const page = await cache.match('./');
          if (page) return page;
        }
        throw err;
      }
    })());
  });
}
