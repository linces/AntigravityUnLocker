/**
 * AG Universal AI — Workspace Tools
 *
 * Tools for real regex/substring workspace search, glob file discovery,
 * multi-root inspection, editor selection, and language diagnostics.
 */

import * as vscode from 'vscode';
import {
  getWorkspaceRoots,
  resolveWorkspacePath,
  toWorkspaceRelativePath,
} from './workspace-path';

const DEFAULT_EXCLUDES = [
  '**/node_modules/**',
  '**/.git/**',
  '**/dist/**',
  '**/out/**',
  '**/*.min.*',
];
const MAX_SEARCH_FILES = 5000;
const MAX_SEARCH_FILE_BYTES = 2 * 1024 * 1024; // 2MB

export interface SearchWorkspaceOptions {
  isRegex?: boolean;
  caseSensitive?: boolean;
  excludes?: string;
  contextLines?: number;
}

export class WorkspaceTools {
  constructor(private readonly outputChannel: vscode.OutputChannel) {}

  /**
   * Search for text or regex patterns across workspace files (up to 5000 indexed files).
   */
  async searchWorkspace(
    query: string,
    includes?: string,
    maxResults: number = 50,
    options?: SearchWorkspaceOptions
  ): Promise<string> {
    if (!query || query.length === 0) {
      return 'Error: Search query cannot be empty.';
    }

    const isRegex = Boolean(options?.isRegex);
    const caseSensitive = Boolean(options?.caseSensitive);
    const contextLines = Math.min(Math.max(0, Math.floor(options?.contextLines || 0)), 3);
    const limit = Math.min(Math.max(1, Math.floor(maxResults || 50)), 500);

    let regex: RegExp | undefined;
    if (isRegex) {
      try {
        regex = new RegExp(query, caseSensitive ? 'g' : 'gi');
      } catch (err: unknown) {
        return `Error: Invalid regular expression "${query}": ${err instanceof Error ? err.message : String(err)}`;
      }
    }

    try {
      const pattern = includes && includes.trim() ? includes.trim() : '**/*';
      const excludeParts = [...DEFAULT_EXCLUDES];
      if (options?.excludes && options.excludes.trim()) {
        for (const part of options.excludes.split(',')) {
          const trimmed = part.trim();
          if (trimmed) {
            excludeParts.push(trimmed);
          }
        }
      }
      const excludeGlob = `{${excludeParts.join(',')}}`;

      const uris = await vscode.workspace.findFiles(pattern, excludeGlob, MAX_SEARCH_FILES);
      const results: string[] = [];
      let matchCount = 0;
      const needle = caseSensitive ? query : query.toLowerCase();

      for (const uri of uris) {
        if (matchCount >= limit) {
          break;
        }

        try {
          const raw = await vscode.workspace.fs.readFile(uri);
          if (raw.length > MAX_SEARCH_FILE_BYTES || this.isBinaryBuffer(raw)) {
            continue;
          }

          const text = new TextDecoder().decode(raw);
          const lines = text.split(/\r?\n/);
          const relativePath = toWorkspaceRelativePath(uri);

          for (let i = 0; i < lines.length; i++) {
            if (matchCount >= limit) {
              break;
            }

            const lineText = lines[i];
            let matched = false;
            if (regex) {
              regex.lastIndex = 0;
              matched = regex.test(lineText);
            } else {
              const haystack = caseSensitive ? lineText : lineText.toLowerCase();
              matched = haystack.includes(needle);
            }

            if (!matched) {
              continue;
            }

            matchCount++;
            if (contextLines > 0) {
              const startCtx = Math.max(0, i - contextLines);
              const endCtx = Math.min(lines.length - 1, i + contextLines);
              for (let c = startCtx; c <= endCtx; c++) {
                const sep = c === i ? ':' : '-';
                results.push(`${relativePath}${sep}${c + 1}${sep} ${this.truncateLine(lines[c])}`);
              }
              if (matchCount < limit) {
                results.push('--');
              }
            } else {
              results.push(`${relativePath}:${i + 1}: ${this.truncateLine(lineText)}`);
            }
          }
        } catch {
          // Skip unreadable files
        }
      }

      if (matchCount === 0) {
        return `No matches found for "${query}" in workspace.`;
      }

      const cleaned =
        results[results.length - 1] === '--' ? results.slice(0, -1) : results;

      return `Found ${matchCount} match(es) for "${query}" (scanned ${uris.length} file(s)):\n\n${cleaned.join('\n')}`;
    } catch (err: unknown) {
      return `Error searching workspace: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /**
   * Find files in the workspace using glob patterns.
   */
  async findFiles(
    pattern: string,
    excludes?: string,
    maxResults: number = 100
  ): Promise<string> {
    const limit = Math.min(Math.max(1, Math.floor(maxResults || 100)), 500);
    const excludeParts = [...DEFAULT_EXCLUDES];
    if (excludes && excludes.trim()) {
      for (const part of excludes.split(',')) {
        const trimmed = part.trim();
        if (trimmed) {
          excludeParts.push(trimmed);
        }
      }
    }
    const excludeGlob = `{${excludeParts.join(',')}}`;

    try {
      const uris = await vscode.workspace.findFiles(
        pattern && pattern.trim() ? pattern.trim() : '**/*',
        excludeGlob,
        limit
      );
      if (uris.length === 0) {
        return `No files found matching pattern "${pattern}".`;
      }

      const relPaths = uris
        .map((u) => toWorkspaceRelativePath(u))
        .sort((a, b) => a.localeCompare(b));

      return `Found ${relPaths.length} file(s) matching "${pattern || '**/*'}":\n\n${relPaths.join('\n')}`;
    } catch (err: unknown) {
      return `Error finding files: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /**
   * List open workspace root folders (single-root or multi-root).
   */
  listWorkspaces(): string {
    const roots = getWorkspaceRoots();
    if (roots.length === 0) {
      return 'No workspace folders currently open.';
    }

    return JSON.stringify(
      {
        count: roots.length,
        isMultiRoot: roots.length > 1,
        folders: roots.map((r) => ({
          index: r.index,
          name: r.name,
          prefixHint: roots.length > 1 ? `@${r.name}/<path>` : '<path>',
        })),
      },
      null,
      2
    );
  }

  /**
   * Get the current text selection in the active editor.
   */
  getSelection(): string {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      return 'No active editor.';
    }

    const selection = editor.selection;
    if (selection.isEmpty) {
      const line = editor.document.lineAt(selection.active.line);
      const relativePath = toWorkspaceRelativePath(editor.document.uri);
      return (
        `Current cursor at ${relativePath}:${selection.active.line + 1}:${selection.active.character + 1}\n` +
        `Language: ${editor.document.languageId}\n` +
        `Current line: ${line.text}`
      );
    }

    const selectedText = editor.document.getText(selection);
    const relativePath = toWorkspaceRelativePath(editor.document.uri);
    const startLine = selection.start.line + 1;
    const endLine = selection.end.line + 1;

    return (
      `Selection from ${relativePath} (lines ${startLine}-${endLine}):\n` +
      `Language: ${editor.document.languageId}\n` +
      `\`\`\`${editor.document.languageId}\n${selectedText}\n\`\`\``
    );
  }

  /**
   * Get diagnostics (errors, warnings) for a file or the workspace.
   */
  getDiagnostics(filePath?: string): string {
    let diagnostics: Array<[vscode.Uri, readonly vscode.Diagnostic[]]>;

    if (filePath) {
      const resolved = resolveWorkspacePath(filePath);
      if (!resolved) {
        this.log(`Path traversal attempt blocked or missing workspace: "${filePath}"`);
        return `Error: Could not resolve path "${filePath}".`;
      }
      const fileDiagnostics = vscode.languages.getDiagnostics(resolved.uri);
      diagnostics = [[resolved.uri, fileDiagnostics]];
    } else {
      diagnostics = vscode.languages
        .getDiagnostics()
        .filter(([, diags]) => diags.length > 0);
    }

    if (diagnostics.length === 0 || diagnostics.every(([, d]) => d.length === 0)) {
      return filePath
        ? `No diagnostics for "${filePath}". File is clean.`
        : 'No diagnostics in the workspace. All clean.';
    }

    const lines: string[] = [];
    let totalErrors = 0;
    let totalWarnings = 0;

    for (const [uri, diags] of diagnostics) {
      if (diags.length === 0) {
        continue;
      }

      const relativePath = toWorkspaceRelativePath(uri);
      lines.push(`\n${relativePath}:`);

      for (const diag of diags) {
        const severityLabel =
          diag.severity === vscode.DiagnosticSeverity.Error ? '[ERROR]' : '[WARNING]';
        const type =
          diag.severity === vscode.DiagnosticSeverity.Error ? 'Error' : 'Warning';
        const line = diag.range.start.line + 1;
        const source = diag.source ? `[${diag.source}]` : '';

        lines.push(`  ${severityLabel} Line ${line}: ${type} ${source} ${diag.message}`);

        if (diag.severity === vscode.DiagnosticSeverity.Error) {
          totalErrors++;
        } else {
          totalWarnings++;
        }
      }
    }

    const summary = `Diagnostics: ${totalErrors} errors, ${totalWarnings} warnings`;
    return `${summary}\n${lines.join('\n')}`;
  }

  private truncateLine(line: string): string {
    const trimmed = line.trim();
    return trimmed.length > 140 ? trimmed.substring(0, 137) + '...' : trimmed;
  }

  private isBinaryBuffer(buf: Uint8Array): boolean {
    const len = Math.min(buf.length, 4096);
    for (let i = 0; i < len; i++) {
      if (buf[i] === 0) {
        return true;
      }
    }
    return false;
  }

  private log(message: string): void {
    this.outputChannel.appendLine(`[WorkspaceTools] ${message}`);
  }
}
