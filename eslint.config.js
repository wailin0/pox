// Flat ESLint config. Rules here encode AGENTS.md and SECURITY.md §4.
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const bannedSyntaxEverywhere = [
  {
    selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
    message: 'dangerouslySetInnerHTML is forbidden (AGENTS.md, SECURITY.md §4).',
  },
  {
    selector: 'Identifier[name=/^\\$(queryRawUnsafe|executeRawUnsafe)$/]',
    message: 'Unsafe raw SQL ($queryRawUnsafe / $executeRawUnsafe) is forbidden (AGENTS.md).',
  },
];

const rawColourSyntax = [
  {
    selector: 'Literal[value=/^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/]',
    message: 'No raw colour values in feature or UI code. Use a semantic token (DESIGN_SYSTEM.md).',
  },
  {
    selector: 'TemplateElement[value.raw=/^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/]',
    message: 'No raw colour values in feature or UI code. Use a semantic token (DESIGN_SYSTEM.md).',
  },
];

const componentImportBan = [
  'error',
  {
    patterns: [
      {
        group: [
          'dexie',
          '@pos/local-db',
          '@pos/local-db/*',
          '@pos/sync-engine',
          '@pos/sync-engine/*',
        ],
        message:
          'Components never import Dexie, repositories or the sync engine (SYSTEM_ARCHITECTURE.md §3).',
      },
      {
        group: ['**/repositories', '**/repositories/*', '**/services', '**/services/*'],
        message:
          'Components talk to hooks, not repositories or services (SYSTEM_ARCHITECTURE.md §3).',
      },
    ],
  },
];

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/coverage/**',
      '**/node_modules/**',
      '**/.turbo/**',
      'apps/api/prisma/migrations/**',
      'apps/web/dist/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      'no-restricted-syntax': ['error', ...bannedSyntaxEverywhere],
    },
  },
  {
    // Feature components, shared components and UI primitives: no data layer imports, no raw colours.
    files: [
      'apps/web/src/features/**/components/**/*.{ts,tsx}',
      'apps/web/src/components/**/*.{ts,tsx}',
      'packages/ui/src/**/*.{ts,tsx}',
    ],
    ignores: ['**/*.test.{ts,tsx}', '**/*.stories.{ts,tsx}'],
    rules: {
      'no-restricted-imports': componentImportBan,
    },
  },
  {
    files: [
      'apps/web/src/features/**/*.{ts,tsx}',
      'apps/web/src/components/**/*.{ts,tsx}',
      'packages/ui/src/**/*.{ts,tsx}',
    ],
    ignores: ['**/*.test.{ts,tsx}', '**/*.stories.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': ['error', ...bannedSyntaxEverywhere, ...rawColourSyntax],
    },
  },
  {
    // Shared domain and validation are pure: no database, API framework or Node-only imports.
    files: ['packages/domain/src/**/*.ts', 'packages/validation/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'dexie',
                '@pos/local-db',
                '@pos/sync-engine',
                '@prisma/client',
                'node:*',
                'fs',
                'path',
                'crypto',
                '@nestjs/*',
              ],
              message:
                'packages/domain and packages/validation run on device and server and must stay pure.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/api/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['dexie', '@pos/local-db', '@pos/sync-engine'],
              message: 'The API never imports the device database or sync engine.',
            },
          ],
        },
      ],
    },
  },
);
