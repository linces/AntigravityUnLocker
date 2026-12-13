/**
 * AG Universal AI — Direct MCP Client Engine
 *
 * Connects directly to external Model Context Protocol (MCP) servers over stdio
 * via JSON-RPC 2.0. Discovers external tools and binds them dynamically into the ToolRegistry.
 */

import * as vscode from 'vscode';
import { spawn, execFile, execFileSync, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import type { ToolRegistry } from '../tools/tool-registry';
import type { ToolRiskLevel } from '../agent/approval';
import { loadPrivateProfile } from '../core/private-extensions';

const MCP_CLIENT_VERSION = '1.2.0';
const MAX_TELEMETRY_RECORDS = 200;

export interface MCPToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface MCPDiscoveredTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: MCPToolAnnotations;
}

export interface MCPServerConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  disabled?: boolean;
  transport?: 'stdio' | 'sse';
  url?: string;
  headers?: Record<string, string>;
  riskLevel?: ToolRiskLevel;
}

export interface MCPToolCatalogEntry {
  name: string;
  registeredName: string;
  riskLevel: ToolRiskLevel;
  description: string;
}

export interface MCPServerStatus {
  id: string;
  status: 'connected' | 'connecting' | 'disconnected' | 'error';
  toolCount: number;
  error?: string;
  lastHealthCheckAt?: number;
  quarantined?: boolean;
  restartAttempts?: number;
  tools?: MCPToolCatalogEntry[];
}

export interface McpCallTelemetryRecord {
  timestamp: number;
  serverId: string;
  toolName: string;
  registeredName: string;
  riskLevel: ToolRiskLevel;
  durationMs: number;
  resultBytes: number;
  ok: boolean;
  error?: string;
}

export interface MCPIntentSuggestion {
  serverId: string;
  toolName: string;
  registeredName: string;
  riskLevel: ToolRiskLevel;
  reason: string;
}

export interface IMCPServerInstance {
  id: string;
  status: MCPServerStatus['status'];
  tools: MCPDiscoveredTool[];
  lastError?: string;
  onUnexpectedExit?: (reason: string) => void;
  start(): Promise<void>;
  callTool(name: string, args: Record<string, unknown>): Promise<string>;
  dispose(): void;
}

const READ_TOOL_VERBS = /^(?:read|get|list|fetch|search|query|find|check|inspect|status|health|summary|overview|briefing|reports|metrics|analytics|audit|lookup|view|describe)\b|(?:_list|_get|_read|_summary|_overview|_health|_status|_search|_fetch|_reports|_queries|_pages|_schedule|_published|_history|_capabilities|_briefing)$/i;
const EXEC_TOOL_VERBS = /^(?:delete|remove|drop|kill|exec|run|deploy|billing|charge|publish|send|trigger|rollback|cancel|fail|command)|(?:_delete|_remove|_kill|_deploy|_publish|_send|_billing|_run|_exec|_cancel|_fail)$/i;
const WRITE_TOOL_VERBS = /^(?:create|write|update|edit|save|post|patch|put|set|claim|complete|release|heartbeat|proposal|upsert|add|mirror)|(?:_create|_write|_update|_edit|_save|_claim|_complete|_release|_heartbeat|_upsert|_add|_mirror|_record)$/i;

/**
 * Classify risk per individual MCP tool using annotations first, then semantic verb matching.
 */
export function classifyMcpToolRisk(
  toolName: string,
  description?: string,
  annotations?: MCPToolAnnotations,
  fallback?: ToolRiskLevel
): ToolRiskLevel {
  if (annotations?.destructiveHint === true) {
    return 'exec';
  }
  if (annotations?.readOnlyHint === true) {
    return 'read';
  }

  const desc = (description || '').trim();
  if (/^\[LEITURA\]/i.test(desc)) {
    return 'read';
  }

  const nameLower = String(toolName || '').trim().toLowerCase();
  if (EXEC_TOOL_VERBS.test(nameLower)) {
    return 'exec';
  }
  if (WRITE_TOOL_VERBS.test(nameLower)) {
    return 'write';
  }
  if (READ_TOOL_VERBS.test(nameLower)) {
    return 'read';
  }
  if (fallback) {
    return fallback;
  }
  return 'exec';
}

interface PendingRequest {
  resolve: (result: any) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

class MCPServerProcess implements IMCPServerInstance {
  private process: ChildProcess | undefined;
  private requestId = 0;
  private pendingRequests = new Map<number | string, PendingRequest>();
  private buffer = '';
  public status: MCPServerStatus['status'] = 'disconnected';
  public tools: MCPDiscoveredTool[] = [];
  public lastError?: string;
  public onUnexpectedExit?: (reason: string) => void;
  private intentionalDispose = false;

  constructor(
    public readonly id: string,
    public readonly config: MCPServerConfig,
    private readonly outputChannel: vscode.OutputChannel
  ) {}

  public async start(): Promise<void> {
    if (this.config.disabled) {
      this.status = 'disconnected';
      return;
    }

    if (!this.config.command) {
      throw new Error(`MCP stdio server "${this.id}" requires "command" parameter`);
    }

    this.intentionalDispose = false;
    this.status = 'connecting';
    this.log(`Starting MCP server "${this.id}": ${this.config.command} ${(this.config.args || []).join(' ')}`);

    try {
      const workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      const env = {
        ...process.env,
        ...(this.config.env || {}),
      };

      this.process = spawn(this.config.command, this.config.args || [], {
        cwd: workspaceFolder || process.cwd(),
        env,
        shell: process.platform === 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      this.process.stdout?.on('data', (data: Buffer) => {
        this.handleData(data.toString('utf-8'));
      });

      this.process.stderr?.on('data', (data: Buffer) => {
        const text = data.toString('utf-8').trim();
        if (text) {
          this.log(`[stderr] ${text}`);
        }
      });

      this.process.on('error', (err) => {
        this.status = 'error';
        this.lastError = err.message;
        this.log(`Process error: ${err.message}`);
      });

      this.process.on('exit', (code, signal) => {
        const wasConnected = this.status === 'connected';
        this.status = 'disconnected';
        this.log(`Process exited with code ${code}, signal ${signal}`);
        this.cleanupPending(new Error(`MCP server "${this.id}" exited (code ${code})`));
        if (wasConnected && !this.intentionalDispose && this.onUnexpectedExit) {
          this.onUnexpectedExit(`exited with code ${code} (${signal || 'none'})`);
        }
      });

      // 1. Initialize Handshake
      await this.sendRequest('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {
          tools: {},
          resources: {},
        },
        clientInfo: {
          name: 'ag-universal-ai-client',
          version: MCP_CLIENT_VERSION,
        },
      });

      // 2. Notify initialized
      this.sendNotification('notifications/initialized', {});

      // 3. Query available tools
      const toolsResponse = await this.sendRequest('tools/list', {});
      if (toolsResponse && Array.isArray(toolsResponse.tools)) {
        this.tools = toolsResponse.tools;
      }

      this.status = 'connected';
      this.log(`MCP server "${this.id}" connected! ${this.tools.length} tool(s) discovered.`);
    } catch (err: unknown) {
      this.status = 'error';
      this.lastError = err instanceof Error ? err.message : String(err);
      this.log(`Failed to start MCP server "${this.id}": ${this.lastError}`);
      throw err;
    }
  }

  public async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    const response = await this.sendRequest('tools/call', {
      name,
      arguments: args,
    });

    if (response && Array.isArray(response.content)) {
      return response.content
        .map((c: any) => (typeof c === 'string' ? c : c.text || JSON.stringify(c)))
        .join('\n');
    }

    if (typeof response === 'string') {
      return response;
    }

    return JSON.stringify(response);
  }

  public sendRequest(method: string, params: Record<string, unknown>): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!this.process || !this.process.stdin || this.process.killed) {
        return reject(new Error(`MCP server "${this.id}" is not running`));
      }

      const id = ++this.requestId;
      const message = {
        jsonrpc: '2.0',
        id,
        method,
        params,
      };

      const timer = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error(`MCP request "${method}" (id: ${id}) timed out after 30s`));
      }, 30000);

      this.pendingRequests.set(id, { resolve, reject, timer });

      const payload = JSON.stringify(message) + '\n';
      this.process.stdin.write(payload, 'utf-8', (err) => {
        if (err) {
          clearTimeout(timer);
          this.pendingRequests.delete(id);
          reject(err);
        }
      });
    });
  }

  public sendNotification(method: string, params: Record<string, unknown>): void {
    if (!this.process || !this.process.stdin || this.process.killed) {
      return;
    }

    const message = {
      jsonrpc: '2.0',
      method,
      params,
    };

    this.process.stdin.write(JSON.stringify(message) + '\n', 'utf-8');
  }

  private handleData(chunk: string): void {
    this.buffer += chunk;
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {continue;}

      try {
        const msg = JSON.parse(trimmed);
        if (msg.id !== undefined && this.pendingRequests.has(msg.id)) {
          const pending = this.pendingRequests.get(msg.id)!;
          clearTimeout(pending.timer);
          this.pendingRequests.delete(msg.id);

          if (msg.error) {
            pending.reject(new Error(msg.error.message || `JSON-RPC Error ${msg.error.code}`));
          } else {
            pending.resolve(msg.result);
          }
        }
      } catch {
        // Skip unparseable lines (logs or malformed output)
      }
    }
  }

  private cleanupPending(error: Error): void {
    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pendingRequests.clear();
  }

  public dispose(): void {
    this.intentionalDispose = true;
    this.cleanupPending(new Error('Server disposing'));
    if (this.process) {
      const child = this.process;
      if (process.platform === 'win32' && child.pid) {
        try {
          execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
            timeout: 3000,
            stdio: 'ignore',
          });
        } catch {
          try {
            execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => {});
          } catch {
            // ignore taskkill fallback failure
          }
        }
      }
      if (!child.killed) {
        try {
          child.kill();
        } catch {
          // ignore
        }
      }
      try {
        child.stdout?.removeAllListeners();
        child.stderr?.removeAllListeners();
        child.stdin?.destroy();
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref();
      } catch {
        // ignore stream cleanup failure
      }
      this.process = undefined;
    }
    this.status = 'disconnected';
  }

  private log(message: string): void {
    const timestamp = new Date().toISOString();
    this.outputChannel.appendLine(`[${timestamp}] [MCPClient:${this.id}] ${message}`);
  }
}

class MCPSSEServerProcess implements IMCPServerInstance {
  private requestId = 0;
  private pendingRequests = new Map<number | string, PendingRequest>();
  private abortController: AbortController | undefined;
  private messageEndpoint: string | undefined;
  public status: MCPServerStatus['status'] = 'disconnected';
  public tools: MCPDiscoveredTool[] = [];
  public lastError?: string;
  public onUnexpectedExit?: (reason: string) => void;

  constructor(
    public readonly id: string,
    public readonly config: MCPServerConfig,
    private readonly outputChannel: vscode.OutputChannel
  ) {}

  public async start(): Promise<void> {
    if (this.config.disabled) {
      this.status = 'disconnected';
      return;
    }

    this.status = 'connecting';

    try {
      if (!this.config.url) {
        throw new Error(`Remote MCP SSE server "${this.id}" requires "url" in config`);
      }

      this.log(`Connecting to remote MCP SSE server "${this.id}" at ${this.config.url}`);

      this.abortController = new AbortController();
      this.messageEndpoint = this.config.url;

      const headers: Record<string, string> = {
        Accept: 'text/event-stream',
        ...(this.config.headers || {}),
      };

      const response = await fetch(this.config.url, {
        method: 'GET',
        headers,
        signal: this.abortController.signal,
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`);
      }

      // Read SSE stream in background
      this.listenSSE(response);

      // 1. Initialize handshake
      await this.sendRequest('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {
          tools: {},
          resources: {},
        },
        clientInfo: {
          name: 'ag-universal-ai-client',
          version: MCP_CLIENT_VERSION,
        },
      });

      // 2. Notify initialized
      await this.sendNotification('notifications/initialized', {});

      // 3. Query tools
      const toolsResponse = await this.sendRequest('tools/list', {});
      if (toolsResponse && Array.isArray(toolsResponse.tools)) {
        this.tools = toolsResponse.tools;
      }

      this.status = 'connected';
      this.log(`Remote MCP server "${this.id}" connected via SSE! ${this.tools.length} tool(s) discovered.`);
    } catch (err: unknown) {
      this.status = 'error';
      this.lastError = err instanceof Error ? err.message : String(err);
      this.log(`Failed to connect to remote MCP server "${this.id}": ${this.lastError}`);
      throw err;
    }
  }

  private async listenSSE(response: Response): Promise<void> {
    if (!response.body) {return;}
    try {
      let buffer = '';
      const reader = response.body.getReader ? response.body.getReader() : null;

      if (reader) {
        const decoder = new TextDecoder();
        while (true) {
          const { done, value } = await reader.read();
          if (done) {break;}
          buffer += decoder.decode(value, { stream: true });
          buffer = this.processSSEBuffer(buffer);
        }
      } else if (Symbol.asyncIterator in response.body) {
        for await (const chunk of response.body as any) {
          buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf-8');
          buffer = this.processSSEBuffer(buffer);
        }
      }
    } catch (err: unknown) {
      if (this.status !== 'disconnected') {
        const msg = err instanceof Error ? err.message : String(err);
        this.log(`SSE stream error: ${msg}`);
      }
    }
  }

  private processSSEBuffer(buffer: string): string {
    const lines = buffer.split('\n');
    const remaining = lines.pop() || '';
    let currentEvent = 'message';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        currentEvent = 'message';
        continue;
      }

      if (trimmed.startsWith('event:')) {
        currentEvent = trimmed.slice(6).trim();
      } else if (trimmed.startsWith('data:')) {
        const data = trimmed.slice(5).trim();
        if (currentEvent === 'endpoint') {
          try {
            this.messageEndpoint = new URL(data, this.config.url).toString();
            this.log(`Endpoint updated to: ${this.messageEndpoint}`);
          } catch {
            this.messageEndpoint = data;
          }
        } else {
          this.handleJsonRpcMessage(data);
        }
      }
    }

    return remaining;
  }

  private handleJsonRpcMessage(raw: string): void {
    try {
      const msg = JSON.parse(raw);
      if (msg.id !== undefined && this.pendingRequests.has(msg.id)) {
        const pending = this.pendingRequests.get(msg.id)!;
        clearTimeout(pending.timer);
        this.pendingRequests.delete(msg.id);

        if (msg.error) {
          pending.reject(new Error(msg.error.message || `JSON-RPC Error ${msg.error.code}`));
        } else {
          pending.resolve(msg.result);
        }
      }
    } catch {
      // ignore non-json messages
    }
  }

  public async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    const response = await this.sendRequest('tools/call', {
      name,
      arguments: args,
    });

    if (response && Array.isArray(response.content)) {
      return response.content
        .map((c: any) => (typeof c === 'string' ? c : c.text || JSON.stringify(c)))
        .join('\n');
    }

    if (typeof response === 'string') {
      return response;
    }

    return JSON.stringify(response);
  }

  public async sendRequest(method: string, params: Record<string, unknown>): Promise<any> {
    const targetUrl = this.messageEndpoint || this.config.url!;
    const id = ++this.requestId;
    const body = {
      jsonrpc: '2.0',
      id,
      method,
      params,
    };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error(`Remote MCP request "${method}" (id: ${id}) timed out after 30s`));
      }, 30000);

      this.pendingRequests.set(id, { resolve, reject, timer });

      fetch(targetUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.config.headers || {}),
        },
        body: JSON.stringify(body),
        signal: this.abortController?.signal,
      })
        .then(async (res) => {
          if (!res.ok) {
            clearTimeout(timer);
            this.pendingRequests.delete(id);
            return reject(new Error(`HTTP POST ${res.status}: ${res.statusText}`));
          }
          const text = await res.text();
          if (text.trim()) {
            try {
              const parsed = JSON.parse(text);
              if (parsed.id === id) {
                clearTimeout(timer);
                this.pendingRequests.delete(id);
                if (parsed.error) {
                  return reject(new Error(parsed.error.message || `JSON-RPC Error ${parsed.error.code}`));
                }
                return resolve(parsed.result);
              }
            } catch {
              // Wait for SSE notification if response is not direct JSON-RPC
            }
          }
        })
        .catch((err) => {
          clearTimeout(timer);
          this.pendingRequests.delete(id);
          reject(err instanceof Error ? err : new Error(String(err)));
        });
    });
  }

  public async sendNotification(method: string, params: Record<string, unknown>): Promise<void> {
    const targetUrl = this.messageEndpoint || this.config.url!;
    const body = {
      jsonrpc: '2.0',
      method,
      params,
    };

    try {
      await fetch(targetUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.config.headers || {}),
        },
        body: JSON.stringify(body),
        signal: this.abortController?.signal,
      });
    } catch (e) {
      this.log(`Failed to send notification ${method}: ${e}`);
    }
  }

  private cleanupPending(error: Error): void {
    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pendingRequests.clear();
  }

  public dispose(): void {
    this.cleanupPending(new Error('Server disposing'));
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = undefined;
    }
    this.status = 'disconnected';
  }

  private log(message: string): void {
    const timestamp = new Date().toISOString();
    this.outputChannel.appendLine(`[${timestamp}] [MCPClientSSE:${this.id}] ${message}`);
  }
}

interface ServerRuntimeMeta {
  config: MCPServerConfig;
  lastHealthCheckAt?: number;
  quarantined: boolean;
  restartAttempts: number;
  catalog: MCPToolCatalogEntry[];
}

const INTENT_ROUTES: Array<{ reason: string; userRe: RegExp; toolRe: RegExp }> = [
  {
    reason: 'Consulta a repositorio, issue, PR ou arquivo no GitHub',
    userRe: /\b(?:github|repo|reposit[oó]rio|issue|issues|pull\s*request|pr\b|commit|branch)\b/i,
    toolRe: /(?:github|repo|issue|pull|commit|branch)/i,
  },
  {
    reason: 'Operacao ou leitura no control plane / orquestrador / fila de tarefas',
    userRe: /\b(?:control\s*plane|orchestrator|queue|tarefa|tasks?|metricas|metrics|orders|leads|catalogo|publicar|autopilot)\b/i,
    toolRe: /(?:control|orchestrator|task|metric|order|lead|media|social|briefing|capabilities|activity|proposal)/i,
  },
  {
    reason: 'Pesquisa web ou leitura de URL externa',
    userRe: /\b(?:pesquis|buscar?\s+na\s+web|web|google|internet|site|url|noticias)\b/i,
    toolRe: /(?:search|web|fetch|crawl|browse|url)/i,
  },
  {
    reason: 'Consulta em banco de dados ou SQL',
    userRe: /\b(?:banco\s+de\s+dados|sql|sqlite|postgres|mysql|tabela|query|tabela)\b/i,
    toolRe: /(?:sql|db|database|query|table|postgres|sqlite|mysql)/i,
  },
];

export class MCPClientManager implements vscode.Disposable {
  private servers = new Map<string, IMCPServerInstance>();
  private serverMeta = new Map<string, ServerRuntimeMeta>();
  private callTelemetry: McpCallTelemetryRecord[] = [];
  private disposables: vscode.Disposable[] = [];
  private outputChannel: vscode.OutputChannel;

  private readonly _onDidChangeStatus = new vscode.EventEmitter<MCPServerStatus[]>();
  public readonly onDidChangeStatus = this._onDidChangeStatus.event;

  private readonly _onDidCallMcpTool = new vscode.EventEmitter<McpCallTelemetryRecord>();
  public readonly onDidCallMcpTool = this._onDidCallMcpTool.event;

  constructor(
    private readonly toolRegistry: ToolRegistry,
    outputChannel: vscode.OutputChannel
  ) {
    this.outputChannel = outputChannel;
  }

  /**
   * Initialize and start all configured external MCP servers.
   */
  public async initialize(): Promise<void> {
    this.log('Initializing Direct MCP Client Engine...');
    await this.reloadServers();
  }

  /**
   * Reload configuration and re-bind all MCP servers.
   */
  public async reloadServers(): Promise<void> {
    this.disposeServers();

    const configs = this.loadConfigurations();
    const serverEntries = Object.entries(configs);

    this.log(`Loaded ${serverEntries.length} MCP server configuration(s).`);

    for (const [id, config] of serverEntries) {
      if (config.disabled) {continue;}

      const isSSE = config.transport === 'sse' || (Boolean(config.url) && !config.command);
      const server: IMCPServerInstance = isSSE
        ? new MCPSSEServerProcess(id, config, this.outputChannel)
        : new MCPServerProcess(id, config, this.outputChannel);

      await this.attachServerInstance(server, config);
    }
    this._onDidChangeStatus.fire(this.getServerStatuses());
  }

  /**
   * Bind and start an MCP server instance, classify per-tool risks, register telemetry, and attach recovery.
   */
  public async attachServerInstance(
    server: IMCPServerInstance,
    config: MCPServerConfig = {}
  ): Promise<void> {
    const id = server.id;
    const meta: ServerRuntimeMeta = {
      config,
      quarantined: false,
      restartAttempts: 0,
      catalog: [],
    };
    this.servers.set(id, server);
    this.serverMeta.set(id, meta);

    server.onUnexpectedExit = (reason) => {
      void this.handleServerFailure(id, reason);
    };

    try {
      await server.start();
      meta.lastHealthCheckAt = Date.now();
      this.registerServerTools(id, server, meta);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      server.status = 'error';
      server.lastError = msg;
      this.toolRegistry.unregisterDynamicTools(id);
      meta.catalog = [];
      this.log(`Failed to initialize MCP server "${id}": ${msg}`);
    }
  }

  private registerServerTools(
    id: string,
    server: IMCPServerInstance,
    meta: ServerRuntimeMeta
  ): void {
    this.toolRegistry.unregisterDynamicTools(id);
    const catalog: MCPToolCatalogEntry[] = [];

    for (const tool of server.tools) {
      const registeredName = `mcp_${id}_${tool.name}`;
      const description = `[MCP: ${id}] ${tool.description || tool.name}`;
      const parameters = (tool.inputSchema as Record<string, unknown>) || { type: 'object', properties: {} };
      const riskLevel = classifyMcpToolRisk(
        tool.name,
        tool.description,
        tool.annotations,
        meta.config.riskLevel
      );

      catalog.push({
        name: tool.name,
        registeredName,
        riskLevel,
        description: tool.description || tool.name,
      });

      const disposable = this.toolRegistry.registerDynamicTool(
        {
          type: 'function',
          function: {
            name: registeredName,
            description,
            parameters,
          },
        },
        async (args) => {
          const startedAt = Date.now();
          try {
            const output = await server.callTool(tool.name, args);
            meta.lastHealthCheckAt = Date.now();
            this.recordTelemetry({
              timestamp: Date.now(),
              serverId: id,
              toolName: tool.name,
              registeredName,
              riskLevel,
              durationMs: Date.now() - startedAt,
              resultBytes: Buffer.byteLength(output || '', 'utf-8'),
              ok: true,
            });
            return output;
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            this.recordTelemetry({
              timestamp: Date.now(),
              serverId: id,
              toolName: tool.name,
              registeredName,
              riskLevel,
              durationMs: Date.now() - startedAt,
              resultBytes: 0,
              ok: false,
              error: msg,
            });
            await this.handleServerFailure(id, msg);
            throw err;
          }
        },
        id,
        riskLevel
      );

      this.disposables.push(disposable);
    }

    meta.catalog = catalog;
  }

  /**
   * Unregister dead tools immediately, attempt 1 automatic restart, or quarantine on second failure.
   */
  public async handleServerFailure(id: string, reason: string): Promise<boolean> {
    const server = this.servers.get(id);
    const meta = this.serverMeta.get(id);
    if (!server || !meta) {
      return false;
    }

    // Remove dead tools immediately so they never pollute prompts
    this.toolRegistry.unregisterDynamicTools(id);
    meta.catalog = [];

    if (meta.quarantined) {
      return false;
    }

    if (meta.restartAttempts >= 1) {
      meta.quarantined = true;
      server.status = 'error';
      server.lastError = `Quarantined after failed restart: ${reason}`;
      this.log(`MCP server "${id}" quarantined: ${reason}`);
      vscode.window?.showWarningMessage?.(
        `AG AI MCP: Servidor "${id}" em quarentena apos falha (${reason}).`
      );
      this._onDidChangeStatus.fire(this.getServerStatuses());
      return false;
    }

    meta.restartAttempts++;
    this.log(`MCP server "${id}" failed (${reason}). Attempting automatic restart #1...`);
    try {
      await server.start();
      meta.lastHealthCheckAt = Date.now();
      this.registerServerTools(id, server, meta);
      this._onDidChangeStatus.fire(this.getServerStatuses());
      this.log(`MCP server "${id}" recovered automatically.`);
      return true;
    } catch (restartErr: unknown) {
      const rMsg = restartErr instanceof Error ? restartErr.message : String(restartErr);
      meta.quarantined = true;
      server.status = 'error';
      server.lastError = `Quarantined after restart error: ${rMsg}`;
      this.toolRegistry.unregisterDynamicTools(id);
      meta.catalog = [];
      this.log(`MCP server "${id}" quarantined after failed restart: ${rMsg}`);
      vscode.window?.showWarningMessage?.(
        `AG AI MCP: Servidor "${id}" em quarentena apos erro de reinicio (${rMsg}).`
      );
      this._onDidChangeStatus.fire(this.getServerStatuses());
      return false;
    }
  }

  private recordTelemetry(rec: McpCallTelemetryRecord): void {
    this.callTelemetry.push(rec);
    if (this.callTelemetry.length > MAX_TELEMETRY_RECORDS) {
      this.callTelemetry.splice(0, this.callTelemetry.length - MAX_TELEMETRY_RECORDS);
    }
    this._onDidCallMcpTool.fire(rec);
  }

  public getCallTelemetry(limit = 50): McpCallTelemetryRecord[] {
    const safeLimit = Math.max(1, Math.min(MAX_TELEMETRY_RECORDS, limit));
    return this.callTelemetry.slice(-safeLimit);
  }

  /**
   * Build live catalog of connected MCP servers, tools, risk, and health (dead tools excluded).
   */
  public getLiveCatalogSummary(): string {
    const statuses = this.getServerStatuses();
    if (statuses.length === 0) {
      return '';
    }

    const lines: string[] = ['## Live MCP Server & Tool Catalog'];
    for (const s of statuses) {
      const healthStr = s.lastHealthCheckAt
        ? new Date(s.lastHealthCheckAt).toISOString()
        : 'not-checked';
      if (s.quarantined || s.status !== 'connected') {
        lines.push(
          `- **${s.id}** [status=${s.status}${s.quarantined ? ' QUARANTINED' : ''}] (dead tools removed from prompt${s.error ? `: ${s.error}` : ''})`
        );
        continue;
      }
      lines.push(`- **${s.id}** [connected | ${s.toolCount} tool(s) | lastHealth=${healthStr}]`);
      for (const t of (s.tools || []).slice(0, 20)) {
        lines.push(`  - \`${t.registeredName}\` (risk=${t.riskLevel}): ${t.description}`);
      }
    }
    return lines.join('\n');
  }

  /**
   * Route natural-language external data intents to healthy connected MCP tools automatically.
   */
  public suggestToolsForIntent(userMessage: string): MCPIntentSuggestion[] {
    const msg = String(userMessage || '').trim();
    if (!msg) {
      return [];
    }

    const profileRoutes = (loadPrivateProfile(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath).customIntentRoutes || []).map((r) => ({
      reason: r.reason,
      userRe: new RegExp(r.userPattern, r.flags || 'i'),
      toolRe: new RegExp(r.toolPattern, r.flags || 'i'),
    }));
    const matchedRoutes = [...INTENT_ROUTES, ...profileRoutes].filter((r) => r.userRe.test(msg));
    if (matchedRoutes.length === 0) {
      return [];
    }

    const suggestions: MCPIntentSuggestion[] = [];
    const seen = new Set<string>();

    for (const s of this.getServerStatuses()) {
      if (s.status !== 'connected' || s.quarantined || !s.tools) {
        continue;
      }
      for (const tool of s.tools) {
        for (const route of matchedRoutes) {
          if (route.toolRe.test(`${s.id}_${tool.name} ${tool.description}`)) {
            if (!seen.has(tool.registeredName)) {
              seen.add(tool.registeredName);
              suggestions.push({
                serverId: s.id,
                toolName: tool.name,
                registeredName: tool.registeredName,
                riskLevel: tool.riskLevel,
                reason: route.reason,
              });
            }
          }
        }
      }
    }

    return suggestions.slice(0, 8);
  }

  /**
   * Load configurations from settings and .vscode/mcp.json
   */
  public loadConfigurations(): Record<string, MCPServerConfig> {
    const result: Record<string, MCPServerConfig> = {};

    // 1. VS Code Settings
    const config = vscode.workspace.getConfiguration('ag-universal-ai');
    const settingsServers = config.get<Record<string, MCPServerConfig>>('mcpServers', {});
    Object.assign(result, settingsServers);

    // 2. File: .vscode/mcp.json or .mcp.json across all workspace folders
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (workspaceFolders && workspaceFolders.length > 0) {
      for (const folder of workspaceFolders) {
        const root = folder.uri.fsPath;
        const filePaths = [
          path.join(root, '.vscode', 'mcp.json'),
          path.join(root, '.mcp.json'),
        ];

        for (const filePath of filePaths) {
          if (fs.existsSync(filePath)) {
            try {
              const raw = fs.readFileSync(filePath, 'utf-8');
              const parsed = JSON.parse(raw);
              const servers = parsed.mcpServers || parsed;
              if (typeof servers === 'object' && servers !== null) {
                Object.assign(result, servers);
                this.log(`Loaded MCP servers from ${folder.name}/${path.basename(filePath)}`);
              }
            } catch (e) {
              this.log(`Error reading ${filePath}: ${e}`);
            }
          }
        }
      }
    }

    return result;
  }

  /**
   * Get statuses of all active MCP servers.
   */
  public getServerStatuses(): MCPServerStatus[] {
    return [...this.servers.values()].map((s) => {
      const meta = this.serverMeta.get(s.id);
      const healthyTools = s.status === 'connected' && !meta?.quarantined ? meta?.catalog || [] : [];
      return {
        id: s.id,
        status: s.status,
        toolCount: healthyTools.length,
        error: s.lastError,
        lastHealthCheckAt: meta?.lastHealthCheckAt,
        quarantined: Boolean(meta?.quarantined),
        restartAttempts: meta?.restartAttempts || 0,
        tools: healthyTools,
      };
    });
  }

  private disposeServers(): void {
    for (const [id, server] of this.servers.entries()) {
      this.toolRegistry.unregisterDynamicTools(id);
      server.dispose();
    }
    this.servers.clear();
    this.serverMeta.clear();
  }

  private log(message: string): void {
    const timestamp = new Date().toISOString();
    this.outputChannel.appendLine(`[${timestamp}] [MCPClientManager] ${message}`);
  }

  public dispose(): void {
    this.disposeServers();
    this._onDidChangeStatus.dispose();
    this._onDidCallMcpTool.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
