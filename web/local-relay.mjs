// The FTP relay (hybrid mode, and the web page of received pictures) on your own computer, for the page at https://easypal.org/app/
// (or any static copy of it): browsers can't speak FTP, and easypal.org runs no relay.
//   node local-relay.mjs [port]          (default 8765)
// It listens on this computer only (127.0.0.1) and answers only EasyPal Next pages from
// easypal.org and from localhost. EASYPAL_RELAY_ORIGINS adds more, comma-separated.
// The page finds it by itself: Station setup -> Hybrid -> Test server.
import { createServer } from 'node:http';
import { handleHybrid } from './hybrid-relay.mjs';

export const DEFAULT_PORT = 8765;
const ORIGINS = ['https://easypal.org', 'https://www.easypal.org',
  ...(process.env.EASYPAL_RELAY_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean)];
export const allowOrigin = (origin) => {
  try {
    const u = new URL(origin);
    return ORIGINS.includes(u.origin) || ((u.hostname === 'localhost' || u.hostname === '127.0.0.1') && /^https?:$/.test(u.protocol));
  } catch { return false; }
};

export function startLocalRelay(port = DEFAULT_PORT, host = '127.0.0.1') {
  const server = createServer(async (req, res) => {
    // Only requests addressed to this computer by name: a web site can't reach it through a
    // DNS name it controls that points at 127.0.0.1 (DNS rebinding).
    const hostHeader = (req.headers.host || '').replace(/:\d+$/, '');
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(hostHeader)) { res.writeHead(421); res.end(); return; }
    const path = new URL(req.url, 'http://x').pathname;
    try {
      if (await handleHybrid(req, res, path, { allowOrigin })) return;
    } catch (err) {
      if (!res.headersSent) res.writeHead(500);
      res.end();
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('EasyPal Next hybrid relay. Open https://easypal.org/app/ and use hybrid mode.\n');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('local-relay.mjs') || process.argv[1]?.endsWith('easypal-relay.mjs')) {
  const port = Number(process.argv[2]) || DEFAULT_PORT;
  startLocalRelay(port).then(() => {
    console.log(`EasyPal Next hybrid relay on http://127.0.0.1:${port}/ for ${ORIGINS.join(', ')} and localhost pages.`);
    console.log('Leave this running while you use hybrid mode. Ctrl+C stops it.');
  }, (err) => {
    console.error(err.code === 'EADDRINUSE' ? `Port ${port} is in use: is the relay already running?` : err.message);
    process.exit(1);
  });
}
