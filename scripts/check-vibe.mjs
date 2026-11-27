import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';

const ROOT = process.cwd();
const TARGETS = ['src', 'package.json', 'README.md', 'docs', 'contexto.md'];
const EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.json', '.md', '.html', '.css']);

const WINDOWS_DRIVE_PATH_REGEX = /\b[A-Z]:(?:\\\\|\\|\/)(?:00Dev|Users|Windows|Program Files|[A-Za-z0-9_.-]+(?:\\\\|\\|\/))/i;
const INTERNAL_LEAK_REGEX = /PulsePrice/i;
const UNSAFE_EVAL_REGEX = /unsafe-eval/i;
const EMOJI_REGEX = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

function collectFiles(targetPath) {
  const full = path.join(ROOT, targetPath);
  if (!fs.existsSync(full)) {
    return [];
  }
  const stat = fs.statSync(full);
  if (stat.isFile()) {
    return [full];
  }
  const files = [];
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') {
      continue;
    }
    const childRel = path.join(targetPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(childRel));
    } else if (EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      files.push(path.join(ROOT, childRel));
    }
  }
  return files;
}

const violations = [];

for (const target of TARGETS) {
  for (const file of collectFiles(target)) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    const content = fs.readFileSync(file, 'utf-8');
    const lines = content.split(/\r?\n/);

    lines.forEach((line, idx) => {
      const lineNo = idx + 1;
      if (WINDOWS_DRIVE_PATH_REGEX.test(line)) {
        violations.push(`${rel}:${lineNo} — Hardcoded local drive path detected`);
      }
      if (INTERNAL_LEAK_REGEX.test(line)) {
        violations.push(`${rel}:${lineNo} — Internal non-public project reference detected`);
      }
      if (rel.startsWith('src/ui/') && UNSAFE_EVAL_REGEX.test(line)) {
        violations.push(`${rel}:${lineNo} — Disallowed unsafe-eval in Webview CSP`);
      }
      if (rel.startsWith('src/') && EMOJI_REGEX.test(line)) {
        violations.push(`${rel}:${lineNo} — Disallowed Unicode emoji in source file`);
      }
    });
  }
}

const externalLinter =
  process.env.AG_VIBE_LINTER ||
  (process.env.AG_DOMAIN_REPO_PATH
    ? path.join(process.env.AG_DOMAIN_REPO_PATH, 'scripts', 'audit_anti_vibe_coding.py')
    : '');
if (externalLinter && fs.existsSync(externalLinter)) {
  try {
    execFileSync('python', [externalLinter, '--path', ROOT, '--include-ts', '--strict'], { stdio: 'inherit' });
  } catch {
    violations.push('External Anti-Vibe linter reported violations');
  }
}

if (violations.length > 0) {
  console.error('[check-vibe] Violations detected:');
  for (const v of violations) {
    console.error(`  - ${v}`);
  }
  process.exit(1);
}

console.log('[check-vibe] 0 privacy, security, or anti-vibe violations detected.');
