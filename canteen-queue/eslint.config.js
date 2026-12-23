// ESLint settings (the "flat config" format). npm run lint checks every .js and .mjs file in the repository.
// Rules: ESLint's recommended set, plus three that catch common slips: === instead of ==, const when a value never
// changes, and no var.
import js from '@eslint/js';
import globals from 'globals';
import { defineConfig, globalIgnores } from 'eslint/config';

export default defineConfig([
  globalIgnores(['coverage/', 'node_modules/']),
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: { ...globals.node } },
    rules: {
      eqeqeq: ['error', 'always'],
      'prefer-const': 'error',
      'no-var': 'error',
    },
  },
  {
    // The page script runs in the browser, as a plain script.
    files: ['public/**/*.js'],
    languageOptions: { sourceType: 'script', globals: { ...globals.browser } },
  },
]);
