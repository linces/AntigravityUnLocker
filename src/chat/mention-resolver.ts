/**
 * AG Universal AI — Contextual @Mentions Resolver & Autocomplete Engine
 *
 * Powers interactive autocomplete for @file:, @folder:, @symbol:, @git, @problems,
 * and @workspace, and resolves those mentions into bounded LLM context blocks.
 */

import * as vscode from 'vscode';
import * as path from 'path';
import type { ToolRegistry } from '../tools/tool-registry';

export interface MentionSuggestion {
  insertText: string;
  label: string;
  detail: string;
  kind: 'category' | 'file' | 'folder' | 'symbol' | 'git' | 'problems' | 'persona';
}

const EXCLUDE_GLOB = '**/{node_modules,.git,dist,build,out,coverage,.vs}/**';
const MAX_MENTION_SUGGESTIONS = 12;
const MAX_MENTIONS_PER_PROMPT = 8;
const MAX_MENTION_SNIPPET_CHARS = 6000;

const ROOT_SUGGESTIONS: MentionSuggestion[] = [
  { insertText: '@file:', label: '@file:', detail: 'Attach workspace file by path', kind: 'category' },
  { insertText: '@folder:', label: '@folder:', detail: 'List files inside a workspace folder', kind: 'category' },
  { insertText: '@symbol:', label: '@symbol:', detail: 'Search symbol definitions via LSP', kind: 'category' },
  { insertText: '@git ', label: '@git', detail: 'Include git status and diff', kind: 'git' },
  { insertText: '@problems ', label: '@problems', detail: 'Include active LSP errors & warnings', kind: 'problems' },
  { insertText: '@workspace ', label: '@workspace', detail: 'Include workspace directory overview', kind: 'category' },
  { insertText: '@supervisor ', label: '@supervisor', detail: 'Persona: Orchestration Lead', kind: 'persona' },
  { insertText: '@coder ', label: '@coder', detail: 'Persona: Implementation Specialist', kind: 'persona' },
  { insertText: '@planner ', label: '@planner', detail: 'Persona: Architecture & Planning', kind: 'persona' },
  { insertText: '@security ', label: '@security', detail: 'Persona: Zero-Trust Security Auditor', kind: 'persona' },
  { insertText: '@reviewer ', label: '@reviewer', detail: 'Persona: Code Quality Reviewer', kind: 'persona' },
];

export async function getMentionSuggestions(
  rawQuery: string,
  _toolRegistry?: ToolRegistry
): Promise<MentionSuggestion[]> {
  const cleaned = String(rawQuery || '').trim().replace(/^@/, '');
  const lower = cleaned.toLowerCase();

  if (lower.startsWith('file:')) {
    const filter = lower.slice(5);
    try {
      const uris = await vscode.workspace.findFiles('**/*', EXCLUDE_GLOB, 250);
      const relPaths = uris.map((u) => vscode.workspace.asRelativePath(u).replace(/\\/g, '/'));
      return relPaths
        .filter((rel) => !filter || rel.toLowerCase().includes(filter))
        .sort()
        .slice(0, MAX_MENTION_SUGGESTIONS)
        .map((rel) => ({
          insertText: `@file:${rel} `,
          label: rel,
          detail: 'File',
          kind: 'file' as const,
        }));
    } catch {
      return [];
    }
  }

  if (lower.startsWith('folder:')) {
    const filter = lower.slice(7);
    try {
      const uris = await vscode.workspace.findFiles('**/*', EXCLUDE_GLOB, 250);
      const dirs = new Set<string>(['.']);
      for (const u of uris) {
        const rel = vscode.workspace.asRelativePath(u).replace(/\\/g, '/');
        let dir = path.posix.dirname(rel);
        while (dir && dir !== '.') {
          dirs.add(dir);
          dir = path.posix.dirname(dir);
        }
      }
      return Array.from(dirs)
        .filter((d) => !filter || d.toLowerCase().includes(filter))
        .sort()
        .slice(0, MAX_MENTION_SUGGESTIONS)
        .map((d) => ({
          insertText: `@folder:${d} `,
          label: d === '.' ? './ (workspace root)' : d,
          detail: 'Folder',
          kind: 'folder' as const,
        }));
    } catch {
      return [];
    }
  }

  if (lower.startsWith('symbol:')) {
    const q = cleaned.slice(7).trim();
    if (!q) {
      return [
        {
          insertText: '@symbol:',
          label: 'Type symbol name after @symbol:',
          detail: 'LSP Workspace Symbols',
          kind: 'symbol',
        },
      ];
    }
    try {
      const symbols = (await vscode.commands.executeCommand<vscode.SymbolInformation[]>(
        'vscode.executeWorkspaceSymbolProvider',
        q
      )) || [];
      return symbols.slice(0, MAX_MENTION_SUGGESTIONS).map((sym) => {
        const rel = sym.location?.uri
          ? vscode.workspace.asRelativePath(sym.location.uri).replace(/\\/g, '/')
          : '';
        const line = sym.location?.range ? sym.location.range.start.line + 1 : 1;
        return {
          insertText: `@symbol:${sym.name} `,
          label: sym.name,
          detail: rel ? `${rel}:${line}` : 'Symbol',
          kind: 'symbol' as const,
        };
      });
    } catch {
      return [];
    }
  }

  if (lower.startsWith('git')) {
    const options: MentionSuggestion[] = [
      { insertText: '@git:status ', label: '@git:status', detail: 'Working tree git status', kind: 'git' },
      { insertText: '@git:diff ', label: '@git:diff', detail: 'Unstaged workspace diff', kind: 'git' },
      { insertText: '@git:log ', label: '@git:log', detail: 'Recent git commit history', kind: 'git' },
    ];
    return options.filter((o) => o.label.toLowerCase().includes(lower));
  }

  if (lower.startsWith('problems')) {
    const options: MentionSuggestion[] = [
      { insertText: '@problems ', label: '@problems', detail: 'All workspace diagnostics', kind: 'problems' },
      { insertText: '@problems:active ', label: '@problems:active', detail: 'Active file diagnostics only', kind: 'problems' },
    ];
    return options.filter((o) => o.label.toLowerCase().includes(lower));
  }

  if (!lower) {
    return ROOT_SUGGESTIONS;
  }

  return ROOT_SUGGESTIONS.filter(
    (s) =>
      s.label.toLowerCase().includes(lower) ||
      s.detail.toLowerCase().includes(lower)
  ).slice(0, MAX_MENTION_SUGGESTIONS);
}

export async function resolveMentionsInPrompt(
  prompt: string,
  toolRegistry: ToolRegistry
): Promise<{ contextBlock: string; resolvedMentions: string[] }> {
  const regex = /@(file|folder|symbol|git|problems)(?::([^\s,;)]+))?/gi;
  const seen = new Set<string>();
  const resolvedMentions: string[] = [];
  const blocks: string[] = [];

  let match: RegExpExecArray | null;
  while ((match = regex.exec(prompt)) !== null) {
    if (resolvedMentions.length >= MAX_MENTIONS_PER_PROMPT) {
      break;
    }
    const kind = match[1].toLowerCase();
    const arg = (match[2] || '').trim();
    const tokenKey = `${kind}:${arg.toLowerCase()}`;
    if (seen.has(tokenKey)) {
      continue;
    }
    seen.add(tokenKey);

    try {
      if (kind === 'file' && arg) {
        const raw = await toolRegistry.fileTools.readFile(arg, 1, 200);
        const clipped = clipText(raw, MAX_MENTION_SNIPPET_CHARS);
        blocks.push(`### @file:${arg}\n${clipped}`);
        resolvedMentions.push(`@file:${arg}`);
      } else if (kind === 'folder') {
        const dirPath = arg || '.';
        const listing = await toolRegistry.fileTools.listFiles(dirPath, false, 2);
        blocks.push(`### @folder:${dirPath}\n${clipText(listing, MAX_MENTION_SNIPPET_CHARS)}`);
        resolvedMentions.push(`@folder:${dirPath}`);
      } else if (kind === 'symbol' && arg) {
        const symOut = await toolRegistry.lspTools.findSymbols(arg, undefined, 15);
        blocks.push(`### @symbol:${arg}\n${clipText(symOut, MAX_MENTION_SNIPPET_CHARS)}`);
        resolvedMentions.push(`@symbol:${arg}`);
      } else if (kind === 'git') {
        const sub = arg.toLowerCase() || 'status';
        if (sub === 'diff') {
          const diff = await toolRegistry.gitTools.gitDiff(undefined, false);
          blocks.push(`### @git:diff\n${clipText(diff, MAX_MENTION_SNIPPET_CHARS)}`);
          resolvedMentions.push('@git:diff');
        } else if (sub === 'log') {
          const logOut = await toolRegistry.gitTools.gitLog(10);
          blocks.push(`### @git:log\n${clipText(logOut, MAX_MENTION_SNIPPET_CHARS)}`);
          resolvedMentions.push('@git:log');
        } else {
          const status = await toolRegistry.gitTools.gitStatus();
          const diff = await toolRegistry.gitTools.gitDiff(undefined, false);
          blocks.push(
            `### @git:status\n${clipText(status, 2500)}\n\n### @git:diff\n${clipText(diff, 3500)}`
          );
          resolvedMentions.push('@git');
        }
      } else if (kind === 'problems') {
        let targetPath: string | undefined;
        if (arg.toLowerCase() === 'active' && vscode.window.activeTextEditor) {
          targetPath = vscode.workspace.asRelativePath(vscode.window.activeTextEditor.document.uri);
        } else if (arg && arg.toLowerCase() !== 'all') {
          targetPath = arg;
        }
        const diags = toolRegistry.workspaceTools.getDiagnostics(targetPath);
        blocks.push(`### @problems${targetPath ? ':' + targetPath : ''}\n${clipText(diags, MAX_MENTION_SNIPPET_CHARS)}`);
        resolvedMentions.push(arg ? `@problems:${arg}` : '@problems');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      blocks.push(`### @${kind}${arg ? ':' + arg : ''}\nError resolving mention: ${msg}`);
    }
  }

  return {
    contextBlock:
      blocks.length > 0 ? `\n\n[Resolved @Mentions Context]\n${blocks.join('\n\n')}` : '',
    resolvedMentions,
  };
}

function clipText(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  return text.slice(0, maxChars) + '\n... (truncated)';
}
