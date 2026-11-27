/**
 * AG Universal AI — Plan Executor
 *
 * Orchestrates ExecutionPlan lifecycles produced by AgentPlanner, tracking step
 * state transitions (pending -> in_progress -> completed/failed), executing steps
 * cleanly through AgentEngine v2, and rendering stepper Markdown updates.
 */

import * as vscode from 'vscode';
import type { ToolRegistry } from '../tools/tool-registry';
import type { ExecutionPlan, PlanStep } from './planner';
import type { AgentEngine, AgentResult } from './engine';
import type { AgentRunOptions } from './approval';
import type { CheckpointManager } from './checkpoint-manager';

export interface PlanExecutionSummary {
  plan: ExecutionPlan;
  result: AgentResult;
}

export class PlanExecutor {
  constructor(
    private readonly toolRegistry: ToolRegistry,
    private readonly checkpointManager?: CheckpointManager
  ) {}

  public startStep(step: PlanStep): void {
    step.status = 'in_progress';
  }

  public completeStep(step: PlanStep, result: string): void {
    step.status = 'completed';
    step.result = result;
  }

  public failStep(step: PlanStep, error: string): void {
    step.status = 'failed';
    step.result = `Failed: ${error}`;
  }

  public getProgressSummary(plan: ExecutionPlan): {
    total: number;
    completed: number;
    failed: number;
    pending: number;
    inProgress: number;
  } {
    let completed = 0;
    let failed = 0;
    let pending = 0;
    let inProgress = 0;

    for (const s of plan.steps) {
      if (s.status === 'completed') { completed++; }
      else if (s.status === 'failed') { failed++; }
      else if (s.status === 'in_progress') { inProgress++; }
      else { pending++; }
    }

    return {
      total: plan.steps.length,
      completed,
      failed,
      pending,
      inProgress,
    };
  }

  /**
   * Execute a single step directly against ToolRegistry.
   */
  public async executeStep(
    step: PlanStep,
    contextArgs?: Record<string, unknown>
  ): Promise<string> {
    this.startStep(step);

    if (!step.toolName) {
      this.completeStep(step, 'Step executed conceptually.');
      return step.result || 'Step executed conceptually.';
    }

    try {
      const result = await this.toolRegistry.executeTool(step.toolName, contextArgs || {});
      this.completeStep(step, result);
      return result;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.failStep(step, msg);
      return step.result || `Failed: ${msg}`;
    }
  }

  /**
   * Execute a full ExecutionPlan step-by-step via AgentEngine v2, updating
   * step states live and halting cleanly on cancellation/abort.
   */
  public async executePlan(
    plan: ExecutionPlan,
    agentEngine: AgentEngine,
    systemPrompt: string,
    stream?: vscode.ChatResponseStream | ((text: string) => void),
    token?: vscode.CancellationToken,
    personaId?: string,
    options?: AgentRunOptions
  ): Promise<PlanExecutionSummary> {
    const emit = (text: string): void => {
      if (!stream) { return; }
      if (typeof stream === 'function') {
        stream(text);
      } else if ('markdown' in stream && typeof stream.markdown === 'function') {
        stream.markdown(text);
      }
    };

    const steps =
      plan.steps.length > 0
        ? plan.steps
        : [
            {
              id: 1,
              description: plan.goal,
              expectedOutcome: 'Complete requested task',
              status: 'pending' as const,
            },
          ];
    plan.steps = steps;

    emit(`${this.renderPlanMarkdown(plan)}\n\n`);

    const aggregatedToolCalls: AgentResult['toolCalls'] = [];
    const stepSummaries: string[] = [];
    let totalIterations = 0;
    let totalCompactions = 0;
    let rootCheckpointId: string | undefined;
    let lastCheckpointId: string | undefined;
    let aborted = false;

    const ckptMgr = this.checkpointManager || agentEngine.getCheckpointManager();
    const mode = options?.mode || 'agent';
    if (
      ckptMgr &&
      mode === 'agent' &&
      !options?.skipCheckpoint &&
      !token?.isCancellationRequested &&
      !options?.signal?.aborted
    ) {
      const cleanGoal = plan.goal.trim().replace(/\r?\n/g, ' ').slice(0, 60);
      const rootCkpt = ckptMgr.createCheckpoint(`Plan: ${cleanGoal}`, 'agent');
      rootCheckpointId = rootCkpt.id;
      emit(`*Checkpoint criado: \`${rootCkpt.id}\` antes de iniciar o plano.*\n\n`);
    }

    try {
      for (const step of steps) {
        if (token?.isCancellationRequested || options?.signal?.aborted) {
          aborted = true;
          break;
        }

        this.startStep(step);
        emit(`\n[RUNNING] **Step ${step.id}:** ${step.description}\n\n`);

        const priorContext =
          stepSummaries.length > 0
            ? `\nCompleted Earlier Steps:\n${stepSummaries.join('\n')}\n`
            : '';

        const stepPrompt =
          `Overall Goal: ${plan.goal}\n` +
          `Strategy: ${plan.rationale}\n` +
          priorContext +
          `Current Step ${step.id}: ${step.description}` +
          (step.toolName ? ` (suggested tool: ${step.toolName})` : '') +
          (step.expectedOutcome ? `\nExpected Outcome: ${step.expectedOutcome}` : '');

        try {
          const stepResult = await agentEngine.run(
            stepPrompt,
            systemPrompt,
            stream,
            token,
            personaId,
            {
              ...options,
              maxIterations: options?.maxIterations ?? 8,
              skipCheckpoint: Boolean(rootCheckpointId) || options?.skipCheckpoint,
            }
          );

          totalIterations += stepResult.iterations;
          totalCompactions += stepResult.compactions || 0;
          if (stepResult.checkpointId) {
            lastCheckpointId = stepResult.checkpointId;
          }
          aggregatedToolCalls.push(...stepResult.toolCalls);

          if (stepResult.aborted) {
            this.failStep(step, 'Interrupted by user');
            emit(`\n[FAILED] **Step ${step.id}:** Interrupted by user\n`);
            aborted = true;
            break;
          }

          const summaryText = stepResult.response || `Completed Step ${step.id}.`;
          this.completeStep(step, summaryText);
          stepSummaries.push(`- Step ${step.id}: ${summaryText.slice(0, 300)}`);
          emit(`\n[DONE] **Step ${step.id}:** Completed\n\n`);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          this.failStep(step, msg);
          emit(`\n[FAILED] **Step ${step.id}:** ${msg}\n`);
          aborted = Boolean(token?.isCancellationRequested || options?.signal?.aborted);
          break;
        }
      }
    } finally {
      if (rootCheckpointId && ckptMgr) {
        ckptMgr.completeCheckpoint(rootCheckpointId);
      }
    }

    const finalResponse =
      `${this.renderPlanMarkdown(plan)}\n\n` +
      (stepSummaries.length > 0 ? stepSummaries.join('\n') : '');

    return {
      plan,
      result: {
        response: finalResponse,
        toolCalls: aggregatedToolCalls,
        iterations: totalIterations,
        checkpointId: rootCheckpointId || lastCheckpointId,
        ...(aborted ? { aborted: true } : {}),
        ...(totalCompactions > 0 ? { compactions: totalCompactions } : {}),
      },
    };
  }

  /**
   * Render plan status as Markdown for display in the chat stream.
   */
  public renderPlanMarkdown(plan: ExecutionPlan): string {
    const lines: string[] = [`### Execution Plan: ${plan.goal}\n`];
    if (plan.rationale) {
      lines.push(`*Strategy: ${plan.rationale}*\n`);
    }

    for (const s of plan.steps) {
      let statusTag = '[PENDING]';
      if (s.status === 'in_progress') { statusTag = '[RUNNING]'; }
      else if (s.status === 'completed') { statusTag = '[DONE]'; }
      else if (s.status === 'failed') { statusTag = '[FAILED]'; }

      lines.push(`${statusTag} **Step ${s.id}:** ${s.description}`);
    }

    return lines.join('\n');
  }
}
