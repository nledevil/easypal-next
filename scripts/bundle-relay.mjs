// Joins the hybrid relay's modules into one file people can download and run:
//   node scripts/bundle-relay.mjs [out]     (default: prints it)
// web/ftp-client.mjs + web/hybrid-relay.mjs + web/local-relay.mjs, with their imports of each
// other dropped and node: imports gathered at the top. No dependencies beyond Node itself.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const PARTS = ['ftp-client.mjs', 'hybrid-relay.mjs', 'local-relay.mjs'];

export function bundleRelay() {
  const imports = new Set();
  const bodies = PARTS.map((f) => {
    const lines = readFileSync(join(web, f), 'utf8').split('\n').filter((line) => {
      if (/^import .* from '\.\/[^']+';$/.test(line)) return false;   // one of the parts
      if (/^import .* from 'node:[^']+';$/.test(line)) { imports.add(line); return false; }
      return true;
    });
    return `// ---------------------------------------------------------------- ${f}\n${lines.join('\n').trim()}\n`;
  });
  return `#!/usr/bin/env node
// EasyPal Next FTP relay: run it on your computer to use hybrid mode, and the upload of received
// pictures to your own web page, with the page at https://easypal.org/app/.   node easypal-relay.mjs [port]   (Node.js 18 or newer)
// GPL-3.0, from https://github.com/nledevil/easypal-next (web/local-relay.mjs and the files it uses).
${[...imports].join('\n')}

${bodies.join('\n')}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const text = bundleRelay();
  if (process.argv[2]) writeFileSync(process.argv[2], text);
  else process.stdout.write(text);
}
