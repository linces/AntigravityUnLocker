import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-constant-condition': ['error', { checkLoops: false }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-useless-escape': 'off',
      'prefer-const': 'warn',
      'no-restricted-syntax': [
        'error',
        {
          selector: 'Literal[value=/[\\u{1F300}-\\u{1FAFF}\\u{2600}-\\u{26FF}]/u]',
          message: 'ANTI-VIBE CODING: Unicode emojis are forbidden in source strings/templates. Use inline SVG icons.',
        },
        {
          selector: 'TemplateElement[value.raw=/[\\u{1F300}-\\u{1FAFF}\\u{2600}-\\u{26FF}]/u]',
          message: 'ANTI-VIBE CODING: Unicode emojis are forbidden in template strings. Use inline SVG icons.',
        },
        {
          selector: 'Literal[value=/(mágica da IA|magica da ia|poder da IA|poder da inteligência artificial|varinha mágica|varinha magica|toque de mágica|toque de magica)/i]',
          message: 'ANTI-VIBE CODING: AI magic jargon is forbidden. Use sober technical terminology.',
        },
        {
          selector: 'TemplateElement[value.raw=/(mágica da IA|magica da ia|poder da IA|poder da inteligência artificial|varinha mágica|varinha magica|toque de mágica|toque de magica)/i]',
          message: 'ANTI-VIBE CODING: AI magic jargon is forbidden in templates. Use sober technical terminology.',
        },
        {
          selector: 'TemplateElement[value.raw=/(background-clip:\\s*text|backdrop-filter:\\s*blur|#6366f1|#8b5cf6|#a855f7)/i]',
          message: 'ANTI-VIBE CODING: Forbidden CSS pattern (background-clip: text, backdrop-filter: blur, or violet/indigo LLM palette).',
        },
      ],
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'lucide-react',
              importNames: ['Sparkles', 'Sparkle', 'Wand', 'Wand2'],
              message: 'ANTI-VIBE CODING: Magic/sparkle icons are forbidden. Use Scan, Camera, Cpu, or Activity.',
            },
            {
              name: 'lucide-vue-next',
              importNames: ['Sparkles', 'Sparkle', 'Wand', 'Wand2'],
              message: 'ANTI-VIBE CODING: Magic/sparkle icons are forbidden. Use Scan, Camera, Cpu, or Activity.',
            },
          ],
        },
      ],
    },
  },
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      '*.vsix',
      'test/**',
      'esbuild.config.mjs',
      'eslint.config.mjs',
    ],
  }
);
