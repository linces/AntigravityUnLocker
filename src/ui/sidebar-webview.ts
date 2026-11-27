/**
 * AG Universal AI — Sidebar Webview View Provider
 *
 * Uses VS Code nonce-based CSP for script execution.
 * All event handling via addEventListener (CSP compliant).
 */

import * as vscode from 'vscode';
import type { ProviderManager } from '../providers/provider-manager';
import type { SessionManager } from '../chat/session-manager';
import type { ToolRegistry } from '../tools/tool-registry';
import type { AgentEngine } from '../agent/engine';
import type { AgentPlanner } from '../agent/planner';
import { PersonaRegistry } from '../agent/personas';
import { getAllPresets, getPreset } from '../providers/provider-registry';
import { buildSystemPrompt, buildSlashCommandPrompt } from '../chat/prompt-builder';
import { AGDiffProvider } from './diff-provider';
import type { DomainRulesManager } from '../domains/domain-rules-manager';
import type { AgentMode, ToolApprovalRequest, ToolApprovalDecision } from '../agent/approval';
import type { CheckpointManager } from '../agent/checkpoint-manager';
import type { CustomToolForge } from '../tools/custom-tool-forge';
import type { PlanExecutor } from '../agent/executor';

export class AGSidebarWebviewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private view?: vscode.WebviewView;
  private disposables: vscode.Disposable[] = [];
  private domainRulesManager?: DomainRulesManager;
  private checkpointManager?: CheckpointManager;
  private customToolForge?: CustomToolForge;
  private planExecutor?: PlanExecutor;
  private pendingApprovals = new Map<string, (decision: ToolApprovalDecision) => void>();
  private sessionAutoApprove = false;
  private activeAbortController?: AbortController;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly providerManager: ProviderManager,
    private readonly sessionManager: SessionManager,
    private readonly toolRegistry: ToolRegistry,
    private readonly agentEngine: AgentEngine,
    private readonly agentPlanner: AgentPlanner,
    private readonly outputChannel: vscode.OutputChannel,
    domainRulesManager?: DomainRulesManager,
    checkpointManager?: CheckpointManager,
    customToolForge?: CustomToolForge,
    planExecutor?: PlanExecutor
  ) {
    this.domainRulesManager = domainRulesManager;
    this.checkpointManager = checkpointManager;
    this.customToolForge = customToolForge;
    this.planExecutor = planExecutor;
    this.disposables.push(
      this.providerManager.onDidChangeProvider(() => this.postStateUpdate()),
      this.providerManager.onDidHealModel((event) => {
        this.post({ type: 'modelHealed', event });
        this.postStateUpdate();
      }),
      this.sessionManager.onDidChangeSession(() => {
        this.sessionAutoApprove = false;
        this.cancelPendingApprovals('Session switched');
        this.postStateUpdate();
      }),
      this.sessionManager.onDidChangeSessionList(() => this.postStateUpdate())
    );
    if (this.checkpointManager) {
      this.disposables.push(
        this.checkpointManager.onDidChangeCheckpoints(() => this.postStateUpdate())
      );
    }
    if (this.customToolForge) {
      this.disposables.push(
        this.customToolForge.onDidChangeTools(() => this.postStateUpdate())
      );
    }
  }

  public setCheckpointManager(manager: CheckpointManager): void {
    this.checkpointManager = manager;
    this.disposables.push(
      manager.onDidChangeCheckpoints(() => this.postStateUpdate())
    );
  }

  public setCustomToolForge(forge: CustomToolForge): void {
    this.customToolForge = forge;
    this.disposables.push(
      forge.onDidChangeTools(() => this.postStateUpdate())
    );
    this.postStateUpdate();
  }

  public setPlanExecutor(executor: PlanExecutor): void {
    this.planExecutor = executor;
  }

  private cancelPendingApprovals(reason?: string, action: 'skip' | 'abort' = 'skip'): void {
    for (const resolve of this.pendingApprovals.values()) {
      resolve({ action, reason: reason || 'Operation cancelled' });
    }
    this.pendingApprovals.clear();
  }

  public setDomainRulesManager(manager: DomainRulesManager): void {
    this.domainRulesManager = manager;
    this.postStateUpdate();
  }

  public resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ): void {
    this.view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };

    webviewView.webview.html = this.getHtml(webviewView.webview);

    // Re-hydrate state when webview becomes visible
    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible) {
        this.postStateUpdate();
      }
    });

    webviewView.onDidDispose(() => {
      this.view = undefined;
    });

    webviewView.webview.onDidReceiveMessage(async (msg) => {
      this.log(`MSG IN: ${msg.type}`);
      try {
        switch (msg.type) {
          case 'ready':
            this.postStateUpdate();
            break;
          case 'switchProvider':
            await this.providerManager.setActiveProvider(msg.id);
            break;
          case 'switchModel':
            if (msg.model && this.providerManager.getActiveProviderId()) {
              await this.providerManager.setModel(this.providerManager.getActiveProviderId()!, msg.model);
            }
            break;
          case 'refreshModels': {
            const activeProviderId = this.providerManager.getActiveProviderId();
            if (activeProviderId) {
              await this.providerManager.refreshModels(activeProviderId);
              await this.postStateUpdate();
            }
            break;
          }
          case 'undoModelHeal': {
            const reverted = await this.providerManager.undoLastHeal();
            if (reverted) {
              await this.postStateUpdate();
              vscode.window.showInformationMessage('AG AI: Reverted to previous provider/model.');
            }
            break;
          }
          case 'auditModels': {
            await vscode.commands.executeCommand('ag-universal-ai.auditModels');
            await this.postStateUpdate();
            break;
          }
          case 'saveKey':
            await this.providerManager.setApiKey(msg.id, msg.key.trim());
            vscode.window.showInformationMessage(`API Key saved for ${msg.id}`);
            await this.postStateUpdate();
            break;
          case 'chat':
            await this.handleChat(msg.text, msg.slash, msg.images, msg.personaId);
            break;
          case 'plan':
            await this.handlePlan(msg.text, msg.personaId);
            break;
          case 'agent':
            await this.handleAgent(msg.text, msg.personaId);
            break;
          case 'abort':
            if (this.activeAbortController) {
              this.activeAbortController.abort();
              this.activeAbortController = undefined;
            }
            this.cancelPendingApprovals('Stopped by user', 'abort');
            this.post({ type: 'aborted' });
            break;
          case 'pickFile': {
            const uris = await vscode.window.showOpenDialog({
              canSelectMany: true,
              openLabel: 'Attach File to AG AI',
            });
            if (uris) {
              for (const uri of uris) {
                try {
                  const doc = await vscode.workspace.openTextDocument(uri);
                  const rel = vscode.workspace.asRelativePath(uri);
                  this.post({
                    type: 'fileAttached',
                    name: rel,
                    path: uri.fsPath,
                    content: doc.getText(),
                  });
                } catch (e) {
                  this.log(`Error reading attached file ${uri.fsPath}: ${e}`);
                }
              }
            }
            break;
          }
          case 'openFile': {
            try {
              let filePath = msg.path;
              let line = 0;
              const match = filePath.match(/#L(\d+)(?:-L\d+)?$/);
              if (match) {
                line = parseInt(match[1], 10);
                filePath = filePath.replace(/#L\d+(?:-L\d+)?$/, '');
              }
              const workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri;
              let uri: vscode.Uri;
              if (filePath.startsWith('file:///')) {
                uri = vscode.Uri.parse(filePath);
              } else if (filePath.includes(':\\') || filePath.startsWith('/')) {
                uri = vscode.Uri.file(filePath);
              } else if (workspaceFolder) {
                uri = vscode.Uri.joinPath(workspaceFolder, filePath);
              } else {
                uri = vscode.Uri.file(filePath);
              }
              const doc = await vscode.workspace.openTextDocument(uri);
              const editor = await vscode.window.showTextDocument(doc, { preview: true });
              if (line > 0) {
                const pos = new vscode.Position(line - 1, 0);
                editor.selection = new vscode.Selection(pos, pos);
                editor.revealRange(new vscode.Range(pos, pos));
              }
            } catch (err) {
              this.log(`Error opening file ${msg.path}: ${err}`);
            }
            break;
          }
          case 'switchSession':
            if (msg.id) {
              await this.sessionManager.setActiveSession(msg.id);
            }
            break;
          case 'newSession':
            this.sessionManager.createSession('New Chat', this.providerManager.getActiveProviderId());
            break;
          case 'deleteSession':
            await this.sessionManager.deleteSession(msg.id || this.sessionManager.getActiveSession().id);
            break;
          case 'clear':
            await this.sessionManager.clearActiveMessages();
            this.post({ type: 'cleared' });
            break;
          case 'dashboard':
            try {
              await vscode.commands.executeCommand('ag-universal-ai.showDashboard');
            } catch (dErr) {
              this.log(`Error launching dashboard: ${dErr}`);
              vscode.window.showErrorMessage(`AG AI Dashboard: ${dErr}`);
            }
            break;
          case 'toolApprovalResponse': {
            const { id, action, reason, autoApproveSession } = msg;
            if (autoApproveSession) {
              this.sessionAutoApprove = true;
              vscode.window.showInformationMessage('AG AI: Auto-approval enabled for the remainder of this session.');
            }
            const resolver = this.pendingApprovals.get(id);
            if (resolver) {
              this.pendingApprovals.delete(id);
              resolver({ action: action || 'skip', reason });
            }
            break;
          }
          case 'apply':
            this.applyCode(msg.code);
            break;
          case 'diff': {
            let targetPath = msg.path;
            if (!targetPath || !targetPath.trim()) {
              const ed = vscode.window.activeTextEditor;
              if (ed) {
                targetPath = vscode.workspace.asRelativePath(ed.document.uri);
              } else {
                targetPath = await vscode.window.showInputBox({
                  prompt: 'Enter workspace file path to compare with proposed code',
                  placeHolder: 'src/index.ts',
                });
              }
            }
            if (targetPath && targetPath.trim()) {
              const diffProvider = AGDiffProvider.getInstance();
              if (diffProvider) {
                await diffProvider.showDiff(targetPath.trim(), msg.code);
              }
            }
            break;
          }
          case 'saveFile': {
            let targetPath = msg.path;
            if (!targetPath || !targetPath.trim()) {
              targetPath = await vscode.window.showInputBox({
                prompt: 'Enter file path to create in workspace (e.g., "docs/output.md")',
                placeHolder: 'docs/output.md',
              });
            }
            if (targetPath) {
              const result = await this.toolRegistry.fileTools.writeFile(targetPath.trim(), msg.code);
              vscode.window.showInformationMessage(`AG AI: ${result}`);
              try {
                const uri = this.toolRegistry.fileTools.resolveUri(targetPath.trim());
                if (uri) {
                  const doc = await vscode.workspace.openTextDocument(uri);
                  await vscode.window.showTextDocument(doc, { preview: true });
                }
              } catch (e) {
                this.log(`Error opening newly created file: ${e}`);
              }
            }
            break;
          }
          case 'rollbackCheckpoint': {
            if (!this.checkpointManager) {
              vscode.window.showErrorMessage('AG AI: CheckpointManager is not initialized.');
              break;
            }
            const res = await this.checkpointManager.rollbackCheckpoint(msg.checkpointId);
            if (res.success) {
              vscode.window.showInformationMessage(
                `AG AI: Reverted ${res.restoredFiles.length} file(s) and removed ${res.deletedFiles.length} file(s).`
              );
              this.post({
                type: 'chunk',
                text: `\n\n**[Time-Travel Rollback]** Revertido com sucesso para o checkpoint \`${res.checkpointId}\`!\n- Arquivos restaurados: ${res.restoredFiles.length}\n- Arquivos criados removidos: ${res.deletedFiles.length}\n\n`,
              });
            } else {
              const errs = res.errors.map((e) => e.error).join('; ');
              vscode.window.showErrorMessage(`AG AI: Rollback error: ${errs}`);
            }
            break;
          }
          case 'inspectCheckpointDiff': {
            if (!this.checkpointManager) { break; }
            const diffs = await this.checkpointManager.getCheckpointDiff(msg.checkpointId);
            if (diffs.length === 0) {
              vscode.window.showInformationMessage('AG AI: No differences found between checkpoint and current disk state.');
              break;
            }
            const diffProvider = AGDiffProvider.getInstance();
            if (diffProvider) {
              if (diffs.length === 1) {
                await diffProvider.showCheckpointDiff(
                  diffs[0].filePath,
                  diffs[0].originalContent,
                  diffs[0].currentContent,
                  `AG AI Checkpoint: ${diffs[0].filePath} (Before -> After)`
                );
              } else {
                const pick = await vscode.window.showQuickPick(
                  diffs.map((d) => ({
                    label: `${d.status === 'added' ? '[+]' : d.status === 'deleted' ? '[-]' : '[M]'} ${d.filePath}`,
                    diff: d,
                  })),
                  { placeHolder: 'Select file to inspect diff against checkpoint' }
                );
                if (pick) {
                  await diffProvider.showCheckpointDiff(
                    pick.diff.filePath,
                    pick.diff.originalContent,
                    pick.diff.currentContent,
                    `AG AI Checkpoint: ${pick.diff.filePath} (Before -> After)`
                  );
                }
              }
            }
            break;
          }
        }
      } catch (err: unknown) {
        const m = err instanceof Error ? err.message : String(err);
        this.log(`ERROR handling ${msg.type}: ${m}`);
        this.post({ type: 'error', text: m });
      }
    });

    // Hydrate state immediately and schedule retries to eliminate Webview mounting race conditions
    this.postStateUpdate();
    setTimeout(() => this.postStateUpdate(), 300);
    setTimeout(() => this.postStateUpdate(), 1000);
  }

  // ── Chat Handler ──────────────────────────────────────────────────────────

  private async handleChat(text: string, slash?: string, images?: string[], personaId?: string): Promise<void> {
    try {
      let userContent: any = text;
      if (images && images.length > 0) {
        userContent = [
          { type: 'text', text },
          ...images.map(img => ({ type: 'image_url', image_url: { url: img } }))
        ];
      }
      const activeProvider = this.providerManager.getActiveProvider();
      await this.sessionManager.addMessage(
        'user',
        userContent,
        activeProvider?.id,
        activeProvider?.config.model
      );

      // Handle slash command /tools
      if (slash === 'tools' || text.trim().toLowerCase() === '/tools') {
        const customTools = this.customToolForge?.getLoadedTools() || [];
        const totalTools = this.toolRegistry.getToolDefinitions().length;
        const summary = customTools.length === 0
          ? `### Workspace Custom Tools (0 loaded | ${totalTools} total tools)\n\nNo custom tools found in \`.ag/tools/*.tool.json\`. Switch to **Agent** mode and ask AG AI to create one using \`ag_createCustomTool\`.`
          : `### Workspace Custom Tools (${customTools.length} loaded | ${totalTools} total tools)\n\n` +
            customTools.map((t) => `- \`${t.spec.name}\` [${t.spec.runtime} | risk: ${t.spec.riskLevel}] — ${t.spec.description} (\`${t.filePath}\`)`).join('\n');
        await this.sessionManager.addMessage(
          'assistant',
          summary,
          activeProvider?.id,
          activeProvider?.config.model
        );
        this.post({ type: 'done', text: summary });
        return;
      }

      // Handle slash command /rules or query
      if (slash === 'rules' || text.trim().toLowerCase() === '/rules') {
        const summary = this.domainRulesManager?.renderMarkdownSummary() ||
          'No active workspace rules detected.';
        await this.sessionManager.addMessage(
          'assistant',
          summary,
          activeProvider?.id,
          activeProvider?.config.model
        );
        this.post({ type: 'done', text: summary });
        return;
      }

      const provider = activeProvider;
      if (!provider) {
        this.post({ type: 'done', text: 'No provider active. Select one from the dropdown.' });
        return;
      }

      const preset = getPreset(provider.id);
      if (preset?.requiresApiKey && !provider.config.apiKey) {
        this.post({
          type: 'done',
          text: `**${provider.name}** requires an API key.\n\nClick the key icon on the toolbar below to enter your key, or use \`Ctrl+Shift+P\` -> **\`AG AI: Set API Key for Provider\`**.\n\n*Tip: You can also switch to **Ollama** or **LM Studio** for 100% free local offline inference without any key.*`
        });
        return;
      }

    // Determine active file for contextual rules
    const ed = vscode.window.activeTextEditor;
    const activeFile = ed ? vscode.workspace.asRelativePath(ed.document.uri) : undefined;
    const rulesPrompt = this.domainRulesManager?.getAggregatedRulesPrompt(activeFile);

    let sysPrompt = slash ? buildSlashCommandPrompt(slash, rulesPrompt) : buildSystemPrompt(rulesPrompt);
    if (personaId) {
      sysPrompt = PersonaRegistry.buildSystemPrompt(personaId, sysPrompt);
    }

    // Add editor context
    let ctx = '';
    if (ed) {
      const rel = vscode.workspace.asRelativePath(ed.document.uri);
      const sel = ed.document.getText(ed.selection);
      if (sel.trim()) {
        ctx += `\nFile: ${rel} (selection):\n\`\`\`${ed.document.languageId}\n${sel}\n\`\`\``;
      } else if (ed.document.getText().length < 20000) {
        ctx += `\nFile: ${rel}:\n\`\`\`${ed.document.languageId}\n${ed.document.getText()}\n\`\`\``;
      }
    }

    // Auto-detect folder / workspace analysis request or @workspace mention
    const lowerText = text.toLowerCase();
    const isWorkspaceRequest =
      lowerText.includes('@workspace') ||
      lowerText.includes('folder') ||
      lowerText.includes('pasta') ||
      lowerText.includes('projeto') ||
      lowerText.includes('diretório') ||
      lowerText.includes('diretorio') ||
      lowerText.includes('estrutura');

    if (isWorkspaceRequest) {
      try {
        const files = await vscode.workspace.findFiles(
          '**/*',
          '**/{node_modules,.git,dist,build,.vs,.vscode,vendor,out,coverage}/**',
          100
        );
        const relPaths = files.map((f) => vscode.workspace.asRelativePath(f)).sort();
        const wsName = vscode.workspace.workspaceFolders?.[0]?.name || 'Workspace';
        ctx += `\n\n[Active Workspace Directory Structure (${wsName}) - ${relPaths.length} files]:\n` +
          relPaths.map((p) => `- ${p}`).join('\n');
      } catch (e) {
        this.log(`Error scanning workspace structure: ${e}`);
      }
    }

    // Auto-detect project context files (contexto.md, notas.md, .ag/context.md, context.md, AGENTS.md)
    try {
      const contextFiles = await vscode.workspace.findFiles(
        '{contexto.md,notas.md,.ag/context.md,context.md,AGENTS.md}',
        '**/node_modules/**',
        5
      );
      for (const fileUri of contextFiles) {
        const doc = await vscode.workspace.openTextDocument(fileUri);
        const rel = vscode.workspace.asRelativePath(fileUri);
        ctx += `\n\n[Project Context File (${rel})]:\n${doc.getText()}`;
      }
    } catch (e) {
      this.log(`Error reading project context files: ${e}`);
    }

    const activeSession = this.sessionManager.getActiveSession();
    const sessionHistory = activeSession.messages;

    const msgs = [
      { role: 'system' as const, content: sysPrompt },
      ...sessionHistory.slice(-6).map(m => ({ role: m.role as any, content: Array.isArray(m.content) ? JSON.parse(JSON.stringify(m.content)) : m.content })),
    ];
    if (ctx && msgs.length > 0) {
      const lastMsg = msgs[msgs.length - 1];
      if (typeof lastMsg.content === 'string') {
        lastMsg.content += ctx;
      } else if (Array.isArray(lastMsg.content)) {
        const textPart = lastMsg.content.find((c: any) => c && c.type === 'text');
        if (textPart && typeof textPart.text === 'string') {
          textPart.text += ctx;
        } else {
          lastMsg.content.push({ type: 'text', text: ctx });
        }
      }
    }

    this.log(`Calling ${provider.name} (${provider.config.model})...`);

    if (this.activeAbortController) {
      this.activeAbortController.abort();
    }
    const runAbort = new AbortController();
    this.activeAbortController = runAbort;

    let full = '';
    try {
      const stream = this.providerManager.streamWithResilience(
        {
          model: provider.config.model,
          messages: msgs,
          temperature: 0.7,
          stream: true,
        },
        {
          signal: runAbort.signal,
          requireVision: Boolean(images && images.length > 0),
          onHeal: (event) => {
            this.post({ type: 'modelHealed', event });
            this.postStateUpdate();
          },
        }
      );

      for await (const chunk of stream) {
        if (runAbort.signal.aborted) {
          break;
        }
        full += chunk;
        this.post({ type: 'chunk', text: chunk });
      }
    } catch (err: unknown) {
      if (runAbort.signal.aborted) {
        const stopText = full ? `${full}\n\n*[Execução interrompida pelo usuário]*` : '*[Execução interrompida pelo usuário]*';
        await this.sessionManager.addMessage(
          'assistant',
          stopText,
          provider.id,
          provider.config.model
        );
        this.post({ type: 'aborted', text: stopText });
        return;
      }
      const rawMsg = err instanceof Error ? err.message : String(err);
      this.log(`Provider ${provider.id} failed after resilience: ${rawMsg}`);

      // Format clean, actionable user diagnostic message
      let formattedMsg = rawMsg;
      if (rawMsg.includes('401') || rawMsg.toLowerCase().includes('unauthorized') || rawMsg.toLowerCase().includes('api key')) {
        formattedMsg = `**Authentication Failed**: Invalid or missing API key for **${provider.name}**.\n\nPlease enter a valid API key in the key input bar below and click Save, or run command \`AG AI: Set API Key for Provider\`.`;
      } else if (rawMsg.includes('ECONNREFUSED') || rawMsg.toLowerCase().includes('fetch failed')) {
        formattedMsg = `**Connection Refused**: Could not reach **${provider.name}** at \`${provider.config.baseUrl}\`.\n\nMake sure the local server (e.g. Ollama / LM Studio) is running and accessible on your machine.`;
      } else if (rawMsg.includes('402') || rawMsg.toLowerCase().includes('credits') || rawMsg.toLowerCase().includes('payment required')) {
        formattedMsg = `**Credit / Token Limit Reached (402)**: ${rawMsg}\n\nTry selecting a \`:free\` model or adding credits on **${provider.name}**.`;
      } else if (rawMsg.includes('404') || rawMsg.includes('410') || rawMsg.toLowerCase().includes('not found') || rawMsg.toLowerCase().includes('deprecated')) {
        formattedMsg = `**Model Unavailable / Deprecated**: No live replacement succeeded on **${provider.name}**.\n\nRun \`AG AI: Audit & Heal Models\` or select another model/provider below.`;
      } else if (rawMsg.includes('400') && (rawMsg.toLowerCase().includes('reduce the length') || rawMsg.toLowerCase().includes('prompt-guard'))) {
        formattedMsg = `**Non-Chat Model Error**: The selected model \`${provider.config.model}\` does not support chat completion.\n\nPlease select a chat model from the dropdown.`;
      } else if (rawMsg.toLowerCase().includes('aborted') || rawMsg.toLowerCase().includes('não respondeu nos primeiros')) {
        formattedMsg = `**Timeout / Unresponsive Model**: ${rawMsg}\n\nThe provider queue may be saturated or the model is cold-starting. Try selecting a lighter or more stable model in the dropdown.`;
      }

      full = `[Error] ${provider.name}: ${formattedMsg}`;
    } finally {
      if (this.activeAbortController === runAbort) {
        this.activeAbortController = undefined;
      }
    }

    if (runAbort.signal.aborted) {
      const stopText = full ? `${full}\n\n*[Execução interrompida pelo usuário]*` : '*[Execução interrompida pelo usuário]*';
      await this.sessionManager.addMessage('assistant', stopText, provider.id, provider.config.model);
      this.post({ type: 'aborted', text: stopText });
      return;
    }

    const latestProvider = this.providerManager.getActiveProvider() || provider;
    if (full) {
      await this.sessionManager.addMessage(
        'assistant',
        full,
        latestProvider.id,
        latestProvider.config.model
      );
    }
    this.post({ type: 'done', text: full });
    } catch (topErr: unknown) {
      const msg = topErr instanceof Error ? topErr.message : String(topErr);
      this.log(`Critical error in handleChat: ${msg}`);
      this.post({ type: 'done', text: `[Error] Request error: ${msg}` });
    }
  }

  private async handlePlan(goal: string, personaId?: string): Promise<void> {
    const startTime = Date.now();
    const activeProvider = this.providerManager.getActiveProvider();
    const providerId = activeProvider ? activeProvider.id : 'plan';
    const model = activeProvider ? activeProvider.config.model : 'planner';
    const persona = PersonaRegistry.get(personaId || 'planner') || PersonaRegistry.getDefault();

    await this.sessionManager.addMessage('user', goal, activeProvider?.id, activeProvider?.config.model);

    if (!activeProvider) {
      this.post({ type: 'done', text: 'No provider active. Select one from the dropdown.' });
      return;
    }

    if (this.activeAbortController) {
      this.activeAbortController.abort();
    }
    const runAbort = new AbortController();
    this.activeAbortController = runAbort;

    try {
      let streamedLog = `**[Plan Mode — Read-Only | ${persona.name}]** *Inspecting workspace (mutating tools blocked)...*\n\n`;
      this.post({ type: 'chunk', text: streamedLog });

      const activeEd = vscode.window.activeTextEditor;
      const activeFile = activeEd ? vscode.workspace.asRelativePath(activeEd.document.uri) : undefined;
      const rulesPrompt = this.domainRulesManager?.getAggregatedRulesPrompt(activeFile);

      let planSystemPrompt = `You are AG Universal AI Operating in Strict READ-ONLY PLAN MODE (${persona.name}).
Goal: ${goal}

Instructions:
- Use only read-only workspace, search, LSP, and Git inspection tools to gather verified facts.
- Do NOT attempt to write, modify, delete files, or run commands.
- Produce a clear, structured, step-by-step implementation plan with exact file paths, symbols, and verification steps.`;

      if (rulesPrompt && rulesPrompt.trim()) {
        planSystemPrompt += '\n\n' + rulesPrompt.trim();
      }

      const emitPlanChunk = (chunk: string): void => {
        streamedLog += chunk;
        this.post({ type: 'chunk', text: chunk });
      };

      const result = await this.agentEngine.run(
        goal,
        planSystemPrompt,
        emitPlanChunk,
        undefined,
        persona.id,
        {
          mode: 'plan',
          approvalPolicy: 'always',
          alwaysApproveReadOnly: true,
          signal: runAbort.signal,
        }
      );

      this.providerManager.recordMetric({
        providerId,
        model,
        isStream: true,
        promptTokens: Math.ceil(goal.length / 4),
        completionTokens: Math.ceil(result.response.length / 4),
        latencyMs: Date.now() - startTime,
        status: 'success',
      });
      const hasStreamLog = streamedLog.trim().length > 0;
      const persistedOutput = hasStreamLog ? streamedLog : result.response;
      await this.sessionManager.addMessage('assistant', persistedOutput, providerId, model);
      if (result.aborted || runAbort.signal.aborted) {
        this.post({ type: 'aborted', text: result.response, preserveStream: hasStreamLog });
      } else {
        this.post({ type: 'done', text: result.response, preserveStream: hasStreamLog });
      }
    } catch (err: unknown) {
      if (runAbort.signal.aborted) {
        this.post({ type: 'aborted' });
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`Plan error: ${msg}`);
      this.providerManager.recordMetric({
        providerId,
        model,
        isStream: true,
        promptTokens: Math.ceil(goal.length / 4),
        completionTokens: 0,
        latencyMs: Date.now() - startTime,
        status: 'error',
        errorMessage: msg,
      });
      this.post({ type: 'error', text: msg });
    } finally {
      if (this.activeAbortController === runAbort) {
        this.activeAbortController = undefined;
      }
    }
  }

  private async handleAgent(goal: string, personaId?: string): Promise<void> {
    const startTime = Date.now();
    const activeProvider = this.providerManager.getActiveProvider();
    const providerId = activeProvider ? activeProvider.id : 'agent';
    const model = activeProvider ? activeProvider.config.model : 'agent-loop';
    const persona = PersonaRegistry.get(personaId || 'supervisor') || PersonaRegistry.getDefault();

    await this.sessionManager.addMessage('user', goal, activeProvider?.id, activeProvider?.config.model);

    if (this.activeAbortController) {
      this.activeAbortController.abort();
    }
    const runAbort = new AbortController();
    this.activeAbortController = runAbort;

    try {
      let streamedLog = `**[${persona.name} — ${persona.title}]** *Formulating execution plan...*\n\n`;
      this.post({ type: 'chunk', text: streamedLog });
      const plan = await this.agentPlanner.createPlan(goal);

      const planSummary = plan.steps
        .map((s) => `• Step ${s.id}: ${s.description}`)
        .join('\n');

      const activeEd = vscode.window.activeTextEditor;
      const activeFile = activeEd ? vscode.workspace.asRelativePath(activeEd.document.uri) : undefined;
      const rulesPrompt = this.domainRulesManager?.getAggregatedRulesPrompt(activeFile);

      let agentSystemPrompt = `You are AG Universal AI Autonomous Agent operating under the ${persona.name} persona (${persona.title}).
Goal: ${goal}
High-level Strategy: ${plan.rationale}
Planned Steps:
${planSummary}

Execute the planned steps systematically using available tools. Be concise, verify edits, and output a clear summary when finished.`;

      if (rulesPrompt && rulesPrompt.trim()) {
        agentSystemPrompt += '\n\n' + rulesPrompt.trim();
      }

      const runOptions = {
        mode: 'agent' as const,
        signal: runAbort.signal,
        approvalPolicy: this.sessionAutoApprove ? ('always' as const) : undefined,
        onToolApproval: async (req: ToolApprovalRequest): Promise<ToolApprovalDecision> => {
          if (runAbort.signal.aborted) {
            return { action: 'abort', reason: 'Stopped by user' };
          }
          if (this.sessionAutoApprove) {
            return { action: 'allow' };
          }

          return new Promise<ToolApprovalDecision>((resolve) => {
            this.pendingApprovals.set(req.id, resolve);
            this.post({
              type: 'toolApprovalRequest',
              id: req.id,
              toolName: req.toolName,
              riskLevel: req.riskLevel || 'exec',
              args: req.args,
              filePath: req.filePath,
              summary: req.summary,
              hasDiff: Boolean(req.diff),
              proposedContent: req.diff?.proposedContent,
            });
          });
        },
      };

      const emitAgentChunk = (chunk: string): void => {
        streamedLog += chunk;
        this.post({ type: 'chunk', text: chunk });
      };

      let result;
      if (this.planExecutor) {
        const execOut = await this.planExecutor.executePlan(
          plan,
          this.agentEngine,
          agentSystemPrompt,
          emitAgentChunk,
          undefined,
          persona.id,
          runOptions
        );
        result = execOut.result;
        if (!result.aborted && !runAbort.signal.aborted && result.response) {
          emitAgentChunk(`\n\n---\n${result.response}`);
        }
      } else {
        const planDisplay = `### Execution Plan (${plan.steps.length} steps)\n*Strategy: ${plan.rationale}*\n\n` +
          plan.steps.map((s) => `• **Step ${s.id}:** ${s.description}`).join('\n') +
          `\n\n---\n*Persona **${persona.name}** executing tasks...*\n\n`;
        emitAgentChunk(planDisplay);
        result = await this.agentEngine.run(
          goal,
          agentSystemPrompt,
          emitAgentChunk,
          undefined,
          persona.id,
          runOptions
        );
      }

      const latencyMs = Date.now() - startTime;
      const totalChars = result.response.length;
      this.providerManager.recordMetric({
        providerId,
        model,
        isStream: true,
        promptTokens: Math.ceil(goal.length / 4),
        completionTokens: Math.ceil(totalChars / 4),
        latencyMs,
        status: 'success',
      });
      const hasStreamLog = streamedLog.trim().length > 0;
      const persistedOutput = hasStreamLog ? streamedLog : result.response;
      await this.sessionManager.addMessage(
        'assistant',
        persistedOutput,
        providerId,
        model
      );
      if (result.aborted || runAbort.signal.aborted) {
        this.post({ type: 'aborted', text: result.response, preserveStream: hasStreamLog });
      } else {
        this.post({ type: 'done', text: result.response, preserveStream: hasStreamLog });
      }

      if (result.checkpointId) {
        this.post({
          type: 'checkpointBanner',
          id: result.checkpointId,
          label: goal.slice(0, 50),
        });
      }
    } catch (err: unknown) {
      if (runAbort.signal.aborted) {
        this.post({ type: 'aborted' });
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`Agent error: ${msg}`);
      this.providerManager.recordMetric({
        providerId,
        model,
        isStream: true,
        promptTokens: Math.ceil(goal.length / 4),
        completionTokens: 0,
        latencyMs: Date.now() - startTime,
        status: 'error',
        errorMessage: msg,
      });
      this.post({ type: 'error', text: msg });
    } finally {
      if (this.activeAbortController === runAbort) {
        this.activeAbortController = undefined;
      }
    }
  }

  private applyCode(code: string): void {
    const ed = vscode.window.activeTextEditor;
    if (!ed) { vscode.window.showWarningMessage('No active editor'); return; }
    ed.edit(b => {
      if (!ed.selection.isEmpty) { b.replace(ed.selection, code); }
      else { b.insert(ed.selection.active, code); }
    });
    vscode.window.showInformationMessage('Code applied!');
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private stateSeq = 0;

  public async postStateUpdate(): Promise<void> {
    const currentSeq = ++this.stateSeq;
    const ap = this.providerManager.getActiveProvider();
    const activeId = this.providerManager.getActiveProviderId() || 'ollama-local';
    const presets = getAllPresets().map(p => ({
      id: p.id,
      name: p.name + (p.isLocal ? ' (Local)' : ''),
      local: p.isLocal,
      needsKey: p.requiresApiKey,
    }));

    const activeSession = this.sessionManager.getActiveSession();
    const sessions = this.sessionManager.getSessions().map(s => ({
      id: s.id,
      title: s.title,
      messageCount: s.messages.length,
    }));

    // 1. Post immediate state update with cached models (optimistic UI)
    const cachedModels = this.providerManager.getCachedModels(activeId);
    const initialModels = Array.from(new Set([
      ...(ap?.config.model ? [ap.config.model] : []),
      ...cachedModels.map(m => m.id),
    ]));
    const buildModelMeta = (list: typeof cachedModels) => {
      const meta: Record<string, { status?: string; isFree?: boolean; supportsReasoning?: boolean }> = {};
      for (const m of list) {
        meta[m.id] = {
          status: m.lifecycleStatus,
          isFree: m.isFree,
          supportsReasoning: m.supportsReasoning,
        };
      }
      return meta;
    };
    const ruleCount = this.domainRulesManager?.getRuleSummary().totalRules || 0;
    const customToolCount = this.customToolForge?.getLoadedTools().length || 0;
    const defaultMode = vscode.workspace
      .getConfiguration('ag-universal-ai')
      .get<AgentMode>('agent.defaultMode', 'ask');
    const cachedSource = this.providerManager.getModelDiscoverySource(activeId);
    this.post({
      type: 'state',
      activeId,
      activeSessionId: activeSession.id,
      sessions,
      history: activeSession.messages,
      active: ap ? { id: ap.id, name: ap.name, model: ap.config.model, url: ap.config.baseUrl, hasKey: !!ap.config.apiKey } : null,
      models: initialModels,
      modelMeta: buildModelMeta(cachedModels),
      modelSource: cachedSource || 'preset-fallback',
      providers: presets,
      ruleCount,
      customToolCount,
      defaultMode,
    });

    if (!ap) { return; }

    // 2. Live discovery fetch (async, non-blocking)
    let models: string[] = [];
    let liveModelInfos: typeof cachedModels = [];
    let modelSource = 'preset-fallback';
    try {
      const modelInfos = await this.providerManager.listModels(ap.id);
      liveModelInfos = modelInfos;
      models = modelInfos.map((m) => m.id);
      modelSource = this.providerManager.getModelDiscoverySource(ap.id) || 'live';
    } catch {
      models = [];
    }

    if (models.length === 0) {
      models = initialModels;
      liveModelInfos = cachedModels;
    }

    // 3. Stale check: Drop if a newer state update was triggered
    if (currentSeq !== this.stateSeq) {
      return;
    }

    if (ap.config.model && !models.includes(ap.config.model)) {
      models.unshift(ap.config.model);
    }

    this.post({
      type: 'state',
      activeId,
      activeSessionId: activeSession.id,
      sessions,
      history: activeSession.messages,
      active: { id: ap.id, name: ap.name, model: ap.config.model, url: ap.config.baseUrl, hasKey: !!ap.config.apiKey },
      models,
      modelMeta: buildModelMeta(liveModelInfos),
      modelSource,
      providers: presets,
      ruleCount,
      customToolCount,
      defaultMode,
    });
  }

  private post(msg: any): void {
    if (this.view) {
      try {
        this.view.webview.postMessage(msg);
      } catch {
        // ignore if webview is disposed
      }
    }
  }

  private log(m: string): void {
    this.outputChannel.appendLine(`[Sidebar] ${m}`);
  }

  public dispose(): void {
    this.disposables.forEach(d => d.dispose());
  }

  // ── HTML Generation ───────────────────────────────────────────────────────

  private getNonce(): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let r = '';
    for (let i = 0; i < 32; i++) { r += chars.charAt(Math.floor(Math.random() * chars.length)); }
    return r;
  }

  private getHtml(webview: vscode.Webview): string {
    const nonce = this.getNonce();
    const csp = webview.cspSource;

    const activeId = this.providerManager.getActiveProviderId() || 'groq';
    const opts = getAllPresets().map(p =>
      '<option value="' + p.id + '"' + (p.id === activeId ? ' selected' : '') + '>' +
      (p.id === activeId ? '[Active] ' : '') + p.name + (p.isLocal ? ' (Local)' : '') +
      '</option>'
    ).join('');

    const sessions = this.sessionManager.getSessions();
    const activeSession = this.sessionManager.getActiveSession();
    const sessionOpts = sessions.map(s =>
      '<option value="' + s.id + '"' + (s.id === activeSession.id ? ' selected' : '') + '>' +
      (s.title || 'Chat Session') + (s.messages.length ? ' (' + s.messages.length + ')' : '') +
      '</option>'
    ).join('');

    const ap = this.providerManager.getActiveProvider();
    const activeModel = ap?.config.model || '';
    const modelOpts = activeModel ? `<option value="${activeModel}" selected>${activeModel}</option>` : '';

    return '<!DOCTYPE html>\n<html lang="en">\n<head>\n' +
      '<meta charset="UTF-8">\n' +
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src ' + csp + ' https: data: blob:; font-src ' + csp + ' https: data:; style-src ' + csp + ' \'unsafe-inline\'; script-src ' + csp + ' \'nonce-' + nonce + '\'; connect-src ' + csp + ' https: http: ws: wss:;">\n' +
      '<meta name="viewport" content="width=device-width, initial-scale=1.0">\n' +
      '<style>\n' + this.getCss() + '\n</style>\n' +
      '</head>\n<body>\n' +
      '<div id="agWebviewStatus" style="font-size: 10px; color: #ff5555; background: rgba(255,0,0,0.15); padding: 4px 8px; display: none; text-align: center; border-bottom: 1px solid rgba(255,0,0,0.3);"></div>\n' +
      this.getBody(opts, sessionOpts, modelOpts, activeModel) +
      '\n<script nonce="' + nonce + '">\n' + this.getScript() + '\n</script>\n' +
      '</body>\n</html>';
  }

  private getCss(): string {
    return `
      :root {
        --bg: var(--vscode-sideBar-background, #18181a);
        --fg: var(--vscode-sideBar-foreground, #cccccc);
        --border: var(--vscode-widget-border, rgba(255, 255, 255, 0.08));
        --card-bg: var(--vscode-input-background, #222225);
        --card-border: rgba(255, 255, 255, 0.12);
        --accent: var(--vscode-button-background, #007acc);
        --accent-hover: var(--vscode-button-hoverBackground, #1177bb);
        --input-fg: var(--vscode-input-foreground, #dddddd);
        --pill-bg: rgba(255, 255, 255, 0.06);
        --pill-hover: rgba(255, 255, 255, 0.12);
        --pill-active: #04395e;
        --pill-active-border: #007acc;
      }
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body { font-family: var(--vscode-font-family, system-ui, sans-serif); font-size: 15px; color: var(--fg); background: var(--bg); display: flex; flex-direction: column; height: 100vh; overflow: hidden; }

      .hdr { padding: 8px 12px; border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; flex-shrink: 0; background: var(--bg); }
      .hdr-row { display: flex; align-items: center; justify-content: space-between; width: 100%; }
      .brand { font-weight: 700; font-size: 11px; letter-spacing: 0.5px; color: #ffffff; display: flex; align-items: center; gap: 6px; }
      .badge { font-size: 8px; padding: 2px 6px; border-radius: 10px; background: rgba(76,175,80,.2); color: #4caf50; font-weight: 700; }
      .hdr-btns { display: flex; gap: 4px; }
      .ibtn { background: transparent; border: 1px solid var(--border); color: var(--fg); padding: 4px 8px; border-radius: 4px; cursor: pointer; font-size: 12px; transition: background 0.15s ease; }
      .ibtn:hover { background: rgba(255,255,255,.1); }

      #chat { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
      .msg { padding: 10px 12px; border-radius: 8px; line-height: 1.45; font-size: 12px; word-wrap: break-word; animation: fi .15s ease; }
      @keyframes fi { from { opacity: 0; transform: translateY(3px); } to { opacity: 1; transform: translateY(0); } }
      .msg.user { background: rgba(0,122,204,.18); border: 1px solid rgba(0,122,204,.35); align-self: flex-end; max-width: 88%; border-bottom-right-radius: 2px; }
      .msg.assistant { background: rgba(255,255,255,.04); border: 1px solid var(--border); align-self: flex-start; max-width: 96%; border-bottom-left-radius: 2px; }
      pre { background: #0d0d0d; border: 1px solid #2a2a2a; border-radius: 6px; padding: 10px; margin: 8px 0; overflow-x: auto; }
      .code-hdr { display: flex; justify-content: space-between; align-items: center; background: #1e1e1e; padding: 4px 8px; border-top-left-radius: 6px; border-top-right-radius: 6px; font-size: 10px; color: #aaa; border-bottom: 1px solid #2a2a2a; font-family: monospace; }
      .stepper-step { background: rgba(0,122,204,0.1); border-left: 3px solid var(--accent); padding: 4px 8px; margin: 4px 0; border-radius: 4px; font-size: 11px; }
      code { font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; }
      .cbtn { background: #222; border: 1px solid #444; color: #ccc; padding: 3px 8px; border-radius: 4px; font-size: 10px; cursor: pointer; display: inline-block; }
      .cbtn:hover { background: var(--accent); color: #fff; }

      .checkpoint-card { background: rgba(0, 122, 204, 0.08); border: 1px solid rgba(0, 122, 204, 0.3); border-radius: 8px; padding: 8px 12px; margin: 6px 0; display: flex; flex-direction: column; gap: 8px; animation: fi .2s ease; }
      .ckpt-hdr { display: flex; justify-content: space-between; align-items: center; font-size: 11px; }
      .ckpt-hdr code { background: rgba(0,0,0,0.3); padding: 2px 6px; border-radius: 4px; font-size: 10px; }
      .ckpt-label { font-size: 10px; color: var(--fg); opacity: 0.8; max-width: 50%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .ckpt-actions { display: flex; gap: 6px; }
      .btn-ckpt { padding: 4px 10px; border-radius: 4px; font-size: 11px; cursor: pointer; border: 1px solid transparent; font-weight: 500; transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease; }
      .btn-ckpt-rollback { background: #5a1e1e; border-color: #8b2e2e; color: #ffcccc; }
      .btn-ckpt-rollback:hover { background: #7a2828; color: #ffffff; }
      .btn-ckpt-diff { background: #1e3a5a; border-color: #2e5a8b; color: #cce5ff; }
      .btn-ckpt-diff:hover { background: #284f7a; color: #ffffff; }

      .input-card { margin: 8px 10px 10px 10px; background: var(--card-bg); border: 1px solid var(--card-border); border-radius: 10px; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; flex-shrink: 0; box-shadow: 0 4px 16px rgba(0,0,0,0.25); transition: border-color 0.15s ease; }
      .input-card:focus-within { border-color: var(--accent); }

      .chips { display: flex; gap: 4px; overflow-x: auto; padding-bottom: 4px; scrollbar-width: none; }
      .chips::-webkit-scrollbar { display: none; }
      .chip { white-space: nowrap; background: var(--pill-bg); border: 1px solid var(--border); color: var(--fg); padding: 2px 7px; border-radius: 12px; font-size: 10px; cursor: pointer; font-weight: 500; transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease; }
      .chip:hover { background: var(--accent); color: #ffffff; border-color: var(--accent); }

      textarea { width: 100%; background: transparent; color: var(--input-fg); border: none; font-size: 12px; resize: none; min-height: 48px; max-height: 140px; font-family: inherit; outline: none; line-height: 1.4; }

      .card-toolbar { display: flex; align-items: center; justify-content: space-between; padding-top: 6px; border-top: 1px solid rgba(255,255,255,0.06); gap: 6px; }
      .tb-left { display: flex; align-items: center; gap: 6px; flex: 1; min-width: 0; overflow-x: auto; scrollbar-width: none; }
      .tb-left::-webkit-scrollbar { display: none; }

      .pill { display: inline-flex; align-items: center; gap: 4px; background: var(--pill-bg); border: 1px solid var(--border); color: var(--fg); padding: 3px 8px; border-radius: 14px; font-size: 11px; cursor: pointer; user-select: none; transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease; white-space: nowrap; }
      .pill:hover { background: var(--pill-hover); border-color: rgba(255,255,255,0.2); }
      .pill.active { background: var(--pill-active); border-color: var(--pill-active-border); color: #ffffff; font-weight: 600; }

      .pill-select { display: inline-flex; align-items: center; gap: 4px; background: var(--pill-bg); border: 1px solid var(--border); padding: 2px 8px; border-radius: 14px; font-size: 11px; position: relative; max-width: 170px; }
      .pill-select:hover { background: var(--pill-hover); border-color: rgba(255,255,255,0.2); }
      .pill-select select { background: transparent; color: var(--fg); border: none; font-size: 11px; outline: none; cursor: pointer; width: 100%; text-overflow: ellipsis; }

      .keybar { display: none; align-items: center; gap: 4px; background: rgba(255,193,7,0.1); border: 1px solid rgba(255,193,7,0.3); padding: 2px 6px; border-radius: 12px; }
      .keybar input { background: transparent; border: none; color: #fff; font-size: 10px; outline: none; width: 90px; }

      .send-pill { background: var(--accent); color: #ffffff; border: none; border-radius: 14px; padding: 4px 12px; cursor: pointer; font-weight: 600; font-size: 11px; display: inline-flex; align-items: center; gap: 4px; transition: background 0.15s ease; flex-shrink: 0; }
      .send-pill:hover { background: var(--accent-hover); }

      .attachment-bar { display: flex; gap: 6px; flex-wrap: wrap; padding: 4px 0; border-bottom: 1px solid rgba(255,255,255,0.06); }
      .file-pill { display: inline-flex; align-items: center; gap: 4px; background: rgba(0,122,204,0.2); border: 1px solid rgba(0,122,204,0.4); color: #fff; padding: 2px 8px; border-radius: 12px; font-size: 11px; }
      .file-pill-remove { cursor: pointer; color: #aaa; margin-left: 2px; }
      .file-pill-remove:hover { color: #ff5555; }
      .img-thumb-preview { position: relative; display: inline-block; width: 44px; height: 44px; border-radius: 6px; overflow: hidden; border: 1px solid var(--accent); }
      .img-thumb-preview img { width: 100%; height: 100%; object-fit: cover; }
      a.file-link { color: var(--accent); text-decoration: underline; cursor: pointer; }

      .think-box { background: #111827; border: 1px solid #1f2937; border-left: 3px solid #0284c7; border-radius: 6px; padding: 6px 10px; margin: 6px 0; font-size: 11px; }
      .think-summary { cursor: pointer; color: #38bdf8; font-weight: 600; user-select: none; outline: none; display: flex; align-items: center; gap: 4px; }
      .think-summary:hover { color: #7dd3fc; }
      .think-content { margin-top: 6px; color: #94a3b8; font-style: italic; white-space: pre-wrap; line-height: 1.4; max-height: 220px; overflow-y: auto; padding-top: 4px; border-top: 1px dashed #334155; }

      .approval-card { background: rgba(30, 30, 35, 0.95); border: 1px solid rgba(255, 193, 7, 0.4); border-left: 4px solid #ffc107; border-radius: 8px; padding: 10px 12px; margin: 8px 0; display: flex; flex-direction: column; gap: 8px; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3); animation: fi .2s ease; }
      .approval-hdr { display: flex; align-items: center; justify-content: space-between; font-weight: 600; font-size: 11px; color: #ffc107; }
      .approval-badge { background: rgba(255, 193, 7, 0.15); border: 1px solid rgba(255, 193, 7, 0.3); padding: 2px 6px; border-radius: 4px; font-family: monospace; color: #ffd54f; font-size: 10px; }
      .approval-summary { font-size: 11px; color: var(--fg); line-height: 1.4; word-break: break-word; }
      .approval-path { font-size: 10px; color: #888; font-family: monospace; }
      .approval-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding-top: 4px; border-top: 1px solid rgba(255, 255, 255, 0.06); }
      .btn-appr { padding: 4px 10px; border-radius: 4px; font-size: 11px; font-weight: 600; cursor: pointer; border: none; display: inline-flex; align-items: center; gap: 4px; transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease; }
      .btn-appr-allow { background: #2e7d32; color: #ffffff; }
      .btn-appr-allow:hover { background: #388e3c; }
      .btn-appr-diff { background: rgba(0, 122, 204, 0.2); border: 1px solid rgba(0, 122, 204, 0.4); color: #9cdcfe; }
      .btn-appr-diff:hover { background: rgba(0, 122, 204, 0.4); color: #ffffff; }
      .btn-appr-skip { background: rgba(255, 255, 255, 0.08); border: 1px solid rgba(255, 255, 255, 0.15); color: #cccccc; }
      .btn-appr-skip:hover { background: rgba(255, 255, 255, 0.15); color: #ffffff; }
      .approval-auto { display: inline-flex; align-items: center; gap: 4px; font-size: 10px; color: #888; cursor: pointer; margin-left: auto; }
      .approval-auto input { cursor: pointer; }
      .approval-resolved { opacity: 0.7; border-left-color: #4caf50; }
      .approval-resolved .approval-actions { display: none; }
      .approval-status-tag { font-size: 10px; font-weight: 600; padding: 2px 6px; border-radius: 4px; }
      .approval-status-tag.approved { background: rgba(76, 175, 80, 0.2); color: #81c784; }
      .approval-status-tag.skipped { background: rgba(255, 152, 0, 0.2); color: #ffb74d; }

      .heal-banner { background: #18202c; border: 1px solid #0284c7; border-left: 4px solid #0284c7; border-radius: 8px; padding: 8px 12px; margin: 6px 0; display: flex; flex-direction: column; gap: 6px; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25); animation: fi .2s ease; }
      .heal-hdr { display: flex; justify-content: space-between; align-items: center; font-size: 11px; font-weight: 600; color: #7dd3fc; }
      .heal-detail { font-size: 11px; color: var(--fg); line-height: 1.4; }
      .heal-actions { display: flex; gap: 6px; align-items: center; }
      .btn-undo-heal { background: #1e293b; border: 1px solid #334155; color: #e2e8f0; padding: 3px 9px; border-radius: 4px; font-size: 10px; font-weight: 600; cursor: pointer; transition: background-color 0.15s ease, border-color 0.15s ease; }
      .btn-undo-heal:hover { background: #334155; border-color: #475569; }

      .mode-switch { display: inline-flex; align-items: center; background: #18202c; border: 1px solid var(--border); border-radius: 14px; padding: 2px; gap: 2px; flex-shrink: 0; }
      .mode-btn { background: transparent; border: none; color: var(--fg); opacity: 0.78; padding: 2px 8px; border-radius: 12px; font-size: 10px; font-weight: 600; cursor: pointer; transition: background-color 0.15s ease, color 0.15s ease, opacity 0.15s ease; }
      .mode-btn:hover { opacity: 1; background: rgba(255, 255, 255, 0.08); }
      .mode-btn.active { background: #0284c7; color: #ffffff; opacity: 1; }

      .risk-badge { padding: 2px 6px; border-radius: 4px; font-family: monospace; font-size: 9px; font-weight: 700; letter-spacing: 0.4px; border: 1px solid transparent; }
      .risk-read { background: #14281d; border-color: #166534; color: #86efac; }
      .risk-write { background: #172554; border-color: #1d4ed8; color: #93c5fd; }
      .risk-destructive { background: #450a0a; border-color: #b91c1c; color: #fca5a5; }
      .risk-exec { background: #451a03; border-color: #b45309; color: #fcd34d; }
      .risk-network { background: #0c4a6e; border-color: #0284c7; color: #7dd3fc; }

      .stop-pill { background: #7f1d1d; color: #ffffff; border: 1px solid #b91c1c; border-radius: 14px; padding: 4px 12px; cursor: pointer; font-weight: 600; font-size: 11px; display: none; align-items: center; gap: 4px; transition: background-color 0.15s ease, border-color 0.15s ease; flex-shrink: 0; }
      .stop-pill:hover { background: #991b1b; border-color: #dc2626; }
    `;
  }

  private getBody(optionsHtml: string, sessionOpts: string, modelOpts: string, activeModel: string): string {
    return `
  <div class="hdr">
    <div class="hdr-row">
      <span class="brand"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle"><rect x="3" y="11" width="18" height="10" rx="2"/><circle cx="12" cy="5" r="2"/><path d="M12 7v4"/><line x1="8" y1="16" x2="8" y2="16"/><line x1="16" y1="16" x2="16" y2="16"/></svg> AG AI</span>
      <div class="session-bar" style="display: flex; align-items: center; gap: 4px; flex: 1; max-width: 170px; margin: 0 4px;">
        <select id="selSession" class="hdr-select" title="Switch Chat Session" style="background: var(--card-bg); color: var(--fg); border: 1px solid var(--border); border-radius: 4px; font-size: 11px; padding: 2px 4px; width: 100%; text-overflow: ellipsis; outline: none; cursor: pointer;">
          ${sessionOpts || '<option value="">New Chat</option>'}
        </select>
        <button type="button" class="ibtn" id="btnNewSession" title="New Chat Session"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg></button>
        <button type="button" class="ibtn" id="btnDelSession" title="Delete Session"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6"/></svg></button>
      </div>
      <div class="hdr-btns">
        <span class="badge" id="ruleBadge" style="background: #1e293b; color: #94a3b8; border: 1px solid #334155; font-size: 9px; cursor: pointer; padding: 2px 6px; display: none;" title="Active Workspace Rules & Domains">Rules</span>
        <span class="badge" id="customToolsBadge" style="background: #18202c; color: #7dd3fc; border: 1px solid #0284c7; font-size: 9px; cursor: pointer; padding: 2px 6px; display: none;" title="Loaded Workspace Custom Tools (.ag/tools/*.tool.json)">Tools</span>
        <button type="button" class="ibtn" id="btnClear" title="Clear Messages"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg></button>
        <button type="button" class="ibtn" id="btnDash" title="Dashboard"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg></button>
      </div>
    </div>
  </div>

  <div id="chat">
    <div class="msg assistant">Welcome to <b>AG Universal AI</b>! Describe what to build or ask AI.</div>
  </div>

  <div class="input-card">
    <div class="chips" id="chips">
      <span class="chip" data-c="@workspace ">@workspace</span>
      <span class="chip" data-c="/rules ">/rules</span>
      <span class="chip" data-c="/tools ">/tools</span>
      <span class="chip" data-c="@supervisor ">@supervisor</span>
      <span class="chip" data-c="@coder ">@coder</span>
      <span class="chip" data-c="@security ">@security</span>
      <span class="chip" data-c="/explain ">/explain</span>
      <span class="chip" data-c="/refactor ">/refactor</span>
      <span class="chip" data-c="/review ">/review</span>
    </div>

    <div id="attachmentBar" class="attachment-bar" style="display: none;"></div>

    <textarea id="inp" placeholder="Describe what to build..."></textarea>

    <div class="card-toolbar">
      <div class="tb-left">
        <button type="button" class="ibtn" id="btnAttachFile" title="Attach File"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg></button>
        <button type="button" class="ibtn" id="btnToggleKey" title="API Key Settings"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="5.5"/><path d="M12 11l9-9M17 2l4 4M15 4l2 2"/></svg></button>
        <div class="mode-switch" id="modeSwitch" title="Execution Mode: Ask (chat), Plan (read-only tools), Agent (full tools)">
          <button type="button" class="mode-btn active" data-mode="ask" title="Ask: Chat Q&A">Ask</button>
          <button type="button" class="mode-btn" data-mode="plan" title="Plan: Read-only inspection and implementation planning">Plan</button>
          <button type="button" class="mode-btn" data-mode="agent" title="Agent: Full autonomous tools with diff approval">Agent</button>
        </div>
        <div class="pill-select" id="personaSelectWrap" title="Active Persona (SynAI Swarm)">
          <select id="selPersona">
            <option value="supervisor" selected>Supervisor</option>
            <option value="planner">Planner</option>
            <option value="coder">Coder</option>
            <option value="security">Security</option>
            <option value="reviewer">Reviewer</option>
          </select>
        </div>
        <div class="pill-select" title="Active AI Provider">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
          <select id="selProv">${optionsHtml}</select>
        </div>
        <div class="pill-select" id="modelSelectWrap" style="${activeModel ? 'display: inline-flex;' : 'display: none;'}" title="Active Model">
          <select id="selModel">${modelOpts}</select>
          <button type="button" class="ibtn" id="btnRefreshModels" title="Auto-discover models from provider API" style="padding: 1px 4px; font-size: 10px; margin-left: 2px; border: none; background: transparent; cursor: pointer;"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg></button>
        </div>
        <div class="keybar" id="keybar">
          <input type="password" id="keyIn" placeholder="API Key..." />
          <span id="btnSaveKey" style="cursor:pointer;" title="Save Key"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></span>
        </div>
      </div>
      <button type="button" id="btnSend" class="send-pill">Send <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg></button>
      <button type="button" id="btnStop" class="stop-pill" title="Stop active execution">Stop</button>
    </div>
  </div>`;
  }

  private getScript(): string {
    return `
(function(){
  // ─── Global Error Trap - Must be first in IIFE ──────
  window.onerror = function(msg, url, line, col, error) {
    console.error('[AG Webview Script Error]', msg, line, col, error);
    var st = document.getElementById('agWebviewStatus');
    if (st) {
      st.style.display = 'block';
      st.innerHTML = 'Webview Script Error: ' + esc(String(msg)) + ' (line ' + line + ')';
    }
  };

  // ─── VS Code API Capture - Single Instance ───────────
  if (typeof window.__agVscApi === 'undefined' || !window.__agVscApi) {
    try {
      if (typeof acquireVsCodeApi === 'function') {
        window.__agVscApi = acquireVsCodeApi();
      }
    } catch (err) {
      console.warn('[AG Webview] acquireVsCodeApi warning:', err);
    }
  }

  function getVsc() {
    return window.__agVscApi || null;
  }

  // ─── Core Helpers ────────────────────────────────────
  function esc(s){
    if(!s) return '';
    if(typeof s !== 'string') s = String(s);
    return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#039;');
  }

  function md(s){
    if(!s) return '';
    if(typeof s !== 'string'){
      if(Array.isArray(s)){
        s = s.map(function(c){
          if(typeof c === 'string') return c;
          return (c && typeof c === 'object' && c.text) ? c.text : '';
        }).join(' ');
      } else {
        s = String(s);
      }
    }

    var thinkBlocks = [];
    var thinkRegex = new RegExp('<think>([\\\\s\\\\S]*?)(?:<\\/think>|$)', 'g');
    var sClean = s.replace(thinkRegex, function(fullMatch, thinkBody){
      var id = '___THINK_BLOCK_' + thinkBlocks.length + '___';
      var isClosed = fullMatch.indexOf('</think>') >= 0;
      var cleanThink = esc(thinkBody.trim());
      var summaryTitle = isClosed ? 'Model Reasoning' : 'Model Reasoning (thinking...)';
      var blockHtml = '<details class="think-box"' + (isClosed ? '' : ' open') + '><summary class="think-summary">' + summaryTitle + '</summary><div class="think-content">' + cleanThink.split(String.fromCharCode(10)).join('<br>') + '</div></details>';
      thinkBlocks.push(blockHtml);
      return id;
    });

    var codeBlocks = [];
    var codeBlockRegex = new RegExp(String.fromCharCode(96,96,96) + '([\\\\s\\\\S]*?)' + String.fromCharCode(96,96,96), 'g');
    var text = sClean.replace(codeBlockRegex, function(_, block){
      var id = '___CODE_BLOCK_' + codeBlocks.length + '___';
      var firstNewline = block.indexOf(String.fromCharCode(10));
      var lang = '';
      var code = block;
      if (firstNewline > 0 && firstNewline < 20 && !block.substring(0, firstNewline).includes(' ')) {
        lang = block.substring(0, firstNewline).trim();
        code = block.substring(firstNewline + 1);
      }
      var cleanCode = esc(code.trim());
      var blockHtml = '<pre><div class="code-hdr"><span>' + (lang || 'code') + '</span><div style="display:flex;gap:4px;"><button type="button" class="cbtn diff-btn" title="Inspect Diff side-by-side">Diff</button> <button type="button" class="cbtn save-btn" title="Save to file">Save</button> <button type="button" class="cbtn apply-btn" title="Apply to editor">Apply</button></div></div><code>' + cleanCode + '</code></pre>';
      codeBlocks.push(blockHtml);
      return id;
    });

    text = esc(text);

    var inlineCodeRegex = new RegExp(String.fromCharCode(96) + '([^' + String.fromCharCode(96) + ']+)' + String.fromCharCode(96), 'g');
    text = text.replace(inlineCodeRegex, '<code>$1</code>');
    text = text.replace(/[*][*](.+?)[*][*]/g, '<b>$1</b>');
    text = text.replace(/[*]([^*]+)[*]/g, '<i>$1</i>');
    text = text.replace(/^### (.*$)/gm, '<h4 style="margin:4px 0">$1</h4>');
    text = text.replace(/^## (.*$)/gm, '<h3 style="margin:6px 0">$1</h3>');
    text = text.replace(/^# (.*$)/gm, '<h2 style="margin:8px 0">$1</h2>');
    text = text.replace(/^[-*] (.*$)/gm, '• $1');
    text = text.replace(/^(?:\[RUNNING\]|\[DONE\]|\[FAILED\]|\[PENDING\]) (.*$)/gm, '<div class="stepper-step">$1</div>');

    var fileLinkRegex = new RegExp('(file:\\/\\/\\/[^\\s<]+|\\b(?:[a-zA-Z]:[\\\\/]|src\\/|docs\\/)[^\\s<]+)', 'g');
    text = text.replace(fileLinkRegex, '<a href="#" class="file-link" data-path="$1">$1</a>');

    text = text.split(String.fromCharCode(10)).join('<br>');

    for (var i = 0; i < codeBlocks.length; i++) {
      (function(blockContent) {
        text = text.replace('___CODE_BLOCK_' + i + '___', function() { return blockContent; });
      })(codeBlocks[i]);
    }

    for (var j = 0; j < thinkBlocks.length; j++) {
      (function(blockContent) {
        text = text.replace('___THINK_BLOCK_' + j + '___', function() { return blockContent; });
      })(thinkBlocks[j]);
    }

    return text;
  }

  function getChat(){ return document.getElementById('chat'); }
  function getInp(){ return document.getElementById('inp'); }
  function getSelProv(){ return document.getElementById('selProv'); }
  function getSelModel(){ return document.getElementById('selModel'); }
  function getKeyIn(){ return document.getElementById('keyIn'); }

  function bot(){
    var chatEl = getChat();
    if(chatEl) chatEl.scrollTop = chatEl.scrollHeight;
  }

  function addMsg(role, text){
    var chatEl = getChat();
    var d = document.createElement('div');
    d.className = 'msg ' + (role === 'user' ? 'user' : 'assistant');
    if(typeof text !== 'string'){
      if(Array.isArray(text)){
        text = text.map(function(c){
          if(typeof c === 'string') return c;
          return (c && typeof c === 'object' && c.text) ? c.text : '';
        }).join(' ');
      } else {
        text = String(text || '');
      }
    }
    d.innerHTML = md(text);
    if(chatEl){
      chatEl.appendChild(d);
    }
    bot();
    return d;
  }

  window.__agPost = function(type, data) {
    var api = getVsc();
    if (api) {
      var msg = { type: type };
      if (data) {
        for (var k in data) { msg[k] = data[k]; }
      }
      api.postMessage(msg);
      console.log('[AG Webview] Sent IPC:', msg);
    } else {
      var st = document.getElementById('agWebviewStatus');
      if (st) {
        st.style.display = 'block';
        st.innerHTML = '[Error] VS Code API disconnected. Reload window (Ctrl+Shift+P -> Reload Window).';
      }
    }
  };

  window.__agSend = function() {
    doSend();
  };

  var streamEl = null;
  var currentStreamText = '';
  var currentMode = 'ask';
  var userSelectedMode = false;
  var isHydrated = false;
  var isUpdatingUI = false;

  function setMode(nextMode) {
    if (nextMode !== 'ask' && nextMode !== 'plan' && nextMode !== 'agent') {
      nextMode = 'ask';
    }
    currentMode = nextMode;
    var btns = document.querySelectorAll('#modeSwitch .mode-btn');
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      if (b.getAttribute('data-mode') === currentMode) {
        b.classList.add('active');
      } else {
        b.classList.remove('active');
      }
    }
  }

  var promptHistory = [];
  var promptHistoryIndex = -1;
  var tempDraft = '';

  var attachedFiles = [];
  var attachedImages = [];

  function renderAttachments(){
    var bar = document.getElementById('attachmentBar');
    if(!bar) return;
    bar.innerHTML = '';
    if(attachedFiles.length === 0 && attachedImages.length === 0){
      bar.style.display = 'none';
      return;
    }
    bar.style.display = 'flex';
    attachedFiles.forEach(function(f, idx){
      var d = document.createElement('div');
      d.className = 'file-pill';
      d.innerHTML = '<span class="pill-name">' + esc(f.name) + '</span><span class="file-pill-remove" data-idx="' + idx + '">&times;</span>';
      bar.appendChild(d);
    });
    attachedImages.forEach(function(imgUrl, idx){
      var d = document.createElement('div');
      d.className = 'img-thumb-preview';
      d.innerHTML = '<img src="' + imgUrl + '"/><div class="img-thumb-remove" data-idx="' + idx + '">&times;</div>';
      bar.appendChild(d);
    });
  }

  var barEl = document.getElementById('attachmentBar');
  if(barEl){
    barEl.addEventListener('click', function(e){
      if(e.target.classList.contains('file-pill-remove')){
        var idx = parseInt(e.target.getAttribute('data-idx'), 10);
        attachedFiles.splice(idx, 1);
        renderAttachments();
      } else if(e.target.classList.contains('img-thumb-remove')){
        var idx = parseInt(e.target.getAttribute('data-idx'), 10);
        attachedImages.splice(idx, 1);
        renderAttachments();
      }
    });
  }

  // ─── Event Binds for Toolbar Elements & Chips ────────
  function bindClick(id, handler) {
    var el = document.getElementById(id);
    if (el) {
      el.addEventListener('click', function(e) {
        e.preventDefault();
        e.stopPropagation();
        handler(e);
      });
    }
  }

  bindClick('btnDash', function() { window.__agPost('dashboard'); });
  bindClick('btnClear', function() { window.__agPost('clear'); });
  bindClick('btnNewSession', function() { window.__agPost('newSession'); });
  bindClick('btnDelSession', function() { window.__agPost('deleteSession'); });
  bindClick('ruleBadge', function() {
    var inputEl = getInp();
    if (inputEl) {
      inputEl.value = '/rules';
      doSend();
    }
  });
  bindClick('customToolsBadge', function() {
    var inputEl = getInp();
    if (inputEl) {
      setMode('ask');
      inputEl.value = '/tools';
      doSend();
    }
  });
  bindClick('btnSend', function() { doSend(); });
  bindClick('btnStop', function() {
    window.__agPost('abort');
  });
  bindClick('btnAttachFile', function() { window.__agPost('pickFile'); });

  bindClick('btnToggleKey', function() {
    var kBar = document.getElementById('keybar');
    if (kBar) {
      kBar.style.display = (kBar.style.display === 'none' || !kBar.style.display) ? 'inline-flex' : 'none';
      if (kBar.style.display === 'inline-flex') {
        var kIn = getKeyIn();
        if (kIn) kIn.focus();
      }
    }
  });

  var modeWrap = document.getElementById('modeSwitch');
  if (modeWrap) {
    modeWrap.addEventListener('click', function(e) {
      var target = e.target;
      if (target && target.nodeType === 3) target = target.parentElement;
      var btn = target && typeof target.closest === 'function' ? target.closest('.mode-btn') : null;
      if (btn) {
        e.preventDefault();
        e.stopPropagation();
        userSelectedMode = true;
        setMode(btn.getAttribute('data-mode'));
      }
    });
  }

  bindClick('btnSaveKey', function() {
    var kIn = getKeyIn();
    var sPr = getSelProv();
    if (kIn && kIn.value && sPr) {
      window.__agPost('saveKey', { id: sPr.value, key: kIn.value });
      kIn.value = '';
    }
  });

  // ─── Global Event Delegation for Dynamic Elements ───────
  document.addEventListener('click', function(e){
    var t = e.target;
    if(!t) return;
    if(t.nodeType === 3) t = t.parentElement;
    if(!t || typeof t.closest !== 'function') return;

    var chip = t.closest('.chip');
    if(chip){
      e.preventDefault();
      var c = chip.getAttribute('data-c');
      var selPer = document.getElementById('selPersona');
      if(c && c.indexOf('@supervisor') >= 0 && selPer) { selPer.value = 'supervisor'; }
      else if(c && c.indexOf('@planner') >= 0 && selPer) { selPer.value = 'planner'; }
      else if(c && c.indexOf('@coder') >= 0 && selPer) { selPer.value = 'coder'; }
      else if(c && c.indexOf('@security') >= 0 && selPer) { selPer.value = 'security'; }
      else if(c && c.indexOf('@reviewer') >= 0 && selPer) { selPer.value = 'reviewer'; }
      var inputEl = getInp();
      if(c && inputEl){
        inputEl.value = c;
        inputEl.focus();
        inputEl.selectionStart = inputEl.selectionEnd = inputEl.value.length;
      }
      return;
    }

    var fileLink = t.tagName === 'A' && t.classList.contains('file-link') ? t : t.closest('a.file-link');
    if(fileLink){
      e.preventDefault();
      var fp = fileLink.getAttribute('data-path');
      if(fp) window.__agPost('openFile', { path: fp });
      return;
    }

    if(t.classList && t.classList.contains('diff-btn')){
      var pre = t.closest('pre');
      if(pre){
        var code = pre.querySelector('code');
        var hdrSpan = pre.querySelector('.code-hdr span');
        var langOrPath = hdrSpan ? hdrSpan.innerText.trim() : '';
        var detectedPath = (langOrPath.indexOf('.') >= 0 || langOrPath.indexOf('/') >= 0 || langOrPath.indexOf(String.fromCharCode(92)) >= 0) ? langOrPath : '';
        if(code) window.__agPost('diff', { code: code.innerText, path: detectedPath });
      }
      return;
    }

    if(t.classList && (t.classList.contains('cbtn') || t.classList.contains('apply-btn')) && !t.classList.contains('save-btn') && !t.classList.contains('diff-btn')){
      var pre = t.closest('pre');
      if(pre){
        var code = pre.querySelector('code');
        if(code) window.__agPost('apply', { code: code.innerText });
      }
      return;
    }

    if(t.classList && t.classList.contains('save-btn')){
      var pre = t.closest('pre');
      if(pre){
        var code = pre.querySelector('code');
        var hdrSpan = pre.querySelector('.code-hdr span');
        var langOrPath = hdrSpan ? hdrSpan.innerText.trim() : '';
        var detectedPath = (langOrPath.indexOf('.') >= 0 || langOrPath.indexOf('/') >= 0 || langOrPath.indexOf(String.fromCharCode(92)) >= 0) ? langOrPath : '';
        if(code) window.__agPost('saveFile', { code: code.innerText, path: detectedPath });
      }
      return;
    }

    var apprAllowBtn = t.classList && t.classList.contains('btn-appr-allow') ? t : t.closest('.btn-appr-allow');
    if(apprAllowBtn){
      e.preventDefault();
      var id = apprAllowBtn.getAttribute('data-id');
      var card = document.getElementById('approval-card-' + id);
      var cb = card ? card.querySelector('.cb-auto-appr') : null;
      var autoApprove = cb ? cb.checked : false;
      window.__agPost('toolApprovalResponse', { id: id, action: 'allow', autoApproveSession: autoApprove });
      if(card){
        card.classList.add('approval-resolved');
        var hdr = card.querySelector('.approval-hdr');
        if(hdr){
          var tag = document.createElement('span');
          tag.className = 'approval-status-tag approved';
          tag.textContent = 'Aprovado';
          hdr.appendChild(tag);
        }
      }
      return;
    }

    var apprSkipBtn = t.classList && t.classList.contains('btn-appr-skip') ? t : t.closest('.btn-appr-skip');
    if(apprSkipBtn){
      e.preventDefault();
      var id = apprSkipBtn.getAttribute('data-id');
      var card = document.getElementById('approval-card-' + id);
      window.__agPost('toolApprovalResponse', { id: id, action: 'skip' });
      if(card){
        card.classList.add('approval-resolved');
        var hdr = card.querySelector('.approval-hdr');
        if(hdr){
          var tag = document.createElement('span');
          tag.className = 'approval-status-tag skipped';
          tag.textContent = 'Pulado';
          hdr.appendChild(tag);
        }
      }
      return;
    }

    var apprDiffBtn = t.classList && t.classList.contains('btn-appr-diff') ? t : t.closest('.btn-appr-diff');
    if(apprDiffBtn){
      e.preventDefault();
      var id = apprDiffBtn.getAttribute('data-id');
      var filePath = apprDiffBtn.getAttribute('data-path');
      var card = document.getElementById('approval-card-' + id);
      var proposed = card && card.__proposedContent ? card.__proposedContent : '';
      if(filePath){
        window.__agPost('diff', { code: proposed, path: filePath });
      }
      return;
    }

    var ckptRollbackBtn = t.classList && t.classList.contains('btn-ckpt-rollback') ? t : t.closest('.btn-ckpt-rollback');
    if(ckptRollbackBtn){
      e.preventDefault();
      var id = ckptRollbackBtn.getAttribute('data-id');
      window.__agPost('rollbackCheckpoint', { checkpointId: id });
      ckptRollbackBtn.textContent = 'Revertendo...';
      ckptRollbackBtn.disabled = true;
      return;
    }

    var ckptDiffBtn = t.classList && t.classList.contains('btn-ckpt-diff') ? t : t.closest('.btn-ckpt-diff');
    if(ckptDiffBtn){
      e.preventDefault();
      var id = ckptDiffBtn.getAttribute('data-id');
      window.__agPost('inspectCheckpointDiff', { checkpointId: id });
      return;
    }

    var undoHealBtn = t.classList && t.classList.contains('btn-undo-heal') ? t : t.closest('.btn-undo-heal');
    if(undoHealBtn){
      e.preventDefault();
      window.__agPost('undoModelHeal', {});
      undoHealBtn.textContent = 'Revertido';
      undoHealBtn.disabled = true;
      return;
    }
  });

  // ─── Clipboard Paste Handler - Screenshots ───
  document.addEventListener('paste', function(e){
    if(!e.clipboardData || !e.clipboardData.items) return;
    var items = e.clipboardData.items;
    for (var i = 0; i < items.length; i++) {
      if (items[i].type.indexOf('image') !== -1) {
        var blob = items[i].getAsFile();
        if(blob){
          var reader = new FileReader();
          reader.onload = function(evt) {
            attachedImages.push(evt.target.result);
            renderAttachments();
          };
          reader.readAsDataURL(blob);
          e.preventDefault();
        }
      }
    }
  });

  // ─── Drag & Drop Handlers ───────────────────────────
  window.addEventListener('dragover', function(e){ e.preventDefault(); });
  window.addEventListener('drop', function(e){
    e.preventDefault();
    if(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0){
      for(var i = 0; i < e.dataTransfer.files.length; i++){
        var file = e.dataTransfer.files[i];
        if(file.type.indexOf('image') !== -1){
          var reader = new FileReader();
          reader.onload = function(evt){
            attachedImages.push(evt.target.result);
            renderAttachments();
          };
          reader.readAsDataURL(file);
        } else {
          var reader = new FileReader();
          reader.onload = (function(f){
            return function(evt){
              attachedFiles.push({ name: f.name, path: f.name, content: evt.target.result });
              renderAttachments();
            };
          })(file);
          reader.readAsText(file);
        }
      }
    }
  });

  // ─── Direct Select Dropdown Change Handlers ─────────
  function bindSelectChange(id, handler) {
    var sel = document.getElementById(id);
    if (sel) {
      sel.addEventListener('change', function(e) {
        if (isUpdatingUI) return;
        handler(sel.value);
      });
    }
  }

  bindSelectChange('selProv', function(val) {
    if (val) window.__agPost('switchProvider', { id: val });
  });

  bindSelectChange('selModel', function(val) {
    if (val) window.__agPost('switchModel', { model: val });
  });

  var btnRefresh = document.getElementById('btnRefreshModels');
  var originalRefreshHtml = btnRefresh ? btnRefresh.innerHTML : '';
  if(btnRefresh){
    btnRefresh.addEventListener('click', function(e){
      e.preventDefault();
      e.stopPropagation();
      btnRefresh.style.opacity = '0.5';
      window.__agPost('refreshModels', {});
      setTimeout(function(){
        if(btnRefresh) {
          btnRefresh.style.opacity = '1';
          btnRefresh.innerHTML = originalRefreshHtml;
        }
      }, 4000);
    });
  }

  bindSelectChange('selSession', function(val) {
    if (val) window.__agPost('switchSession', { id: val });
  });

  // ─── Direct Keyboard & Auto-Resize on Textarea ──────
  var inpEl = getInp();
  if(inpEl){
    inpEl.addEventListener('keydown', function(e){
      if((e.key === 'Enter' || e.keyCode === 13 || e.code === 'Enter') && !e.shiftKey){
        e.preventDefault();
        e.stopPropagation();
        doSend();
      } else if(e.key === 'ArrowUp'){
        if(inpEl.selectionStart === 0 && inpEl.selectionEnd === 0 && promptHistory.length > 0){
          e.preventDefault();
          if(promptHistoryIndex === -1){
            tempDraft = inpEl.value;
            promptHistoryIndex = promptHistory.length - 1;
          } else if(promptHistoryIndex > 0){
            promptHistoryIndex--;
          }
          inpEl.value = promptHistory[promptHistoryIndex] || '';
          inpEl.style.height = 'auto';
          inpEl.style.height = Math.min(inpEl.scrollHeight, 140) + 'px';
          inpEl.selectionStart = inpEl.selectionEnd = inpEl.value.length;
        }
      } else if(e.key === 'ArrowDown'){
        if(promptHistoryIndex !== -1){
          e.preventDefault();
          if(promptHistoryIndex < promptHistory.length - 1){
            promptHistoryIndex++;
            inpEl.value = promptHistory[promptHistoryIndex];
          } else {
            promptHistoryIndex = -1;
            inpEl.value = tempDraft || '';
          }
          inpEl.style.height = 'auto';
          inpEl.style.height = Math.min(inpEl.scrollHeight, 140) + 'px';
          inpEl.selectionStart = inpEl.selectionEnd = inpEl.value.length;
        }
      }
    });
    inpEl.addEventListener('input', function(e){
      this.style.height = 'auto';
      this.style.height = Math.min(this.scrollHeight, 140) + 'px';
    });
  }

  // ─── Send Function ─────────────────────────────────
  var isStreaming = false;
  function setRunningState(running) {
    isStreaming = Boolean(running);
    var sendBtn = document.getElementById('btnSend');
    var stopBtn = document.getElementById('btnStop');
    if (sendBtn) {
      sendBtn.style.display = isStreaming ? 'none' : 'inline-flex';
      sendBtn.style.opacity = '1';
      sendBtn.textContent = 'Send';
    }
    if (stopBtn) {
      stopBtn.style.display = isStreaming ? 'inline-flex' : 'none';
    }
  }
  function resetSendBtn(){
    setRunningState(false);
  }

  function doSend(){
    var inputEl = getInp();
    if(!inputEl) return;
    var text = inputEl.value.trim();
    if(!text && attachedFiles.length === 0 && attachedImages.length === 0){
      inputEl.focus();
      inputEl.placeholder = 'Please enter a prompt or click a command...';
      setTimeout(function(){
        if(inputEl && !inputEl.value) inputEl.placeholder = 'Describe what to build...';
      }, 2500);
      return;
    }

    if(isStreaming || streamEl !== null){
      console.warn('[AG Webview] Stream in progress, ignoring duplicate send');
      return;
    }
    setRunningState(true);

    // Immediately clear input box for high responsiveness
    inputEl.value = '';
    inputEl.style.height = 'auto';

    var nl = String.fromCharCode(10);
    var fullText = text;
    if(attachedFiles.length > 0){
      var bt = String.fromCharCode(96) + String.fromCharCode(96) + String.fromCharCode(96);
      attachedFiles.forEach(function(f){
        fullText += nl + nl + '[Attached File: ' + f.name + ']' + nl + bt + nl + f.content + nl + bt;
      });
    }

    console.log('[AG Webview] doSend called:', fullText);
    addMsg('user', fullText);
    currentStreamText = '';

    var selPersona = document.getElementById('selPersona');
    var personaId = selPersona ? selPersona.value : 'supervisor';
    var statusLabel = 'Thinking...';
    if (currentMode === 'agent') {
      statusLabel = '[' + personaId.toUpperCase() + '] Running tasks & tools...';
    } else if (currentMode === 'plan') {
      statusLabel = '[PLAN] Inspecting workspace (read-only)...';
    }
    streamEl = addMsg('assistant', statusLabel);

    var payload = { text: fullText, personaId: personaId };
    if(attachedImages.length > 0){
      payload.images = attachedImages.slice();
    }

    if(currentMode === 'ask'){
      if(text.charAt(0) === '/'){
        var sp = text.indexOf(' ');
        payload.slash = sp > 0 ? text.substring(1, sp) : text.substring(1);
      }
    }

    var ipcType = currentMode === 'agent' ? 'agent' : (currentMode === 'plan' ? 'plan' : 'chat');
    window.__agPost(ipcType, payload);

    if(text){
      if(promptHistory.length === 0 || promptHistory[promptHistory.length - 1] !== text){
        promptHistory.push(text);
        if(promptHistory.length > 50) promptHistory.shift();
      }
      promptHistoryIndex = -1;
      tempDraft = '';
    }

    attachedFiles = [];
    attachedImages = [];
    renderAttachments();
  }

  // ─── Incoming Messages ─────────────────────────────
  window.addEventListener('message', function(ev){
    try {
      var m = ev.data;
      if(!m || !m.type) return;

      if(m.type === 'fileAttached'){
        attachedFiles.push({ name: m.name, path: m.path, content: m.content });
        renderAttachments();
      }
      else if(m.type === 'state'){
        isHydrated = true;
        if(!isStreaming){ resetSendBtn(); }
        if(handshakeTimer) clearInterval(handshakeTimer);
        var st = document.getElementById('agWebviewStatus');
        if(st) st.style.display = 'none';

        isUpdatingUI = true;
        try {
          var rBadge = document.getElementById('ruleBadge');
          if (rBadge && m.ruleCount !== undefined) {
            rBadge.textContent = m.ruleCount + ' Rules';
            rBadge.title = m.ruleCount + ' active workspace rules (.agents, .cursor, .windsurf, Copilot, Claude)';
            rBadge.style.display = m.ruleCount > 0 ? 'inline-block' : 'none';
          }

          var tBadge = document.getElementById('customToolsBadge');
          if (tBadge && m.customToolCount !== undefined) {
            tBadge.textContent = m.customToolCount + ' Tools';
            tBadge.title = m.customToolCount + ' forged custom tool(s) in .ag/tools/';
            tBadge.style.display = m.customToolCount > 0 ? 'inline-block' : 'none';
          }

          if (!userSelectedMode && m.defaultMode) {
            setMode(m.defaultMode);
          }

          var sSession = document.getElementById('selSession');
          if(sSession && m.sessions && Array.isArray(m.sessions)){
            sSession.innerHTML = '';
            m.sessions.forEach(function(s){
              var o = document.createElement('option');
              o.value = s.id;
              o.textContent = (s.title || 'Chat Session') + (s.messageCount ? ' (' + s.messageCount + ')' : '');
              sSession.appendChild(o);
            });
            if(m.activeSessionId) sSession.value = m.activeSessionId;
          }

          if(streamEl === null && m.history && Array.isArray(m.history)){
            var chatEl = getChat();
            if(chatEl){
              chatEl.innerHTML = '';
              if(m.history.length === 0){
                addMsg('assistant', 'Welcome to <b>AG Universal AI</b>. Describe what to build or ask AI.');
              } else {
                m.history.forEach(function(item){
                  addMsg(item.role, item.content);
                });
              }
            }
          }

          var sProv = getSelProv();
          if(sProv && m.providers){
            sProv.innerHTML = '';
            m.providers.forEach(function(p){
              var o = document.createElement('option');
              o.value = p.id;
              o.textContent = (p.id === m.activeId ? '[Active] ' : '') + p.name;
              sProv.appendChild(o);
            });
            sProv.value = m.activeId;
          }

          var sModel = getSelModel();
          var modelSelectWrap = document.getElementById('modelSelectWrap');
          var btnRefresh = document.getElementById('btnRefreshModels');
          if(btnRefresh) {
            btnRefresh.style.opacity = '1';
            btnRefresh.innerHTML = originalRefreshHtml;
          }
          if(modelSelectWrap && m.modelSource){
            var srcLabel = m.modelSource === 'live' ? 'Live' : (m.modelSource === 'memory-cache' || m.modelSource === 'persistent-cache' ? 'Cached' : 'Preset');
            modelSelectWrap.title = 'Active Model (' + srcLabel + ')';
          }
          if(sModel){
            sModel.innerHTML = '';
            var curModel = m.active ? m.active.model : '';
            if(m.models && m.models.length > 0){
              var foundActive = false;
              var metaMap = m.modelMeta || {};
              m.models.forEach(function(mdl){
                var o = document.createElement('option');
                o.value = mdl;
                var meta = metaMap[mdl];
                var suffix = '';
                if(meta){
                  if(meta.isFree) suffix += ' [Free]';
                  if(meta.status === 'deprecated') suffix += ' [Deprecated]';
                  else if(meta.status === 'rate-limited' || meta.status === 'credit-limited') suffix += ' [Cooldown]';
                }
                o.textContent = mdl + suffix;
                if(mdl === curModel) foundActive = true;
                sModel.appendChild(o);
              });
              if(curModel && !foundActive){
                var o = document.createElement('option');
                o.value = curModel;
                o.textContent = curModel;
                sModel.insertBefore(o, sModel.firstChild);
              }
              if(curModel) sModel.value = curModel;
              if(modelSelectWrap) modelSelectWrap.style.display = 'inline-flex';
            } else if(curModel){
              var o = document.createElement('option');
              o.value = curModel;
              o.textContent = curModel;
              sModel.appendChild(o);
              sModel.value = curModel;
              if(modelSelectWrap) modelSelectWrap.style.display = 'inline-flex';
            } else {
              if(modelSelectWrap) modelSelectWrap.style.display = 'none';
            }
          }

          var kBar = document.getElementById('keybar');
          if(kBar){
            if(m.active && !m.active.hasKey && m.active.url && m.active.url.indexOf('localhost') < 0){
              kBar.style.display = 'inline-flex';
            } else {
              kBar.style.display = 'none';
            }
          }
        } finally {
          isUpdatingUI = false;
        }
      }
      else if(m.type === 'chunk'){
        if(!streamEl){
          streamEl = addMsg('assistant', '');
        }
        currentStreamText += (m.text || '');
        streamEl.innerHTML = md(currentStreamText);
        bot();
      }
      else if(m.type === 'done'){
        resetSendBtn();
        var finalText = (m.preserveStream && currentStreamText) ? currentStreamText : (m.text || currentStreamText);
        if(streamEl){
          streamEl.innerHTML = md(finalText);
          streamEl = null;
        } else if(finalText){
          addMsg('assistant', finalText);
        }
        currentStreamText = '';
        bot();
      }
      else if(m.type === 'error'){
        resetSendBtn();
        var errHtml = '<div style="color:#ef4444;font-weight:600;">[Error] ' + esc(m.text) + '</div>';
        if(streamEl){
          streamEl.innerHTML = errHtml;
          streamEl = null;
        } else {
          addMsg('assistant', errHtml);
        }
        currentStreamText = '';
        bot();
      }
      else if(m.type === 'cleared'){
        resetSendBtn();
        var chatEl = getChat();
        if(chatEl) chatEl.innerHTML = '';
        streamEl = null;
        currentStreamText = '';
      }
      else if(m.type === 'aborted'){
        resetSendBtn();
        var stopText = (m.preserveStream && currentStreamText)
          ? currentStreamText
          : (m.text || (currentStreamText ? currentStreamText + String.fromCharCode(10, 10) + '*[Execution stopped by user]*' : '*[Execution stopped by user]*'));
        if(streamEl){
          streamEl.innerHTML = md(stopText);
          streamEl = null;
        } else {
          addMsg('assistant', stopText);
        }
        currentStreamText = '';
        bot();
      }
      else if(m.type === 'toolApprovalRequest'){
        var chatEl = getChat();
        if(!chatEl) return;
        var card = document.createElement('div');
        card.className = 'approval-card';
        card.id = 'approval-card-' + m.id;

        var risk = String(m.riskLevel || 'exec').toLowerCase();
        var html = '<div class="approval-hdr">' +
          '<span>Approval Required</span>' +
          '<div style="display:flex;align-items:center;gap:6px;">' +
          '<span class="risk-badge risk-' + esc(risk) + '">' + esc(risk.toUpperCase()) + '</span>' +
          '<span class="approval-badge">' + esc(m.toolName) + '</span>' +
          '</div>' +
          '</div>' +
          '<div class="approval-summary">' + esc(m.summary || m.toolName) + '</div>';

        if(m.filePath){
          html += '<div class="approval-path">' + esc(m.filePath) + '</div>';
        }

        html += '<div class="approval-actions">';
        if(m.hasDiff){
          html += '<button type="button" class="btn-appr btn-appr-diff" data-id="' + esc(m.id) + '" data-path="' + esc(m.filePath || '') + '">Ver Diff</button>';
        }
        html += '<button type="button" class="btn-appr btn-appr-allow" data-id="' + esc(m.id) + '">Aprovar</button>' +
          '<button type="button" class="btn-appr btn-appr-skip" data-id="' + esc(m.id) + '">Pular</button>' +
          '<label class="approval-auto"><input type="checkbox" class="cb-auto-appr" data-id="' + esc(m.id) + '"> Sempre nesta sessão</label>' +
          '</div>';

        card.innerHTML = html;
        if(m.hasDiff && m.proposedContent){
          card.__proposedContent = m.proposedContent;
        }
        chatEl.appendChild(card);
        bot();
      }
      else if(m.type === 'checkpointBanner'){
        var chatEl = getChat();
        if(!chatEl) return;
        var card = document.createElement('div');
        card.className = 'checkpoint-card';
        card.id = 'ckpt-card-' + m.id;

        var html = '<div class="ckpt-hdr">' +
          '<span>Checkpoint: <code>' + esc(m.id) + '</code></span>' +
          '<span class="ckpt-label">' + esc(m.label || '') + '</span>' +
          '</div>' +
          '<div class="ckpt-actions">' +
          '<button type="button" class="btn-ckpt btn-ckpt-rollback" data-id="' + esc(m.id) + '">Reverter Tarefa</button>' +
          '<button type="button" class="btn-ckpt btn-ckpt-diff" data-id="' + esc(m.id) + '">Inspecionar Mudanças</button>' +
          '</div>';

        card.innerHTML = html;
        chatEl.appendChild(card);
        bot();
      }
      else if(m.type === 'modelHealed' && m.event){
        var chatEl = getChat();
        if(!chatEl) return;
        var evData = m.event;
        var card = document.createElement('div');
        card.className = 'heal-banner';
        var html = '<div class="heal-hdr">' +
          '<span>Auto-Heal: Modelo Substituido</span>' +
          '<span class="approval-badge">' + esc(evData.failureKind || 'healed') + '</span>' +
          '</div>' +
          '<div class="heal-detail">' +
          '<code>' + esc(evData.previousModel) + '</code> &rarr; <code>' + esc(evData.newProviderId + '/' + evData.newModel) + '</code>' +
          (evData.reason ? '<br><span style="opacity:0.75">' + esc(evData.reason) + '</span>' : '') +
          '</div>';
        if(evData.persisted){
          html += '<div class="heal-actions"><button type="button" class="btn-undo-heal">Desfazer</button></div>';
        }
        card.innerHTML = html;
        chatEl.appendChild(card);
        bot();
      }
    } catch(err) {
      console.error('[AG AI Webview Error]', err);
      var st = document.getElementById('agWebviewStatus');
      if (st) {
        st.style.display = 'block';
        st.innerHTML = '[Error] Webview Event Error: ' + esc(String(err && err.message ? err.message : err));
      }
    }
  });

  // ─── Self-Healing Heartbeat Handshake ──────────────
  function triggerReady(){
    var api = getVsc();
    if(api) {
      api.postMessage({type:'ready'});
    }
  }

  triggerReady();
  var handshakeCount = 0;
  var handshakeTimer = setInterval(function(){
    if(isHydrated || handshakeCount >= 10){
      clearInterval(handshakeTimer);
    } else {
      handshakeCount++;
      triggerReady();
    }
  }, 1000);

  console.log('[AG Webview] Initialized successfully!');
})();
`;
  }
}

