// Hybrid relay and FTP client against the in-memory test server:  node web/test/hybrid-relay.test.mjs
import { createServer } from 'node:http';
import { actions, handleHybrid, FILES_DIR, NOTIFY_DIR, MAX_DOWNLOAD } from '../hybrid-relay.mjs';
import { startLocalRelay, allowOrigin } from '../local-relay.mjs';
import { request as httpRequest } from 'node:http';
import { startFtpServer } from './ftp-server.mjs';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const rejects = async (p) => { try { await p; return false; } catch { return true; } };
const same = (a, b) => a && a.length === b.length && a.every((v, i) => v === b[i]);

const picture = new Uint8Array(60000).map((_, i) => (i * 7919) & 255);
const name = 'de_N0CALL-1-photo.jp2';

for (const pasvOnly of [false, true]) {
  console.log(pasvOnly ? 'Server with PASV only (announces a private address)' : 'Server with EPSV');
  const ftp = await startFtpServer({ user: 'ham', password: 'radio', pasvOnly });
  const server = { host: '127.0.0.1', port: ftp.port, user: 'ham', password: 'radio', directory: 'n0call' };

  await actions.upload({ server, name, data: Buffer.from(picture).toString('base64') });
  check(same(ftp.files.get(`n0call/${FILES_DIR}/${name}`), picture), 'upload creates the directories and stores the file');
  check(same(await actions.download({ server, name }), picture), 'download gets it back');
  check(await rejects(actions.download({ server, name: 'missing.jp2' })), 'missing file: error');
  check(await rejects(actions.download({ server: { ...server, password: 'wrong' }, name })), 'wrong password: error');

  await actions.notify({ server, name, callsign: 'K1ABC', snr: 12.4 });
  await actions.notify({ server, name: 'de_N0CALL-0-old.jp2', callsign: 'K1ABC', snr: 9 });
  await actions.notify({ server, name, callsign: 'W2XYZ', snr: 7 });
  const notes = [...ftp.files.keys()].filter((k) => k.startsWith(`n0call/${NOTIFY_DIR}/`));
  check(notes.length === 2 && notes.includes(`n0call/${NOTIFY_DIR}/Dummy${name}+++.W2XYZ  7dB SNR`),
    'notes in EasyPal format; a newer note replaces the same station\'s older one');
  await actions.notify({ server, name, callsign: 'K1ABC', snr: 12.4 });
  const { receipts } = await actions.receipts({ server, name });
  check(receipts.length === 2 && receipts.some((r) => r.callsign === 'K1ABC' && r.snr === 12) && receipts.some((r) => r.callsign === 'W2XYZ'),
    `receipts: ${receipts.map((r) => `${r.callsign} ${r.snr} dB`).join(', ')}`);
  check(await rejects(actions.upload({ server, name: '../evil', data: '' })), 'rejects path names');
  await ftp.close();
}

console.log('Hostile and slow servers (issue #27)');
{
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let endlessSent = 0;
  let endlessClosed = false;
  const chunk = Buffer.alloc(256 * 1024, 0x55);
  const ftp = await startFtpServer({ user: 'ham', password: 'radio', streams: {
    // A server that never stops sending (E1).
    [`n0call/${FILES_DIR}/endless.jp2`]: async (s) => {
      await new Promise((resolve) => {
        s.on('close', () => { endlessClosed = true; resolve(); });
        const more = () => { while (!s.destroyed && endlessSent < 64 * 1024 * 1024) { endlessSent += chunk.length; if (!s.write(chunk)) return s.once('drain', more); } };
        more();
      });
    },
    // A slow but steady download: 12 pieces 100 ms apart, 1.2 s in all (E6).
    [`n0call/${FILES_DIR}/slow.jp2`]: async (s) => {
      for (let i = 0; i < 12; i++) { s.write(picture.subarray(i * 5000, (i + 1) * 5000)); await sleep(100); }
      s.end();
      await new Promise((r) => s.on('close', r));
    },
    // A download that stalls after its first bytes.
    [`n0call/${FILES_DIR}/stalled.jp2`]: async (s) => { s.write(picture.subarray(0, 100)); await new Promise((r) => s.on('close', r)); },
  } });
  const server = { host: '127.0.0.1', port: ftp.port, user: 'ham', password: 'radio', directory: 'n0call' };
  ftp.dirs.add('n0call'); ftp.dirs.add(`n0call/${FILES_DIR}`);

  const before = process.memoryUsage().rss;
  let err = null;
  try { await actions.download({ server, name: 'endless.jp2' }, { maxBytes: 1024 * 1024 }); } catch (e) { err = e; }
  await sleep(100);
  check(err?.code === 'too-large' && err.status === 413, `endless download stops with an error (${err?.message})`);
  check(endlessClosed && endlessSent < 8 * 1024 * 1024, `the data connection is closed once over the limit (server sent ${(endlessSent / 1048576).toFixed(1)} MB of up to 64)`);
  check(process.memoryUsage().rss - before < 48 * 1024 * 1024, 'memory stays bounded');
  // The relay's own limit (MAX_DOWNLOAD) with the defaults, as a page's request gets it.
  endlessSent = 0; endlessClosed = false;
  err = null;
  try { await actions.download({ server, name: 'endless.jp2' }); } catch (e) { err = e; }
  await sleep(100);
  check(err?.status === 413 && endlessClosed && endlessSent <= MAX_DOWNLOAD + 4 * 1024 * 1024,
    `the relay's default limit (${MAX_DOWNLOAD / 1048576} MB) applies (server sent ${(endlessSent / 1048576).toFixed(1)} MB)`);

  // The control connection is idle while the data flows: a transfer longer than its timeout works.
  const quick = { timeoutMs: 300 };
  const slow = await actions.download({ server, name: 'slow.jp2' }, { ftpOptions: quick }).catch((e) => e);
  check(slow instanceof Uint8Array && same(slow, picture.subarray(0, 60000)), `a 1.2 s download with a 0.3 s command timeout completes (${slow?.message || 'ok'})`);
  // ...but a data connection that goes quiet still times out, and a transfer has its own deadline.
  const t0 = Date.now();
  err = await actions.download({ server, name: 'stalled.jp2' }, { ftpOptions: quick }).catch((e) => e);
  check(err instanceof Error && /timed out/.test(err.message) && Date.now() - t0 < 3000, `a stalled download times out (${err?.message})`);
  err = await actions.download({ server, name: 'slow.jp2' }, { ftpOptions: { transferMs: 400 } }).catch((e) => e);
  check(err instanceof Error && /took too long/.test(err.message), `a transfer past its deadline fails (${err?.message})`);
  // The client is still usable for a normal download afterwards.
  await actions.upload({ server, name, data: Buffer.from(picture).toString('base64') });
  check(same(await actions.download({ server, name }, { ftpOptions: quick }), picture), 'a normal download still works');
  await ftp.close();
}

console.log('Over HTTP');
{
  const ftp = await startFtpServer({ user: 'ham', password: 'radio' });
  const server = { host: '127.0.0.1', port: ftp.port, user: 'ham', password: 'radio', directory: 'n0call' };
  const http = createServer(async (req, res) => {
    if (!(await handleHybrid(req, res, new URL(req.url, 'http://x').pathname))) { res.writeHead(404); res.end(); }
  });
  await new Promise((r) => http.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${http.address().port}`;
  const post = (action, body, headers = {}) => fetch(`${base}/hybrid/${action}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  let r = await post('upload', { server, name, data: Buffer.from(picture).toString('base64') });
  check(r.ok && (await r.json()).ok, 'upload');
  r = await post('download', { server, name });
  check(r.ok && same(new Uint8Array(await r.arrayBuffer()), picture), 'download');
  r = await post('download', { server, name }, { Origin: 'https://evil.example' });
  check(r.status === 403, 'another site\'s page is refused');
  r = await fetch(`${base}/hybrid/download`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
  check(r.status === 415, 'non-JSON (a plain cross-site form post) is refused');
  r = await post('download', { server: { ...server, host: 'bad host/x' }, name });
  check(r.status === 400, 'bad host name refused');
  r = await post('download', { server, name: 'nope.jp2' });
  check(r.status === 502 && /550|No such/.test((await r.json()).error), 'FTP error passed on');
  http.close();
  await ftp.close();
}

console.log('Relay on this computer (local-relay.mjs), for the page on easypal.org');
{
  const ftp = await startFtpServer({ user: 'ham', password: 'radio' });
  const server = { host: '127.0.0.1', port: ftp.port, user: 'ham', password: 'radio', directory: 'n0call' };
  const relay = await startLocalRelay(0);
  const base = `http://127.0.0.1:${relay.address().port}`;
  const site = 'https://easypal.org';
  const post = (action, body, origin = site) => fetch(`${base}/hybrid/${action}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body),
  });
  check(allowOrigin(site) && allowOrigin('https://www.easypal.org') && allowOrigin('http://localhost:8080') && allowOrigin('http://127.0.0.1:5500')
    && !allowOrigin('https://easypal.org.evil.example') && !allowOrigin('https://evil.example') && !allowOrigin('null'),
    'answers easypal.org and localhost pages only');
  // The preflight a browser sends first (JSON body), with Chrome's private-network question.
  let r = await fetch(`${base}/hybrid/upload`, { method: 'OPTIONS', headers: {
    Origin: site, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type',
    'Access-Control-Request-Private-Network': 'true' } });
  check(r.status === 204 && r.headers.get('access-control-allow-origin') === site && /POST/.test(r.headers.get('access-control-allow-methods'))
    && /Content-Type/i.test(r.headers.get('access-control-allow-headers')) && r.headers.get('access-control-allow-private-network') === 'true',
    'preflight from easypal.org: allowed, including Chrome\'s private network access');
  r = await fetch(`${base}/hybrid/upload`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' } });
  check(r.status === 403 && !r.headers.get('access-control-allow-origin'), 'preflight from another site: refused');
  r = await post('ping', {});
  check(r.ok && (await r.json()).relay === 'easypal-next' && r.headers.get('access-control-allow-origin') === site, 'ping (how the page finds it), with CORS');
  r = await post('upload', { server, name, data: Buffer.from(picture).toString('base64') });
  check(r.ok && (await r.json()).ok, 'upload from easypal.org\'s page');
  r = await post('download', { server, name });
  check(r.ok && same(new Uint8Array(await r.arrayBuffer()), picture), 'download back, byte-identical');
  r = await post('download', { server, name }, 'https://evil.example');
  check(r.status === 403, 'another site\'s page is refused');
  // DNS rebinding: a site's own name pointed at 127.0.0.1 arrives with that name as Host.
  const status = await new Promise((resolve) => {
    const q = httpRequest({ host: '127.0.0.1', port: relay.address().port, path: '/hybrid/ping', method: 'POST',
      headers: { Host: 'rebind.evil.example', 'Content-Type': 'application/json' } }, (res) => { res.resume(); resolve(res.statusCode); });
    q.end('{}');
  });
  check(status === 421, 'a request addressed to another host name is refused (DNS rebinding)');
  relay.close();
  await ftp.close();
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
