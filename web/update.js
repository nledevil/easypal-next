// The offline copy (sw.js) and new versions. A new release's service worker installs beside the
// running one and waits; the header then shows "New version available — Reload" (#update-app), and
// the page changes version only when the user presses it, never under a running page. Pressed while
// transmitting or receiving (busy()), it waits for the end first. Another tab may take the new
// version first: this one then keeps the button, to reload when it suits.
import { $ } from './ui.js';

const CHECK_MS = 60 * 60 * 1000;   // a page left open for days still hears of a new version

export function initUpdates({ busy = () => false, onShow = () => {} } = {}) {
  // Browsers allow service workers only on HTTPS and localhost.
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  const sw = navigator.serviceWorker, button = $('update-app');
  let waiting = null, asked = false, controlled = !!sw.controller;

  const show = (worker) => {
    waiting = worker;
    button.hidden = false;
    onShow();
  };
  const reload = () => {
    asked = true;
    if (waiting) {
      waiting.postMessage({ type: 'skip-waiting' });
      setTimeout(() => window.location.reload(), 5000);   // in case the switch never comes
    } else {
      window.location.reload();
    }
  };
  button.onclick = () => {
    if (asked) return;
    if (!busy()) { reload(); return; }
    button.disabled = true;
    button.textContent = 'Reloading after the transmission or reception…';
    const wait = setInterval(() => { if (!busy()) { clearInterval(wait); reload(); } }, 1000);
  };

  sw.addEventListener('controllerchange', () => {
    if (!controlled) { controlled = true; return; }   // the first install taking this page: same version
    if (asked) window.location.reload();
    else show(null);   // taken over from another tab: reload when it suits
  });
  sw.register('sw.js').then((reg) => {
    if (reg.waiting && sw.controller) show(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => { if (w.state === 'installed' && sw.controller) show(w); });
    });
    setInterval(() => reg.update().catch(() => {}), CHECK_MS);
  }).catch((err) => console.warn('offline copy not available:', err));
}
