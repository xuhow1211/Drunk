import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';

/**
 * ESLint 扁平化設定（ESLint 9）。
 *
 * 規則分級：型別錯誤與未使用變數視為 error，其餘為 warn。
 */
export default tseslint.config(
  {
    // .worktrees 是開發用的 git worktree（內含另一份完整專案與其產物），
    // 不屬於本專案的原始碼，排除以免重複掃描。
    ignores: ['dist', 'dist-e2e-3d', 'coverage', 'node_modules', 'src/data', '.worktrees'],
  },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser, ...globals.node },
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    // scripts 腳本與其單元測試（tests/unit/*.test.mjs）皆為 Node 環境的 ESM。
    // 腳本本身跑在 Node，但 page.evaluate 的回呼是在瀏覽器執行，
    // 因此一併掛上瀏覽器全域變數（Image、document、window 等）。
    files: ['scripts/**/*.mjs', 'tests/unit/**/*.test.mjs'],
    extends: [js.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.node, ...globals.browser },
      sourceType: 'module',
    },
  },
);
