#!/usr/bin/env node
/**
 * Public Repository Boundary Guard (lint:public)
 * Blocks private ecosystem identifiers, local filesystem paths, and live tokens
 * from entering public source, scripts, tests, or extension metadata.
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SCAN_TARGETS = ['src', 'scripts', 'test', 'package.json', '.vscode/settings.json', '.agents/AGENTS.md', 'CHANGELOG.md', 'README.md'];
const ALLOWED_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.json', '.md', '.html', '.css']);
const SELF_BASENAME = path.basename(import.meta.url);

// Dynamically assembled patterns so this guard file does not trigger false positives if scanned directly
const FORBIDDEN_RULES = [
  {
    name: 'Private ecosystem brand/entity identifier',
    re: new RegExp(
      [
        ['zap', 'tvupt'].join(''),
        ['soft', 'arena'].join(''),
        ['vyn', 'tra'].join(''),
        ['capi', 'vara'].join(''),
        ['etiquetas', '\\s+', 'pro'].join(''),
      ].join('|'),
      'i'
    ),
  },
  {
    name: 'Private workspace path',
    re: new RegExp(
      [
        ['Produtos', '\\s+', 'Digitais'].join(''),
        ['agent', '\\s+', 'skills', '\\s+', 'e', '\\s+', 'mais', '\\s+', 'prod'].join(''),
        '[A-Za-z]:(?:\\\\\\\\|\\\\|/)00Dev',
      ].join('|'),
      'i'
    ),
  },
  {
    name: 'Private bus or provider token prefix',
    re: new RegExp(
      [
        ['zv', '_', '(?:agt|cap|gem)', '_'].join(''),
        'sk-[a-zA-Z0-9_-]{20,}',
        'ghp_[a-zA-Z0-9]{20,}',
        'AIza[0-9A-Za-z_-]{20,}',
      ].join('|')
    ),
  },
];

function collectFiles(target) {
  const full = path.join(ROOT, target);
  if (!fs.existsSync(full)) return [];
  const stat = fs.statSync(full);
  if (stat.isFile()) return [full];
  const out = [];
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist' || entry.name === 'private') {
      continue;
    }
    const relChild = path.join(target, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(relChild));
    } else if (ALLOWED_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      out.push(path.join(ROOT, relChild));
    }
  }
  return out;
}

const findings = [];
for (const target of SCAN_TARGETS) {
  for (const file of collectFiles(target)) {
    if (path.basename(file) === SELF_BASENAME) continue;
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, idx) => {
      for (const rule of FORBIDDEN_RULES) {
        if (rule.re.test(line)) {
          findings.push(`${rel}:${idx + 1} [${rule.name}] ${line.trim().slice(0, 140)}`);
        }
      }
    });
  }
}

if (findings.length > 0) {
  console.error(`[lint:public] Blocked ${findings.length} private boundary violation(s):`);
  for (const f of findings) {
    console.error(`  - ${f}`);
  }
  process.exit(1);
}

console.log('[lint:public] OK — 0 private boundary leaks detected.');
