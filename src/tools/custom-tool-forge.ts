/**
 * AG Universal AI — Custom Tool Forge
 *
 * Allows users and agents to declare, preview, register, test, hot-reload,
 * and delete workspace custom tools (`.ag/tools/*.tool.json`) supporting
 * shell, http, and node-script runtimes with strict parameter sanitization.
 */

import * as vscode from 'vscode';
import * as path from 'path';
import { exec, execFile } from 'child_process';
import type { ToolRiskLevel } from '../agent/approval';
import type { CheckpointManager } from '../agent/checkpoint-manager';
import type { ToolRegistry } from './tool-registry';
import { resolveWorkspacePath, toWorkspaceRelativePath } from './workspace-path';
import { assertSafeRemoteUrl } from './web-tools';

export type CustomToolRuntime = 'shell' | 'http' | 'node-script';

export interface CustomToolParamSpec {
  type: 'string' | 'number' | 'boolean';
  description: string;
  required?: boolean;
}

export interface CustomToolSpec {
  name: string;
  description: string;
  runtime: CustomToolRuntime;
  riskLevel: ToolRiskLevel;
  parameters: Record<string, CustomToolParamSpec>;
  commandTemplate?: string;
  cwd?: string;
  timeoutMs?: number;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  urlTemplate?: string;
  headers?: Record<string, string>;
  bodyTemplate?: string;
  scriptPath?: string;
  workspaceFolder?: string;
}

export interface LoadedCustomTool {
  spec: CustomToolSpec;
  filePath: string;
}

const CUSTOM_TOOL_NAME_REGEX = /^custom_[a-z][a-z0-9_]{1,48}$/;
const VALID_RISKS = new Set<ToolRiskLevel>(['read', 'write', 'destructive', 'exec', 'network']);
const VALID_RUNTIMES = new Set<CustomToolRuntime>(['shell', 'http', 'node-script']);
const SHELL_META_CHAR_REGEX = /[\r\n\0`$;|&><]/;
const MAX_SHELL_OUT = 8000;
const MAX_HTTP_OUT = 16000;

const DANGEROUS_SHELL_TEMPLATES = [
  'rm -rf /',
  'rm -rf *',
  'format c:',
  'del /s /q c:',
  'rmdir /s /q c:',
  'del /f /s /q',
  'mkfs',
  ':(){:|:&};:',
  'dd if=/dev/zero',
  'shutdown',
  'reboot',
  'halt',
  'init 0',
];

export function normalizeCustomToolName(
  rawName: string
): { ok: true; name: string } | { ok: false; error: string } {
  const cleaned = (rawName || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
  if (!cleaned) {
    return { ok: false, error: 'Custom tool name cannot be empty.' };
  }
  if (cleaned.startsWith('ag_')) {
    return { ok: false, error: 'Built-in "ag_" prefix is reserved and cannot be overridden.' };
  }
  const normalized = cleaned.startsWith('custom_') ? cleaned : `custom_${cleaned}`;
  if (!CUSTOM_TOOL_NAME_REGEX.test(normalized)) {
    return {
      ok: false,
      error: `Invalid tool name "${rawName}". Must match custom_<identifier> (lowercase letters, digits, underscores, 2-49 chars).`,
    };
  }
  return { ok: true, name: normalized };
}

export function validateCustomToolSpec(
  raw: unknown
): { valid: true; spec: CustomToolSpec } | { valid: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { valid: false, error: 'Custom tool specification must be a JSON object.' };
  }
  const obj = raw as Record<string, unknown>;

  const nameRes = normalizeCustomToolName(String(obj.name || ''));
  if (!nameRes.ok) {
    return { valid: false, error: nameRes.error };
  }

  const description = typeof obj.description === 'string' ? obj.description.trim() : '';
  if (!description) {
    return { valid: false, error: 'Custom tool "description" is required.' };
  }

  const runtime = obj.runtime as CustomToolRuntime;
  if (!VALID_RUNTIMES.has(runtime)) {
    return {
      valid: false,
      error: `Invalid runtime "${String(obj.runtime)}". Must be "shell", "http", or "node-script".`,
    };
  }

  const defaultRisk: ToolRiskLevel = runtime === 'http' ? 'network' : 'exec';
  const riskLevel = (obj.riskLevel ? String(obj.riskLevel) : defaultRisk) as ToolRiskLevel;
  if (!VALID_RISKS.has(riskLevel)) {
    return {
      valid: false,
      error: `Invalid riskLevel "${String(obj.riskLevel)}". Must be read, write, destructive, exec, or network.`,
    };
  }

  const rawParams =
    obj.parameters && typeof obj.parameters === 'object'
      ? (obj.parameters as Record<string, unknown>)
      : {};
  const parameters: Record<string, CustomToolParamSpec> = {};
  for (const [key, val] of Object.entries(rawParams)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      return { valid: false, error: `Invalid parameter identifier "${key}".` };
    }
    const pObj = (val && typeof val === 'object' ? val : {}) as Record<string, unknown>;
    const pType = pObj.type === 'number' || pObj.type === 'boolean' ? pObj.type : 'string';
    parameters[key] = {
      type: pType,
      description: typeof pObj.description === 'string' ? pObj.description : key,
      required: typeof pObj.required === 'boolean' ? pObj.required : undefined,
    };
  }

  const spec: CustomToolSpec = {
    name: nameRes.name,
    description,
    runtime,
    riskLevel,
    parameters,
    ...(typeof obj.cwd === 'string' && obj.cwd.trim() ? { cwd: obj.cwd.trim() } : {}),
    ...(typeof obj.timeoutMs === 'number' ? { timeoutMs: obj.timeoutMs } : {}),
    ...(typeof obj.workspaceFolder === 'string' && obj.workspaceFolder.trim()
      ? { workspaceFolder: obj.workspaceFolder.trim() }
      : {}),
  };

  if (runtime === 'shell') {
    const cmd = typeof obj.commandTemplate === 'string' ? obj.commandTemplate.trim() : '';
    if (!cmd) {
      return { valid: false, error: 'Runtime "shell" requires a non-empty "commandTemplate".' };
    }
    const lowerCmd = cmd.toLowerCase();
    if (DANGEROUS_SHELL_TEMPLATES.some((d) => lowerCmd.includes(d))) {
      return { valid: false, error: 'Command template contains blocked destructive shell patterns.' };
    }
    spec.commandTemplate = cmd;
  } else if (runtime === 'http') {
    const urlTpl = typeof obj.urlTemplate === 'string' ? obj.urlTemplate.trim() : '';
    if (!/^https?:\/\//i.test(urlTpl)) {
      return {
        valid: false,
        error: 'Runtime "http" requires "urlTemplate" starting with http:// or https://.',
      };
    }
    const method = (typeof obj.method === 'string' ? obj.method.toUpperCase() : 'GET') as NonNullable<
      CustomToolSpec['method']
    >;
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      return { valid: false, error: `Unsupported HTTP method "${method}".` };
    }
    spec.urlTemplate = urlTpl;
    spec.method = method;
    if (obj.headers && typeof obj.headers === 'object') {
      const headers: Record<string, string> = {};
      for (const [hk, hv] of Object.entries(obj.headers as Record<string, unknown>)) {
        headers[hk] = String(hv);
      }
      spec.headers = headers;
    }
    if (typeof obj.bodyTemplate === 'string') {
      spec.bodyTemplate = obj.bodyTemplate;
    }
  } else if (runtime === 'node-script') {
    const scriptPath = typeof obj.scriptPath === 'string' ? obj.scriptPath.trim() : '';
    if (!scriptPath) {
      return { valid: false, error: 'Runtime "node-script" requires a non-empty "scriptPath".' };
    }
    spec.scriptPath = scriptPath;
  }

  return { valid: true, spec };
}

export class CustomToolForge implements vscode.Disposable {
  private loadedTools = new Map<string, LoadedCustomTool>();
  private watcher?: vscode.FileSystemWatcher;
  private disposables: vscode.Disposable[] = [];
  private _onDidChangeTools = new vscode.EventEmitter<void>();
  public readonly onDidChangeTools = this._onDidChangeTools.event;

  constructor(
    private readonly toolRegistry: ToolRegistry,
    private readonly outputChannel: vscode.OutputChannel,
    private checkpointManager?: CheckpointManager
  ) {}

  public setCheckpointManager(manager: CheckpointManager): void {
    this.checkpointManager = manager;
  }

  /**
   * Load all workspace custom tools and attach live file-system hot-reload watcher.
   */
  public async initialize(): Promise<void> {
    await this.reloadTools();

    if (!this.watcher) {
      this.watcher = vscode.workspace.createFileSystemWatcher('**/.ag/tools/*.tool.json');
      this.disposables.push(
        this.watcher,
        this.watcher.onDidCreate(() => {
          this.reloadTools().catch(() => {});
        }),
        this.watcher.onDidChange(() => {
          this.reloadTools().catch(() => {});
        }),
        this.watcher.onDidDelete(() => {
          this.reloadTools().catch(() => {});
        })
      );
    }
  }

  /**
   * Reload all `.ag/tools/*.tool.json` definitions into ToolRegistry.
   */
  public async reloadTools(): Promise<LoadedCustomTool[]> {
    this.toolRegistry.unregisterDynamicTools('custom-forge');
    this.loadedTools.clear();

    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
      this._onDidChangeTools.fire();
      return [];
    }

    try {
      const uris = await vscode.workspace.findFiles(
        '.ag/tools/*.tool.json',
        '**/node_modules/**',
        100
      );

      for (const uri of uris) {
        try {
          const raw = await vscode.workspace.fs.readFile(uri);
          const parsed = JSON.parse(new TextDecoder().decode(raw));
          const checked = validateCustomToolSpec(parsed);
          if (!checked.valid) {
            this.log(`Skipping invalid custom tool ${uri.fsPath}: ${checked.error}`);
            continue;
          }

          const spec = checked.spec;
          const relPath = toWorkspaceRelativePath(uri);
          const def = this.toToolDefinition(spec);
          const d = this.toolRegistry.registerDynamicTool(
            def,
            (args) => this.executeCustomTool(spec, args),
            'custom-forge',
            spec.riskLevel
          );
          this.disposables.push(d);
          this.loadedTools.set(spec.name, { spec, filePath: relPath });
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          this.log(`Error loading custom tool manifest ${uri.fsPath}: ${msg}`);
        }
      }

      this.log(`Loaded ${this.loadedTools.size} custom tool(s) from .ag/tools/`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`Failed scanning custom tools: ${msg}`);
    }

    this._onDidChangeTools.fire();
    return this.getLoadedTools();
  }

  public getLoadedTools(): LoadedCustomTool[] {
    return Array.from(this.loadedTools.values());
  }

  /**
   * Build in-memory diff preview before creating or updating a custom tool manifest.
   */
  public async previewCreateCustomTool(
    input: Record<string, unknown>
  ): Promise<{ original: string; proposed: string; filePath: string; isNew: boolean } | { error: string }> {
    const checked = validateCustomToolSpec(input);
    if (!checked.valid) {
      return { error: checked.error };
    }

    const spec = checked.spec;
    const targetRel = `.ag/tools/${spec.name}.tool.json`;
    const resolved = resolveWorkspacePath(targetRel, spec.workspaceFolder);
    if (!resolved) {
      return { error: `Could not resolve "${targetRel}" inside active workspace.` };
    }

    const proposed = JSON.stringify(spec, null, 2) + '\n';
    let original = '';
    let isNew = true;
    try {
      const existing = await vscode.workspace.fs.readFile(resolved.uri);
      original = new TextDecoder().decode(existing);
      isNew = false;
    } catch {
      isNew = true;
    }

    return { original, proposed, filePath: resolved.relativePath, isNew };
  }

  /**
   * Create or update a workspace custom tool manifest (and optional node-script file).
   */
  public async createCustomTool(
    input: Record<string, unknown> & { scriptContent?: string }
  ): Promise<string> {
    const checked = validateCustomToolSpec(input);
    if (!checked.valid) {
      return `Error: ${checked.error}`;
    }

    const spec = checked.spec;
    const manifestRel = `.ag/tools/${spec.name}.tool.json`;
    const manifestRes = resolveWorkspacePath(manifestRel, spec.workspaceFolder);
    if (!manifestRes) {
      return `Error: Could not resolve "${manifestRel}" inside active workspace.`;
    }

    try {
      const dirRes = resolveWorkspacePath('.ag/tools', spec.workspaceFolder);
      if (dirRes) {
        await vscode.workspace.fs.createDirectory(dirRes.uri);
      }

      if (spec.runtime === 'node-script' && typeof input.scriptContent === 'string' && spec.scriptPath) {
        const scriptRes = resolveWorkspacePath(spec.scriptPath, spec.workspaceFolder);
        if (!scriptRes) {
          return `Error: scriptPath "${spec.scriptPath}" resolves outside workspace.`;
        }
        const scriptParent = path.posix.dirname(scriptRes.uri.fsPath.replace(/\\/g, '/'));
        try {
          await vscode.workspace.fs.createDirectory(vscode.Uri.file(scriptParent));
        } catch {
          // Directory already exists
        }
        if (this.checkpointManager) {
          await this.checkpointManager.captureFileBeforeMutation(scriptRes.relativePath);
        }
        await vscode.workspace.fs.writeFile(
          scriptRes.uri,
          new TextEncoder().encode(input.scriptContent)
        );
      }

      if (this.checkpointManager) {
        await this.checkpointManager.captureFileBeforeMutation(manifestRes.relativePath);
      }

      const content = JSON.stringify(spec, null, 2) + '\n';
      await vscode.workspace.fs.writeFile(
        manifestRes.uri,
        new TextEncoder().encode(content)
      );

      await this.reloadTools();

      return JSON.stringify(
        {
          status: 'created',
          name: spec.name,
          runtime: spec.runtime,
          riskLevel: spec.riskLevel,
          filePath: manifestRes.relativePath,
        },
        null,
        2
      );
    } catch (err: unknown) {
      return `Error creating custom tool: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /**
   * List currently loaded custom workspace tools.
   */
  public listCustomTools(): string {
    const tools = this.getLoadedTools().map((t) => ({
      name: t.spec.name,
      description: t.spec.description,
      runtime: t.spec.runtime,
      riskLevel: t.spec.riskLevel,
      filePath: t.filePath,
      parameters: t.spec.parameters,
    }));

    return JSON.stringify(tools, null, 2);
  }

  /**
   * Execute a loaded custom tool with sample arguments and return timed output.
   */
  public async testCustomTool(
    name: string,
    sampleArgs: Record<string, unknown> = {}
  ): Promise<string> {
    const norm = normalizeCustomToolName(name);
    if (!norm.ok) {
      return `Error: ${norm.error}`;
    }

    const entry = this.loadedTools.get(norm.name);
    if (!entry) {
      return `Error: Custom tool "${norm.name}" is not loaded. Run ag_listCustomTools to inspect available custom tools.`;
    }

    const started = Date.now();
    const output = await this.executeCustomTool(entry.spec, sampleArgs || {});
    const durationMs = Date.now() - started;
    const failed = output.startsWith('Error');

    return JSON.stringify(
      {
        name: entry.spec.name,
        status: failed ? 'failed' : 'passed',
        riskLevel: entry.spec.riskLevel,
        durationMs,
        output,
      },
      null,
      2
    );
  }

  /**
   * Delete a workspace custom tool manifest with Checkpoint preservation.
   */
  public async deleteCustomTool(
    name: string,
    workspaceFolder?: string
  ): Promise<string> {
    const norm = normalizeCustomToolName(name);
    if (!norm.ok) {
      return `Error: ${norm.error}`;
    }

    const existing = this.loadedTools.get(norm.name);
    const targetPath = existing?.filePath || `.ag/tools/${norm.name}.tool.json`;
    const resolved = resolveWorkspacePath(targetPath, workspaceFolder);
    if (!resolved) {
      return `Error: Could not resolve custom tool path "${targetPath}".`;
    }

    try {
      await vscode.workspace.fs.stat(resolved.uri);
      if (this.checkpointManager) {
        await this.checkpointManager.captureFileBeforeMutation(resolved.relativePath);
      }
      await vscode.workspace.fs.delete(resolved.uri, { recursive: false, useTrash: false });
      await this.reloadTools();
      return `Successfully deleted custom tool "${norm.name}" (${resolved.relativePath}).`;
    } catch (err: unknown) {
      return `Error deleting custom tool "${norm.name}": ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  public dispose(): void {
    this.toolRegistry.unregisterDynamicTools('custom-forge');
    this.loadedTools.clear();
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables = [];
    this._onDidChangeTools.dispose();
  }

  // ─── Private Execution Runtimes ───────────────────────────────────────────

  private toToolDefinition(spec: CustomToolSpec): {
    type: 'function';
    function: { name: string; description: string; parameters: Record<string, unknown> };
  } {
    const properties: Record<string, unknown> = {};
    const required: string[] = [];

    for (const [key, param] of Object.entries(spec.parameters || {})) {
      properties[key] = {
        type: param.type,
        description: param.description,
      };
      if (param.required) {
        required.push(key);
      }
    }

    return {
      type: 'function',
      function: {
        name: spec.name,
        description: `[Custom ${spec.runtime} | risk: ${spec.riskLevel}] ${spec.description}`,
        parameters: {
          type: 'object',
          properties,
          required,
        },
      },
    };
  }

  private async executeCustomTool(
    spec: CustomToolSpec,
    args: Record<string, unknown>
  ): Promise<string> {
    switch (spec.runtime) {
      case 'shell':
        return this.executeShellTool(spec, args);
      case 'http':
        return this.executeHttpTool(spec, args);
      case 'node-script':
        return this.executeNodeScriptTool(spec, args);
      default:
        return `Error: Unsupported runtime "${spec.runtime}".`;
    }
  }

  private interpolateTemplate(
    template: string,
    spec: CustomToolSpec,
    args: Record<string, unknown>,
    mode: 'shell' | 'url' | 'raw'
  ): { ok: true; value: string } | { ok: false; error: string } {
    for (const [paramName, paramSpec] of Object.entries(spec.parameters || {})) {
      if (paramSpec.required && (args[paramName] === undefined || args[paramName] === null)) {
        return { ok: false, error: `Missing required argument "${paramName}".` };
      }
    }

    let failure: string | undefined;
    const replaced = template.replace(/\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}/g, (_m, key: string) => {
      if (failure) {
        return '';
      }
      const rawVal = args[key];
      if (rawVal === undefined || rawVal === null) {
        return '';
      }
      const strVal = String(rawVal);

      if (mode === 'shell') {
        if (SHELL_META_CHAR_REGEX.test(strVal) || strVal.includes('$(')) {
          failure = `Parameter "${key}" contains disallowed control or shell metacharacters.`;
          return '';
        }
        return strVal;
      }

      if (mode === 'url') {
        return encodeURIComponent(strVal);
      }

      return strVal;
    });

    if (failure) {
      return { ok: false, error: failure };
    }
    return { ok: true, value: replaced };
  }

  private async executeShellTool(
    spec: CustomToolSpec,
    args: Record<string, unknown>
  ): Promise<string> {
    const resolvedCwd = resolveWorkspacePath(spec.cwd || '.', spec.workspaceFolder);
    if (!resolvedCwd) {
      return `Error: Custom tool working directory resolves outside active workspace.`;
    }

    const interp = this.interpolateTemplate(spec.commandTemplate || '', spec, args, 'shell');
    if (!interp.ok) {
      return `Error: ${interp.error}`;
    }

    const lower = interp.value.toLowerCase();
    if (DANGEROUS_SHELL_TEMPLATES.some((d) => lower.includes(d))) {
      return 'Error: Custom shell command blocked for safety.';
    }

    const timeout = Math.min(Math.max(1000, spec.timeoutMs || 30000), 120000);
    return new Promise((resolve) => {
      exec(
        interp.value,
        {
          cwd: resolvedCwd.uri.fsPath,
          timeout,
          maxBuffer: 1024 * 1024,
          shell: process.platform === 'win32' ? 'powershell.exe' : '/bin/bash',
        },
        (error, stdout, stderr) => {
          const out = [stdout, stderr].filter(Boolean).join('\n');
          const trimmed =
            out.length > MAX_SHELL_OUT ? out.slice(0, MAX_SHELL_OUT) + '\n... (truncated)' : out;
          if (error) {
            resolve(`Error (exit ${error.code || 1}): ${trimmed || error.message}`);
            return;
          }
          resolve(trimmed || '(no output, exit code 0)');
        }
      );
    });
  }

  private async executeHttpTool(
    spec: CustomToolSpec,
    args: Record<string, unknown>
  ): Promise<string> {
    const urlInterp = this.interpolateTemplate(spec.urlTemplate || '', spec, args, 'url');
    if (!urlInterp.ok) {
      return `Error: ${urlInterp.error}`;
    }
    if (!/^https?:\/\//i.test(urlInterp.value)) {
      return 'Error: Custom HTTP tool URL must start with http:// or https://.';
    }

    const allowPrivate = vscode.workspace
      .getConfiguration('ag-universal-ai')
      .get<boolean>('security.allowPrivateNetworkCustomTools', false);
    const ssrfCheck = await assertSafeRemoteUrl(urlInterp.value, { allowPrivate });
    if (!ssrfCheck.ok) {
      return `Error: ${ssrfCheck.error}`;
    }

    let body: string | undefined;
    if (spec.bodyTemplate) {
      const bodyInterp = this.interpolateTemplate(spec.bodyTemplate, spec, args, 'raw');
      if (!bodyInterp.ok) {
        return `Error: ${bodyInterp.error}`;
      }
      body = bodyInterp.value;
    }

    const timeout = Math.min(Math.max(1000, spec.timeoutMs || 15000), 30000);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);

    try {
      const res = await fetch(urlInterp.value, {
        method: spec.method || 'GET',
        headers: spec.headers,
        body: spec.method === 'GET' || !body ? undefined : body,
        signal: controller.signal,
      });
      const text = await res.text();
      const clipped =
        text.length > MAX_HTTP_OUT ? text.slice(0, MAX_HTTP_OUT) + '\n... (truncated)' : text;
      if (!res.ok) {
        return `Error HTTP ${res.status}: ${clipped}`;
      }
      return `HTTP ${res.status}:\n${clipped}`;
    } catch (err: unknown) {
      return `Error executing HTTP custom tool: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      clearTimeout(timer);
    }
  }

  private async executeNodeScriptTool(
    spec: CustomToolSpec,
    args: Record<string, unknown>
  ): Promise<string> {
    const resolved = resolveWorkspacePath(spec.scriptPath || '', spec.workspaceFolder);
    if (!resolved) {
      return `Error: Custom script path "${spec.scriptPath}" resolves outside active workspace.`;
    }

    const timeout = Math.min(Math.max(1000, spec.timeoutMs || 30000), 120000);
    return new Promise((resolve) => {
      execFile(
        process.execPath,
        [resolved.uri.fsPath],
        {
          cwd: resolved.folder.uri.fsPath,
          timeout,
          maxBuffer: 1024 * 1024,
          env: {
            ...process.env,
            AG_TOOL_ARGS: JSON.stringify(args || {}),
          },
        },
        (error, stdout, stderr) => {
          const out = [stdout, stderr].filter(Boolean).join('\n');
          const trimmed =
            out.length > MAX_SHELL_OUT ? out.slice(0, MAX_SHELL_OUT) + '\n... (truncated)' : out;
          if (error) {
            resolve(`Error (exit ${error.code || 1}): ${trimmed || error.message}`);
            return;
          }
          resolve(trimmed || '(script completed with exit code 0)');
        }
      );
    });
  }

  private log(message: string): void {
    this.outputChannel.appendLine(`[CustomToolForge] ${message}`);
  }
}
