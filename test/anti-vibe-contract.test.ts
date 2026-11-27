import assert from 'assert';
import fs from 'fs';
import path from 'path';

const UI_FILES = [
  'src/ui/sidebar-webview.ts',
  'src/ui/sidebar-styles.ts',
  'src/ui/sidebar-template.ts',
  'src/ui/sidebar-script.ts',
  'src/ui/webview-dashboard.ts',
];

describe('Anti-Vibe Coding Layer 4 — Runtime UI & Webview Contract', () => {
  const uiContents = UI_FILES.map((relPath) => ({
    relPath,
    content: fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf-8'),
  }));

  it('should contain zero Unicode pictographic emojis in Webview UI files', () => {
    const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}]/u;
    for (const { relPath, content } of uiContents) {
      assert.strictEqual(
        emojiRegex.test(content),
        false,
        `${relPath} must not contain Unicode emojis`
      );
    }
  });

  it('should contain zero AI magic icons or cliché jargon in Webview UI files', () => {
    const magicRegex = new RegExp(
      [
        '\\b(Sparkles|Sparkle|Wand2?)\\b',
        'm\\u00e1gica\\s+da\\s+IA',
        'poder\\s+da\\s+IA',
        'varinha\\s+m\\u00e1gica',
        'toque\\s+de\\s+m\\u00e1gica',
      ].join('|'),
      'i'
    );
    for (const { relPath, content } of uiContents) {
      assert.strictEqual(
        magicRegex.test(content),
        false,
        `${relPath} must not contain AI magic icons or jargon`
      );
    }
  });

  it('should forbid backdrop-filter blur and gradient background-clip text', () => {
    const forbiddenCssRegex = /backdrop-filter\s*:\s*blur|background-clip\s*:\s*text/i;
    for (const { relPath, content } of uiContents) {
      assert.strictEqual(
        forbiddenCssRegex.test(content),
        false,
        `${relPath} must keep opaque surfaces and solid text colors`
      );
    }
  });

  it('should forbid cliché LLM indigo/violet/purple palette hex codes', () => {
    const violetPaletteRegex = /#(6366f1|8b5cf6|a855f7|7c3aed)\b/i;
    for (const { relPath, content } of uiContents) {
      assert.strictEqual(
        violetPaletteRegex.test(content),
        false,
        `${relPath} must not use cliché violet/indigo LLM palette colors`
      );
    }
  });

  it('should enforce neutral rgba(0, 0, 0, ...) box-shadows without colored neon glow', () => {
    const boxShadowRegex = /box-shadow\s*:\s*([^;}{]+);/gi;
    for (const { relPath, content } of uiContents) {
      let match: RegExpExecArray | null;
      while ((match = boxShadowRegex.exec(content)) !== null) {
        const value = match[1].trim();
        if (value === 'none') {
          continue;
        }
        assert.ok(
          /rgba\(\s*0\s*,\s*0\s*,\s*0\s*,/i.test(value),
          `${relPath} has non-neutral box-shadow: "${value}"`
        );
      }
    }
  });

  it('should enforce strict Webview CSP without unsafe-eval', () => {
    for (const { relPath, content } of uiContents) {
      assert.strictEqual(
        /unsafe-eval/i.test(content),
        false,
        `${relPath} CSP must not allow unsafe-eval`
      );
    }
  });
});
