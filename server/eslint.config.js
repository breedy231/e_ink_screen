const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  { ignores: ['node_modules/**', 'fixtures/**', 'pokemon-data.json'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
    rules: {
      'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none' }],
      // Style-only: a trailing `y += 20` in a layout cursor is harmless (dashboard-engine.js).
      'no-useless-assignment': 'warn',
      // Style-only: the wrapped errors are rethrown with their message; adding `cause` is a rewrite.
      'preserve-caught-error': 'warn',
    },
  },
];
