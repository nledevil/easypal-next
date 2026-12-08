// The page's way to FTP: browsers can't speak it, so a relay does (hybrid-relay.mjs). The relay
// is the page's own server if it has one (serve.mjs), otherwise the one on this computer
// (easypal-relay.mjs, local-relay.mjs), for the page on a static host such as easypal.org.
// Used by hybrid mode (modes/easypal/hybrid.js) and the station's web page (webpage.js).
import { settings } from './settings.js';

let relayBase = null;
const listeners = new Set();
// fn(state): 'searching' (waiting for the browser's permission prompt), 'none', 'page' or 'local'.
export function onRelayState(fn) { listeners.add(fn); }
const tell = (state) => listeners.forEach((fn) => fn(state));
export const relayState = () => (relayBase === null ? 'none' : relayBase === 'hybrid/' ? 'page' : 'local');

const localRelay = () => `http://127.0.0.1:${settings.hybridRelayPort || 8765}/hybrid/`;
// targetAddressSpace tells Chrome's Local Network Access check that a public page means to reach
// this computer; Chrome then asks the user once. Other browsers ignore it.
const relayPost = (base, action, body) => fetch(base + action, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  ...(base.startsWith('http://127.0.0.1') ? { targetAddressSpace: 'loopback' } : {}),
});

export async function findRelay() {
  const isRelay = async (base) => {
    try {
      const r = await relayPost(base, 'ping', {});
      return r.ok && (await r.json()).relay === 'easypal-next';
    } catch { return false; }
  };
  if (await isRelay('hybrid/')) relayBase = 'hybrid/';
  else {
    // Chrome holds the request until the user answers its permission prompt: say so.
    const slow = setTimeout(() => tell('searching'), 1500);
    relayBase = (await isRelay(localRelay())) ? localRelay() : null;
    clearTimeout(slow);
  }
  tell(relayState());
  return relayBase;
}

// Look for the relay again next time (it may have been started since).
export function resetRelay() { relayBase = null; }

export async function relay(action, body) {
  if (!relayBase && !(await findRelay())) {
    throw new Error(`No FTP relay found: run easypal-relay.mjs on this computer (port ${settings.hybridRelayPort || 8765}), see Station setup → Hybrid mode.`);
  }
  let r;
  try {
    r = await relayPost(relayBase, action, body);
  } catch {
    relayBase = null;   // the local relay was stopped: look again next time
    throw new Error('The FTP relay stopped answering: is easypal-relay.mjs still running?');
  }
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `relay error ${r.status}`);
  return (r.headers.get('content-type') || '').startsWith('application/json') ? r.json() : new Uint8Array(await r.arrayBuffer());
}

export const toBase64 = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
