// Minimal dev server: serves web/, maps /wasm/* to the modem's WebAssembly build, and runs
// the hybrid-mode FTP relay at /hybrid/ (hybrid-relay.mjs).
//   node web/serve.mjs [port]
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleRelay } from '../scripts/bundle-relay.mjs';
import { handleHybrid } from './hybrid-relay.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const roots = { '/wasm/': join(here, '../modem/build-wasm'), '/': here };
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
  '.wav': 'audio/wav', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml',
};
const port = Number(process.argv[2] || 8080);

createServer(async (req, res) => {
  try {
    let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (await handleHybrid(req, res, path)) return;
    if (path === '/easypal-relay.mjs') {   // the downloadable relay, built as the deploy builds it
      res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' });
      res.end(bundleRelay());
      return;
    }
    if (path.endsWith('/')) path += 'index.html';
    const prefix = Object.keys(roots).find((p) => path.startsWith(p));
    const file = normalize(join(roots[prefix], path.slice(prefix.length)));
    if (!file.startsWith(roots[prefix])) throw new Error('outside root');
    if (!(await stat(file)).isFile()) throw new Error('not a file');
    res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  }
}).listen(port, '127.0.0.1', () => console.log(`EasyPal Next test page: http://localhost:${port}/`));
