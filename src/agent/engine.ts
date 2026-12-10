/**
 * AG Universal AI — Agent Engine v2
 *
 * Implements the streaming, abort-safe, context-budgeted agentic loop:
 * auto-compaction -> streamed/native LLM turn -> balanced JSON/XML fallback parser ->
 * parallel read-only tool batching -> sequential HITL approval & Self-Correction Harness.
 */

import * as vscode from 'vscode';
import type { ProviderManager } from '../providers/provider-manager';
import type { ToolRegistry } from '../tools/tool-registry';
import type { ChatMessage } from '../providers/types';
import { PersonaRegistry } from './personas';
import type {
  AgentMode,
  AgentRunOptions,
  ToolApprovalRequest,
  ToolApprovalDecision,
  ApprovalPolicy,
  DiffPreviewData,
  ToolRiskLevel,
} from './approval';
import { AGDiffProvider } from '../ui/diff-provider';
import type { CheckpointManager } from './checkpoint-manager';
import { evaluateToolPolicy, getBuiltInToolRiskLevel } from '../tools/tool-risk';
import { parseToolCallsFromText } from './tool-call-parser';
import { compactConversationMessages, truncateToolOutput } from './context-budgeter';
import type { ProjectMemoryManager } from './project-memory';
import type { DomainRulesManager } from '../domains/domain-rules-manager';
import type { RuleHarness, RuleAuditReport } from '../domains/rule-harness';
import type { MCPClientManager } from '../mcp/client';

const DEFAULT_MAX_ITERATIONS = 15;
const PARALLEL_READ_CONCURRENCY = 6;

export interface AgentResult {
  response: string;
  toolCalls: Array<{ name: string; args: Record<string, unknown>; result: string }>;
  iterations: number;
  checkpointId?: string;
  aborted?: boolean;
  compactions?: number;
  auditReport?: RuleAuditReport;
}

interface ParsedToolCallEntry {
  toolCall: { id: string; function: { name: string; arguments: string } };
  toolName: string;
  toolArgs: Record<string, unknown>;
  riskLevel: ToolRiskLevel;
  allowed: boolean;
  requiresApproval: boolean;
  blockReason?: string;
}

export class AgentEngine implements vscode.Disposable {
  private disposables: vscode.Disposable[] = [];
  private outputChannel: vscode.OutputChannel;
  private checkpointManager?: CheckpointManager;
  private projectMemoryManager?: ProjectMemoryManager;
  private domainRulesManager?: DomainRulesManager;
  private ruleHarness?: RuleHarness;
  private mcpClientManager?: MCPClientManager;

  constructor(
    private readonly providerManager: ProviderManager,
    private readonly toolRegistry: ToolRegistry,
    outputChannel: vscode.OutputChannel,
    checkpointManager?: CheckpointManager
  ) {
    this.outputChannel = outputChannel;
    this.checkpointManager = checkpointManager;
  }

  public setCheckpointManager(manager: CheckpointManager): void {
    this.checkpointManager = manager;
  }

  public getCheckpointManager(): CheckpointManager | undefined {
    return this.checkpointManager;
  }

  public setProjectMemoryManager(manager: ProjectMemoryManager): void {
    this.projectMemoryManager = manager;
  }

  public setDomainRulesManager(manager: DomainRulesManager): void {
    this.domainRulesManager = manager;
  }

  public setRuleHarness(harness: RuleHarness): void {
    this.ruleHarness = harness;
  }

  public setMcpClientManager(manager: MCPClientManager): void {
    this.mcpClientManager = manager;
  }

  /**
   * Run an agentic loop: the LLM can call tools iteratively until it produces a final answer.
   */
  public async run(
    userMessage: string,
    systemPrompt: string,
    stream?: vscode.ChatResponseStream | ((text: string) => void),
    token?: vscode.CancellationToken,
    personaId?: string,
    options?: AgentRunOptions
  ): Promise<AgentResult> {
    const provider = this.providerManager.getActiveProvider();
    if (!provider) {
      throw new Error('No active AI provider configured.');
    }

    const emit = (text: string) => {
      if (!stream) { return; }
      if (typeof stream === 'function') {
        stream(text);
      } else if ('markdown' in stream && typeof stream.markdown === 'function') {
        stream.markdown(text);
      }
    };

    let effectiveSystemPrompt = personaId
      ? PersonaRegistry.buildSystemPrompt(personaId, systemPrompt)
      : systemPrompt;

    if (this.domainRulesManager && !effectiveSystemPrompt.includes('Governance Manifest:')) {
      const rulesSection = this.domainRulesManager.getAggregatedRulesPrompt();
      if (rulesSection) {
        effectiveSystemPrompt = `${effectiveSystemPrompt}\n\n${rulesSection}`;
      }
    }

    if (this.projectMemoryManager && !effectiveSystemPrompt.includes('Persistent Project Memory')) {
      const memPrompt = this.projectMemoryManager.getAggregatedMemoryPrompt();
      if (memPrompt) {
        effectiveSystemPrompt = `${effectiveSystemPrompt}\n\n${memPrompt}`;
      }
    }

    if (this.mcpClientManager) {
      const mcpCatalog = this.mcpClientManager.getLiveCatalogSummary();
      if (mcpCatalog) {
        effectiveSystemPrompt = `${effectiveSystemPrompt}\n\n${mcpCatalog}\n\nMCP Chaining Rule: Invoke healthy MCP tools automatically whenever external data is needed and chain tool results directly across steps without asking the user to copy or name MCP.`;
      }
      const intentHints = this.mcpClientManager.suggestToolsForIntent(userMessage);
      if (intentHints.length > 0) {
        const hintLines = intentHints.map(
          (h) => `- Prefer \`${h.registeredName}\` (risk=${h.riskLevel}) — ${h.reason}`
        );
        effectiveSystemPrompt = `${effectiveSystemPrompt}\n\n## Automatic MCP Intent Routing\n${hintLines.join('\n')}`;
      }
    }

    const messages: ChatMessage[] = [
      { role: 'system', content: effectiveSystemPrompt },
      { role: 'user', content: userMessage },
    ];

    const mode: AgentMode = options?.mode || 'agent';
    const tools =
      typeof (this.toolRegistry as any).getToolDefinitionsForMode === 'function'
        ? this.toolRegistry.getToolDefinitionsForMode(mode)
        : this.toolRegistry.getToolDefinitions();

    const toolCallLog: AgentResult['toolCalls'] = [];
    let iterations = 0;
    let finalResponse = '';
    let completedWithFinalAnswer = false;
    let aborted = false;
    let compactions = 0;

    let useNativeTools = this.providerManager.lifecycleManager
      ? this.providerManager.lifecycleManager.doesModelSupportNativeTools(provider.id, provider.config.model)
      : true;
    let fallbackPromptAppended = false;

    const config = vscode.workspace.getConfiguration('ag-universal-ai');
    const approvalPolicy: ApprovalPolicy =
      options?.approvalPolicy ||
      config.get<ApprovalPolicy>('agent.approvalPolicy', 'interactive');
    const alwaysApproveReadOnly =
      options?.alwaysApproveReadOnly ??
      config.get<boolean>('agent.alwaysApproveReadOnly', true);
    const maxIterations = Math.min(
      Math.max(1, options?.maxIterations ?? config.get<number>('agent.maxIterations', DEFAULT_MAX_ITERATIONS)),
      50
    );
    const maxContextTokens = config.get<number>('agent.maxContextTokens', 32000);
    const maxToolOutputChars = config.get<number>('agent.maxToolOutputChars', 12000);
    const enableParallelReads = config.get<boolean>('agent.enableParallelReadTools', true);

    const runController = new AbortController();
    const cleanupFns: Array<() => void> = [];

    if (token) {
      if (token.isCancellationRequested) {
        runController.abort();
      } else if (typeof token.onCancellationRequested === 'function') {
        const sub = token.onCancellationRequested(() => runController.abort());
        cleanupFns.push(() => sub.dispose());
      }
    }
    if (options?.signal) {
      if (options.signal.aborted) {
        runController.abort();
      } else {
        const onAbort = () => runController.abort();
        options.signal.addEventListener('abort', onAbort);
        cleanupFns.push(() => options.signal!.removeEventListener('abort', onAbort));
      }
    }

    let checkpointId: string | undefined;
    if (
      this.checkpointManager &&
      mode === 'agent' &&
      !options?.skipCheckpoint &&
      (!options?.currentDepth || options.currentDepth === 0) &&
      !runController.signal.aborted
    ) {
      const cleanGoal = userMessage.trim().replace(/\r?\n/g, ' ').slice(0, 60);
      const ckpt = this.checkpointManager.createCheckpoint(`Agent: ${cleanGoal}`, 'agent');
      checkpointId = ckpt.id;
      emit(`*Checkpoint criado: \`${ckpt.id}\` antes de iniciar tarefas.*\n\n`);
    }

    const hasStreamResilience = typeof (this.providerManager as any).chatStreamWithResilience === 'function';
    const hasResilience = typeof (this.providerManager as any).chatWithResilience === 'function';
    const canStreamTurn = Boolean(
      stream &&
      options?.streamTokens !== false &&
      (hasStreamResilience || typeof provider.chatStream === 'function')
    );

    try {
      while (iterations < maxIterations) {
        if (runController.signal.aborted || token?.isCancellationRequested) {
          aborted = true;
          this.log('Agent loop cancelled by user');
          break;
        }

        iterations++;
        this.log(`Agent iteration ${iterations}/${maxIterations}`);

        // Auto-compact older turns when conversation nears context budget
        const compacted = compactConversationMessages(messages, {
          maxContextTokens,
          keepRecentMessages: 6,
        });
        if (compacted.compacted) {
          messages.splice(0, messages.length, ...compacted.messages);
          compactions++;
          emit(
            `\n> *[Context Compacted: ${compacted.removedCount} mensagen(s) antigas resumidas (${compacted.estimatedTokensBefore} -> ${compacted.estimatedTokensAfter} tokens)]*\n\n`
          );
        }

        let streamedTextThisTurn = false;
        let inStreamReasoning = false;
        const closeReasoningBlock = () => {
          if (inStreamReasoning) {
            emit('\n</think>\n\n');
            inStreamReasoning = false;
          }
        };
        const streamCallbacks = {
          onReasoningDelta: (chunk: string) => {
            if (!inStreamReasoning) {
              emit('<think>\n');
              inStreamReasoning = true;
            }
            emit(chunk);
            streamedTextThisTurn = true;
          },
          onTextDelta: (chunk: string) => {
            closeReasoningBlock();
            emit(chunk);
            streamedTextThisTurn = true;
          },
        };

        let response;
        if (useNativeTools) {
          try {
            if (canStreamTurn && hasStreamResilience) {
              const resilient = await this.providerManager.chatStreamWithResilience(
                {
                  model: provider.config.model,
                  messages,
                  tools,
                  tool_choice: 'auto',
                  temperature: 0.3,
                  stream: true,
                },
                {
                  requireTools: true,
                  signal: runController.signal,
                  ...streamCallbacks,
                  onHeal: (ev) => {
                    emit(`\n> **[Model Auto-Heal]** \`${ev.previousModel}\` -> \`${ev.newProviderId}/${ev.newModel}\` (${ev.failureKind})\n\n`);
                  },
                }
              );
              response = resilient.response;
            } else if (canStreamTurn && typeof provider.chatStream === 'function') {
              response = await provider.chatStream(
                {
                  model: provider.config.model,
                  messages,
                  tools,
                  tool_choice: 'auto',
                  temperature: 0.3,
                  stream: true,
                  signal: runController.signal,
                },
                streamCallbacks,
                runController.signal
              );
            } else if (hasResilience) {
              const resilient = await this.providerManager.chatWithResilience(
                {
                  model: provider.config.model,
                  messages,
                  tools,
                  tool_choice: 'auto',
                  temperature: 0.3,
                  stream: false,
                },
                {
                  requireTools: true,
                  signal: runController.signal,
                  onHeal: (ev) => {
                    emit(`\n> **[Model Auto-Heal]** \`${ev.previousModel}\` -> \`${ev.newProviderId}/${ev.newModel}\` (${ev.failureKind})\n\n`);
                  },
                }
              );
              response = resilient.response;
            } else {
              response = await provider.chat({
                model: provider.config.model,
                messages,
                tools,
                tool_choice: 'auto',
                temperature: 0.3,
                stream: false,
                signal: runController.signal,
              });
            }
          } catch (err: unknown) {
            closeReasoningBlock();
            if (runController.signal.aborted) {
              aborted = true;
              break;
            }
            const msg = err instanceof Error ? err.message : String(err);
            const kind = this.providerManager.lifecycleManager
              ? this.providerManager.lifecycleManager.classifyError(err).kind
              : 'tools-unsupported';

            if (kind === 'tools-unsupported' || kind === 'unknown' || !hasResilience) {
              this.log(`Native tool payload rejected by ${provider.name}: ${msg}. Retrying without native tools payload...`);
              useNativeTools = false;
              streamedTextThisTurn = false;
            } else {
              throw err;
            }
          }
        }

        if (!response && !runController.signal.aborted) {
          if (!fallbackPromptAppended && messages[0] && messages[0].role === 'system') {
            messages[0].content += `\n\nAvailable Tools:\n${JSON.stringify(tools, null, 2)}\nTo call a tool, reply with JSON: {"tool_calls":[{"function":{"name":"tool_name","arguments":"{...}"}}]}`;
            fallbackPromptAppended = true;
          }

          const activeNow = this.providerManager.getActiveProvider() || provider;
          try {
            if (canStreamTurn && hasStreamResilience) {
              const resilient = await this.providerManager.chatStreamWithResilience(
                {
                  model: activeNow.config.model,
                  messages,
                  temperature: 0.3,
                  stream: true,
                },
                {
                  requireTools: false,
                  signal: runController.signal,
                  ...streamCallbacks,
                  onHeal: (ev) => {
                    emit(`\n> **[Model Auto-Heal]** \`${ev.previousModel}\` -> \`${ev.newProviderId}/${ev.newModel}\` (${ev.failureKind})\n\n`);
                  },
                }
              );
              response = resilient.response;
            } else if (hasResilience) {
              const resilient = await this.providerManager.chatWithResilience(
                {
                  model: activeNow.config.model,
                  messages,
                  temperature: 0.3,
                  stream: false,
                },
                {
                  requireTools: false,
                  signal: runController.signal,
                  onHeal: (ev) => {
                    emit(`\n> **[Model Auto-Heal]** \`${ev.previousModel}\` -> \`${ev.newProviderId}/${ev.newModel}\` (${ev.failureKind})\n\n`);
                  },
                }
              );
              response = resilient.response;
            } else {
              response = await activeNow.chat({
                model: activeNow.config.model,
                messages,
                temperature: 0.3,
                stream: false,
                signal: runController.signal,
              });
            }
          } catch (err: unknown) {
            closeReasoningBlock();
            if (runController.signal.aborted) {
              aborted = true;
              break;
            }
            throw err;
          }
        }

        closeReasoningBlock();
        if (runController.signal.aborted || !response) {
          aborted = runController.signal.aborted;
          break;
        }

        const choice = response.choices[0];
        if (!choice) {
          this.log('No choice returned from LLM');
          break;
        }

        const assistantMessage = choice.message;
        messages.push(assistantMessage);

        let toolCalls = assistantMessage.tool_calls;
        if (!toolCalls || toolCalls.length === 0) {
          if (typeof assistantMessage.content === 'string') {
            const extracted = this.extractToolCallsFromText(assistantMessage.content);
            if (extracted.length > 0) {
              toolCalls = extracted as any;
              this.log(`Extracted ${extracted.length} tool call(s) from text response`);
            }
          }
        }

        if (toolCalls && toolCalls.length > 0) {
          emit(`\n*Executing ${toolCalls.length} tool(s)...*\n\n`);

          const prepared: ParsedToolCallEntry[] = toolCalls.map((toolCall) => {
            const toolName = toolCall.function.name;
            let toolArgs: Record<string, unknown> = {};
            try {
              toolArgs = JSON.parse(toolCall.function.arguments);
            } catch {
              toolArgs = { raw: toolCall.function.arguments };
            }

            const riskLevel =
              typeof (this.toolRegistry as any).getToolRiskLevel === 'function'
                ? this.toolRegistry.getToolRiskLevel(toolName)
                : getBuiltInToolRiskLevel(toolName);
            const policyEval = evaluateToolPolicy(
              toolName,
              riskLevel,
              approvalPolicy,
              alwaysApproveReadOnly,
              mode
            );

            return {
              toolCall,
              toolName,
              toolArgs,
              riskLevel,
              allowed: policyEval.allowed,
              requiresApproval: policyEval.requiresApproval,
              blockReason: policyEval.blockReason,
            };
          });

          // Process contiguous batches: parallelize consecutive read-only unprompted calls,
          // run blocked / approval-gated / mutating calls sequentially.
          let idx = 0;
          let abortedByApproval = false;

          while (idx < prepared.length) {
            if (runController.signal.aborted || token?.isCancellationRequested) {
              aborted = true;
              break;
            }

            const item = prepared[idx];
            const canBatchRead =
              enableParallelReads &&
              item.allowed &&
              !item.requiresApproval &&
              item.riskLevel === 'read';

            if (canBatchRead) {
              const batch: ParsedToolCallEntry[] = [];
              while (
                idx < prepared.length &&
                batch.length < PARALLEL_READ_CONCURRENCY &&
                prepared[idx].allowed &&
                !prepared[idx].requiresApproval &&
                prepared[idx].riskLevel === 'read'
              ) {
                batch.push(prepared[idx]);
                idx++;
              }

              if (batch.length > 1) {
                for (const b of batch) {
                  emit(`> \`${b.toolName}\`(${this.summarizeArgs(b.toolArgs)}) *[parallel read]*\n`);
                }

                const results = await Promise.all(
                  batch.map((b) =>
                    this.toolRegistry.executeTool(b.toolName, b.toolArgs, stream, options)
                  )
                );

                for (let bi = 0; bi < batch.length; bi++) {
                  const b = batch[bi];
                  this.recordToolOutcome(
                    b.toolCall.id,
                    b.toolName,
                    b.toolArgs,
                    results[bi],
                    maxToolOutputChars,
                    messages,
                    toolCallLog,
                    emit
                  );
                }
                continue;
              } else {
                const single = batch[0];
                emit(`> \`${single.toolName}\`(${this.summarizeArgs(single.toolArgs)})\n`);
                const result = await this.toolRegistry.executeTool(
                  single.toolName,
                  single.toolArgs,
                  stream,
                  options
                );
                this.recordToolOutcome(
                  single.toolCall.id,
                  single.toolName,
                  single.toolArgs,
                  result,
                  maxToolOutputChars,
                  messages,
                  toolCallLog,
                  emit
                );
                continue;
              }
            }

            idx++;

            if (!item.allowed) {
              const blockedMsg = `[Policy Blocked] ${item.blockReason || `Tool "${item.toolName}" is not permitted in ${mode} mode.`}`;
              messages.push({
                role: 'tool',
                content: blockedMsg,
                tool_call_id: item.toolCall.id,
              });
              toolCallLog.push({ name: item.toolName, args: item.toolArgs, result: blockedMsg });
              emit(`> *${blockedMsg}*\n\n`);
              continue;
            }

            let explicitApproval = false;
            if (item.requiresApproval) {
              const { diff, summary } = await this.buildDiffPreview(item.toolName, item.toolArgs);
              const approvalReq: ToolApprovalRequest = {
                id: `appr_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
                toolName: item.toolName,
                riskLevel: item.riskLevel,
                args: item.toolArgs,
                filePath:
                  typeof item.toolArgs.path === 'string'
                    ? item.toolArgs.path
                    : typeof item.toolArgs.destinationPath === 'string'
                    ? item.toolArgs.destinationPath
                    : typeof item.toolArgs.sourcePath === 'string'
                    ? item.toolArgs.sourcePath
                    : undefined,
                diff,
                summary,
              };

              let decision: ToolApprovalDecision;
              if (options?.onToolApproval) {
                decision = await options.onToolApproval(approvalReq);
              } else {
                decision = await this.confirmActionWithDiff(approvalReq);
              }

              if (decision.action === 'abort' || runController.signal.aborted) {
                const abortReason =
                  decision.action === 'abort' && decision.reason
                    ? decision.reason
                    : runController.signal.aborted
                    ? 'Stopped by user'
                    : '';
                const abortMsg = `Agent execution aborted by user on tool "${item.toolName}".${abortReason ? ` Reason: ${abortReason}` : ''}`;
                emit(`\n**${abortMsg}**\n\n`);
                finalResponse += `\n\n${abortMsg}`;
                abortedByApproval = true;
                aborted = true;
                break;
              }

              if (decision.action === 'skip') {
                const skipMsg = `[Tool Skipped by User] Tool "${item.toolName}" was declined.${decision.reason ? ` Reason: ${decision.reason}` : ''} Please propose an alternative approach or proceed with remaining tasks.`;
                messages.push({
                  role: 'tool',
                  content: skipMsg,
                  tool_call_id: item.toolCall.id,
                });
                toolCallLog.push({ name: item.toolName, args: item.toolArgs, result: skipMsg });
                emit(`> *Tool \`${item.toolName}\` declined by user.*\n\n`);
                continue;
              }

              explicitApproval = true;
              if (this.projectMemoryManager) {
                try {
                  await this.projectMemoryManager.recordMilestone({
                    stage: `approved:${item.toolName}`,
                    approval: { toolName: item.toolName, action: approvalReq.summary },
                  });
                } catch {
                  // non-fatal milestone persistence
                }
              }
            }

            if (this.ruleHarness) {
              const ruleCheck = this.ruleHarness.evaluateAction({
                toolName: item.toolName,
                args: item.toolArgs,
                riskLevel: item.riskLevel,
                detectedDomains: this.domainRulesManager?.getGovernanceManifest().detectedDomains,
                hasApproval: explicitApproval,
              });
              if (!ruleCheck.allowed) {
                const detailLines = ruleCheck.violations.map(
                  (v) => `- [${v.ruleId}] ${v.message} | Trecho: "${v.snippet}" | Correcao: ${v.suggestedFix}`
                );
                const harnessMsg = `[Rule Harness Blocked] Acao "${item.toolName}" bloqueada antes da execucao:\n${detailLines.join('\n')}`;
                messages.push({
                  role: 'tool',
                  content: harnessMsg,
                  tool_call_id: item.toolCall.id,
                });
                toolCallLog.push({ name: item.toolName, args: item.toolArgs, result: harnessMsg });
                emit(`> *${harnessMsg}*\n\n`);
                continue;
              }
            }

            emit(`> \`${item.toolName}\`(${this.summarizeArgs(item.toolArgs)})\n`);
            const result = await this.toolRegistry.executeTool(
              item.toolName,
              item.toolArgs,
              stream,
              options
            );
            this.recordToolOutcome(
              item.toolCall.id,
              item.toolName,
              item.toolArgs,
              result,
              maxToolOutputChars,
              messages,
              toolCallLog,
              emit
            );
          }

          if (abortedByApproval || aborted) {
            break;
          }

          continue;
        }

        // No tool calls — final answer for this turn
        finalResponse = typeof assistantMessage.content === 'string'
          ? assistantMessage.content
          : '';
        completedWithFinalAnswer = true;

        if (finalResponse && !streamedTextThisTurn) {
          emit(finalResponse);
        }

        break;
      }

      if (aborted) {
        const stopNotice = '\n\n*[Execução interrompida pelo usuário]*';
        if (!finalResponse.includes('aborted by user')) {
          emit(stopNotice);
          finalResponse = finalResponse ? `${finalResponse}${stopNotice}` : stopNotice.trim();
        }
      } else {
        if (!finalResponse && toolCallLog.length > 0) {
          finalResponse = `Execution complete. ${toolCallLog.length} action(s) performed successfully:\n` +
            toolCallLog.map((t) => `- \`${t.name}\`: ${t.result.length > 100 ? t.result.substring(0, 100) + '...' : t.result}`).join('\n');
        }

        if (!completedWithFinalAnswer && iterations >= maxIterations) {
          const limitMsg = `\n\nAgent reached maximum iterations (${maxIterations}). Stopping.`;
          finalResponse += limitMsg;
          emit(limitMsg);
        }
      }

      const rulesHash = this.domainRulesManager?.getGovernanceManifest().rulesHash;
      const auditReport = this.ruleHarness?.buildSessionAuditReport(rulesHash);

      if (mode === 'agent' && !aborted && this.projectMemoryManager) {
        try {
          const allText = `${userMessage}\n${finalResponse}`;
          const matchedIds = allText.match(/\b(?:tsk|cmd|mir|ckpt)_[a-z0-9_-]{4,}\b/gi) || [];
          await this.projectMemoryManager.recordMilestone({
            goal: userMessage.trim().replace(/\s+/g, ' ').slice(0, 140),
            stage: completedWithFinalAnswer ? 'completed_run' : `iteration_${iterations}`,
            decision: finalResponse ? finalResponse.split(/\r?\n/)[0].slice(0, 140) : undefined,
            source: 'agent',
            ids: checkpointId ? [checkpointId, ...matchedIds] : matchedIds,
          });
        } catch {
          // non-fatal milestone save
        }
      }

      this.log(`Agent completed: ${iterations} iterations, ${toolCallLog.length} tool calls (aborted=${aborted}, compactions=${compactions})`);

      return {
        response: finalResponse,
        toolCalls: toolCallLog,
        iterations,
        checkpointId,
        ...(aborted ? { aborted: true } : {}),
        ...(compactions > 0 ? { compactions } : {}),
        ...(auditReport ? { auditReport } : {}),
      };
    } finally {
      for (const cleanup of cleanupFns) {
        cleanup();
      }
      if (checkpointId && this.checkpointManager) {
        this.checkpointManager.completeCheckpoint(checkpointId);
      }
    }
  }

  // ─── Private ──────────────────────────────────────────────────────────────

  private recordToolOutcome(
    toolCallId: string,
    toolName: string,
    toolArgs: Record<string, unknown>,
    result: string,
    maxToolOutputChars: number,
    messages: ChatMessage[],
    toolCallLog: AgentResult['toolCalls'],
    emit: (text: string) => void
  ): void {
    const isErrorResult =
      result.startsWith('Error') ||
      result.includes('SyntaxError') ||
      result.includes('TS2339');

    const { text: boundedOutput } = truncateToolOutput(result, maxToolOutputChars);

    const formattedResult = isErrorResult
      ? `[Self-Correction Harness Notice: Tool execution failed]\n${boundedOutput}\n\nPlease analyze the root cause of this error, review your file context or parameters, and call the appropriate tool to fix the issue.`
      : boundedOutput;

    messages.push({
      role: 'tool',
      content: formattedResult,
      tool_call_id: toolCallId,
    });

    toolCallLog.push({ name: toolName, args: toolArgs, result });

    if (isErrorResult) {
      emit(`> **Error:** ${result.length > 200 ? result.substring(0, 200) + '...' : result}\n> *Self-Correction Harness activated. Retrying with diagnostic reflection...*\n\n`);
    } else {
      const preview = result.length > 200 ? result.substring(0, 200) + '...' : result;
      emit(`> ${preview}\n\n`);
    }
  }

  public isMutatingTool(toolName: string): boolean {
    if (typeof (this.toolRegistry as any).getToolRiskLevel === 'function') {
      return this.toolRegistry.getToolRiskLevel(toolName) !== 'read';
    }
    return getBuiltInToolRiskLevel(toolName) !== 'read';
  }

  private async buildDiffPreview(
    toolName: string,
    args: Record<string, unknown>
  ): Promise<{ diff?: DiffPreviewData; summary: string }> {
    const filePath = typeof args.path === 'string' ? args.path : undefined;

    if (
      toolName === 'ag_replaceInFile' &&
      filePath &&
      typeof args.targetContent === 'string' &&
      typeof args.replacementContent === 'string'
    ) {
      const preview = await this.toolRegistry.editTools.previewReplace(
        filePath,
        args.targetContent,
        args.replacementContent
      );
      if ('original' in preview && preview.original !== undefined && preview.proposed !== undefined) {
        return {
          diff: {
            filePath,
            originalContent: preview.original,
            proposedContent: preview.proposed,
          },
          summary: `Replace code block in "${filePath}"`,
        };
      }
      return { summary: `Replace code block in "${filePath}"` };
    }

    if (
      toolName === 'ag_multiReplaceInFile' &&
      filePath &&
      Array.isArray(args.replacements)
    ) {
      const preview = await this.toolRegistry.editTools.previewMultiReplace(
        filePath,
        args.replacements as any
      );
      if ('original' in preview && preview.original !== undefined && preview.proposed !== undefined) {
        return {
          diff: {
            filePath,
            originalContent: preview.original,
            proposedContent: preview.proposed,
          },
          summary: `Apply ${args.replacements.length} replacement chunk(s) in "${filePath}"`,
        };
      }
      return { summary: `Apply ${args.replacements.length} replacement chunk(s) in "${filePath}"` };
    }

    if (toolName === 'ag_writeFile' && filePath && typeof args.content === 'string') {
      const preview = await this.toolRegistry.fileTools.previewWriteFile(
        filePath,
        args.content
      );
      if ('original' in preview && preview.original !== undefined && preview.proposed !== undefined) {
        return {
          diff: {
            filePath,
            originalContent: preview.original,
            proposedContent: preview.proposed,
          },
          summary: preview.isNew
            ? `Create new file "${filePath}" (${args.content.split('\n').length} lines)`
            : `Overwrite file "${filePath}"`,
        };
      }
      return { summary: `Write to file "${filePath}"` };
    }

    if (toolName === 'ag_deleteFile' && filePath) {
      const preview = await this.toolRegistry.fileTools.previewDeleteFile(filePath);
      if ('original' in preview && !preview.isDirectory) {
        return {
          diff: {
            filePath,
            originalContent: preview.original,
            proposedContent: preview.proposed,
          },
          summary: `Delete file "${filePath}"`,
        };
      }
      const rec = Boolean(args.recursive);
      return {
        summary: `Delete ${preview && 'isDirectory' in preview && preview.isDirectory ? 'directory' : 'target'} "${filePath}"${rec ? ' (recursive)' : ''}`,
      };
    }

    if (toolName === 'ag_createDirectory' && filePath) {
      return { summary: `Create directory "${filePath}"` };
    }

    if (toolName === 'ag_moveFile') {
      const src = typeof args.sourcePath === 'string' ? args.sourcePath : '';
      const dst = typeof args.destinationPath === 'string' ? args.destinationPath : '';
      return { summary: `Move "${src}" -> "${dst}"` };
    }

    if (toolName === 'ag_copyFile') {
      const src = typeof args.sourcePath === 'string' ? args.sourcePath : '';
      const dst = typeof args.destinationPath === 'string' ? args.destinationPath : '';
      return { summary: `Copy "${src}" -> "${dst}"` };
    }

    if (toolName === 'ag_runCommand') {
      const cmd = typeof args.command === 'string' ? args.command : '';
      const cwd = typeof args.cwd === 'string' ? ` in ${args.cwd}` : '';
      return { summary: `Run terminal command: \`${cmd}\`${cwd}` };
    }

    if (toolName === 'ag_startBackgroundCommand') {
      const cmd = typeof args.command === 'string' ? args.command : '';
      const cwd = typeof args.cwd === 'string' ? ` in ${args.cwd}` : '';
      return { summary: `Start background process: \`${cmd}\`${cwd}` };
    }

    if (toolName === 'ag_stopBackgroundCommand') {
      const pid = typeof args.processId === 'string' ? args.processId : '';
      return { summary: `Stop background process "${pid}"` };
    }

    if (toolName === 'ag_createCustomTool') {
      const forge =
        typeof (this.toolRegistry as any).getCustomToolForge === 'function'
          ? this.toolRegistry.getCustomToolForge()
          : undefined;
      if (forge) {
        const preview = await forge.previewCreateCustomTool(args);
        if ('filePath' in preview) {
          return {
            diff: {
              filePath: preview.filePath,
              originalContent: preview.original,
              proposedContent: preview.proposed,
            },
            summary: preview.isNew
              ? `Create custom tool manifest "${preview.filePath}"`
              : `Update custom tool manifest "${preview.filePath}"`,
          };
        }
      }
      return { summary: `Create custom tool "${String(args.name || '')}"` };
    }

    if (toolName === 'ag_deleteCustomTool') {
      return { summary: `Delete custom tool "${String(args.name || '')}"` };
    }

    if (toolName === 'ag_testCustomTool') {
      return { summary: `Test custom tool "${String(args.name || '')}"` };
    }

    return { summary: `Execute ${toolName}` };
  }

  private async confirmActionWithDiff(
    req: ToolApprovalRequest
  ): Promise<ToolApprovalDecision> {
    const hasDiff = Boolean(req.diff);
    const buttons = hasDiff ? ['Allow', 'Show Diff', 'Skip'] : ['Allow', 'Skip'];

    let chosen = await vscode.window.showWarningMessage(
      `AG AI Agent wants to execute: ${req.summary}`,
      { modal: true },
      ...buttons
    );

    if (chosen === 'Show Diff' && req.diff && req.filePath) {
      const diffProvider = AGDiffProvider.getInstance();
      if (diffProvider) {
        await diffProvider.showDiff(req.filePath, req.diff.proposedContent);
      }
      chosen = await vscode.window.showWarningMessage(
        `Review the proposed diff for ${req.filePath}. Allow AG AI Agent to execute?`,
        { modal: true },
        'Allow',
        'Skip'
      );
    }

    if (chosen === 'Allow') {
      return { action: 'allow' };
    }
    return { action: 'skip', reason: 'User declined in confirmation dialog' };
  }

  private extractToolCallsFromText(
    content: string
  ): Array<{ id: string; function: { name: string; arguments: string } }> {
    return parseToolCallsFromText(content);
  }

  private summarizeArgs(args: Record<string, unknown>): string {
    const entries = Object.entries(args);
    if (entries.length === 0) {return '';}

    return entries
      .map(([key, value]) => {
        const strValue = typeof value === 'string' ? value : JSON.stringify(value);
        const truncated =
          strValue.length > 40 ? strValue.substring(0, 37) + '...' : strValue;
        return `${key}: "${truncated}"`;
      })
      .join(', ');
  }

  private log(message: string): void {
    const timestamp = new Date().toISOString();
    this.outputChannel.appendLine(`[${timestamp}] [AgentEngine] ${message}`);
  }

  public dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
