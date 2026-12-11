// ESLint for the web app (#19). Run from web/: `npm install` once, then `npm run lint`.
// It is .mjs so deploy-web.sh (which copies web/*.js) does not publish it.
import js from '@eslint/js';
import globals from 'globals';

export default [
  // Vendored code is linted upstream, not here.
  { ignores: ['node_modules/**', 'modes/ft8/vendor/**'] },

  js.configs.recommended,

  {
    languageOptions: { ecmaVersion: 2024, sourceType: 'module' },
    rules: {
      'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none' }],
      // Empty catch blocks are used on purpose for best-effort storage and cleanup.
      'no-empty': ['error', { allowEmptyCatch: true }],
      // Several modules strip control characters from received text on purpose.
      'no-control-regex': 'off',
      // `let x = default; try { x = ... } catch {}` is the house style for best-effort values.
      'no-useless-assignment': 'off',
    },
  },

  // The page and the modules it loads.
  { files: ['**/*.js'], languageOptions: { globals: { ...globals.browser } } },

  // Dedicated workers (each mode's decoder and the RSID worker).
  { files: ['**/*-worker.js'], languageOptions: { globals: { ...globals.worker } } },

  // The capture AudioWorklet runs in AudioWorkletGlobalScope.
  { files: ['capture-worklet.js'], languageOptions: { globals: { ...globals.audioWorklet } } },

  // The service worker.
  { files: ['sw.js'], languageOptions: { globals: { ...globals.serviceworker } } },

  // Node: the dev server, the relays, the tests and their helpers.
  { files: ['**/*.mjs', 'test/**/*.js'], languageOptions: { globals: { ...globals.node } } },
];
