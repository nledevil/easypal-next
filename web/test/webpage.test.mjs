// The station's web page (webpage-core.js + the relay's "web" action) against the in-memory FTP
// server:  node web/test/webpage.test.mjs
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { actions, handleHybrid, WEB_PREFIX as RELAY_PREFIX } from '../hybrid-relay.mjs';
import { pickPictures, webFileName, buildIndex, escapeHtml, WEB_PREFIX } from '../webpage-core.js';
import { bundleRelay } from '../../scripts/bundle-relay.mjs';
import { startFtpServer } from './ftp-server.mjs';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const rejects = async (p) => { try { await p; return false; } catch { return true; } };
const b64 = (s) => Buffer.from(s).toString('base64');

// What webpage.js does, without the browser: each picture, then index.html with keep.
async function publish(server, records, { keep, skipHybrid, callsign = 'K1ABC', only = null } = {}) {
  const files = pickPictures(records, { keep, skipHybrid }).map((rec) => ({ rec, file: webFileName(rec) }));
  for (const { rec, file } of files) {
    if (only && rec.id !== only.id) continue;
    await actions.web({ server, files: [{ name: file, data: b64(rec.preview || rec.data) }] });
  }
  const html = buildIndex({ callsign, updated: Date.UTC(2026, 11, 8, 12), pictures: files.map(({ rec, file }) => ({ file, name: rec.name, callsign: rec.callsign, time: rec.time, mode: rec.mode, freqHz: rec.freqHz })) });
  const r = await actions.web({ server, files: [{ name: 'index.html', data: b64(html) }], keep: files.map((f) => f.file) });
  return { ...r, files, html };
}

console.log('Names and choices');
check(WEB_PREFIX === RELAY_PREFIX, 'the page and the relay agree on the prefix');
const t0 = Date.UTC(2026, 11, 8, 10, 15, 0);
check(webFileName({ name: 'photo.jpg', time: t0 }) === 'epn-20261208-101500-photo.jpg', 'picture name: epn-<UTC>-<name>');
check(webFileName({ name: 'de_N0XYZ-3-pic.jp2', time: t0, preview: 'png' }) === 'epn-20261208-101500-de_N0XYZ-3-pic.png', 'JPEG 2000 goes up as its PNG preview');
const evilName = '<img src=x onerror=alert(1)>/../"x\'.png';
const evilFile = webFileName({ name: evilName, time: t0 });
check(/^epn-[A-Za-z0-9._-]+$/.test(evilFile) && !evilFile.includes('..'), `a hostile name becomes safe: ${evilFile}`);
check(escapeHtml(`<a href="x" onclick='y'>&`) === '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;', 'escapeHtml');
const recs = [
  { id: 1, name: 'old.png', callsign: 'W1AW', time: t0, data: 'p1', mode: 'SSTV Scottie 1 (S1)' },
  { id: 2, name: 'notes.txt', callsign: 'W1AW', time: t0 + 1000, data: 'text' },
  { id: 3, name: 'de_N0XYZ-1-pic.jp2', callsign: 'N0XYZ', time: t0 + 2000, data: 'jp2', preview: 'png3', hybrid: true, mode: 'HamDRM (hybrid)' },
  { id: 4, name: 'test.jp2', callsign: 'K1ABC', time: t0 + 3000, data: 'jp2', preview: 'png4', source: 'selftest' },
  { id: 5, name: 'new.jpg', callsign: 'N0XYZ', time: t0 + 4000, data: 'jpg5', freqHz: 14233000, mode: 'HamDRM' },
];
check(pickPictures(recs).map((r) => r.id).join() === '5,3,1', 'pictures only, newest first, no self-test');
check(pickPictures(recs, { skipHybrid: true }).map((r) => r.id).join() === '5,1', '"Do NOT upload hybrid pictures" leaves the hybrid one out');
check(pickPictures(recs, { keep: 2 }).map((r) => r.id).join() === '5,3', 'keeps only the latest N');

console.log('Uploads to the test FTP server');
const ftp = await startFtpServer({ user: 'web', password: 'site' });
const server = { host: '127.0.0.1', port: ftp.port, user: 'web', password: 'site', directory: 'public_html/sstv' };
const at = (n) => ftp.files.get(`public_html/sstv/${n}`);
ftp.files.set('public_html/sstv/about.html', Buffer.from('mine'));   // the station's own file: left alone
ftp.files.set('public_html/sstv/photo.jpg', Buffer.from('mine'));

let r = await publish(server, recs, { keep: 10 });
const names = r.files.map((f) => f.file);
check(names.every((n) => at(n)) && at(names[0]).toString() === 'jpg5' && at(names[1]).toString() === 'png3', 'pictures uploaded (in the directory, created), the hybrid one as its PNG');
const html = at('index.html')?.toString() || '';
check(html.includes('<h1>K1ABC</h1>') && html.indexOf(names[0]) < html.indexOf(names[1]) && html.indexOf(names[1]) < html.indexOf(names[2]),
  'index.html: the callsign, and the pictures newest first');
check(html.includes('de N0XYZ') && html.includes('2026-12-08 10:15 UTC') && html.includes('14.233 MHz') && html.includes('SSTV Scottie 1 (S1)') && html.includes('HamDRM (hybrid)'),
  'index.html: sender, UTC time, frequency and mode');
check(!html.includes('notes.txt') && !html.includes('test.jp2'), 'index.html: no non-picture or self-test files');

// Pruning: with N = 2, the oldest picture of ours goes; files that aren't ours stay.
const more = [...recs, { id: 6, name: 'newest.png', callsign: 'W1AW', time: t0 + 5000, data: 'png6' }];
r = await publish(server, more, { keep: 2, only: more[5] });
const left = [...ftp.files.keys()].filter((k) => k.startsWith('public_html/sstv/')).map((k) => k.slice('public_html/sstv/'.length)).sort();
check(r.removed.length === 2 && left.filter((n) => n.startsWith('epn-')).length === 2 && at(webFileName(more[5]))?.toString() === 'png6',
  `pruned to 2 pictures (removed ${r.removed.length})`);
check(left.includes('about.html') && left.includes('photo.jpg') && left.includes('index.html'), 'the station\'s own files are left alone');

// Hybrid exclusion end to end, from an empty directory.
for (const k of [...ftp.files.keys()]) if (k.includes('/epn-')) ftp.files.delete(k);
r = await publish(server, more, { keep: 10, skipHybrid: true });
check(at(webFileName(more[5])) && !at(webFileName(recs[2])) && !at('index.html').toString().includes('de_N0XYZ'), 'with "not hybrid pictures", the hybrid picture is neither uploaded nor listed');

// Escaping: a hostile file name, sender and mode, and callsign.
const evil = [{ id: 9, name: evilName, callsign: '"><script>alert(1)</script>', time: t0, data: 'x', mode: '<b onmouseover=x>' }];
r = await publish(server, evil, { keep: 10, callsign: '<svg onload=alert(1)>' });
const page = at('index.html').toString();
check(!/<script>|<svg|<img src=x|<b onmouseover/.test(page) && page.includes('&lt;img src=x onerror=alert(1)&gt;') && page.includes('&quot;&gt;&lt;script&gt;'),
  'hostile name, sender, mode and callsign are escaped in index.html');
check(page.includes(`href="${evilFile}"`), 'links use the safe server name');

console.log('Relay checks');
check(await rejects(actions.web({ server, files: [{ name: '../etc/passwd', data: '' }] })), 'refuses a path');
check(await rejects(actions.web({ server, files: [{ name: 'other.html', data: '' }] })), 'refuses names that are not index.html or epn-…');
check(await rejects(actions.web({ server, files: [], keep: 'all' })), 'refuses a bad keep list');
check(await rejects(actions.web({ server: { ...server, password: 'wrong' }, files: [] })), 'wrong password: error');

// Over HTTP, with the same origin checks as the other actions.
{
  const http = createServer(async (req, res) => {
    if (!(await handleHybrid(req, res, new URL(req.url, 'http://x').pathname))) { res.writeHead(404); res.end(); }
  });
  await new Promise((ok) => http.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${http.address().port}`;
  const post = (body, headers = {}) => fetch(`${base}/hybrid/web`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  let h = await post({ server, files: [{ name: 'epn-x.png', data: b64('over http') }] });
  check(h.ok && (await h.json()).ok && at('epn-x.png')?.toString() === 'over http', 'web over HTTP');
  h = await post({ server, files: [] }, { Origin: 'https://evil.example' });
  check(h.status === 403, 'another site\'s page is refused');
  http.close();
}
await ftp.close();

console.log('The downloadable relay (scripts/bundle-relay.mjs)');
{
  const text = bundleRelay();
  const dir = mkdtempSync(join(tmpdir(), 'epn-relay-'));
  const file = join(dir, 'easypal-relay.mjs');
  writeFileSync(file, text);
  let ok = true;
  try { execFileSync(process.execPath, ['--check', file]); } catch { ok = false; }
  check(ok, 'easypal-relay.mjs parses');
  check(/async web\(/.test(text) && text.includes("WEB_PREFIX = 'epn-'") && !/^import .* from '\.\//m.test(text), 'it has the web action and no imports of the parts');
  const mod = await import(file);   // not run as a script: it only exports
  check(typeof mod.startLocalRelay === 'function' && typeof mod.actions?.web === 'function', 'it exports the relay with the web action');
  rmSync(dir, { recursive: true, force: true });
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
