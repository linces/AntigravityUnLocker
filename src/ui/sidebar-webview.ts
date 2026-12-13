/**
 * AG Universal AI — Sidebar Webview View Provider (Controller)
 *
 * Orchestrates IPC messaging, Ask/Plan/Agent workflows, inline telemetry,
 * session persistence, and strict-CSP Webview hydration via sidebar-template.ts.
 */

import * as vscode from 'vscode';
import type { ProviderManager } from '../providers/provider-manager';
import type { MessageTelemetry } from '../providers/types';
import type { SessionManager } from '../chat/session-manager';
import type { ToolRegistry } from '../tools/tool-registry';
import type { AgentEngine } from '../agent/engine';
import type { AgentPlanner } from '../agent/planner';
import { PersonaRegistry } from '../agent/personas';
import { getAllPresets, getPreset } from '../providers/provider-registry';
import { buildSystemPrompt, buildSlashCommandPrompt } from '../chat/prompt-builder';
import {
  isIsolatedTaskPrompt,
  shouldAttachActiveEditor,
  shouldAttachProjectContextFiles,
} from '../chat/context-guard';
import { AGDiffProvider } from './diff-provider';
import { getSidebarHtml } from './sidebar-template';
import { getMentionSuggestions, resolveMentionsInPrompt } from '../chat/mention-resolver';
import type { DomainRulesManager } from '../domains/domain-rules-manager';
import type { AgentMode, ToolApprovalRequest, ToolApprovalDecision } from '../agent/approval';
import type { CheckpointManager } from '../agent/checkpoint-manager';
import type { CustomToolForge } from '../tools/custom-tool-forge';
import type { PlanExecutor } from '../agent/executor';
import type { ProjectMemoryManager } from '../agent/project-memory';

export class AGSidebarWebviewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  private view?: vscode.WebviewView;
  private disposables: vscode.Disposable[] = [];
  private domainRulesManager?: DomainRulesManager;
  private checkpointManager?: CheckpointManager;
  private customToolForge?: CustomToolForge;
  private planExecutor?: PlanExecutor;
  private memoryManager?: ProjectMemoryManager;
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
    planExecutor?: PlanExecutor,
    memoryManager?: ProjectMemoryManager
  ) {
    this.domainRulesManager = domainRulesManager;
    this.checkpointManager = checkpointManager;
    this.customToolForge = customToolForge;
    this.planExecutor = planExecutor;
    this.memoryManager = memoryManager;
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

  public setProjectMemoryManager(manager: ProjectMemoryManager): void {
    this.memoryManager = manager;
  }

  public async askFromCommand(promptText: string, slash?: string): Promise<void> {
    await this.handleChat(promptText, slash);
    this.postStateUpdate();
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
          case 'copyText':
            await vscode.env.clipboard.writeText(String(msg.text || ''));
            break;
          case 'mentionQuery': {
            const items = await getMentionSuggestions(String(msg.query || ''), this.toolRegistry);
            this.post({ type: 'mentionSuggestions', items });
            break;
          }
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
            this.toolRegistry.getSubagentManager()?.abortAll();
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
          ...images.map(img => ({ type: 'image_url', image_url: { url: img } })),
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

      // Handle slash command /memory
      if (slash === 'memory' || text.trim().toLowerCase() === '/memory') {
        const summary = this.memoryManager?.renderMarkdownSummary() ||
          'No ProjectMemoryManager is configured.';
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
          text: `**${provider.name}** requires an API key.\n\nClick the key icon on the toolbar below to enter your key, or use \`Ctrl+Shift+P\` -> **\`AG AI: Set API Key for Provider\`**.\n\n*Tip: You can also switch to **Ollama** or **LM Studio** for 100% free local offline inference without any key.*`,
        });
        return;
      }

      // Determine active file only when prompt explicitly targets the open editor or selection
      const ed = vscode.window.activeTextEditor;
      const isolatedTask = isIsolatedTaskPrompt(text);
      const hasSelection = Boolean(ed && ed.document.getText(ed.selection).trim());
      const attachEditor = Boolean(ed && shouldAttachActiveEditor(text, hasSelection, slash));
      const activeFile = attachEditor && ed ? vscode.workspace.asRelativePath(ed.document.uri) : undefined;
      const rulesPrompt = isolatedTask ? undefined : this.domainRulesManager?.getAggregatedRulesPrompt(activeFile);
      const memoryPrompt = isolatedTask ? undefined : this.memoryManager?.getAggregatedMemoryPrompt();

      let sysPrompt = slash ? buildSlashCommandPrompt(slash, rulesPrompt) : buildSystemPrompt(rulesPrompt);
      if (isolatedTask) {
        sysPrompt = '[ISOLATED CONTEXT MODE] Answer ONLY using the prompt below. Ignore unrelated open editor tabs, local notes, and prior session turns.\n\n' + sysPrompt;
      }
      if (memoryPrompt && memoryPrompt.trim()) {
        sysPrompt += `\n\n${memoryPrompt.trim()}`;
      }
      if (personaId) {
        sysPrompt = PersonaRegistry.buildSystemPrompt(personaId, sysPrompt);
      }

      // Add editor context only when explicitly relevant
      let ctx = '';
      if (attachEditor && ed) {
        const rel = vscode.workspace.asRelativePath(ed.document.uri);
        const sel = ed.document.getText(ed.selection);
        if (sel.trim()) {
          ctx += `\nFile: ${rel} (selection):\n\`\`\`${ed.document.languageId}\n${sel}\n\`\`\``;
        } else if (ed.document.getText().length < 20000) {
          ctx += `\nFile: ${rel}:\n\`\`\`${ed.document.languageId}\n${ed.document.getText()}\n\`\`\``;
        }
      }

      // Resolve @mentions (@file, @folder, @symbol, @git, @problems)
      try {
        const mentionResolved = await resolveMentionsInPrompt(text, this.toolRegistry);
        if (mentionResolved.contextBlock) {
          ctx += mentionResolved.contextBlock;
        }
      } catch (e) {
        this.log(`Error resolving @mentions: ${e}`);
      }

      // Auto-detect folder / workspace analysis request or @workspace mention
      const lowerText = isolatedTask ? '' : text.toLowerCase();
      const isWorkspaceRequest =
        !isolatedTask &&
        (lowerText.includes('@workspace') ||
          lowerText.includes('folder') ||
          lowerText.includes('pasta') ||
          lowerText.includes('projeto') ||
          lowerText.includes('diretório') ||
          lowerText.includes('diretorio') ||
          lowerText.includes('estrutura'));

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

      // Auto-detect project context files only on non-isolated turns
      if (shouldAttachProjectContextFiles(text)) {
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
      }

      const activeSession = this.sessionManager.getActiveSession();
      const sessionHistory = isolatedTask
        ? activeSession.messages.slice(-1)
        : activeSession.messages.slice(-6);

      const msgs = [
        { role: 'system' as const, content: sysPrompt },
        ...sessionHistory.map(m => ({ role: m.role as any, content: Array.isArray(m.content) ? JSON.parse(JSON.stringify(m.content)) : m.content })),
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

      const chatStartTime = Date.now();
      const promptChars = msgs.reduce(
        (acc, m) => acc + (typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content).length),
        0
      );
      const promptTokensEst = Math.ceil(promptChars / 4);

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
          const stopTelemetry = this.buildMessageTelemetry(
            provider.id,
            provider.config.model,
            promptTokensEst,
            Math.ceil(full.length / 4),
            Date.now() - chatStartTime
          );
          await this.sessionManager.addMessage(
            'assistant',
            stopText,
            provider.id,
            provider.config.model,
            stopTelemetry
          );
          this.post({ type: 'aborted', text: stopText, telemetry: stopTelemetry });
          return;
        }
        const rawMsg = err instanceof Error ? err.message : String(err);
        this.log(`Provider ${provider.id} failed after resilience: ${rawMsg}`);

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

      const latestProvider = this.providerManager.getActiveProvider() || provider;
      const chatTelemetry = this.buildMessageTelemetry(
        latestProvider.id,
        latestProvider.config.model,
        promptTokensEst,
        Math.ceil(full.length / 4),
        Date.now() - chatStartTime
      );

      if (runAbort.signal.aborted) {
        const stopText = full ? `${full}\n\n*[Execução interrompida pelo usuário]*` : '*[Execução interrompida pelo usuário]*';
        await this.sessionManager.addMessage('assistant', stopText, latestProvider.id, latestProvider.config.model, chatTelemetry);
        this.post({ type: 'aborted', text: stopText, telemetry: chatTelemetry });
        return;
      }

      if (full) {
        await this.sessionManager.addMessage(
          'assistant',
          full,
          latestProvider.id,
          latestProvider.config.model,
          chatTelemetry
        );
      }
      this.post({ type: 'done', text: full, telemetry: chatTelemetry });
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

      const isolatedPlanTask = isIsolatedTaskPrompt(goal);
      const activeEd = vscode.window.activeTextEditor;
      const planHasSelection = Boolean(activeEd && activeEd.document.getText(activeEd.selection).trim());
      const attachPlanEd = Boolean(activeEd && shouldAttachActiveEditor(goal, planHasSelection));
      const activeFile = attachPlanEd && activeEd ? vscode.workspace.asRelativePath(activeEd.document.uri) : undefined;
      const rulesPrompt = isolatedPlanTask ? undefined : this.domainRulesManager?.getAggregatedRulesPrompt(activeFile);
      const memoryPrompt = isolatedPlanTask ? undefined : this.memoryManager?.getAggregatedMemoryPrompt();
      const mentionResolved = await resolveMentionsInPrompt(goal, this.toolRegistry);

      let planSystemPrompt = `You are AG Universal AI Operating in Strict READ-ONLY PLAN MODE (${persona.name}).
Goal: ${goal}

Instructions:
- Use only read-only workspace, search, LSP, and Git inspection tools to gather verified facts.
- Do NOT attempt to write, modify, delete files, or run commands.
- Produce a clear, structured, step-by-step implementation plan with exact file paths, symbols, and verification steps.`;

      if (rulesPrompt && rulesPrompt.trim()) {
        planSystemPrompt += '\n\n' + rulesPrompt.trim();
      }
      if (memoryPrompt && memoryPrompt.trim()) {
        planSystemPrompt += '\n\n' + memoryPrompt.trim();
      }

      const emitPlanChunk = (chunk: string): void => {
        streamedLog += chunk;
        this.post({ type: 'chunk', text: chunk });
      };

      const effectiveGoal = mentionResolved.contextBlock
        ? `${goal}${mentionResolved.contextBlock}`
        : goal;

      const result = await this.agentEngine.run(
        effectiveGoal,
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

      const latencyMs = Date.now() - startTime;
      const promptTokens = Math.ceil(goal.length / 4);
      const completionTokens = Math.ceil((streamedLog.length || result.response.length) / 4);
      this.providerManager.recordMetric({
        providerId,
        model,
        isStream: true,
        promptTokens,
        completionTokens,
        latencyMs,
        status: 'success',
      });
      const hasStreamLog = streamedLog.trim().length > 0;
      const persistedOutput = hasStreamLog ? streamedLog : result.response;
      const telemetry = this.buildMessageTelemetry(providerId, model, promptTokens, completionTokens, latencyMs);
      await this.sessionManager.addMessage('assistant', persistedOutput, providerId, model, telemetry);
      if (result.aborted || runAbort.signal.aborted) {
        this.post({ type: 'aborted', text: result.response, preserveStream: hasStreamLog, telemetry });
      } else {
        this.post({ type: 'done', text: result.response, preserveStream: hasStreamLog, telemetry });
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

      const isolatedAgentTask = isIsolatedTaskPrompt(goal);
      const activeEd = vscode.window.activeTextEditor;
      const agentHasSelection = Boolean(activeEd && activeEd.document.getText(activeEd.selection).trim());
      const attachAgentEd = Boolean(activeEd && shouldAttachActiveEditor(goal, agentHasSelection));
      const activeFile = attachAgentEd && activeEd ? vscode.workspace.asRelativePath(activeEd.document.uri) : undefined;
      const rulesPrompt = isolatedAgentTask ? undefined : this.domainRulesManager?.getAggregatedRulesPrompt(activeFile);
      const memoryPrompt = isolatedAgentTask ? undefined : this.memoryManager?.getAggregatedMemoryPrompt();
      const mentionResolved = await resolveMentionsInPrompt(goal, this.toolRegistry);

      let agentSystemPrompt = `You are AG Universal AI Autonomous Agent operating under the ${persona.name} persona (${persona.title}).
Goal: ${goal}
High-level Strategy: ${plan.rationale}
Planned Steps:
${planSummary}

Execute the planned steps systematically using available tools. Be concise, verify edits, and output a clear summary when finished.`;

      if (rulesPrompt && rulesPrompt.trim()) {
        agentSystemPrompt += '\n\n' + rulesPrompt.trim();
      }
      if (memoryPrompt && memoryPrompt.trim()) {
        agentSystemPrompt += '\n\n' + memoryPrompt.trim();
      }
      if (mentionResolved.contextBlock) {
        agentSystemPrompt += mentionResolved.contextBlock;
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
      const promptTokens = Math.ceil(goal.length / 4);
      const completionTokens = Math.ceil((streamedLog.length || result.response.length) / 4);
      this.providerManager.recordMetric({
        providerId,
        model,
        isStream: true,
        promptTokens,
        completionTokens,
        latencyMs,
        status: 'success',
      });
      const hasStreamLog = streamedLog.trim().length > 0;
      const persistedOutput = hasStreamLog ? streamedLog : result.response;
      const telemetry = this.buildMessageTelemetry(providerId, model, promptTokens, completionTokens, latencyMs);
      await this.sessionManager.addMessage(
        'assistant',
        persistedOutput,
        providerId,
        model,
        telemetry
      );
      if (result.aborted || runAbort.signal.aborted) {
        this.post({ type: 'aborted', text: result.response, preserveStream: hasStreamLog, telemetry });
      } else {
        this.post({ type: 'done', text: result.response, preserveStream: hasStreamLog, telemetry });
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

  private buildMessageTelemetry(
    providerId: string,
    model: string,
    promptTokens: number,
    completionTokens: number,
    latencyMs: number
  ): MessageTelemetry {
    const cached = typeof this.providerManager.getCachedModels === 'function'
      ? this.providerManager.getCachedModels(providerId)
      : [];
    const info = cached.find((m) => m.id.toLowerCase() === model.toLowerCase());
    const totalTokens = promptTokens + completionTokens;

    let estimatedCostUsd: number | undefined;
    if (info?.isFree || providerId.includes('ollama') || providerId === 'lmstudio') {
      estimatedCostUsd = 0;
    } else if (
      typeof info?.pricingPromptPer1M === 'number' &&
      typeof info?.pricingCompletionPer1M === 'number'
    ) {
      estimatedCostUsd = Number(
        (
          (promptTokens / 1_000_000) * info.pricingPromptPer1M +
          (completionTokens / 1_000_000) * info.pricingCompletionPer1M
        ).toFixed(6)
      );
    }

    return {
      providerId,
      model,
      promptTokens,
      completionTokens,
      totalTokens,
      latencyMs,
      ...(estimatedCostUsd !== undefined ? { estimatedCostUsd } : {}),
    };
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

    return getSidebarHtml({
      cspSource: webview.cspSource,
      nonce,
      optionsHtml: opts,
      sessionOpts,
      modelOpts,
      activeModel,
    });
  }
}
