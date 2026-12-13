/**
 * AG Universal AI - Autonomous Queue Task Runner
 *
 * Consumes Mission Control formatted tasks (description, acceptance_criteria, allowed_scope),
 * routes them by cost tier, enforces RuleHarness + ProjectMemory + MCP integration,
 * and produces a verifiable completion payload compatible with task_complete / task_fail.
 */

import type { AgentEngine, AgentResult } from './engine';
import type { RuleAuditReport } from '../domains/rule-harness';
import type { CostRouter, CostRouteCandidate, CostTier } from '../providers/cost-router';

export interface QueueTaskEnvelope {
  id: string;
  title: string;
  description: string;
  acceptance_criteria?: string[];
  allowed_scope?: string[];
  priority?: 'low' | 'normal' | 'high' | 'urgent';
  links?: string[];
  complexityHint?: 'low' | 'medium' | 'high';
  forceTier?: CostTier;
}

export interface QueueTaskEvidence {
  tierUsed?: CostTier;
  presetId?: string;
  iterations: number;
  toolCallsCount: number;
  toolNames: string[];
  durationMs: number;
  auditReport?: RuleAuditReport;
}

export interface QueueTaskResult {
  task_id: string;
  status: 'done' | 'failed';
  result: string;
  fail_reason?: string;
  links: string[];
  evidence: QueueTaskEvidence;
}

export class QueueTaskRunner {
  constructor(
    private readonly engine: AgentEngine,
    private readonly costRouter?: CostRouter
  ) {}

  public buildPrompt(task: QueueTaskEnvelope): string {
    const sections: string[] = [
      '[ISOLATED QUEUE CONTEXT] Execute ONLY the task below. Ignore any unrelated open editor tabs, local notes, or prior chat sessions.',
      '',
      `## Queue Task ${task.id}: ${task.title}`,
      '',
      '### Description',
      task.description.trim(),
    ];

    if (task.acceptance_criteria && task.acceptance_criteria.length > 0) {
      sections.push('', '### Acceptance Criteria (Mandatory)');
      for (const crit of task.acceptance_criteria) {
        sections.push(`- ${crit}`);
      }
    }

    if (task.allowed_scope && task.allowed_scope.length > 0) {
      sections.push('', `### Allowed Scope\n${task.allowed_scope.join(', ')}`);
    }

    if (task.links && task.links.length > 0) {
      sections.push('', '### Reference Links', ...task.links.map((l) => `- ${l}`));
    }

    return sections.join('\n');
  }

  public async runTask(
    task: QueueTaskEnvelope,
    systemPrompt = 'You are AG Universal AI executing a closed queue task accurately and safely.',
    candidates?: CostRouteCandidate[]
  ): Promise<QueueTaskResult> {
    const startedAt = Date.now();
    const prompt = this.buildPrompt(task);

    let selectedPreset: CostRouteCandidate | undefined;
    let tierUsed: CostTier | undefined;

    if (this.costRouter && candidates && candidates.length > 0) {
      const decision = this.costRouter.selectPreset(`${task.title}\n${task.description}`, candidates, {
        forceTier: task.forceTier,
        complexityHint: task.complexityHint,
      });
      selectedPreset = decision.selected;
      tierUsed = decision.targetTier;
    } else if (this.costRouter) {
      tierUsed = this.costRouter.classifyTaskTier(`${task.title}\n${task.description}`, {
        forceTier: task.forceTier,
        complexityHint: task.complexityHint,
      });
    }

    let agentRes: AgentResult;
    try {
      agentRes = await this.engine.run(prompt, systemPrompt, undefined, undefined, undefined, {
        mode: 'agent',
        streamTokens: false,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      const durationMs = Date.now() - startedAt;
      if (this.costRouter && selectedPreset) {
        this.costRouter.recordOutcome({
          taskId: task.id,
          presetId: selectedPreset.presetId,
          providerId: selectedPreset.providerId,
          model: selectedPreset.model,
          tier: selectedPreset.tier,
          promptTokens: 0,
          completionTokens: 0,
          estimatedUsd: 0,
          durationMs,
          success: false,
          isRework: true,
        });
      }
      return {
        task_id: task.id,
        status: 'failed',
        result: '',
        fail_reason: msg,
        links: task.links ? [...task.links] : [],
        evidence: {
          tierUsed,
          presetId: selectedPreset?.presetId,
          iterations: 0,
          toolCallsCount: 0,
          toolNames: [],
          durationMs,
        },
      };
    }

    const durationMs = Date.now() - startedAt;
    const blockedByHarness = Boolean(
      agentRes.auditReport && agentRes.auditReport.blockedChecks > 0 && agentRes.toolCalls.some((t) => t.result.includes('[Rule Harness Blocked]'))
    );
    const failed = Boolean(agentRes.aborted) || (!agentRes.response.trim() && agentRes.toolCalls.length === 0);

    if (this.costRouter && selectedPreset) {
      this.costRouter.recordOutcome({
        taskId: task.id,
        presetId: selectedPreset.presetId,
        providerId: selectedPreset.providerId,
        model: selectedPreset.model,
        tier: selectedPreset.tier,
        promptTokens: Math.ceil(prompt.length / 4),
        completionTokens: Math.ceil((agentRes.response || '').length / 4),
        estimatedUsd:
          selectedPreset.tier === 'paid-escalation'
            ? ((prompt.length + (agentRes.response || '').length) / 4 / 1_000_000) *
              (selectedPreset.estimatedCostPer1MTokens ?? 5)
            : 0,
        durationMs,
        success: !failed && !blockedByHarness,
        isRework: failed || blockedByHarness,
      });
    }

    const urlsFound = (agentRes.response.match(/https?:\/\/[^\s)>\]]+/gi) || [])
      .map((u) => u.replace(/[.,;:!?]+$/, ''))
      .slice(0, 10);
    const links = [...new Set([...(task.links || []), ...urlsFound])];

    return {
      task_id: task.id,
      status: failed ? 'failed' : 'done',
      result: agentRes.response.trim() || `Executed ${agentRes.toolCalls.length} tool call(s).`,
      ...(failed ? { fail_reason: 'Execution aborted or produced empty response.' } : {}),
      links,
      evidence: {
        tierUsed,
        presetId: selectedPreset?.presetId,
        iterations: agentRes.iterations,
        toolCallsCount: agentRes.toolCalls.length,
        toolNames: agentRes.toolCalls.map((t) => t.name),
        durationMs,
        ...(agentRes.auditReport ? { auditReport: agentRes.auditReport } : {}),
      },
    };
  }
}
