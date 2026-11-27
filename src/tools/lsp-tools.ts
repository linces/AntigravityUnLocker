/**
 * AG Universal AI — Native LSP Code Intelligence Tools
 *
 * Uses VS Code's built-in Language Server Protocol providers for symbol lookup,
 * go-to-definition, find references, and type/documentation hover without external binaries.
 */

import * as vscode from 'vscode';
import * as path from 'path';
import { resolveWorkspacePath, toWorkspaceRelativePath } from './workspace-path';

const SYMBOL_KIND_NAMES: Record<number, string> = {
  0: 'File',
  1: 'Module',
  2: 'Namespace',
  3: 'Package',
  4: 'Class',
  5: 'Method',
  6: 'Property',
  7: 'Field',
  8: 'Constructor',
  9: 'Enum',
  10: 'Interface',
  11: 'Function',
  12: 'Variable',
  13: 'Constant',
  14: 'String',
  15: 'Number',
  16: 'Boolean',
  17: 'Array',
  18: 'Object',
  19: 'Key',
  20: 'Null',
  21: 'EnumMember',
  22: 'Struct',
  23: 'Event',
  24: 'Operator',
  25: 'TypeParameter',
};

function symbolKindLabel(kind: number): string {
  return SYMBOL_KIND_NAMES[kind] || 'Symbol';
}

function formatLocationDisplay(uri: vscode.Uri): { label: string; isInternal: boolean } {
  const resolved = resolveWorkspacePath(uri.fsPath);
  if (resolved) {
    return { label: toWorkspaceRelativePath(uri), isInternal: true };
  }
  // Never expose host paths outside the active workspace
  return { label: `[external] ${path.posix.basename(uri.fsPath.replace(/\\/g, '/'))}`, isInternal: false };
}

async function readLineSnippet(uri: vscode.Uri, lineZeroBased: number): Promise<string> {
  const resolved = resolveWorkspacePath(uri.fsPath);
  if (!resolved) {
    return '';
  }

  try {
    const raw = await vscode.workspace.fs.readFile(uri);
    const text = new TextDecoder().decode(raw);
    const lines = text.split(/\r?\n/);
    if (lineZeroBased >= 0 && lineZeroBased < lines.length) {
      const trimmed = lines[lineZeroBased].trim();
      return trimmed.length > 120 ? trimmed.slice(0, 117) + '...' : trimmed;
    }
  } catch {
    // Ignore snippet read errors
  }
  return '';
}

function extractLocationPair(item: unknown): { uri: vscode.Uri; range: vscode.Range } | undefined {
  if (!item || typeof item !== 'object') {
    return undefined;
  }
  const obj = item as Record<string, any>;
  if (obj.targetUri) {
    const range = obj.targetSelectionRange || obj.targetRange;
    if (range) {
      return { uri: obj.targetUri, range };
    }
  }
  if (obj.uri && obj.range) {
    return { uri: obj.uri, range: obj.range };
  }
  return undefined;
}

export class LspTools {
  constructor(private readonly outputChannel: vscode.OutputChannel) {}

  /**
   * List symbols in a specific document or search symbols across the workspace.
   */
  public async findSymbols(
    query: string = '',
    filePath?: string,
    maxResults: number = 50
  ): Promise<string> {
    const limit = Math.min(Math.max(1, maxResults || 50), 200);

    try {
      if (filePath && filePath.trim()) {
        const resolved = resolveWorkspacePath(filePath);
        if (!resolved) {
          return `Error: Could not resolve path "${filePath}". Is a workspace folder open?`;
        }

        const raw = await vscode.commands.executeCommand<unknown[]>(
          'vscode.executeDocumentSymbolProvider',
          resolved.uri
        );

        if (!Array.isArray(raw) || raw.length === 0) {
          return `No symbols found in "${resolved.relativePath}".`;
        }

        const lines: string[] = [];
        const queryLower = query.trim().toLowerCase();

        const walkDocumentSymbol = (sym: any, depth: number): void => {
          if (lines.length >= limit) {
            return;
          }
          const name = String(sym.name || '');
          const kind = symbolKindLabel(Number(sym.kind));
          const range = sym.selectionRange || sym.range || sym.location?.range;
          const lineNum = range?.start?.line !== undefined ? Number(range.start.line) + 1 : 1;

          if (!queryLower || name.toLowerCase().includes(queryLower)) {
            const indent = '  '.repeat(depth);
            const detail = sym.detail ? ` — ${sym.detail}` : '';
            lines.push(`${indent}[${kind}] ${name}${detail} (line ${lineNum})`);
          }

          if (Array.isArray(sym.children)) {
            for (const child of sym.children) {
              walkDocumentSymbol(child, depth + 1);
            }
          }
        };

        for (const item of raw) {
          if (lines.length >= limit) {
            break;
          }
          walkDocumentSymbol(item, 0);
        }

        if (lines.length === 0) {
          return `No symbols matching "${query}" found in "${resolved.relativePath}".`;
        }

        return `Document symbols in ${resolved.relativePath} (${lines.length}):\n\n${lines.join('\n')}`;
      }

      const raw = await vscode.commands.executeCommand<unknown[]>(
        'vscode.executeWorkspaceSymbolProvider',
        query || ''
      );

      if (!Array.isArray(raw) || raw.length === 0) {
        return query
          ? `No workspace symbols found matching "${query}".`
          : 'No workspace symbols returned by active language servers.';
      }

      const lines: string[] = [];
      for (const item of raw) {
        if (lines.length >= limit) {
          break;
        }
        const sym = item as any;
        const kind = symbolKindLabel(Number(sym.kind));
        const name = String(sym.name || '');
        const loc = sym.location;
        if (loc?.uri) {
          const display = formatLocationDisplay(loc.uri);
          const lineNum = loc.range?.start?.line !== undefined ? Number(loc.range.start.line) + 1 : 1;
          lines.push(`[${kind}] ${name} — ${display.label}:${lineNum}`);
        } else {
          lines.push(`[${kind}] ${name}`);
        }
      }

      return `Workspace symbols (${lines.length}):\n\n${lines.join('\n')}`;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`findSymbols error: ${msg}`);
      return `Error resolving symbols: ${msg}`;
    }
  }

  /**
   * Go to definition for a symbol at 1-indexed line & character.
   */
  public async getDefinition(
    filePath: string,
    line: number,
    character: number = 1
  ): Promise<string> {
    const resolved = resolveWorkspacePath(filePath);
    if (!resolved) {
      return `Error: Could not resolve path "${filePath}". Is a workspace folder open?`;
    }

    const pos = new vscode.Position(
      Math.max(0, (line || 1) - 1),
      Math.max(0, (character || 1) - 1)
    );

    try {
      const raw = await vscode.commands.executeCommand<unknown>(
        'vscode.executeDefinitionProvider',
        resolved.uri,
        pos
      );

      const items = Array.isArray(raw) ? raw : raw ? [raw] : [];
      const locations = items
        .map(extractLocationPair)
        .filter((x): x is { uri: vscode.Uri; range: vscode.Range } => Boolean(x));

      if (locations.length === 0) {
        return `No definition found at ${resolved.relativePath}:${line}:${character}.`;
      }

      const formatted: string[] = [];
      for (const loc of locations) {
        const display = formatLocationDisplay(loc.uri);
        const targetLine = loc.range.start.line + 1;
        const targetChar = loc.range.start.character + 1;
        const snippet = display.isInternal
          ? await readLineSnippet(loc.uri, loc.range.start.line)
          : '';
        formatted.push(
          snippet
            ? `${display.label}:${targetLine}:${targetChar} — ${snippet}`
            : `${display.label}:${targetLine}:${targetChar}`
        );
      }

      return `Definitions (${formatted.length}):\n\n${formatted.join('\n')}`;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`getDefinition error: ${msg}`);
      return `Error finding definition: ${msg}`;
    }
  }

  /**
   * Find all references for a symbol at 1-indexed line & character.
   */
  public async findReferences(
    filePath: string,
    line: number,
    character: number = 1,
    maxResults: number = 50
  ): Promise<string> {
    const resolved = resolveWorkspacePath(filePath);
    if (!resolved) {
      return `Error: Could not resolve path "${filePath}". Is a workspace folder open?`;
    }

    const limit = Math.min(Math.max(1, maxResults || 50), 200);
    const pos = new vscode.Position(
      Math.max(0, (line || 1) - 1),
      Math.max(0, (character || 1) - 1)
    );

    try {
      const raw = await vscode.commands.executeCommand<unknown[]>(
        'vscode.executeReferenceProvider',
        resolved.uri,
        pos
      );

      if (!Array.isArray(raw) || raw.length === 0) {
        return `No references found at ${resolved.relativePath}:${line}:${character}.`;
      }

      const formatted: string[] = [];
      for (const item of raw) {
        if (formatted.length >= limit) {
          break;
        }
        const loc = extractLocationPair(item);
        if (!loc) {
          continue;
        }
        const display = formatLocationDisplay(loc.uri);
        const refLine = loc.range.start.line + 1;
        const refChar = loc.range.start.character + 1;
        const snippet = display.isInternal
          ? await readLineSnippet(loc.uri, loc.range.start.line)
          : '';
        formatted.push(
          snippet
            ? `${display.label}:${refLine}:${refChar}: ${snippet}`
            : `${display.label}:${refLine}:${refChar}`
        );
      }

      const suffix =
        raw.length > formatted.length
          ? `\n\n... (${raw.length - formatted.length} more references omitted)`
          : '';

      return `References (${formatted.length}/${raw.length}):\n\n${formatted.join('\n')}${suffix}`;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`findReferences error: ${msg}`);
      return `Error finding references: ${msg}`;
    }
  }

  /**
   * Get type signature and hover documentation at 1-indexed line & character.
   */
  public async getHover(
    filePath: string,
    line: number,
    character: number = 1
  ): Promise<string> {
    const resolved = resolveWorkspacePath(filePath);
    if (!resolved) {
      return `Error: Could not resolve path "${filePath}". Is a workspace folder open?`;
    }

    const pos = new vscode.Position(
      Math.max(0, (line || 1) - 1),
      Math.max(0, (character || 1) - 1)
    );

    try {
      const raw = await vscode.commands.executeCommand<unknown[]>(
        'vscode.executeHoverProvider',
        resolved.uri,
        pos
      );

      if (!Array.isArray(raw) || raw.length === 0) {
        return `No hover information at ${resolved.relativePath}:${line}:${character}.`;
      }

      const sections: string[] = [];
      for (const hover of raw as any[]) {
        const contents = Array.isArray(hover?.contents) ? hover.contents : [hover?.contents];
        for (const entry of contents) {
          if (!entry) {
            continue;
          }
          if (typeof entry === 'string') {
            sections.push(entry);
          } else if (typeof entry.value === 'string') {
            if (entry.language) {
              sections.push(`\`\`\`${entry.language}\n${entry.value}\n\`\`\``);
            } else {
              sections.push(entry.value);
            }
          }
        }
      }

      if (sections.length === 0) {
        return `No hover documentation available at ${resolved.relativePath}:${line}:${character}.`;
      }

      return `Hover info at ${resolved.relativePath}:${line}:${character}:\n\n${sections.join('\n\n')}`;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`getHover error: ${msg}`);
      return `Error retrieving hover info: ${msg}`;
    }
  }

  private log(message: string): void {
    this.outputChannel.appendLine(`[LspTools] ${message}`);
  }
}
