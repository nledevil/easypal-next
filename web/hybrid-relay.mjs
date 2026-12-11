// Hybrid-mode relay for the browser: the page posts JSON here and this does the FTP.
// Mounted by serve.mjs at /hybrid/. Every request is POST with a JSON body, and only pages
// from this same server may use it (Origin check), so other web sites can't drive it.
//
//   upload    { server, name, data (base64) }      -> { ok }    to <dir>/HybridFiles1/<name>
//   download  { server, name }                     -> file bytes
//   notify    { server, name, callsign, snr }      -> { ok }    "received" note for the sender
//   receipts  { server, name }                     -> { receipts: [{ callsign, snr }] }
//   ping      {}                                   -> { relay: 'easypal-next' }   (is a relay there?)
//   web       { server, files: [{ name, data }], keep?, list? }   -> { ok, removed, present? }
//             the station's own web page of received pictures (webpage.js), in <dir> itself:
//             stores each file, then, given keep (a list of names), deletes every picture of
//             ours (named "epn-...") that is not in it; with list, returns the names of ours
//             that are there (present), so the page lists only pictures really uploaded.
//             Only index.html, TX1.jpg (the picture last sent) and "epn-..." names.
//   server: { host, port, user, password, directory }
//
// Notes and their format follow EasyPal/QSSTV: a file named
// "Dummy<name>+++.<CALL>  <snr>dB SNR" in <dir>/RxOkNotifications1, an older note from the
// same callsign removed first. A sender lists that directory to see who got the picture.
import { FtpClient } from './ftp-client.mjs';

export const FILES_DIR = 'HybridFiles1';
export const NOTIFY_DIR = 'RxOkNotifications1';
export const WEB_PREFIX = 'epn-';
export const TX1_NAME = 'TX1.jpg';
const MAX_BODY = 4 * 1024 * 1024;
// A download comes from whatever server an announcement off the air names: it is cut off past
// this size, while it streams (EasyPal pictures are tens of kilobytes).
export const MAX_DOWNLOAD = 8 * 1024 * 1024;

const join = (...parts) => parts.filter(Boolean).join('/');
const safeName = (n) => typeof n === 'string' && n.length > 0 && n.length < 200 && !/[\/\\\r\n]/.test(n);
// The web page writes only its own files: index.html, TX1.jpg and its pictures (and thumbnails).
const webName = (n) => n === 'index.html' || n === TX1_NAME || (typeof n === 'string' && n.startsWith(WEB_PREFIX) && /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/.test(n) && !n.includes('..'));
const safeHost = (h) => typeof h === 'string' && /^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(h);

async function withFtp(server, fn, options = {}) {
  if (!safeHost(server?.host)) throw Object.assign(new Error('bad server host'), { status: 400 });
  // EasyPal always uses port 21 and the announcement carries no port. HYBRID_FTP_PORT overrides
  // it for every server, to test against a local server that can't have port 21.
  const port = Number(process.env.HYBRID_FTP_PORT) || Number(server.port) || 21;
  const ftp = await FtpClient.connect({ host: server.host, port, user: server.user || 'anonymous', password: server.password || '', ...options });
  try {
    return await fn(ftp);
  } finally {
    await ftp.close();
  }
}

export const actions = {
  async ping() { return { relay: 'easypal-next' }; },
  async upload({ server, name, data }) {
    if (!safeName(name) || typeof data !== 'string') throw Object.assign(new Error('bad request'), { status: 400 });
    await withFtp(server, async (ftp) => {
      await ftp.cd(join(server.directory, FILES_DIR), { create: true });
      await ftp.put(name, Buffer.from(data, 'base64'));
    });
    return { ok: true };
  },

  // ftpOptions: for tests only (FtpClient timeouts); not taken from the page's request.
  async download({ server, name }, { maxBytes = MAX_DOWNLOAD, ftpOptions } = {}) {
    if (!safeName(name)) throw Object.assign(new Error('bad request'), { status: 400 });
    return withFtp(server, async (ftp) => {
      await ftp.cd(join(server.directory, FILES_DIR));
      try {
        return await ftp.get(name, { maxBytes });
      } catch (err) {
        if (err.code === 'too-large') err.status = 413;
        throw err;
      }
    }, ftpOptions);
  },

  async notify({ server, name, callsign, snr }) {
    if (!safeName(name) || !/^[A-Z0-9-]{3,12}$/i.test(callsign || '')) throw Object.assign(new Error('bad request'), { status: 400 });
    await withFtp(server, async (ftp) => {
      await ftp.cd(join(server.directory, NOTIFY_DIR), { create: true });
      const mine = `+++.${callsign} `;
      for (const old of await ftp.list()) if (old.includes(mine)) await ftp.delete(old).catch(() => {});
      await ftp.put(`Dummy${name}+++.${callsign}  ${Math.round(Number(snr) || 0)}dB SNR`, Buffer.from('Dummy\r\n'));
    });
    return { ok: true };
  },

  async web({ server, files = [], keep, list }) {
    if (!Array.isArray(files) || files.some((f) => !webName(f?.name) || typeof f.data !== 'string')
      || (keep != null && (!Array.isArray(keep) || keep.some((n) => typeof n !== 'string')))
      || (list != null && typeof list !== 'boolean')) {
      throw Object.assign(new Error('bad request'), { status: 400 });
    }
    const removed = [];
    let present;
    await withFtp(server, async (ftp) => {
      if (server.directory) await ftp.cd(server.directory, { create: true });
      for (const f of files) await ftp.put(f.name, Buffer.from(f.data, 'base64'));
      if (keep || list) {
        const names = await ftp.list();
        // Pruning: only our epn- files; index.html and TX1.jpg stay.
        if (keep) {
          for (const old of names) {
            if (webName(old) && old.startsWith(WEB_PREFIX) && !keep.includes(old)) { await ftp.delete(old); removed.push(old); }
          }
        }
        if (list) present = names.filter((n) => webName(n) && !removed.includes(n));
      }
    });
    return { ok: true, removed, ...(present ? { present } : {}) };
  },

  async receipts({ server, name }) {
    if (!safeName(name)) throw Object.assign(new Error('bad request'), { status: 400 });
    const names = await withFtp(server, async (ftp) => {
      try { await ftp.cd(join(server.directory, NOTIFY_DIR)); } catch { return []; }
      return ftp.list();
    });
    const prefix = `Dummy${name}+++.`;
    const receipts = names.filter((n) => n.startsWith(prefix)).map((n) => {
      const m = /^(\S+)\s+(-?\d+)dB/.exec(n.slice(prefix.length));
      return m ? { callsign: m[1], snr: Number(m[2]) } : { callsign: n.slice(prefix.length).trim(), snr: null };
    });
    return { receipts };
  },
};

// Node http handler: returns true if it handled the request.
// allowOrigin(origin): pages from which other sites may use it. By default only pages from this
// same server (serve.mjs); local-relay.mjs also lets easypal.org's page in, with CORS headers.
export async function handleHybrid(req, res, pathname, { allowOrigin = () => false } = {}) {
  if (!pathname.startsWith('/hybrid/')) return false;
  const origin = req.headers.origin;
  const sameOrigin = (() => { try { return new URL(origin).host === req.headers.host; } catch { return false; } })();
  const cors = origin && !sameOrigin && allowOrigin(origin) ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
  const send = (status, body, type = 'application/json') => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...cors });
    res.end(type === 'application/json' ? JSON.stringify(body) : body);
  };
  // A page on another site must not be able to make this relay do FTP, unless allowed.
  if (origin && !sameOrigin && !cors['Access-Control-Allow-Origin']) { send(403, { error: 'forbidden' }); return true; }
  if (req.method === 'OPTIONS' && cors['Access-Control-Allow-Origin']) {
    // CORS preflight (the body is JSON), and Chrome's check before a public page reaches this computer.
    res.writeHead(204, {
      ...cors, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '600',
      ...(req.headers['access-control-request-private-network'] ? { 'Access-Control-Allow-Private-Network': 'true' } : {}),
    });
    res.end();
    return true;
  }
  const action = actions[pathname.slice('/hybrid/'.length)];
  if (!action || req.method !== 'POST') { send(404, { error: 'not found' }); return true; }
  if (!/^application\/json\b/.test(req.headers['content-type'] || '')) { send(415, { error: 'JSON only' }); return true; }
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) { send(413, { error: 'too large' }); return true; }
    chunks.push(c);
  }
  try {
    const result = await action(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    if (result instanceof Uint8Array) send(200, Buffer.from(result), 'application/octet-stream');
    else send(200, result);
  } catch (err) {
    send(err.status || 502, { error: err.message, code: err.code || null });
  }
  return true;
}
