/**
 * AG Universal AI - Cost Router, Rework Meter & Weekly Telemetry Exporter
 *
 * Routes tasks by cost tier ('free-fast', 'free-strong', 'paid-escalation'),
 * tracks rework rate per preset to automatically demote unreliable models,
 * and exports weekly cost/rework summaries for escalation audits.
 */

export type CostTier = 'free-fast' | 'free-strong' | 'paid-escalation';

export interface CostRouteCandidate {
  presetId: string;
  providerId: string;
  model: string;
  tier: CostTier;
  estimatedCostPer1MTokens?: number;
  healthy?: boolean;
}

export interface CostRouteDecision {
  selected: CostRouteCandidate;
  targetTier: CostTier;
  escalated: boolean;
  demotedPresets: string[];
  reason: string;
}

export interface TaskCostRecord {
  taskId: string;
  presetId: string;
  providerId: string;
  model: string;
  tier: CostTier;
  promptTokens: number;
  completionTokens: number;
  estimatedUsd: number;
  durationMs: number;
  success: boolean;
  isRework?: boolean;
  timestamp?: number;
}

export interface PresetReworkStats {
  presetId: string;
  providerId: string;
  model: string;
  tier: CostTier;
  totalRuns: number;
  reworkCount: number;
  reworkRate: number;
  demoted: boolean;
  totalTokens: number;
  totalEstimatedUsd: number;
}

export interface WeeklyCostReport {
  generatedAt: number;
  windowStart: number;
  windowEnd: number;
  totalTasks: number;
  totalTokens: number;
  totalEstimatedUsd: number;
  byTier: Record<
    CostTier,
    {
      tasks: number;
      reworks: number;
      tokens: number;
      estimatedUsd: number;
    }
  >;
  presets: PresetReworkStats[];
  markdownSummary: string;
}

const DEFAULT_REWORK_DEMOTE_THRESHOLD = 0.35;
const DEFAULT_MIN_RUNS_FOR_DEMOTION = 3;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

const HIGH_COMPLEXITY_RE =
  /\b(?:arquitet|refactor|refator|migra|secur|seguranc|audit|multi-?step|multi-?modul|multifile|compil|complex|escada|escalat|deploy|producao)/i;
const LOW_COMPLEXITY_RE =
  /\b(?:resum|traduz|format|lint|typo|commit|simples|checklist|rename|listar|consultar)/i;

export class CostRouter {
  private records: TaskCostRecord[] = [];

  constructor(
    private readonly reworkThreshold = DEFAULT_REWORK_DEMOTE_THRESHOLD,
    private readonly minRunsForDemotion = DEFAULT_MIN_RUNS_FOR_DEMOTION
  ) {}

  public classifyTaskTier(
    taskText: string,
    opts?: { forceTier?: CostTier; complexityHint?: 'low' | 'medium' | 'high' }
  ): CostTier {
    if (opts?.forceTier) {
      return opts.forceTier;
    }
    if (opts?.complexityHint === 'high') {
      return 'free-strong';
    }
    if (opts?.complexityHint === 'low') {
      return 'free-fast';
    }

    const clean = String(taskText || '').trim();
    if (clean.length > 500 || HIGH_COMPLEXITY_RE.test(clean)) {
      return 'free-strong';
    }
    if (LOW_COMPLEXITY_RE.test(clean) || clean.length <= 120) {
      return 'free-fast';
    }
    return 'free-strong';
  }

  public selectPreset(
    taskText: string,
    candidates: CostRouteCandidate[],
    opts?: { forceTier?: CostTier; complexityHint?: 'low' | 'medium' | 'high'; escalate?: boolean }
  ): CostRouteDecision {
    const healthy = candidates.filter((c) => c.healthy !== false);
    if (healthy.length === 0) {
      throw new Error('No healthy preset candidate available for cost routing.');
    }

    const statsMap = new Map<string, PresetReworkStats>();
    for (const s of this.getPresetStats()) {
      statsMap.set(s.presetId, s);
    }

    const demotedPresets: string[] = [];
    const reliable = healthy.filter((c) => {
      const st = statsMap.get(c.presetId);
      if (st && st.demoted) {
        demotedPresets.push(c.presetId);
        return false;
      }
      return true;
    });

    const pool = reliable.length > 0 ? reliable : healthy;
    const baseTier = opts?.escalate
      ? 'paid-escalation'
      : this.classifyTaskTier(taskText, {
          forceTier: opts?.forceTier,
          complexityHint: opts?.complexityHint,
        });

    const tierPriority: Record<CostTier, CostTier[]> = {
      'free-fast': ['free-fast', 'free-strong', 'paid-escalation'],
      'free-strong': ['free-strong', 'free-fast', 'paid-escalation'],
      'paid-escalation': ['paid-escalation', 'free-strong', 'free-fast'],
    };

    for (const tier of tierPriority[baseTier]) {
      const matches = pool
        .filter((c) => c.tier === tier)
        .sort((a, b) => {
          const ra = statsMap.get(a.presetId)?.reworkRate ?? 0;
          const rb = statsMap.get(b.presetId)?.reworkRate ?? 0;
          return ra - rb;
        });
      if (matches.length > 0) {
        const chosen = matches[0];
        const escalated = chosen.tier === 'paid-escalation' && baseTier !== 'paid-escalation';
        return {
          selected: chosen,
          targetTier: chosen.tier,
          escalated,
          demotedPresets,
          reason:
            demotedPresets.length > 0
              ? `Selected ${chosen.presetId} (${chosen.tier}); demoted high-rework preset(s): ${demotedPresets.join(', ')}`
              : `Selected ${chosen.presetId} (${chosen.tier}) for task profile`,
        };
      }
    }

    return {
      selected: pool[0],
      targetTier: pool[0].tier,
      escalated: pool[0].tier === 'paid-escalation',
      demotedPresets,
      reason: `Fallback selection ${pool[0].presetId}`,
    };
  }

  public recordOutcome(rec: TaskCostRecord): void {
    this.records.push({
      ...rec,
      timestamp: rec.timestamp ?? Date.now(),
    });
  }

  public getPresetStats(presetId?: string): PresetReworkStats[] {
    const grouped = new Map<string, PresetReworkStats>();

    for (const rec of this.records) {
      if (presetId && rec.presetId !== presetId) {
        continue;
      }
      let cur = grouped.get(rec.presetId);
      if (!cur) {
        cur = {
          presetId: rec.presetId,
          providerId: rec.providerId,
          model: rec.model,
          tier: rec.tier,
          totalRuns: 0,
          reworkCount: 0,
          reworkRate: 0,
          demoted: false,
          totalTokens: 0,
          totalEstimatedUsd: 0,
        };
        grouped.set(rec.presetId, cur);
      }
      cur.totalRuns++;
      if (rec.isRework) {
        cur.reworkCount++;
      }
      cur.totalTokens += Math.max(0, (rec.promptTokens || 0) + (rec.completionTokens || 0));
      cur.totalEstimatedUsd += Math.max(0, rec.estimatedUsd || 0);
      cur.reworkRate = cur.totalRuns > 0 ? cur.reworkCount / cur.totalRuns : 0;
      cur.demoted =
        cur.totalRuns >= this.minRunsForDemotion && cur.reworkRate >= this.reworkThreshold;
    }

    return [...grouped.values()].sort((a, b) => Number(a.demoted) - Number(b.demoted) || a.reworkRate - b.reworkRate);
  }

  public exportWeeklyTelemetry(nowMs = Date.now()): WeeklyCostReport {
    const windowStart = nowMs - SEVEN_DAYS_MS;
    const recent = this.records.filter((r) => (r.timestamp ?? 0) >= windowStart && (r.timestamp ?? 0) <= nowMs);

    const byTier: WeeklyCostReport['byTier'] = {
      'free-fast': { tasks: 0, reworks: 0, tokens: 0, estimatedUsd: 0 },
      'free-strong': { tasks: 0, reworks: 0, tokens: 0, estimatedUsd: 0 },
      'paid-escalation': { tasks: 0, reworks: 0, tokens: 0, estimatedUsd: 0 },
    };

    let totalTokens = 0;
    let totalEstimatedUsd = 0;

    for (const r of recent) {
      const tokens = Math.max(0, (r.promptTokens || 0) + (r.completionTokens || 0));
      const usd = Math.max(0, r.estimatedUsd || 0);
      byTier[r.tier].tasks++;
      if (r.isRework) {
        byTier[r.tier].reworks++;
      }
      byTier[r.tier].tokens += tokens;
      byTier[r.tier].estimatedUsd += usd;
      totalTokens += tokens;
      totalEstimatedUsd += usd;
    }

    const presets = this.getPresetStats();
    const lines: string[] = [
      '### Weekly Cost & Rework Telemetry (7d)',
      `Total tasks: ${recent.length} | Total tokens: ${totalTokens} | Estimated USD: $${totalEstimatedUsd.toFixed(4)}`,
      '',
      '| Tier | Tasks | Reworks | Tokens | USD |',
      '| :--- | ---: | ---: | ---: | ---: |',
    ];
    for (const tier of ['free-fast', 'free-strong', 'paid-escalation'] as CostTier[]) {
      const t = byTier[tier];
      lines.push(`| ${tier} | ${t.tasks} | ${t.reworks} | ${t.tokens} | $${t.estimatedUsd.toFixed(4)} |`);
    }

    return {
      generatedAt: nowMs,
      windowStart,
      windowEnd: nowMs,
      totalTasks: recent.length,
      totalTokens,
      totalEstimatedUsd,
      byTier,
      presets,
      markdownSummary: lines.join('\n'),
    };
  }
}
