/**
 * AG Universal AI — Persistent Project Memory (.ag/memory/)
 *
 * Persists architectural decisions, coding conventions, troubleshooting notes,
 * and cross-session project context in JSON and Markdown inside the workspace.
 */

import * as vscode from 'vscode';
import type { CheckpointManager } from './checkpoint-manager';
import { resolveWorkspacePath } from '../tools/workspace-path';

export type ProjectMemoryCategory =
  | 'architecture'
  | 'convention'
  | 'decision'
  | 'troubleshooting'
  | 'context';

export interface ProjectMemoryEntry {
  id: string;
  key: string;
  title: string;
  category: ProjectMemoryCategory;
  content: string;
  tags?: string[];
  updatedAt: number;
}

const VALID_CATEGORIES = new Set<ProjectMemoryCategory>([
  'architecture',
  'convention',
  'decision',
  'troubleshooting',
  'context',
]);

const MEMORY_DIR_REL = '.ag/memory';
const MEMORY_JSON_REL = '.ag/memory/memories.json';
const MEMORY_MD_REL = '.ag/memory/MEMORY.md';

export function normalizeMemoryKey(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
}

export class ProjectMemoryManager implements vscode.Disposable {
  private entries = new Map<string, ProjectMemoryEntry>();
  private _onDidChangeMemory = new vscode.EventEmitter<void>();
  public readonly onDidChangeMemory = this._onDidChangeMemory.event;
  private checkpointManager?: CheckpointManager;

  constructor(
    private readonly outputChannel: vscode.OutputChannel,
    checkpointManager?: CheckpointManager
  ) {
    this.checkpointManager = checkpointManager;
  }

  public setCheckpointManager(manager: CheckpointManager): void {
    this.checkpointManager = manager;
  }

  public async initialize(workspaceFolder?: string): Promise<void> {
    const resolved = resolveWorkspacePath(MEMORY_JSON_REL, workspaceFolder);
    if (!resolved) {
      return;
    }

    try {
      const raw = await vscode.workspace.fs.readFile(resolved.uri);
      const parsed = JSON.parse(new TextDecoder().decode(raw)) as {
        version?: number;
        entries?: ProjectMemoryEntry[];
      };

      if (!parsed || !Array.isArray(parsed.entries)) {
        return;
      }

      this.entries.clear();
      for (const item of parsed.entries) {
        if (!item || typeof item.key !== 'string' || typeof item.content !== 'string') {
          continue;
        }
        const normKey = normalizeMemoryKey(item.key);
        if (!normKey) {
          continue;
        }
        this.entries.set(normKey, {
          id: item.id || `mem_${normKey}`,
          key: normKey,
          title: item.title || normKey,
          category: VALID_CATEGORIES.has(item.category) ? item.category : 'context',
          content: item.content,
          tags: Array.isArray(item.tags) ? item.tags.map(String) : undefined,
          updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : Date.now(),
        });
      }

      if (this.entries.size > 0) {
        this.log(`Loaded ${this.entries.size} persistent memory entry(ies) from ${MEMORY_JSON_REL}`);
        this._onDidChangeMemory.fire();
      }
    } catch {
      // No persisted memory manifest yet
    }
  }

  public async saveMemory(input: {
    key: string;
    title: string;
    category?: ProjectMemoryCategory;
    content: string;
    tags?: string[];
    workspaceFolder?: string;
  }): Promise<ProjectMemoryEntry> {
    const normKey = normalizeMemoryKey(input.key);
    if (!normKey) {
      throw new Error('Memory key must contain at least one alphanumeric character.');
    }
    if (!input.content || !input.content.trim()) {
      throw new Error('Memory content cannot be empty.');
    }

    const category: ProjectMemoryCategory =
      input.category && VALID_CATEGORIES.has(input.category) ? input.category : 'context';

    const existing = this.entries.get(normKey);
    const entry: ProjectMemoryEntry = {
      id: existing?.id || `mem_${Date.now()}_${normKey}`,
      key: normKey,
      title: (input.title || normKey).trim(),
      category,
      content: input.content.trim(),
      tags: Array.isArray(input.tags)
        ? input.tags.map((t) => String(t).trim()).filter(Boolean)
        : existing?.tags,
      updatedAt: Date.now(),
    };

    this.entries.set(normKey, entry);
    await this.persist(input.workspaceFolder);
    this._onDidChangeMemory.fire();
    this.log(`Saved project memory "${normKey}" (${category})`);
    return entry;
  }

  public readMemory(key: string): ProjectMemoryEntry | undefined {
    const normKey = normalizeMemoryKey(key);
    if (!normKey) {
      return undefined;
    }
    return this.entries.get(normKey);
  }

  public listMemories(category?: string, query?: string): ProjectMemoryEntry[] {
    const catLower = category ? category.trim().toLowerCase() : '';
    const qLower = query ? query.trim().toLowerCase() : '';

    return Array.from(this.entries.values())
      .filter((e) => {
        if (catLower && e.category.toLowerCase() !== catLower) {
          return false;
        }
        if (qLower) {
          const hay = `${e.key} ${e.title} ${e.content} ${(e.tags || []).join(' ')}`.toLowerCase();
          return hay.includes(qLower);
        }
        return true;
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  public async deleteMemory(key: string, workspaceFolder?: string): Promise<boolean> {
    const normKey = normalizeMemoryKey(key);
    if (!normKey || !this.entries.has(normKey)) {
      return false;
    }
    this.entries.delete(normKey);
    await this.persist(workspaceFolder);
    this._onDidChangeMemory.fire();
    this.log(`Deleted project memory "${normKey}"`);
    return true;
  }

  public async clearAll(workspaceFolder?: string): Promise<void> {
    this.entries.clear();
    await this.persist(workspaceFolder);
    this._onDidChangeMemory.fire();
    this.log('Cleared all persistent project memories.');
  }

  public getAggregatedMemoryPrompt(maxChars = 4000): string {
    const list = this.listMemories();
    if (list.length === 0) {
      return '';
    }

    const lines: string[] = [
      '## Persistent Project Memory (.ag/memory/)',
      'Apply these persisted project decisions, conventions, and architectural notes automatically:',
    ];
    let used = lines.join('\n').length;

    for (const entry of list) {
      const tagStr = entry.tags && entry.tags.length > 0 ? ` [tags: ${entry.tags.join(', ')}]` : '';
      const block = `\n- **[${entry.category}] ${entry.title} (\`${entry.key}\`)**${tagStr}: ${entry.content}`;
      if (used + block.length > maxChars) {
        lines.push('\n- ... (more memories available via `ag_listMemory`)');
        break;
      }
      lines.push(block);
      used += block.length;
    }

    return lines.join('\n');
  }

  public renderMarkdownSummary(): string {
    const list = this.listMemories();
    if (list.length === 0) {
      return `### Persistent Project Memory (0 entries)\n\nNo project memories saved in \`${MEMORY_DIR_REL}/\`. Use Agent mode (\`ag_saveMemory\`) to record architectural decisions or conventions.`;
    }

    const items = list
      .map(
        (m) =>
          `- **${m.title}** (\`${m.key}\` | \`${m.category}\`) — ${m.content.length > 140 ? m.content.slice(0, 140) + '...' : m.content}`
      )
      .join('\n');

    return `### Persistent Project Memory (${list.length} entries in \`${MEMORY_DIR_REL}/\`)\n\n${items}`;
  }

  private async persist(workspaceFolder?: string): Promise<void> {
    const dirRes = resolveWorkspacePath(MEMORY_DIR_REL, workspaceFolder);
    const jsonRes = resolveWorkspacePath(MEMORY_JSON_REL, workspaceFolder);
    const mdRes = resolveWorkspacePath(MEMORY_MD_REL, workspaceFolder);
    if (!dirRes || !jsonRes || !mdRes) {
      return;
    }

    try {
      await vscode.workspace.fs.createDirectory(dirRes.uri);
      if (this.checkpointManager) {
        await this.checkpointManager.captureFileBeforeMutation(jsonRes.relativePath);
        await this.checkpointManager.captureFileBeforeMutation(mdRes.relativePath);
      }

      const ordered = this.listMemories();
      const jsonPayload = JSON.stringify({ version: 1, entries: ordered }, null, 2) + '\n';
      const mdPayload = this.buildMarkdownDocument(ordered);

      const encoder = new TextEncoder();
      await vscode.workspace.fs.writeFile(jsonRes.uri, encoder.encode(jsonPayload));
      await vscode.workspace.fs.writeFile(mdRes.uri, encoder.encode(mdPayload));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`Error persisting project memory: ${msg}`);
    }
  }

  private buildMarkdownDocument(entries: ProjectMemoryEntry[]): string {
    const header = [
      '# Project Memory (AG Universal AI)',
      '',
      '> Managed automatically in `.ag/memory/`. Commit this file to share conventions and architectural decisions with your team.',
      '',
    ];
    if (entries.length === 0) {
      header.push('*No memory entries recorded.*');
      return header.join('\n') + '\n';
    }

    for (const m of entries) {
      header.push(`## ${m.title} (\`${m.key}\`)`);
      header.push(`- **Category:** ${m.category}`);
      if (m.tags && m.tags.length > 0) {
        header.push(`- **Tags:** ${m.tags.join(', ')}`);
      }
      header.push('');
      header.push(m.content);
      header.push('');
    }
    return header.join('\n');
  }

  private log(message: string): void {
    this.outputChannel.appendLine(`[ProjectMemory] ${message}`);
  }

  public dispose(): void {
    this._onDidChangeMemory.dispose();
  }
}
