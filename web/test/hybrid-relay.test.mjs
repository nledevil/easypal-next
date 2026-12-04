// Hybrid relay and FTP client against the in-memory test server:  node web/test/hybrid-relay.test.mjs
import { createServer } from 'node:http';
import { actions, handleHybrid, FILES_DIR, NOTIFY_DIR } from '../hybrid-relay.mjs';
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

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
