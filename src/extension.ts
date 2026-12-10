/**
 * AG Universal AI — Extension Entry Point
 *
 * Orchestrates the initialization and lifecycle of all extension components:
 * Provider System, Language Model Chat Provider, Inline Completion,
 * Chat Participant, Tool Registry, MCP Server, Agent Engine (Planner & Executor),
 * Tree View Sidebar, Webview Dashboard, Status Bar, and Commands.
 */

import * as vscode from 'vscode';
import { ProviderManager } from './providers/provider-manager';
import { AGLanguageModelChatProvider } from './lm/chat-provider';
import { AGChatParticipant } from './chat/participant';
import { AGInlineCompletionProvider } from './completion/inline-provider';
import { ToolRegistry } from './tools/tool-registry';
import { MCPServer } from './mcp/server';
import { AgentEngine } from './agent/engine';
import { AgentPlanner } from './agent/planner';
import { PlanExecutor } from './agent/executor';
import { DomainRulesManager } from './domains/domain-rules-manager';
import { RuleHarness } from './domains/rule-harness';
import { SubagentManager } from './agent/subagent-manager';
import { AGStatusBar } from './ui/status-bar';
import { AGTreeDataProvider } from './ui/tree-view';
import { AGWebviewDashboard } from './ui/webview-dashboard';
import { AGSidebarWebviewProvider } from './ui/sidebar-webview';
import {
  showProviderPicker,
  showModelPicker,
  showApiKeyDialog,
  showHealthCheck,
  showModelAudit,
} from './ui/quick-pick';

import { SessionManager } from './chat/session-manager';
import { MCPClientManager } from './mcp/client';
import { AGDiffProvider } from './ui/diff-provider';
import { CheckpointManager } from './agent/checkpoint-manager';
import { CustomToolForge } from './tools/custom-tool-forge';
import { ProjectMemoryManager } from './agent/project-memory';
import { AGInlineEditController } from './editor/inline-edit';
import { AGQuickFixProvider } from './editor/quick-fix-provider';

let outputChannel: vscode.OutputChannel;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  // ─── 1. Output Channel ──────────────────────────────────────────────────
  outputChannel = vscode.window.createOutputChannel('AG Universal AI');
  context.subscriptions.push(outputChannel);
  log('Activating AG Universal AI extension (v1.1.0)...');

  // ─── 2. Provider Manager ────────────────────────────────────────────────
  const providerManager = new ProviderManager(context, outputChannel);
  context.subscriptions.push(providerManager);

  await providerManager.initialize();
  log(`Provider Manager ready. ${providerManager.getProviderIds().length} providers loaded.`);

  // ─── 3. Language Model Chat Provider ────────────────────────────────────
  const lmProvider = new AGLanguageModelChatProvider(providerManager, outputChannel);
  context.subscriptions.push(lmProvider);
  lmProvider.register();

  // ─── 4. Inline Completion Provider ──────────────────────────────────────
  const inlineProvider = new AGInlineCompletionProvider(providerManager, outputChannel);
  context.subscriptions.push(inlineProvider);
  inlineProvider.register(context);
  log('Inline completion provider activated (Ghost Text FIM)');

  // ─── 4.5. Universal Domain & Rule Engine ─────────────────────────────────
  const domainRulesManager = new DomainRulesManager(outputChannel);
  context.subscriptions.push(domainRulesManager);
  domainRulesManager.initialize().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    log(`Domain Rules Manager background initialization warning: ${msg}`);
  });
  log('Universal Domain & Rule Engine activated (.agents, .cursor, .windsurf, copilot, claude)');

  // ─── 5. Tool Registry ──────────────────────────────────────────────────
  const toolRegistry = new ToolRegistry(outputChannel, domainRulesManager);
  context.subscriptions.push(toolRegistry);
  toolRegistry.register(context);
  log('Tool registry activated (workspace/file/terminal/rules tools)');

  // ─── 5.5. Diff Provider & Direct MCP Client Manager ───────────────────────
  const diffProvider = new AGDiffProvider();
  context.subscriptions.push(diffProvider);
  diffProvider.register(context);

  const mcpClient = new MCPClientManager(toolRegistry, outputChannel);
  context.subscriptions.push(mcpClient);
  mcpClient.initialize().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    log(`Direct MCP Client Manager background initialization warning: ${msg}`);
  });
  log('Direct MCP Client Manager registered (stdio JSON-RPC)');

  // ─── 6. Embedded MCP Server ────────────────────────────────────────────
  const mcpServer = new MCPServer(toolRegistry, outputChannel);
  context.subscriptions.push(mcpServer);
  mcpServer.start();
  log('Embedded Model Context Protocol (MCP) server running');

  // ─── 7. Checkpoint Engine, Agent Engine, Planner & Subagent Swarm Manager ──
  const checkpointManager = new CheckpointManager(outputChannel, context.storageUri);
  try {
    await checkpointManager.initialize();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log(`Checkpoint Manager disk hydration warning: ${msg}`);
  }
  context.subscriptions.push(checkpointManager);
  toolRegistry.setCheckpointManager(checkpointManager);

  const customToolForge = new CustomToolForge(toolRegistry, outputChannel, checkpointManager);
  toolRegistry.setCustomToolForge(customToolForge);
  context.subscriptions.push(customToolForge);
  customToolForge.initialize().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    log(`Custom Tool Forge background initialization warning: ${msg}`);
  });

  const agentEngine = new AgentEngine(providerManager, toolRegistry, outputChannel, checkpointManager);
  const agentPlanner = new AgentPlanner(providerManager);
  const planExecutor = new PlanExecutor(toolRegistry, checkpointManager);
  const subagentManager = new SubagentManager(providerManager, toolRegistry, outputChannel, checkpointManager);
  toolRegistry.setSubagentManager(subagentManager);

  const projectMemoryManager = new ProjectMemoryManager(outputChannel, checkpointManager);
  try {
    await projectMemoryManager.initialize();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log(`Project Memory initialization warning: ${msg}`);
  }
  toolRegistry.setProjectMemoryManager(projectMemoryManager);

  const ruleHarness = new RuleHarness();
  agentEngine.setProjectMemoryManager(projectMemoryManager);
  agentEngine.setDomainRulesManager(domainRulesManager);
  agentEngine.setRuleHarness(ruleHarness);
  agentEngine.setMcpClientManager(mcpClient);

  const inlineEditController = new AGInlineEditController(providerManager, outputChannel, checkpointManager);
  const quickFixProvider = new AGQuickFixProvider();
  quickFixProvider.register(context);

  context.subscriptions.push(
    agentEngine,
    subagentManager,
    projectMemoryManager,
    inlineEditController,
    quickFixProvider
  );
  log('Agent engine, planner, subagent manager, checkpoint engine, project memory & inline edit activated');

  // ─── 8. Chat Participant (@ag) ──────────────────────────────────────────
  const chatParticipant = new AGChatParticipant(lmProvider, providerManager, outputChannel, domainRulesManager);
  chatParticipant.setToolRegistry(toolRegistry);
  chatParticipant.setProjectMemoryManager(projectMemoryManager);
  context.subscriptions.push(chatParticipant);
  chatParticipant.register();

  // ─── 8.5. Session Manager ───────────────────────────────────────────────
  const sessionManager = new SessionManager(context.workspaceState);
  context.subscriptions.push(sessionManager);
  log('Chat Session Manager activated');

  // ─── 9. Primary Sidebar Webview (Kimi Code / Cursor style) ──────────────
  const sidebarWebviewProvider = new AGSidebarWebviewProvider(
    context.extensionUri,
    providerManager,
    sessionManager,
    toolRegistry,
    agentEngine,
    agentPlanner,
    outputChannel,
    domainRulesManager,
    checkpointManager,
    customToolForge,
    planExecutor,
    projectMemoryManager
  );
  context.subscriptions.push(
    sidebarWebviewProvider,
    vscode.window.registerWebviewViewProvider(
      'ag-universal-ai.sidebarView',
      sidebarWebviewProvider,
      {
        webviewOptions: {
          retainContextWhenHidden: true,
        },
      }
    )
  );
  log('Primary Sidebar Webview registered (Kimi/Cursor/Cline style)');

  // ─── 9b. Tree View Sidebar (Providers, MCP, Custom Tools & Telemetry) ───
  const treeDataProvider = new AGTreeDataProvider(providerManager, mcpClient, customToolForge);
  context.subscriptions.push(
    treeDataProvider,
    vscode.window.registerTreeDataProvider('ag-universal-ai.treeView', treeDataProvider)
  );
  log('Tree View Sidebar registered (Providers, MCP, Custom Tools & Telemetry)');

  // ─── 10. Status Bar ─────────────────────────────────────────────────────
  const statusBar = new AGStatusBar(providerManager);
  context.subscriptions.push(statusBar);
  statusBar.show();

  // ─── 11. Register Commands ──────────────────────────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand('ag-universal-ai.switchProvider', () => {
      showProviderPicker(providerManager);
    }),

    vscode.commands.registerCommand('ag-universal-ai.switchModel', () => {
      showModelPicker(providerManager);
    }),

    vscode.commands.registerCommand('ag-universal-ai.setApiKey', () => {
      showApiKeyDialog(providerManager);
    }),

    vscode.commands.registerCommand('ag-universal-ai.checkHealth', () => {
      showHealthCheck(providerManager);
    }),

    vscode.commands.registerCommand('ag-universal-ai.auditModels', async () => {
      await showModelAudit(providerManager);
      sidebarWebviewProvider.postStateUpdate();
    }),

    vscode.commands.registerCommand('ag-universal-ai.refreshModels', async () => {
      const result = await providerManager.refreshModels();
      if (result) {
        sidebarWebviewProvider.postStateUpdate();
        vscode.window.showInformationMessage(
          `AG AI: Discovered ${result.models.length} models (source: ${result.source})`
        );
      }
    }),

    vscode.commands.registerCommand('ag-universal-ai.showDashboard', () => {
      AGWebviewDashboard.show(context.extensionUri, providerManager);
    }),

    vscode.commands.registerCommand('ag-universal-ai.toggleInlineCompletion', () => {
      const config = vscode.workspace.getConfiguration('ag-universal-ai');
      const current = config.get<boolean>('inlineCompletion.enabled', true);
      config.update('inlineCompletion.enabled', !current, vscode.ConfigurationTarget.Global);
      vscode.window.showInformationMessage(
        `AG AI: Inline completion ${!current ? 'enabled [ON]' : 'disabled [OFF]'}`
      );
    }),

    // Plan-Then-Act Agent Task Command
    vscode.commands.registerCommand('ag-universal-ai.runAgent', async () => {
      const goal = await vscode.window.showInputBox({
        prompt: 'What goal should the AG Agent accomplish?',
        placeHolder: 'e.g., "Refactor error handling and generate unit tests for this workspace"',
      });

      if (!goal) {return;}

      vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'AG AI Agent Planning...',
          cancellable: true,
        },
        async (progress, token) => {
          progress.report({ message: 'Generating execution plan...' });
          const plan = await agentPlanner.createPlan(goal);

          const planSummary = plan.steps
            .map((s) => `• Step ${s.id}: ${s.description}`)
            .join('\n');

          const action = await vscode.window.showInformationMessage(
            `Execution Plan Generated (${plan.steps.length} steps):\n${planSummary}`,
            { modal: true },
            'Execute Plan',
            'Cancel'
          );

          if (action !== 'Execute Plan') {
            return;
          }

          progress.report({ message: 'Running plan steps...' });
          const execSummary = await planExecutor.executePlan(
            plan,
            agentEngine,
            'You are AG Universal AI Agent. Execute each planned step using your tools.',
            undefined,
            token
          );

          vscode.window.showInformationMessage(
            `AG Agent finished: ${execSummary.result.iterations} iterations, ${execSummary.result.toolCalls.length} tools executed`
          );
        }
      );
    }),

    // Reload External MCP Servers Command
    vscode.commands.registerCommand('ag-universal-ai.reloadMcpServers', async () => {
      await mcpClient.reloadServers();
      treeDataProvider.refresh();
      const statuses = mcpClient.getServerStatuses();
      const connected = statuses.filter((s) => s.status === 'connected').length;
      vscode.window.showInformationMessage(
        `AG AI: ${statuses.length} MCP server(s) configured (${connected} connected, ${toolRegistry.getToolDefinitions().length} total tools available).`
      );
    }),

    // Workspace Checkpointing & Rollback Commands
    vscode.commands.registerCommand('ag-universal-ai.createCheckpoint', async () => {
      const label = await vscode.window.showInputBox({
        prompt: 'Enter label for this workspace checkpoint',
        placeHolder: 'e.g., "Before refactoring auth module"',
      });
      if (label && label.trim()) {
        const ckpt = checkpointManager.createCheckpoint(label.trim(), 'user');
        vscode.window.showInformationMessage(`AG AI: Checkpoint created: "${ckpt.id}" (${ckpt.label})`);
      }
    }),

    vscode.commands.registerCommand('ag-universal-ai.revertCheckpoint', async () => {
      const list = checkpointManager.listCheckpoints();
      if (list.length === 0) {
        vscode.window.showInformationMessage('AG AI: No checkpoints available to revert.');
        return;
      }
      const items = list.map((c) => ({
        label: `[${c.status === 'reverted' ? 'REVERTED' : 'CHECKPOINT'}] ${c.id}: ${c.label}`,
        description: `${c.filesCount} file(s) • ${new Date(c.timestamp).toLocaleTimeString()}`,
        checkpointId: c.id,
      }));
      const pick = await vscode.window.showQuickPick(items, {
        placeHolder: 'Select a checkpoint to rollback workspace changes',
      });
      if (pick) {
        const confirm = await vscode.window.showWarningMessage(
          `Revert workspace to checkpoint "${pick.checkpointId}"? All modified files will be restored and created files deleted.`,
          { modal: true },
          'Revert Now'
        );
        if (confirm === 'Revert Now') {
          const res = await checkpointManager.rollbackCheckpoint(pick.checkpointId);
          if (res.success) {
            vscode.window.showInformationMessage(
              `AG AI: Reverted ${res.restoredFiles.length} file(s) and removed ${res.deletedFiles.length} file(s).`
            );
          } else {
            vscode.window.showErrorMessage(`AG AI: Revert error: ${res.errors.map((e) => e.error).join('; ')}`);
          }
        }
      }
    }),

    vscode.commands.registerCommand('ag-universal-ai.listCheckpoints', async () => {
      const list = checkpointManager.listCheckpoints();
      if (list.length === 0) {
        vscode.window.showInformationMessage('AG AI: No checkpoints recorded yet.');
        return;
      }
      const items = list.map((c) => ({
        label: `[${c.status.toUpperCase()}] ${c.id}`,
        detail: `${c.label} (${c.filesCount} files) - ${new Date(c.timestamp).toLocaleString()}`,
      }));
      await vscode.window.showQuickPick(items, {
        placeHolder: 'Workspace Checkpoints History',
      });
    }),

    // Show Workspace & Domain Rules
    vscode.commands.registerCommand('ag-universal-ai.showRules', async () => {
      const summary = domainRulesManager.getSummary();
      const rules = domainRulesManager.getAllRules();
      const markdown = [
        `# AG Universal AI - Workspace & Domain Rules`,
        ``,
        `**Total Rules Discovered:** ${summary.totalRules} | **Active Sources:** ${summary.activeSources.join(', ') || 'None'}`,
        ``,
        `---`,
        ``,
        `## Summary by Ecosystem`,
        `- **Antigravity / Gemini:** ${summary.sources.agents} rules`,
        `- **Cursor:** ${summary.sources.cursor} rules`,
        `- **Windsurf / Codeium:** ${summary.sources.windsurf} rules`,
        `- **GitHub Copilot:** ${summary.sources.copilot} rules`,
        `- **Anthropic / CLAUDE.md:** ${summary.sources.claude} rules`,
        `- **Transversal Domain:** ${summary.sources['transversal-domain']} rules`,
        ``,
        `---`,
        ``,
        `## Discovered Rules Detail`,
        ...rules.map((r, i) => [
          `### ${i + 1}. [${r.source.toUpperCase()}] ${r.title}`,
          `- **Path:** \`${r.path}\``,
          `- **Priority:** ${r.priority} | **Always Apply:** ${r.alwaysApply ? 'Yes' : 'No'}${r.globs && r.globs.length ? ` | **Globs:** \`${r.globs.join(', ')}\`` : ''}`,
          ...(r.description ? [`- **Description:** ${r.description}`] : []),
          ``,
          `\`\`\`markdown`,
          r.content.length > 500 ? r.content.slice(0, 500) + '\n... [truncated]' : r.content,
          `\`\`\``,
          ``,
        ].join('\n')),
      ].join('\n');

      const doc = await vscode.workspace.openTextDocument({
        content: markdown,
        language: 'markdown',
      });
      await vscode.window.showTextDocument(doc, { preview: true });
    }),

    // Reload Workspace & Domain Rules
    vscode.commands.registerCommand('ag-universal-ai.reloadRules', async () => {
      const rules = await domainRulesManager.discoverRules();
      sidebarWebviewProvider.postStateUpdate();
      vscode.window.showInformationMessage(
        `AG AI: Discovered ${rules.length} rule(s) across .agents, Cursor, Windsurf, Copilot, Claude & Domain repos.`
      );
    }),

    // Custom Tool Forge Commands
    vscode.commands.registerCommand('ag-universal-ai.reloadCustomTools', async () => {
      const loaded = await customToolForge.reloadTools();
      sidebarWebviewProvider.postStateUpdate();
      treeDataProvider.refresh();
      vscode.window.showInformationMessage(
        `AG AI: Loaded ${loaded.length} custom workspace tool(s) from .ag/tools/*.tool.json.`
      );
    }),

    vscode.commands.registerCommand('ag-universal-ai.listCustomTools', async () => {
      const loaded = customToolForge.getLoadedTools();
      if (loaded.length === 0) {
        vscode.window.showInformationMessage(
          'AG AI: No custom tools found in .ag/tools/*.tool.json.'
        );
        return;
      }
      const items = loaded.map((t) => ({
        label: `${t.spec.name} [${t.spec.runtime}]`,
        description: `risk: ${t.spec.riskLevel} • ${t.filePath}`,
        detail: t.spec.description,
      }));
      await vscode.window.showQuickPick(items, {
        placeHolder: 'Loaded Custom Workspace Tools (.ag/tools/*.tool.json)',
      });
    }),

    // Inline Edit (Ctrl+I), Quick Fix & Project Memory Commands
    vscode.commands.registerCommand('ag-universal-ai.inlineEdit', async () => {
      await inlineEditController.triggerInlineEdit();
    }),

    vscode.commands.registerCommand(
      'ag-universal-ai.quickFixDiagnostic',
      async (uri?: vscode.Uri, range?: vscode.Range, diagnostics?: vscode.Diagnostic[]) => {
        let editor = vscode.window.activeTextEditor;
        if (uri && (!editor || editor.document.uri.toString() !== uri.toString())) {
          const doc = await vscode.workspace.openTextDocument(uri);
          editor = await vscode.window.showTextDocument(doc, { preview: false });
        }
        if (!editor) {
          return;
        }
        const targetRange =
          range && !range.isEmpty
            ? range
            : editor.document.lineAt(range?.start.line ?? editor.selection.active.line).range;
        const diagSummary = (diagnostics || [])
          .map((d) => `- Line ${(d.range?.start.line ?? 0) + 1}: ${d.message}`)
          .join('\n');
        const instruction = diagSummary
          ? `Fix the following diagnostic error(s)/warning(s):\n${diagSummary}`
          : 'Fix diagnostics and syntax/type issues in this range.';
        await inlineEditController.runInlineEdit(editor, targetRange, instruction);
      }
    ),

    vscode.commands.registerCommand(
      'ag-universal-ai.explainDiagnostic',
      async (uri?: vscode.Uri, diagnostics?: vscode.Diagnostic[]) => {
        const relPath = uri ? vscode.workspace.asRelativePath(uri) : 'active file';
        const diagList = (diagnostics || [])
          .map((d) => `- [${d.severity === vscode.DiagnosticSeverity.Error ? 'Error' : 'Warning'}] Line ${(d.range?.start.line ?? 0) + 1}: ${d.message}`)
          .join('\n');
        try {
          await vscode.commands.executeCommand('ag-universal-ai.sidebarView.focus');
        } catch {
          // Focus best-effort
        }
        await sidebarWebviewProvider.askFromCommand(
          `Explain why these diagnostic(s) occurred in @file:${relPath} and how to fix them cleanly:\n\n${diagList}`
        );
      }
    ),

    vscode.commands.registerCommand('ag-universal-ai.listMemories', async () => {
      const memories = projectMemoryManager.listMemories();
      if (memories.length === 0) {
        vscode.window.showInformationMessage('AG AI: No project memories saved in .ag/memory/.');
        return;
      }
      const pick = await vscode.window.showQuickPick(
        memories.map((m) => ({
          label: `[${m.category}] ${m.title}`,
          description: m.key,
          detail: m.content,
        })),
        { placeHolder: 'Persistent Project Memories (.ag/memory/)' }
      );
      if (pick) {
        vscode.window.showInformationMessage(`${pick.label}: ${pick.detail}`);
      }
    }),

    vscode.commands.registerCommand('ag-universal-ai.clearMemories', async () => {
      const confirm = await vscode.window.showWarningMessage(
        'Clear all persisted project memories in .ag/memory/?',
        { modal: true },
        'Clear All'
      );
      if (confirm === 'Clear All') {
        await projectMemoryManager.clearAll();
        vscode.window.showInformationMessage('AG AI: Project memories cleared.');
      }
    })
  );

  // ─── 12. Startup Summary ────────────────────────────────────────────────
  const activeProvider = providerManager.getActiveProvider();
  if (activeProvider) {
    log(`Active provider: ${activeProvider.name} (${activeProvider.config.model})`);
  }

  log('═════════════════════════════════════════════════════════');
  log('  AG Universal AI Extension Fully Activated');
  log('  - Multi-Provider LLM Engine (11+ Backends)');
  log('  - Chat Participant @ag');
  log('  - Ghost Text Inline Completion');
  log(`  - ${toolRegistry.getToolDefinitions().length} Tool Declarations & MCP JSON-RPC Server`);
  log('  - Plan-Then-Act Agentic Workflows');
  log('  - Activity Bar Sidebar & Webview Dashboard');
  log('═════════════════════════════════════════════════════════');
}

export function deactivate(): void {
  if (outputChannel) {
    outputChannel.appendLine('[AG Universal AI] Extension deactivated.');
    outputChannel.dispose();
  }
}

function log(message: string): void {
  const timestamp = new Date().toISOString();
  outputChannel.appendLine(`[${timestamp}] [Extension] ${message}`);
}
