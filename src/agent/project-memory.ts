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

export type MemorySourceOrigin = 'user' | 'agent' | 'system' | 'file';

export interface MemorySourceInfo {
  actor: string;
  origin: MemorySourceOrigin;
  recordedAt: number;
}

export interface SupersededMemoryRecord {
  content: string;
  source?: MemorySourceInfo;
  replacedAt: number;
  reason?: string;
}

export interface ProjectMemoryEntry {
  id: string;
  key: string;
  title: string;
  category: ProjectMemoryCategory;
  content: string;
  tags?: string[];
  source?: MemorySourceInfo;
  supersededHistory?: SupersededMemoryRecord[];
  updatedAt: number;
}

export interface SessionDecisionRecord {
  id: string;
  summary: string;
  source: string;
  recordedAt: number;
}

export interface SessionApprovalRecord {
  id: string;
  toolName: string;
  action: string;
  recordedAt: number;
}

export interface SessionSituationalState {
  version: number;
  goal: string;
  currentStage: string;
  decisions: SessionDecisionRecord[];
  approvals: SessionApprovalRecord[];
  pendingItems: string[];
  nextStep: string;
  activeIds: string[];
  updatedAt: number;
}

export interface MemoryLookupResult {
  found: boolean;
  hits: ProjectMemoryEntry[];
  matchedDecisions: string[];
  stateMatch?: SessionSituationalState;
  summary: string;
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
const SESSION_STATE_REL = '.ag/memory/session-state.json';

const SEARCH_STOPWORDS = new Set([
  'a', 'as', 'o', 'os', 'e', 'de', 'da', 'do', 'das', 'dos', 'em', 'no', 'na',
  'nos', 'nas', 'para', 'por', 'com', 'sem', 'que', 'qual', 'quais', 'como',
  'um', 'uma', 'the', 'and', 'for', 'with', 'from', 'that', 'this', 'what',
  'how', 'are', 'was', 'were',
]);

function formatIsoDate(ts: number): string {
  try {
    return new Date(ts).toISOString().slice(0, 10);
  } catch {
    return 'unknown-date';
  }
}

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
  private sessionState: SessionSituationalState | undefined;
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
    let loadedAnything = false;
    const resolved = resolveWorkspacePath(MEMORY_JSON_REL, workspaceFolder);
    if (resolved) {
      try {
        const raw = await vscode.workspace.fs.readFile(resolved.uri);
        const parsed = JSON.parse(new TextDecoder().decode(raw)) as {
          version?: number;
          entries?: ProjectMemoryEntry[];
        };

        if (parsed && Array.isArray(parsed.entries)) {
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
              source: item.source && typeof item.source.actor === 'string'
                ? {
                    actor: item.source.actor,
                    origin: item.source.origin || 'agent',
                    recordedAt: typeof item.source.recordedAt === 'number' ? item.source.recordedAt : Date.now(),
                  }
                : undefined,
              supersededHistory: Array.isArray(item.supersededHistory) ? item.supersededHistory : undefined,
              updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : Date.now(),
            });
          }

          if (this.entries.size > 0) {
            this.log(`Loaded ${this.entries.size} persistent memory entry(ies) from ${MEMORY_JSON_REL}`);
            loadedAnything = true;
          }
        }
      } catch {
        // No persisted memory manifest yet
      }
    }

    const stateRes = resolveWorkspacePath(SESSION_STATE_REL, workspaceFolder);
    if (stateRes) {
      try {
        const rawState = await vscode.workspace.fs.readFile(stateRes.uri);
        const parsedState = JSON.parse(new TextDecoder().decode(rawState)) as SessionSituationalState;
        if (parsedState && typeof parsedState.goal === 'string') {
          this.sessionState = {
            version: typeof parsedState.version === 'number' ? parsedState.version : 1,
            goal: parsedState.goal,
            currentStage: parsedState.currentStage || '',
            decisions: Array.isArray(parsedState.decisions) ? parsedState.decisions : [],
            approvals: Array.isArray(parsedState.approvals) ? parsedState.approvals : [],
            pendingItems: Array.isArray(parsedState.pendingItems) ? parsedState.pendingItems : [],
            nextStep: parsedState.nextStep || '',
            activeIds: Array.isArray(parsedState.activeIds) ? parsedState.activeIds : [],
            updatedAt: typeof parsedState.updatedAt === 'number' ? parsedState.updatedAt : Date.now(),
          };
          this.log(`Loaded situational session state ("${this.sessionState.currentStage || 'active'}") from ${SESSION_STATE_REL}`);
          loadedAnything = true;
        }
      } catch {
        // No persisted session state yet
      }
    }

    if (loadedAnything) {
      this._onDidChangeMemory.fire();
    }
  }

  public async saveMemory(input: {
    key: string;
    title: string;
    category?: ProjectMemoryCategory;
    content: string;
    tags?: string[];
    source?: Partial<MemorySourceInfo>;
    supersedeReason?: string;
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

    const trimmedContent = input.content.trim();
    const existing = this.entries.get(normKey);
    const now = Date.now();
    const nextSource: MemorySourceInfo = {
      actor: input.source?.actor?.trim() || 'agent',
      origin: input.source?.origin || 'agent',
      recordedAt: typeof input.source?.recordedAt === 'number' ? input.source.recordedAt : now,
    };

    let supersededHistory = existing?.supersededHistory ? [...existing.supersededHistory] : undefined;
    if (existing && existing.content.trim() !== trimmedContent) {
      const record: SupersededMemoryRecord = {
        content: existing.content,
        source: existing.source,
        replacedAt: now,
        reason: input.supersedeReason || 'Superseded by newer observation',
      };
      supersededHistory = [...(supersededHistory || []), record];
    }

    const entry: ProjectMemoryEntry = {
      id: existing?.id || `mem_${now}_${normKey}`,
      key: normKey,
      title: (input.title || normKey).trim(),
      category,
      content: trimmedContent,
      tags: Array.isArray(input.tags)
        ? input.tags.map((t) => String(t).trim()).filter(Boolean)
        : existing?.tags,
      source: nextSource,
      ...(supersededHistory && supersededHistory.length > 0 ? { supersededHistory } : {}),
      updatedAt: now,
    };

    this.entries.set(normKey, entry);
    await this.persist(input.workspaceFolder);
    this._onDidChangeMemory.fire();
    this.log(`Saved project memory "${normKey}" (${category}) from ${nextSource.actor}`);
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

  public getSessionState(): SessionSituationalState | undefined {
    return this.sessionState ? { ...this.sessionState } : undefined;
  }

  public async saveSessionState(
    patch: Partial<SessionSituationalState>,
    workspaceFolder?: string
  ): Promise<SessionSituationalState> {
    const prev: SessionSituationalState = this.sessionState || {
      version: 1,
      goal: '',
      currentStage: '',
      decisions: [],
      approvals: [],
      pendingItems: [],
      nextStep: '',
      activeIds: [],
      updatedAt: Date.now(),
    };

    const next: SessionSituationalState = {
      version: patch.version ?? prev.version ?? 1,
      goal: patch.goal !== undefined ? patch.goal : prev.goal,
      currentStage: patch.currentStage !== undefined ? patch.currentStage : prev.currentStage,
      decisions: patch.decisions !== undefined ? patch.decisions : prev.decisions,
      approvals: patch.approvals !== undefined ? patch.approvals : prev.approvals,
      pendingItems: patch.pendingItems !== undefined ? patch.pendingItems : prev.pendingItems,
      nextStep: patch.nextStep !== undefined ? patch.nextStep : prev.nextStep,
      activeIds: patch.activeIds !== undefined ? patch.activeIds : prev.activeIds,
      updatedAt: Date.now(),
    };

    this.sessionState = next;
    await this.persistSessionState(workspaceFolder);
    this._onDidChangeMemory.fire();
    return { ...next };
  }

  public async recordMilestone(input: {
    goal?: string;
    stage: string;
    decision?: string;
    source?: string;
    approval?: { toolName: string; action: string };
    pendingItems?: string[];
    nextStep?: string;
    ids?: string[];
    workspaceFolder?: string;
  }): Promise<SessionSituationalState> {
    const now = Date.now();
    const prev: SessionSituationalState = this.sessionState || {
      version: 1,
      goal: input.goal || '',
      currentStage: input.stage,
      decisions: [],
      approvals: [],
      pendingItems: [],
      nextStep: '',
      activeIds: [],
      updatedAt: now,
    };

    const decisions = [...prev.decisions];
    if (input.decision && input.decision.trim()) {
      const cleanDecision = input.decision.trim();
      const exists = decisions.some((d) => d.summary === cleanDecision);
      if (!exists) {
        decisions.push({
          id: `dec_${now}_${decisions.length + 1}`,
          summary: cleanDecision,
          source: input.source || 'agent',
          recordedAt: now,
        });
      }
    }

    const approvals = [...prev.approvals];
    if (input.approval) {
      approvals.push({
        id: `apr_${now}_${approvals.length + 1}`,
        toolName: input.approval.toolName,
        action: input.approval.action,
        recordedAt: now,
      });
    }

    const idSet = new Set<string>(prev.activeIds);
    for (const rawId of input.ids || []) {
      if (rawId && rawId.trim()) {
        idSet.add(rawId.trim());
      }
    }

    return await this.saveSessionState(
      {
        goal: input.goal?.trim() || prev.goal,
        currentStage: input.stage.trim() || prev.currentStage,
        decisions: decisions.slice(-25),
        approvals: approvals.slice(-25),
        pendingItems: input.pendingItems !== undefined ? input.pendingItems : prev.pendingItems,
        nextStep: input.nextStep !== undefined ? input.nextStep : prev.nextStep,
        activeIds: [...idSet].slice(-30),
      },
      input.workspaceFolder
    );
  }

  public buildResumeBriefing(): string {
    const st = this.sessionState;
    if (!st || (!st.goal && !st.currentStage && st.decisions.length === 0 && st.pendingItems.length === 0)) {
      return '';
    }

    const lines: string[] = [
      '## Situational Resume Briefing (.ag/memory/session-state.json)',
      `Last updated: ${formatIsoDate(st.updatedAt)}`,
    ];
    if (st.goal) {
      lines.push(`- **Current Goal:** ${st.goal}`);
    }
    if (st.currentStage) {
      lines.push(`- **Current Stage:** ${st.currentStage}`);
    }
    if (st.decisions.length > 0) {
      lines.push('- **Decisions Taken:**');
      for (const d of st.decisions.slice(-6)) {
        lines.push(`  - ${d.summary} [source: ${d.source} @ ${formatIsoDate(d.recordedAt)}]`);
      }
    }
    if (st.approvals.length > 0) {
      lines.push('- **Approvals Recorded:**');
      for (const a of st.approvals.slice(-5)) {
        lines.push(`  - \`${a.toolName}\`: ${a.action} @ ${formatIsoDate(a.recordedAt)}`);
      }
    }
    if (st.pendingItems.length > 0) {
      lines.push('- **Pending Items:**');
      for (const p of st.pendingItems) {
        lines.push(`  - ${p}`);
      }
    }
    if (st.activeIds.length > 0) {
      lines.push(`- **Active IDs:** ${st.activeIds.join(', ')}`);
    }
    if (st.nextStep) {
      lines.push(`- **Next Step (confirm to continue):** ${st.nextStep}`);
    }
    return lines.join('\n');
  }

  public searchBeforeAsking(query: string): MemoryLookupResult {
    const tokens = String(query || '')
      .toLowerCase()
      .split(/[^a-z0-9_-]+/)
      .filter((tok) => tok.length >= 3 && !SEARCH_STOPWORDS.has(tok));

    const hits: ProjectMemoryEntry[] = [];
    for (const entry of this.listMemories()) {
      const hay = `${entry.key} ${entry.title} ${entry.content} ${(entry.tags || []).join(' ')}`.toLowerCase();
      if (tokens.length === 0 ? true : tokens.some((tok) => hay.includes(tok))) {
        hits.push(entry);
      }
    }

    const matchedDecisions: string[] = [];
    const st = this.sessionState;
    let stateMatched = false;
    if (st) {
      const stateHay = `${st.goal} ${st.currentStage} ${st.pendingItems.join(' ')} ${st.nextStep}`.toLowerCase();
      if (tokens.some((tok) => stateHay.includes(tok))) {
        stateMatched = true;
      }
      for (const d of st.decisions) {
        const dLower = d.summary.toLowerCase();
        if (tokens.length === 0 || stateMatched || tokens.some((tok) => dLower.includes(tok))) {
          matchedDecisions.push(`${d.summary} [${d.source} @ ${formatIsoDate(d.recordedAt)}]`);
        }
      }
    }

    const found = hits.length > 0 || matchedDecisions.length > 0 || stateMatched;
    const summaryParts: string[] = [];
    if (hits.length > 0) {
      summaryParts.push(
        `Memories: ${hits.slice(0, 3).map((h) => `${h.key}: ${h.content.slice(0, 100)}`).join(' | ')}`
      );
    }
    if (matchedDecisions.length > 0) {
      summaryParts.push(`Decisions: ${matchedDecisions.slice(0, 3).join(' | ')}`);
    }
    if (stateMatched && st) {
      summaryParts.push(`Session stage="${st.currentStage}", nextStep="${st.nextStep}"`);
    }

    return {
      found,
      hits,
      matchedDecisions,
      ...(stateMatched && st ? { stateMatch: { ...st } } : {}),
      summary: summaryParts.join('\n') || 'No matching prior decision found in .ag/memory.',
    };
  }

  public async clearAll(workspaceFolder?: string): Promise<void> {
    this.entries.clear();
    this.sessionState = undefined;
    await this.persist(workspaceFolder);
    await this.persistSessionState(workspaceFolder);
    this._onDidChangeMemory.fire();
    this.log('Cleared all persistent project memories and session state.');
  }

  public getAggregatedMemoryPrompt(maxChars = 4500): string {
    const resume = this.buildResumeBriefing();
    const list = this.listMemories();
    if (!resume && list.length === 0) {
      return '';
    }

    const lines: string[] = [
      '## Persistent Project Memory & Situational Awareness (.ag/memory/)',
      'Mandatory protocol: Check this memory and session state BEFORE asking the user about previously agreed goals, IDs, rules, or decisions.',
    ];
    if (resume) {
      lines.push('', resume);
    }

    let used = lines.join('\n').length;

    for (const entry of list) {
      const tagStr = entry.tags && entry.tags.length > 0 ? ` [tags: ${entry.tags.join(', ')}]` : '';
      const srcStr = entry.source
        ? ` [source: ${entry.source.actor} @ ${formatIsoDate(entry.source.recordedAt)}]`
        : '';
      const block = `\n- **[${entry.category}] ${entry.title} (\`${entry.key}\`)**${tagStr}${srcStr}: ${entry.content}`;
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
    const resume = this.buildResumeBriefing();
    const list = this.listMemories();
    if (list.length === 0 && !resume) {
      return `### Persistent Project Memory (0 entries)\n\nNo project memories saved in \`${MEMORY_DIR_REL}/\`. Use Agent mode (\`ag_saveMemory\`) to record architectural decisions or conventions.`;
    }

    const items = list
      .map((m) => {
        const src = m.source ? ` | ${m.source.actor} @ ${formatIsoDate(m.source.recordedAt)}` : '';
        const preview = m.content.length > 140 ? m.content.slice(0, 140) + '...' : m.content;
        return `- **${m.title}** (\`${m.key}\` | \`${m.category}\`${src}) — ${preview}`;
      })
      .join('\n');

    const head = resume ? `${resume}\n\n` : '';
    return `${head}### Persistent Project Memory (${list.length} entries in \`${MEMORY_DIR_REL}/\`)\n\n${items || '*No individual key/value memories yet.*'}`;
  }

  private async persistSessionState(workspaceFolder?: string): Promise<void> {
    const dirRes = resolveWorkspacePath(MEMORY_DIR_REL, workspaceFolder);
    const stateRes = resolveWorkspacePath(SESSION_STATE_REL, workspaceFolder);
    if (!dirRes || !stateRes) {
      return;
    }

    try {
      await vscode.workspace.fs.createDirectory(dirRes.uri);
      if (this.checkpointManager) {
        await this.checkpointManager.captureFileBeforeMutation(stateRes.relativePath);
      }
      const payload = JSON.stringify(this.sessionState || { cleared: true, updatedAt: Date.now() }, null, 2) + '\n';
      await vscode.workspace.fs.writeFile(stateRes.uri, new TextEncoder().encode(payload));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`Error persisting session state: ${msg}`);
    }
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
      if (m.source) {
        header.push(`- **Source:** ${m.source.actor} (${m.source.origin}) @ ${formatIsoDate(m.source.recordedAt)}`);
      }
      if (m.tags && m.tags.length > 0) {
        header.push(`- **Tags:** ${m.tags.join(', ')}`);
      }
      if (m.supersededHistory && m.supersededHistory.length > 0) {
        header.push(`- **History:** ${m.supersededHistory.length} previous version(s) preserved in JSON`);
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
