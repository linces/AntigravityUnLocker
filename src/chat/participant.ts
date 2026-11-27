/**
 * AG Universal AI — Chat Participant (@ag)
 *
 * Registers the @ag chat participant in VS Code's chat panel.
 * Handles user messages, slash commands, and context references.
 */

import * as vscode from 'vscode';
import type { AGLanguageModelChatProvider } from '../lm/chat-provider';
import type { ProviderManager } from '../providers/provider-manager';
import { buildSystemPrompt, buildSlashCommandPrompt } from './prompt-builder';

import type { DomainRulesManager } from '../domains/domain-rules-manager';
import type { ToolRegistry } from '../tools/tool-registry';
import type { ProjectMemoryManager } from '../agent/project-memory';

const PARTICIPANT_ID = 'ag-universal-ai.chat';

export class AGChatParticipant implements vscode.Disposable {
  private participant: vscode.ChatParticipant | undefined;
  private disposables: vscode.Disposable[] = [];
  private outputChannel: vscode.OutputChannel;
  private domainRulesManager?: DomainRulesManager;
  private toolRegistry?: ToolRegistry;
  private memoryManager?: ProjectMemoryManager;

  constructor(
    private readonly lmProvider: AGLanguageModelChatProvider,
    private readonly providerManager: ProviderManager,
    outputChannel: vscode.OutputChannel,
    domainRulesManager?: DomainRulesManager
  ) {
    this.outputChannel = outputChannel;
    this.domainRulesManager = domainRulesManager;
  }

  public setDomainRulesManager(manager: DomainRulesManager): void {
    this.domainRulesManager = manager;
  }

  public setToolRegistry(registry: ToolRegistry): void {
    this.toolRegistry = registry;
  }

  public setProjectMemoryManager(manager: ProjectMemoryManager): void {
    this.memoryManager = manager;
  }

  /**
   * Register the chat participant with VS Code.
   */
  public register(): void {
    this.participant = vscode.chat.createChatParticipant(
      PARTICIPANT_ID,
      this.handleRequest.bind(this)
    );

    this.participant.iconPath = new vscode.ThemeIcon('hubot');

    this.disposables.push(this.participant);
    this.log('Chat participant @ag registered');
  }

  // ─── Request Handler ──────────────────────────────────────────────────────

  private async handleRequest(
    request: vscode.ChatRequest,
    context: vscode.ChatContext,
    stream: vscode.ChatResponseStream,
    token: vscode.CancellationToken
  ): Promise<vscode.ChatResult> {
    const activeProvider = this.providerManager.getActiveProvider();

    if (!activeProvider) {
      stream.markdown(
        '**No AI provider is configured.** Use the command `AG AI: Switch Provider` to select one.\n\n' +
        'For local inference, install [Ollama](https://ollama.com) and it will be detected automatically.'
      );
      return {};
    }

    if (request.command === 'rules') {
      if (this.domainRulesManager) {
        stream.markdown(this.domainRulesManager.renderMarkdownSummary());
      } else {
        stream.markdown('No DomainRulesManager is currently configured.');
      }
      return {};
    }

    if (request.command === 'memory') {
      if (this.memoryManager) {
        stream.markdown(this.memoryManager.renderMarkdownSummary());
      } else {
        stream.markdown('No ProjectMemoryManager is currently configured.');
      }
      return {};
    }

    if (request.command === 'tools') {
      const customTools = this.toolRegistry?.getCustomToolForge()?.getLoadedTools() || [];
      const totalTools = this.toolRegistry ? this.toolRegistry.getToolDefinitions().length : 0;
      const summary =
        customTools.length === 0
          ? `### Workspace Custom Tools (0 loaded | ${totalTools} total tools)\n\nNo custom tools found in \`.ag/tools/*.tool.json\`.`
          : `### Workspace Custom Tools (${customTools.length} loaded | ${totalTools} total tools)\n\n` +
            customTools
              .map(
                (t) =>
                  `- \`${t.spec.name}\` [${t.spec.runtime} | risk: ${t.spec.riskLevel}] — ${t.spec.description} (\`${t.filePath}\`)`
              )
              .join('\n');
      stream.markdown(summary);
      return {};
    }

    const abortController = new AbortController();
    const cancelSub =
      typeof token.onCancellationRequested === 'function'
        ? token.onCancellationRequested(() => abortController.abort())
        : { dispose: () => {} };

    try {
      // Build message array
      const messages: vscode.LanguageModelChatMessage[] = [];

      // Determine active editor file path for pattern-matched rules
      const activeEditor = vscode.window.activeTextEditor;
      const activeFilePath = activeEditor ? vscode.workspace.asRelativePath(activeEditor.document.uri) : undefined;
      const rulesPrompt = this.domainRulesManager?.getAggregatedRulesPrompt(activeFilePath);

      // System prompt passed directly with system role (+ project memory)
      const memoryPrompt = this.memoryManager?.getAggregatedMemoryPrompt();
      let systemPrompt = request.command
        ? buildSlashCommandPrompt(request.command, rulesPrompt)
        : buildSystemPrompt(rulesPrompt);
      if (memoryPrompt && memoryPrompt.trim()) {
        systemPrompt += `\n\n${memoryPrompt.trim()}`;
      }

      // Include conversation history
      for (const turn of context.history) {
        if (turn instanceof vscode.ChatRequestTurn) {
          messages.push(vscode.LanguageModelChatMessage.User(turn.prompt));
        } else if (turn instanceof vscode.ChatResponseTurn) {
          let responseText = '';
          for (const part of turn.response) {
            if (part instanceof vscode.ChatResponseMarkdownPart) {
              responseText += part.value.value;
            }
          }
          if (responseText) {
            messages.push(vscode.LanguageModelChatMessage.Assistant(responseText));
          }
        }
      }

      // Add references context
      const refsContext = await this.buildReferencesContext(request.references);
      if (refsContext) {
        messages.push(vscode.LanguageModelChatMessage.User(refsContext));
      }

      // Add user's current message
      messages.push(vscode.LanguageModelChatMessage.User(request.prompt));

      // Show provider info
      stream.markdown(`*Using **${activeProvider.name}** (${activeProvider.config.model})*\n\n`);

      // Stream response
      const responseStream = await this.lmProvider.sendChatRequest(messages, {
        systemPrompt,
        signal: abortController.signal,
      });

      for await (const chunk of responseStream) {
        if (token.isCancellationRequested) {break;}
        stream.markdown(chunk);
      }

      return {};
    } catch (err: unknown) {
      if (token.isCancellationRequested || abortController.signal.aborted) {
        return {};
      }
      const errorMsg = err instanceof Error ? err.message : String(err);
      this.log(`Chat error: ${errorMsg}`);

      stream.markdown(
        `\n\n**Error:** ${errorMsg}\n\n` +
        'Try switching providers with `AG AI: Switch Provider` or check your API key.'
      );

      return {};
    } finally {
      cancelSub.dispose();
    }
  }

  // ─── Context Building ─────────────────────────────────────────────────────

  private async buildReferencesContext(
    references: readonly vscode.ChatPromptReference[]
  ): Promise<string | null> {
    if (!references || references.length === 0) {return null;}

    const parts: string[] = ['Here is the referenced context:\n'];

    for (const ref of references) {
      if (ref.value instanceof vscode.Uri) {
        const relPath = vscode.workspace.asRelativePath(ref.value);
        try {
          const doc = await vscode.workspace.openTextDocument(ref.value);
          const content = doc.getText();
          const langId = doc.languageId;
          parts.push(`### File: ${relPath}\n\`\`\`${langId}\n${content}\n\`\`\`\n`);
        } catch {
          parts.push(`### File: ${relPath}\n(Could not read file)\n`);
        }
      } else if (ref.value instanceof vscode.Location) {
        const relPath = vscode.workspace.asRelativePath(ref.value.uri);
        try {
          const doc = await vscode.workspace.openTextDocument(ref.value.uri);
          const content = doc.getText(ref.value.range);
          const langId = doc.languageId;
          parts.push(
            `### Selection from ${relPath} ` +
            `(lines ${ref.value.range.start.line + 1}-${ref.value.range.end.line + 1})\n` +
            `\`\`\`${langId}\n${content}\n\`\`\`\n`
          );
        } catch {
          parts.push(`### Reference: ${ref.id}\n(Could not read)\n`);
        }
      } else if (typeof ref.value === 'string') {
        parts.push(`### Context: ${ref.id}\n${ref.value}\n`);
      }
    }

    return parts.length > 1 ? parts.join('\n') : null;
  }

  private log(message: string): void {
    const timestamp = new Date().toISOString();
    this.outputChannel.appendLine(`[${timestamp}] [ChatParticipant] ${message}`);
  }

  public dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
