# ft8ts, vendored

FT8/FT4 encoder and decoder in TypeScript, a port of WSJT-X's Fortran by e04, GPL-3.0 (see LICENSE).

- Source: https://github.com/e04/ft8ts
- Version: 0.0.18, commit c4d1c10
- Here: the TypeScript source (`src/`) and build files, unchanged. The page loads the upstream
  build of that commit, `dist/ft8ts.mjs`, copied unchanged to `web/modes/ft8/vendor/ft8ts.js`.
  Its worker-pool code (`FT8DecoderPool`) is not used: EasyPal Next decodes in its own worker.

To update: clone the new version, copy `src/`, `LICENSE`, `README.md`, `package.json`,
`rollup.config.js` and `tsconfig.json` here, and its `dist/ft8ts.mjs` to `web/modes/ft8/vendor/ft8ts.js`
(or build it with `npm ci && npm run build`), then run `node web/test/ft8.test.mjs`.
