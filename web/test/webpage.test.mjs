// The station's web page (webpage-core.js + the relay's "web" action) against the in-memory FTP
// server:  node web/test/webpage.test.mjs
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { actions, handleHybrid, WEB_PREFIX as RELAY_PREFIX, TX1_NAME as RELAY_TX1 } from '../hybrid-relay.mjs';
import { pickPictures, webFileName, buildIndex, escapeHtml, WEB_PREFIX, PICTURE_BUDGET, RELAY_LIMIT, base64Length, fitsRelay, scaledSize, fitLadder, fitPicture, pictureSize,
  publishWebPage, thumbName, tagText, TX1_NAME, addToUploadList, UPLOAD_LIST_MAX } from '../webpage-core.js';
import { bundleRelay } from '../../scripts/bundle-relay.mjs';
import { startFtpServer } from './ftp-server.mjs';

let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const rejects = async (p) => { try { await p; return false; } catch { return true; } };
const b64 = (s) => Buffer.from(s).toString('base64');

// A stand-in for the canvas (Node has none): a JPEG of `kind` content at width × height and
// quality q is modelled as pixels × bytes per pixel. Noise is about the worst a JPEG meets.
const BPP = { noise: { 0.85: 3.5, 0.7: 2.5, 0.55: 2.0 }, grey: { 0.85: 1.2, 0.7: 0.8, 0.55: 0.6 }, hopeless: { 0.85: 40, 0.7: 40, 0.55: 40 } };
const encodes = [];
const modelEncoder = (kind) => async ({ width, height, quality }) => {
  encodes.push({ kind, width, height, quality });
  return Buffer.alloc(Math.round(width * height * BPP[kind][quality]), 0x41);
};

// What webpage.js does, through the same publishWebPage (webpage-core.js), without the browser:
// prepare stands in for the canvas (fitPicture with the modelled encoder; a thumbnail is a few
// bytes naming its picture), web is the relay's action called directly or over HTTP (via).
async function publish(server, records, { keep, skipHybrid, callsign = 'K1ABC', only = null, indexOnly = false, thumbs = false, tag = false, lastSent = false, via = (body) => actions.web(body) } = {}) {
  const sent = {};
  const r = await publishWebPage({
    records, keep, skipHybrid, thumbs, tag, lastSent, callsign, only, indexOnly, now: Date.UTC(2026, 11, 8, 12),
    prepare: async (rec) => {
      const raw = Buffer.from(rec.preview || rec.data);
      const { blob } = await fitPicture({ size: raw.length, width: rec.width, height: rec.height }, modelEncoder(rec.kind), { force: tag });
      const data = blob || raw;
      sent[webFileName(rec, pictureSize(rec), { tag })] = data.length;
      return { data: data.toString('base64'), thumb: thumbs ? b64(`thumb of ${rec.name}`) : null };
    },
    web: (body) => via({ server, ...body }),
  });
  const files = pickPictures(records, { keep, skipHybrid }).map((rec) => ({ rec, file: webFileName(rec, pictureSize(rec), { tag }) }));
  return { ...r, files, sent };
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
check(r.removed === 2 && left.filter((n) => n.startsWith('epn-')).length === 2 && at(webFileName(more[5]))?.toString() === 'png6',
  `pruned to 2 pictures (removed ${r.removed})`);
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

console.log('Pictures too big for the relay');
{
  check(PICTURE_BUDGET > 2.9e6 && base64Length(PICTURE_BUDGET) + 64 * 1024 <= RELAY_LIMIT, `budget ${PICTURE_BUDGET} bytes: as base64 with 64 KB to spare, under the relay's 4 MB`);
  check(fitsRelay(PICTURE_BUDGET) && !fitsRelay(PICTURE_BUDGET + 1), 'fitsRelay at the budget');
  const s1 = scaledSize(6000, 4000, 1600), s2 = scaledSize(1809, 4000, 1600), s3 = scaledSize(640, 480, 1600);
  check(s1.width === 1600 && s1.height === 1067 && s2.width === 724 && s2.height === 1600 && s3.width === 640 && s3.height === 480,
    'scaledSize caps the long side, keeps the aspect, never enlarges');
  const ladder = fitLadder(1809, 4000);
  check(ladder.length === 12 && ladder[0].width === 1809 && ladder[0].quality === 0.85 && ladder.every((st) => st.type === 'image/jpeg')
    && ladder.at(-1).height === 800, 'ladder: own size first, then 1600, 1200, 800 px, each at three JPEG qualities');
  check(fitLadder(1000, 700).length === 6, 'ladder: no step above the picture\'s own size, no step twice');

  // A small picture is not touched: no encoding, the same bytes.
  encodes.length = 0;
  let f = await fitPicture({ size: 500_000, width: 640, height: 480 }, modelEncoder('noise'));
  check(f.blob === null && encodes.length === 0, 'a small picture goes up unchanged (PNG stays PNG)');
  check(webFileName({ name: 'small.png', time: t0, data: Buffer.alloc(1000) }).endsWith('.png')
    && webFileName({ name: 'x.jp2', time: t0, data: 'jp2', preview: Buffer.alloc(PICTURE_BUDGET) }).endsWith('.png'), 'small pictures keep their names');
  check(webFileName({ name: 'huge.png', time: t0, data: Buffer.alloc(PICTURE_BUDGET + 1) }) === 'epn-20261208-101500-huge.jpg'
    && webFileName({ name: 'de_N0XYZ-big.jp2', time: t0, data: 'jp2', preview: Buffer.alloc(5e6) }).endsWith('-de_N0XYZ-big.jpg'), 'a too-big picture goes up as .jpg');
  check(pictureSize({ data: { size: 7 } }) === 7 && pictureSize({ data: 'abc', preview: new Uint8Array(5) }) === 5, 'pictureSize: Blob, bytes, the preview first');

  // 6000×4000 noise (72 MB as a PNG, roughly): down to 1600 or less, under the budget.
  encodes.length = 0;
  f = await fitPicture({ size: 6000 * 4000 * 3, width: 6000, height: 4000 }, modelEncoder('noise'));
  check(f.blob.length <= PICTURE_BUDGET && Math.max(f.step.width, f.step.height) <= 1600 && f.step.width / f.step.height > 1.49 && f.step.width / f.step.height < 1.51,
    `6000×4000 noise fits as ${f.step.width}×${f.step.height} JPEG q${f.step.quality}: ${f.blob.length} bytes`);
  check(encodes[0].width === 6000 && encodes.filter((e) => e.width === 6000).length === 1, 'far too big at its own size: the lower qualities there are skipped');
  // A fax-like 1809×4000 grey strip.
  encodes.length = 0;
  f = await fitPicture({ size: 1809 * 4000, width: 1809, height: 4000 }, modelEncoder('grey'));
  check(f.blob.length <= PICTURE_BUDGET && f.step.width === 724 && f.step.height === 1600 && f.step.quality === 0.85,
    `1809×4000 grey strip fits as ${f.step.width}×${f.step.height} q${f.step.quality}: ${f.blob.length} bytes`);
  // The failure: nothing fits, or the picture can't be read.
  let why = '';
  try { await fitPicture({ size: 9e6, width: 3000, height: 3000 }, modelEncoder('hopeless')); } catch (err) { why = err.message; }
  check(/8\.6 MB, and still .* at 800×800 as JPEG: too big for the relay \(3\.0 MB at most\)/.test(why), `nothing fits: says why ("${why}")`);
  why = '';
  try { await fitPicture({ size: 9e6, width: 0, height: 0 }, modelEncoder('noise')); } catch (err) { why = err.message; }
  check(/could not be read/.test(why), `unreadable: says why ("${why}")`);

  // End to end over HTTP, through the relay's own 4 MB check: the huge noise picture and the fax
  // go up smaller and are listed, a small one unchanged, and one that can't fit fails alone.
  const ftp2 = await startFtpServer({ user: 'web', password: 'site' });
  const srv = { host: '127.0.0.1', port: ftp2.port, user: 'web', password: 'site', directory: 'www' };
  const http = createServer(async (req, res) => {
    if (!(await handleHybrid(req, res, new URL(req.url, 'http://x').pathname))) { res.writeHead(404); res.end(); }
  });
  await new Promise((ok) => http.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${http.address().port}`;
  const viaHttp = async (body) => {
    const h = await fetch(`${base}/hybrid/web`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await h.json();
    if (!h.ok) throw new Error(j.error);
    return j;
  };
  const big = [
    { id: 21, name: 'noise.png', callsign: 'W1AW', time: t0, data: Buffer.alloc(6000 * 4000 * 3, 1), width: 6000, height: 4000, kind: 'noise' },
    { id: 22, name: 'fax.png', callsign: 'N0XYZ', time: t0 + 1000, data: Buffer.alloc(1809 * 4000, 2), width: 1809, height: 4000, kind: 'grey', mode: 'Weather fax' },
    { id: 23, name: 'small.png', callsign: 'K1ABC', time: t0 + 2000, data: Buffer.from('small png bytes'), width: 64, height: 64, kind: 'noise' },
    { id: 24, name: 'hopeless.png', callsign: 'W1AW', time: t0 + 3000, data: Buffer.alloc(9e6, 3), width: 3000, height: 3000, kind: 'hopeless' },
  ];
  r = await publish(srv, big, { keep: 10, via: viaHttp });
  const up = (n) => ftp2.files.get(`www/${n}`);
  const [hopeless, small, fax, noise] = r.files.map((x) => x.file);
  check(noise.endsWith('-noise.jpg') && up(noise)?.length === r.sent[noise] && r.sent[noise] <= PICTURE_BUDGET, `the noise picture went up as ${noise} (${r.sent[noise]} bytes)`);
  check(fax.endsWith('-fax.jpg') && up(fax)?.length === r.sent[fax], `the fax went up as ${fax} (${r.sent[fax]} bytes)`);
  check(small.endsWith('-small.png') && up(small)?.toString() === 'small png bytes', 'the small picture went up unchanged');
  const idx = up('index.html')?.toString() || '';
  check(idx.includes(noise) && idx.includes(fax) && idx.includes(small), 'all three are listed in index.html');
  check(!up(hopeless) && !idx.includes('hopeless') && r.failed.length === 1 && r.failed[0].name === 'hopeless.png' && /too big for the relay/.test(r.failed[0].why),
    'the one that can\'t fit fails alone: not uploaded, not listed, named with the reason');
  // The relay's limit itself: a picture of exactly the budget passes, a bigger body is refused.
  const ok = await viaHttp({ server: srv, files: [{ name: 'epn-edge.jpg', data: Buffer.alloc(PICTURE_BUDGET, 7).toString('base64') }] }).then(() => true, () => false);
  check(ok && up('epn-edge.jpg')?.length === PICTURE_BUDGET, 'a picture of exactly the budget gets through the relay');
  why = '';
  try { await viaHttp({ server: srv, files: [{ name: 'epn-over.jpg', data: Buffer.alloc(3.2e6, 7).toString('base64') }] }); } catch (err) { why = err.message; }
  check(why === 'too large' && !up('epn-over.jpg'), 'a request over 4 MB is refused: "too large" (webpage.js reports it per picture)');
  http.close();
  await ftp2.close();
}

console.log('Relay checks');
check(await rejects(actions.web({ server, files: [{ name: '../etc/passwd', data: '' }] })), 'refuses a path');
check(await rejects(actions.web({ server, files: [{ name: 'other.html', data: '' }] })), 'refuses names that are not index.html or epn-…');
check(await rejects(actions.web({ server, files: [], keep: 'all' })), 'refuses a bad keep list');
check(await rejects(actions.web({ server, files: [], list: 'yes' })), 'refuses a bad list flag');
for (const bad of ['tx1.jpg', 'TX2.jpg', 'TX1.jpg.php', 'TX1.jpeg', '../TX1.jpg', 'sub/TX1.jpg', 'TX1.jpg/..', ' TX1.jpg', 'index.htm', 'epn-../x.jpg', 'epn-a/b.jpg', '.htaccess']) {
  check(await rejects(actions.web({ server, files: [{ name: bad, data: '' }] })), `still refuses ${JSON.stringify(bad)}`);
}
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

console.log('The index from what is on the server (the reload bug)');
{
  const ftp3 = await startFtpServer({ user: 'web', password: 'site' });
  const srv = { host: '127.0.0.1', port: ftp3.port, user: 'web', password: 'site', directory: 'www' };
  const up = (n) => ftp3.files.get(`www/${n}`);
  const index = () => up('index.html')?.toString() || '';
  const A = { id: 31, name: 'a.png', callsign: 'W1AW', time: t0, data: 'pngA' };
  const H = { id: 32, name: 'hopeless.png', callsign: 'W1AW', time: t0 + 1000, data: Buffer.alloc(9e6, 3), width: 3000, height: 3000, kind: 'hopeless' };
  const B = { id: 33, name: 'before.png', callsign: 'N0XYZ', time: t0 + 2000, data: 'pngB' };
  const C = { id: 34, name: 'c.png', callsign: 'K1ABC', time: t0 + 3000, data: 'pngC' };
  // Session 1: A goes up, H fails (too big, can't be made to fit).
  r = await publish(srv, [A, H], { keep: 10 });
  check(r.failed.length === 1 && !up(webFileName(H)) && !index().includes('hopeless') && index().includes(webFileName(A)), 'session 1: H failed and is not listed, A is');
  // B arrives while uploads are off: never uploaded. Then a reload (nothing kept from session 1)
  // and C arrives with uploads on: only C goes up.
  r = await publish(srv, [A, H, B, C], { keep: 10, only: C });
  const idx = index();
  check(up(webFileName(C)) && idx.includes(webFileName(C)) && idx.includes(webFileName(A)), 'after a reload: C uploaded and listed, A (already up) still listed');
  check(!idx.includes('hopeless') && !idx.includes(webFileName(H)), 'after a reload: the picture that failed before is not listed');
  check(!up(webFileName(B)) && !idx.includes(webFileName(B)), 'a picture received before uploads were on, never uploaded, is not listed');
  check(r.count === 2 && r.listed.join() === [webFileName(C), webFileName(A)].join(), `the count is what is listed (${r.count})`);
  // Upload now then puts B up too; H still fails alone.
  r = await publish(srv, [A, H, B, C], { keep: 10 });
  check(index().includes(webFileName(B)) && !index().includes('hopeless') && r.count === 3, 'Upload now: B listed, H still not');
  // A file of ours that vanished from the server (deleted by hand) is no longer listed.
  ftp3.files.delete(`www/${webFileName(A)}`);
  r = await publish(srv, [A, B, C], { keep: 10, indexOnly: true });
  check(!index().includes(webFileName(A)) && index().includes(webFileName(C)) && r.uploaded.length === 0, 'index only: nothing uploaded, a picture gone from the server is not listed');
  check((await actions.web({ server: srv, files: [], list: true })).present.every((n) => n === 'index.html' || n.startsWith('epn-')), 'the listing gives only our own names');

  console.log('Thumbnails');
  for (const k of [...ftp3.files.keys()]) ftp3.files.delete(k);
  ftp3.files.set('www/about.html', Buffer.from('mine'));
  r = await publish(srv, [A, B, C], { keep: 10, thumbs: true });
  const tA = thumbName(webFileName(A));
  check(tA === webFileName(A).replace(/\.png$/, '.thumb.jpg') && [A, B, C].every((x) => up(thumbName(webFileName(x)))?.toString() === `thumb of ${x.name}`), `a thumbnail for each picture (${tA})`);
  check([A, B, C].every((x) => index().includes(`<a href="${webFileName(x)}"><img src="${thumbName(webFileName(x))}"`)), 'the index shows each thumbnail, linked to its picture');
  r = await publish(srv, [B, C], { keep: 10, thumbs: true });
  check(!up(webFileName(A)) && !up(tA) && up(thumbName(webFileName(B))) && up('about.html'), 'pruning takes a picture\'s thumbnail with it, and leaves the station\'s own files');
  r = await publish(srv, [B, C], { keep: 10 });
  check(!up(thumbName(webFileName(B))) && index().includes(`<a href="${webFileName(B)}"><img src="${webFileName(B)}"`), 'thumbnails turned off: they are deleted and the pictures shown');
  // A thumbnail that did not go up: the picture itself is shown.
  r = await publish(srv, [C], { keep: 10, thumbs: true, via: (body) => (body.files?.[0]?.name.endsWith('.thumb.jpg') ? Promise.reject(new Error('550 no')) : actions.web(body)) });
  check(r.count === 1 && index().includes(`<img src="${webFileName(C)}"`), 'a thumbnail that failed: the picture itself is shown');

  console.log('Tagged pictures');
  check(tagText({ callsign: 'N0XYZ', time: t0, mode: 'HamDRM', freqHz: 14233000 }) === 'de N0XYZ · 2026-12-08 10:15 UTC · HamDRM · 20m 14.233 MHz', 'the tag: callsign, date, mode, band');
  check(tagText({ time: t0, mode: 'x\ny' }) === '2026-12-08 10:15 UTC · x y', 'the tag leaves out what is unknown, and has no control characters');
  check(webFileName({ name: 'small.png', time: t0, data: 'x' }, 1, { tag: true }).endsWith('-small.jpg'), 'a tagged picture is named .jpg');
  encodes.length = 0;
  const T = { id: 41, name: 'tagme.png', callsign: 'W1AW', time: t0, data: 'small png', width: 320, height: 240, kind: 'grey' };
  r = await publish(srv, [T], { keep: 10, tag: true });
  check(encodes.length === 1 && encodes[0].width === 320 && encodes[0].quality === 0.85 && up(webFileName(T, 9, { tag: true }))?.length === Math.round(320 * 240 * 1.2) && r.count === 1,
    'tagged: even a small picture is drawn again (at its own size, as JPEG) and listed');

  console.log('TX1.jpg');
  check(TX1_NAME === RELAY_TX1, 'the page and the relay agree on TX1.jpg');
  await actions.web({ server: srv, files: [{ name: 'TX1.jpg', data: b64('first sent') }] });
  await actions.web({ server: srv, files: [{ name: 'TX1.jpg', data: b64('second sent') }] });
  check(up('TX1.jpg')?.toString() === 'second sent' && [...ftp3.files.keys()].filter((k) => /tx1/i.test(k)).length === 1, 'TX1.jpg is replaced on each send, one file');
  r = await publish(srv, [C], { keep: 1, lastSent: true });
  check(up('TX1.jpg') && /<h2>Last sent<\/h2>\n<figure class="last"><a href="TX1\.jpg\?\d+"><img src="TX1\.jpg\?\d+"/.test(index()), 'never pruned, and the index shows it as "Last sent" (with a query against stale copies)');
  r = await publish(srv, [C], { keep: 1 });
  check(!index().includes('TX1.jpg') && up('TX1.jpg'), 'with the option off, the index does not show it');
  ftp3.files.delete('www/TX1.jpg');
  r = await publish(srv, [C], { keep: 1, lastSent: true });
  check(!index().includes('TX1.jpg'), 'and not when it is not on the server');
  await ftp3.close();
}

console.log('The upload list');
{
  let list = [];
  for (let i = 0; i < 120; i++) list = addToUploadList(list, [{ time: i, file: `epn-${i}.png`, ok: true }]);
  check(list.length === UPLOAD_LIST_MAX && list[0].time === 119 && list.at(-1).time === 20, 'the newest 100, newest first');
  list = addToUploadList(list, [{ time: 200, file: 'a' }, { time: 201, file: 'b' }]);
  check(list[0].file === 'b' && list[1].file === 'a' && list.length === 100, 'several at once: the last one first');
  check(addToUploadList(null, [{ file: 'x' }]).length === 1, 'from nothing (or a broken saved list)');
}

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
