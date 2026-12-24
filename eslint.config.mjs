import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import { envSoEmConfig } from './scripts/lib/regra-env.mjs'

// G2 (lint) e G5 (env só na pasta de config, regra em scripts/lib/regra-env.mjs).
const CODIGO = '{ts,tsx,mts,cts,js,jsx,mjs,cjs}'
const env = { rules: { 'so-em-config': envSoEmConfig } }

export default tseslint.config(
  { ignores: ['**/node_modules/**', '**/dist/**'] },
  {
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'error' },
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_(req|res|next)$', caughtErrors: 'all' }],
      '@typescript-eslint/ban-ts-comment': 'error',
    },
  },
  {
    files: [`api/**/*.${CODIGO}`],
    languageOptions: { globals: globals.node },
  },
  {
    files: [`web/**/*.${CODIGO}`],
    languageOptions: { globals: globals.browser },
  },
  {
    files: [`api/src/**/*.${CODIGO}`],
    ignores: ['api/src/config/**'],
    plugins: { env },
    rules: { 'env/so-em-config': ['error', 'process'] },
  },
  {
    files: [`web/src/**/*.${CODIGO}`],
    ignores: ['web/src/config/**'],
    plugins: { env },
    rules: { 'env/so-em-config': ['error', 'import.meta'] },
  },
)
