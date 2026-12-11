// Licence texts and third-party notices:  node web/test/licences.test.mjs
// web/licenses/THIRD-PARTY-NOTICES.txt must name every vendored or ported project (each VENDORED.md's
// upstream URLs, versions and commits), the libraries the modems are built with (FFTW, OpenJPEG,
// Qt, Emscripten, at the versions the build scripts and CI use) and every modem shipped; each
// licence text it cites must be in it. The GPL-3 text shipped is this repository's LICENSE. And
// the files are linked from the About page, saved offline by sw.js and uploaded by deploy-web.sh.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(web, '..');
const read = (f) => readFileSync(join(root, f), 'utf8');
let failures = 0;
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

const notices = read('web/licenses/THIRD-PARTY-NOTICES.txt');
const [components, texts = ''] = notices.split(/^PART 2: LICENCE TEXTS AND NOTICES$/m);

// Every VENDORED.md in the repository (third_party/<project>/ and web/, e.g. web/winlink/).
const vendored = [];
const walk = (dir) => {
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.') || e.isSymbolicLink()) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name === 'VENDORED.md') vendored.push(p);
  }
};
walk('third_party'); walk('web');

console.log('Every vendored or ported project is in the notices');
{
  for (const d of readdirSync(join(root, 'third_party'), { withFileTypes: true }).filter((e) => e.isDirectory())) {
    check(existsSync(join(root, 'third_party', d.name, 'VENDORED.md')), `third_party/${d.name} has a VENDORED.md`);
    check(components.toLowerCase().includes(d.name.toLowerCase()), `third_party/${d.name} is named`);
  }
  check(vendored.length >= 5 && vendored.includes('web/winlink/VENDORED.md'), `found ${vendored.length} VENDORED.md files`);
  for (const f of vendored) {
    const md = read(f).replace(/^```[\s\S]*?^```/gm, '');   // not the licence text quoted in it
    const urls = [...md.matchAll(/https?:\/\/[^\s)`>\]]+/g)].map((m) => m[0].replace(/[.,;:]+$/, ''));
    const commits = [...md.matchAll(/commit\s+`?([0-9a-f]{7,40})\b/gi)].map((m) => m[1]);
    const versions = [...md.matchAll(/(?:Version:\s*|tag\s+v?)(\d+(?:\.\d+)+)/gi)].map((m) => m[1]);
    const missing = [...urls, ...commits, ...versions].filter((s) => !components.includes(s));
    check(urls.length > 0 && commits.length > 0 && missing.length === 0,
      `${relative(root, join(root, f))}: ${urls.length} upstream URLs, ${commits.length} commits, ${versions.length} versions named${missing.length ? ` (missing: ${missing.join(', ')})` : ''}`);
  }
}

console.log('The libraries and the compiler, at the versions built with');
{
  for (const [script, name] of [['modem/wasm/build-fftw.sh', 'FFTW'], ['modem/wasm/build-openjpeg.sh', 'OpenJPEG']]) {
    const s = read(script);
    const ver = s.match(/^ver=(\S+)/m)[1], sha = s.match(/^sha256=([0-9a-f]{64})/m)[1];
    check(components.includes(name) && components.includes(ver) && components.includes(sha), `${name} ${ver} and its archive's SHA-256`);
  }
  const ci = read('.github/workflows/deploy.yml');
  const emsdk = ci.match(/EMSDK_VERSION:\s*(\S+)/)[1], qt = ci.match(/QT_VERSION:\s*(\S+)/)[1];
  check(/Emscripten/.test(components) && components.includes(`Version:   ${emsdk}`), `Emscripten ${emsdk}`);
  check(/Qt Core/.test(components) && components.includes(`Version:   ${qt}`), `Qt Core ${qt}`);
  check(read('modem/CMakeLists.txt').match(/COMPONENTS (\w+)/)[1] === 'Core', 'HamDRM links Qt Core and no other Qt module');
  // Every modem shipped (deploy-web.sh uploads each <id>.mjs/.wasm built), by name.
  const ids = ['hamdrm', ...readdirSync(join(root, 'modem/modes')).filter((id) => existsSync(join(root, 'modem/modes', id, 'build.sh')))];
  const unnamed = ids.filter((id) => !new RegExp(`\\b${id}\\b`).test(components));
  check(unnamed.length === 0, `every modem is named (${ids.length})${unnamed.length ? ` (missing: ${unnamed.join(', ')})` : ''}`);
}

console.log('The licence texts');
{
  const tags = [...texts.matchAll(/^\[(T\d+)\] /gm)].map((m) => m[1]);
  const cited = new Set([...notices.matchAll(/\[(T\d+)\]/g)].map((m) => m[1]));
  const ranges = [...components.matchAll(/\[T(\d+)\] to \[T(\d+)\]/g)];
  for (const [, a, b] of ranges) for (let i = Number(a); i <= Number(b); i++) cited.add(`T${i}`);
  check(tags.length >= 20 && new Set(tags).size === tags.length, `${tags.length} texts, each once`);
  check([...cited].every((t) => tags.includes(t)), 'every text cited is there');
  check(tags.every((t) => components.includes(`[${t}]`) || ranges.some(([, a, b]) => Number(t.slice(1)) >= a && Number(t.slice(1)) <= b)), 'every text is cited by a component');
  check(read('web/licenses/GPL-3.0.txt') === read('LICENSE'), 'GPL-3.0.txt is the repository LICENSE');
  check(read('third_party/qsstv/LICENSE') === read('LICENSE') && read('third_party/ft8ts/LICENSE') === read('LICENSE'), "QSSTV's and ft8ts's LICENSE are that same text");
  const wl2k = read('web/winlink/VENDORED.md').match(/^```\n([\s\S]*?)^```/m)[1];
  check(texts.includes(wl2k.trim()), "wl2k-go's MIT licence, as quoted in web/winlink/VENDORED.md");
  const qsstv = read('third_party/qsstv/COPYING').split('GNU GENERAL PUBLIC LICENSE')[0].trim();
  check(texts.includes(qsstv), "QSSTV's COPYING note");
  check(/GNU GENERAL PUBLIC LICENSE\s+Version 2, June 1991/.test(texts) && /GNU LESSER GENERAL PUBLIC LICENSE\s+Version 3, 29 June 2007/.test(texts), 'the GPL-2 and LGPL-3 texts');
  check(texts.includes('Regents of the University of California') && texts.includes('for research and/or educational purposes'), "QSSTV's newfft.cpp notice");
}

console.log('Shipped, linked and saved offline');
{
  const about = read('web/about.html');
  check(about.includes('href="licenses/THIRD-PARTY-NOTICES.txt"') && about.includes('href="licenses/GPL-3.0.txt"'), 'the About page links both');
  const sw = read('web/sw.js');
  check(sw.includes("'licenses/THIRD-PARTY-NOTICES.txt'") && sw.includes("'licenses/GPL-3.0.txt'") && sw.includes("'winlink/VENDORED.md'"), 'sw.js saves them (and winlink/VENDORED.md)');
  const deploy = read('scripts/deploy-web.sh');
  check(/cp "\$root"\/web\/licenses\/\*\.txt "\$stage\/licenses\/"/.test(deploy) && deploy.includes('web/winlink/VENDORED.md'), 'deploy-web.sh uploads them');
  check(/'\.txt': 'text\/plain; charset=utf-8'/.test(read('web/serve.mjs')), 'the dev server serves .txt as text');
}

if (failures) { console.log(`\n${failures} FAILED`); process.exit(1); }
console.log('\nall ok');
