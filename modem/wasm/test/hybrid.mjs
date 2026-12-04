// Hybrid mode through the WebAssembly build, in memory:
//   node hybrid.mjs <hamdrm.mjs> <file>
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

const [modPath, filePath] = process.argv.slice(2);
const m = await (await import(pathToFileURL(modPath).href)).default();
const picture = new Uint8Array(readFileSync(filePath));
let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };
const same = (a, b) => a && a.length === b.length && a.every((v, i) => v === b[i]);

const server = { host: 'ftp.example.org', user: 'hybrid', password: 'pw', directory: 'n0call' };
const name = m.hybridFileName('WASM1', 1, basename(filePath));
check(name === `de_WASM1-1-${basename(filePath)}`, `name ${name}`);

const { pcm } = m.encodeHybrid(name, server, 'WASM1');
console.log(`  announcement ${(pcm.length / m.sampleRate).toFixed(1)} s`);

const rx = new m.Receiver();
rx.setHybridEnabled(true);
let req = null, got = null;
rx.setCallbacks((f) => { got = f; }, () => {});
rx.setHybridCallback((r) => { req = r; });
for (let i = 0; i < pcm.length; i += 4800) {
  const n = Math.min(4800, pcm.length - i), f = new Float32Array(n);
  for (let k = 0; k < n; k++) f[k] = pcm[i + k] / 32768;
  rx.push(f);
}
rx.push(new Float32Array(m.sampleRate * 3));
check(req && req.host === server.host && req.user === server.user && req.password === server.password,
  `asks ${req?.host} as ${req?.user}`);
check(req?.directory === 'n0call/HybridFiles1' && req?.remoteName === name, `for ${req?.directory}/${req?.remoteName}`);
check(!got, 'nothing delivered before the download');
rx.hybridDownloadFinished(picture);
check(got?.name === name && same(got?.data, picture), 'downloaded file delivered');
rx.delete();

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
