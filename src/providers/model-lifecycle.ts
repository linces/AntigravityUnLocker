/**
 * AG Universal AI — Model Lifecycle & Auto-Healing Manager
 *
 * Tracks runtime model health, classifies provider errors (404/410 deprecated,
 * 402 credit limit, 429/503 rate limit, 400 tool/non-chat), manages quarantine
 * & exponential cooldowns, reconciles configured models against live catalogs,
 * ranks optimal replacement candidates, and executes micro-probes on demand.
 */

import type {
  ILLMProvider,
  ModelFailureKind,
  ModelHealthRecord,
  ModelInfo,
  ModelLifecycleStatus,
} from './types';
import { isChatGenerativeModel } from './model-discovery';

// ─── Constants ──────────────────────────────────────────────────────────────

export const DEPRECATED_QUARANTINE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const RATE_LIMIT_BASE_COOLDOWN_MS = 2 * 60 * 1000;        // 2m -> 10m -> 30m
export const CREDIT_LIMIT_COOLDOWN_MS = 15 * 60 * 1000;          // 15 minutes
export const PROBE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;            // 6 hours
export const PROVIDER_CIRCUIT_THRESHOLD = 3;
export const PROVIDER_CIRCUIT_COOLDOWN_MS = 5 * 60 * 1000;       // 5 minutes
export const DEFENSIVE_MAX_TOKENS_ON_402 = 750;
const CATALOG_REHAB_GRACE_MS = 10 * 60 * 1000;                   // 10 minutes
const PERSISTENT_LIFECYCLE_KEY = 'ag.modelLifecycle.records';
const PROBE_TIMEOUT_MS = 12000;

export interface LifecyclePersistentStore {
  get<T>(key: string, defaultValue: T): T;
  update(key: string, value: unknown): Thenable<void> | Promise<void>;
}

export interface ErrorClassification {
  kind: ModelFailureKind;
  message: string;
  suggestedMaxTokens?: number;
}

export interface ReplacementRequirements {
  requireTools?: boolean;
  requireVision?: boolean;
  preferFree?: boolean;
  preferReasoning?: boolean;
  presetDefaultModel?: string;
}

export interface ProbeResult {
  ok: boolean;
  latencyMs: number;
  status: ModelLifecycleStatus;
  error?: string;
}

const KNOWN_FAMILIES = [
  'qwen',
  'deepseek',
  'llama',
  'mistral',
  'codestral',
  'gemini',
  'claude',
  'gpt',
  'glm',
  'kimi',
  'moonshot',
  'gemma',
  'granite',
  'nemotron',
];

export function looksLikeReasoningModel(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  return (
    lower.includes('reasoner') ||
    lower.includes('-r1') ||
    lower.includes('/r1') ||
    lower.includes(':r1') ||
    lower.includes('thinking') ||
    lower.includes('qwq') ||
    /(?:^|\/)o[134](?:-|$)/.test(lower)
  );
}

export function extractModelFamily(modelId: string): string | undefined {
  const lower = modelId.toLowerCase();
  for (const fam of KNOWN_FAMILIES) {
    if (lower.includes(fam)) {
      return fam;
    }
  }
  return undefined;
}

// ─── Manager ────────────────────────────────────────────────────────────────

export class ModelLifecycleManager {
  private records = new Map<string, ModelHealthRecord>();
  private providerCircuits = new Map<string, { consecutiveFailures: number; openedUntil?: number }>();
  private logFn: (msg: string) => void;
  private persistentStore?: LifecyclePersistentStore;

  constructor(
    logFn: (msg: string) => void = () => {},
    persistentStore?: LifecyclePersistentStore
  ) {
    this.logFn = logFn;
    this.persistentStore = persistentStore;
    this.loadFromStore();
  }

  private keyFor(providerId: string, modelId: string): string {
    return `${providerId}::${modelId.trim().toLowerCase()}`;
  }

  /**
   * Classify an error thrown by an LLM provider into an actionable failure kind.
   */
  public classifyError(error: unknown): ErrorClassification {
    const message = error instanceof Error ? error.message : String(error ?? 'Unknown error');
    const lower = message.toLowerCase();

    // 0. Project-blocked / provider-catalog missing codes that arrive under HTTP 403 or vendor codes
    if (
      lower.includes('model_permission_blocked') ||
      lower.includes('blocked at the project level') ||
      lower.includes('does not have access to model') ||
      lower.includes('model access denied') ||
      lower.includes('模型不存在') ||
      lower.includes('"code":"1211"') ||
      lower.includes('"code": "1211"')
    ) {
      return { kind: 'deprecated', message };
    }

    // 1. Auth failures (401 / 403 auth)
    const has401 = /\b401\b/.test(lower);
    const has403 = /\b403\b/.test(lower);
    if (
      has401 ||
      lower.includes('unauthorized') ||
      lower.includes('invalid api key') ||
      lower.includes('invalid_api_key') ||
      lower.includes('incorrect api key') ||
      lower.includes('authentication failed') ||
      (has403 && (lower.includes('key') || lower.includes('auth') || lower.includes('permission')))
    ) {
      return { kind: 'auth', message };
    }

    // 2. Credit / Payment limits (402 or vendor insufficient balance)
    if (
      /\b402\b/.test(lower) ||
      lower.includes('payment required') ||
      lower.includes('insufficient credits') ||
      lower.includes('more credits') ||
      lower.includes('can only afford') ||
      lower.includes('余额不足') ||
      lower.includes('无可用资源包') ||
      lower.includes('"code":"1113"') ||
      lower.includes('"code": "1113"')
    ) {
      let suggestedMaxTokens = DEFENSIVE_MAX_TOKENS_ON_402;
      const affordMatch = message.match(/(?:afford|limit|maximum)[^\d]{0,15}(\d{2,5})/i);
      if (affordMatch) {
        const parsed = parseInt(affordMatch[1], 10);
        if (!Number.isNaN(parsed) && parsed > 0) {
          suggestedMaxTokens = Math.min(DEFENSIVE_MAX_TOKENS_ON_402, parsed);
        }
      }
      return { kind: 'credit-limit', message, suggestedMaxTokens };
    }

    // 3. Tools unsupported on this model (400 + tool/function wording)
    if (
      /\b400\b/.test(lower) &&
      (lower.includes('tool') || lower.includes('function') || lower.includes('tool_choice')) &&
      (lower.includes('not support') ||
        lower.includes('unsupported') ||
        lower.includes('not allowed') ||
        lower.includes('does not support') ||
        lower.includes('invalid'))
    ) {
      return { kind: 'tools-unsupported', message };
    }

    // 4. Non-chat / guardrail / classifier models
    if (
      lower.includes('prompt-guard') ||
      lower.includes('safeguard') ||
      lower.includes('guardrail') ||
      lower.includes('not a chat model') ||
      lower.includes('is not a chat') ||
      lower.includes('does not support chat') ||
      (/\b400\b/.test(lower) && lower.includes('reduce the length'))
    ) {
      return { kind: 'non-chat', message };
    }

    // 5. Deprecated / removed / not found models (410 Gone, 404, etc.)
    if (
      /\b410\b/.test(lower) ||
      /\bgone\b/.test(lower) ||
      /\b404\b/.test(lower) ||
      lower.includes('model_not_found') ||
      lower.includes('model not found') ||
      lower.includes('does not exist') ||
      lower.includes('decommissioned') ||
      lower.includes('deprecated') ||
      lower.includes('retired') ||
      lower.includes('no longer supported') ||
      lower.includes('no endpoints found') ||
      lower.includes('unknown model') ||
      lower.includes('not available')
    ) {
      return { kind: 'deprecated', message };
    }

    // 6. Transient rate-limit / overload / timeout (429, 502, 503, 504)
    if (
      /\b429\b/.test(lower) ||
      lower.includes('rate limit') ||
      lower.includes('too many requests') ||
      lower.includes('quota exceeded') ||
      /\b502\b/.test(lower) ||
      /\b503\b/.test(lower) ||
      /\b504\b/.test(lower) ||
      lower.includes('overloaded') ||
      lower.includes('não respondeu nos primeiros') ||
      lower.includes('timed out') ||
      lower.includes('timeout') ||
      lower.includes('aborted')
    ) {
      return { kind: 'rate-limit', message };
    }

    // 7. Network / transport errors
    if (
      lower.includes('econnrefused') ||
      lower.includes('enotfound') ||
      lower.includes('etimedout') ||
      lower.includes('fetch failed') ||
      lower.includes('network error')
    ) {
      return { kind: 'network', message };
    }

    return { kind: 'unknown', message };
  }

  /**
   * Record a model failure and apply quarantine/cooldown rules according to error kind.
   */
  public recordFailure(
    providerId: string,
    modelId: string,
    error: unknown,
    replacedBy?: string
  ): ModelHealthRecord {
    const { kind, message } = this.classifyError(error);
    const key = this.keyFor(providerId, modelId);
    const existing = this.records.get(key);
    const now = Date.now();
    const failureCount = (existing?.failureCount || 0) + 1;

    let status: ModelLifecycleStatus = existing?.status || 'unknown';
    let quarantineUntil: number | undefined = existing?.quarantineUntil;

    switch (kind) {
      case 'deprecated':
      case 'non-chat':
        status = 'deprecated';
        quarantineUntil = now + DEPRECATED_QUARANTINE_MS;
        break;
      case 'rate-limit': {
        status = 'rate-limited';
        const multiplier = Math.pow(5, Math.min(failureCount - 1, 2)); // 1x, 5x, 25x -> 2m, 10m, 50m capped at 30m
        const cooldown = Math.min(30 * 60 * 1000, RATE_LIMIT_BASE_COOLDOWN_MS * multiplier);
        quarantineUntil = now + cooldown;
        break;
      }
      case 'credit-limit':
        status = 'credit-limited';
        quarantineUntil = now + CREDIT_LIMIT_COOLDOWN_MS;
        break;
      case 'tools-unsupported':
        status = 'no-tools';
        quarantineUntil = undefined; // Model still works for plain chat / JSON fallback
        break;
      case 'auth':
      case 'network':
      case 'unknown':
        // Do NOT quarantine the model as deprecated for transport or auth issues
        status = existing?.status || 'unknown';
        quarantineUntil = undefined;
        break;
    }

    const record: ModelHealthRecord = {
      providerId,
      modelId,
      status,
      failureKind: kind,
      failureCount,
      lastError: message.slice(0, 300),
      lastCheckedAt: now,
      lastSuccessAt: existing?.lastSuccessAt,
      quarantineUntil,
      avgLatencyMs: existing?.avgLatencyMs,
      replacedBy: replacedBy || existing?.replacedBy,
    };

    this.records.set(key, record);
    this.recordProviderFailure(providerId, kind);
    this.persistToStore();
    this.log(`[${providerId}/${modelId}] Failure (${kind}, #${failureCount}) -> status=${status}`);
    return record;
  }

  /**
   * Record a successful model invocation and clear any quarantine/cooldown.
   */
  public recordSuccess(providerId: string, modelId: string, latencyMs?: number): ModelHealthRecord {
    const key = this.keyFor(providerId, modelId);
    const existing = this.records.get(key);
    const now = Date.now();

    let avgLatencyMs = existing?.avgLatencyMs;
    if (typeof latencyMs === 'number' && latencyMs >= 0) {
      avgLatencyMs =
        avgLatencyMs !== undefined ? Math.round(avgLatencyMs * 0.7 + latencyMs * 0.3) : Math.round(latencyMs);
    }

    // Preserve 'no-tools' flag if this model previously rejected native tools, unless not set
    const nextStatus: ModelLifecycleStatus = existing?.status === 'no-tools' ? 'no-tools' : 'healthy';

    const record: ModelHealthRecord = {
      providerId,
      modelId,
      status: nextStatus,
      failureCount: 0,
      lastCheckedAt: now,
      lastSuccessAt: now,
      avgLatencyMs,
    };

    this.records.set(key, record);
    this.recordProviderSuccess(providerId);
    this.persistToStore();
    return record;
  }

  public recordProviderFailure(providerId: string, kind: ModelFailureKind, now = Date.now()): boolean {
    if (kind === 'tools-unsupported') {
      return false;
    }
    const prev = this.providerCircuits.get(providerId) || { consecutiveFailures: 0 };
    const nextCount = prev.consecutiveFailures + 1;
    const openedUntil =
      kind === 'auth' || nextCount >= PROVIDER_CIRCUIT_THRESHOLD ? now + PROVIDER_CIRCUIT_COOLDOWN_MS : prev.openedUntil;
    this.providerCircuits.set(providerId, { consecutiveFailures: nextCount, openedUntil });
    return Boolean(openedUntil && openedUntil > now);
  }

  public recordProviderSuccess(providerId: string): void {
    this.providerCircuits.set(providerId, { consecutiveFailures: 0, openedUntil: undefined });
  }

  public isProviderCircuitOpen(providerId: string, now = Date.now()): boolean {
    const entry = this.providerCircuits.get(providerId);
    if (!entry || !entry.openedUntil) {
      return false;
    }
    if (entry.openedUntil <= now) {
      this.providerCircuits.set(providerId, { consecutiveFailures: 0, openedUntil: undefined });
      return false;
    }
    return true;
  }

  /**
   * Cross-check configured models against a live /models catalog.
   * Marks missing configured models as deprecated and rehabilitates models
   * that reappear in the live catalog (outside recent runtime rejection grace).
   */
  public reconcileWithLiveCatalog(
    providerId: string,
    liveModels: ModelInfo[],
    configuredModels: string[]
  ): string[] {
    if (!liveModels || liveModels.length === 0) {
      return [];
    }

    const now = Date.now();
    const liveIds = new Set(liveModels.map((m) => m.id.toLowerCase()));

    // Rehabilitate catalog-missing models that reappeared in live catalog
    let changed = false;
    for (const [key, rec] of this.records.entries()) {
      if (rec.providerId !== providerId) {
        continue;
      }
      if (
        rec.status === 'deprecated' &&
        liveIds.has(rec.modelId.toLowerCase()) &&
        now - rec.lastCheckedAt > CATALOG_REHAB_GRACE_MS
      ) {
        this.records.set(key, {
          ...rec,
          status: 'healthy',
          failureCount: 0,
          failureKind: undefined,
          lastError: undefined,
          quarantineUntil: undefined,
          lastCheckedAt: now,
        });
        changed = true;
        this.log(`[${providerId}/${rec.modelId}] Rehabilitated: present again in live catalog`);
      }
    }

    const missingModels: string[] = [];
    for (const cfgModel of configuredModels) {
      const trimmed = cfgModel?.trim();
      if (!trimmed) {
        continue;
      }
      if (!liveIds.has(trimmed.toLowerCase())) {
        missingModels.push(trimmed);
        const key = this.keyFor(providerId, trimmed);
        const existing = this.records.get(key);
        this.records.set(key, {
          providerId,
          modelId: trimmed,
          status: 'deprecated',
          failureKind: 'deprecated',
          failureCount: (existing?.failureCount || 0) + 1,
          lastError: 'Model is no longer present in live /models catalog',
          lastCheckedAt: now,
          lastSuccessAt: existing?.lastSuccessAt,
          quarantineUntil: now + DEPRECATED_QUARANTINE_MS,
          avgLatencyMs: existing?.avgLatencyMs,
          replacedBy: existing?.replacedBy,
        });
        changed = true;
        this.log(`[${providerId}/${trimmed}] Marked deprecated (absent from live /models catalog)`);
      }
    }

    if (changed) {
      this.persistToStore();
    }

    return missingModels;
  }

  public getRecord(providerId: string, modelId: string): ModelHealthRecord | undefined {
    return this.records.get(this.keyFor(providerId, modelId));
  }

  public getEffectiveStatus(providerId: string, modelId: string): ModelLifecycleStatus {
    const rec = this.getRecord(providerId, modelId);
    if (!rec) {
      return 'unknown';
    }
    if (rec.quarantineUntil !== undefined && Date.now() >= rec.quarantineUntil) {
      // Quarantine expired -> allow retry
      return 'unknown';
    }
    return rec.status;
  }

  public isQuarantined(providerId: string, modelId: string): boolean {
    const rec = this.getRecord(providerId, modelId);
    if (!rec || rec.quarantineUntil === undefined) {
      return false;
    }
    if (Date.now() >= rec.quarantineUntil) {
      return false;
    }
    return (
      rec.status === 'deprecated' ||
      rec.status === 'quarantined' ||
      rec.status === 'rate-limited' ||
      rec.status === 'credit-limited'
    );
  }

  public doesModelSupportNativeTools(providerId: string, modelId: string): boolean {
    const rec = this.getRecord(providerId, modelId);
    return rec?.status !== 'no-tools';
  }

  public clearQuarantine(providerId?: string, modelId?: string): void {
    if (!providerId) {
      this.records.clear();
      this.persistToStore();
      return;
    }

    if (modelId) {
      this.records.delete(this.keyFor(providerId, modelId));
    } else {
      for (const [key, rec] of this.records.entries()) {
        if (rec.providerId === providerId) {
          this.records.delete(key);
        }
      }
    }
    this.persistToStore();
  }

  public getProviderRecords(providerId: string): ModelHealthRecord[] {
    return Array.from(this.records.values()).filter((r) => r.providerId === providerId);
  }

  public getAllRecords(): ModelHealthRecord[] {
    return Array.from(this.records.values());
  }

  /**
   * Rank viable replacement models for a failed/deprecated model on the same provider.
   */
  public rankReplacementCandidates(
    providerId: string,
    failedModelId: string,
    candidates: ModelInfo[],
    requirements: ReplacementRequirements = {}
  ): ModelInfo[] {
    const failedLower = failedModelId.toLowerCase();
    const failedFamily = extractModelFamily(failedModelId);
    const failedIsCoder = failedLower.includes('coder') || failedLower.includes('code');
    const preferFree = requirements.preferFree ?? failedLower.includes(':free');
    const preferReasoning = requirements.preferReasoning ?? looksLikeReasoningModel(failedModelId);

    const eligible = candidates.filter((m) => {
      if (m.id.toLowerCase() === failedLower) {
        return false;
      }
      if (!isChatGenerativeModel(m.id)) {
        return false;
      }
      if (this.isQuarantined(providerId, m.id)) {
        return false;
      }
      return true;
    });

    const scored = eligible.map((m) => {
      let score = 0;
      const mLower = m.id.toLowerCase();
      const status = this.getEffectiveStatus(providerId, m.id);
      const rec = this.getRecord(providerId, m.id);

      if (status === 'healthy') {
        score += 100;
      }

      if (requirements.requireTools) {
        if (m.supportsTools && this.doesModelSupportNativeTools(providerId, m.id)) {
          score += 40;
        } else {
          score -= 50;
        }
      }

      if (requirements.requireVision && m.supportsVision) {
        score += 40;
      }

      if (preferFree && (m.isFree || mLower.endsWith(':free'))) {
        score += 35;
      }

      if (preferReasoning && (m.supportsReasoning || looksLikeReasoningModel(m.id))) {
        score += 30;
      }

      const candidateFamily = extractModelFamily(m.id);
      if (failedFamily && candidateFamily === failedFamily) {
        score += 25;
      }

      if (failedIsCoder && (mLower.includes('coder') || mLower.includes('code'))) {
        score += 20;
      }

      if (requirements.presetDefaultModel && mLower === requirements.presetDefaultModel.toLowerCase()) {
        score += 15;
      }

      if (rec?.avgLatencyMs !== undefined) {
        score += Math.max(0, 10 - rec.avgLatencyMs / 1000);
      }

      return { model: m, score };
    });

    scored.sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      return a.model.id.localeCompare(b.model.id);
    });

    return scored.map((s) => s.model);
  }

  /**
   * Run a minimal 1-token health probe against a specific provider/model pair.
   */
  public async probeModel(
    provider: ILLMProvider,
    modelId: string,
    force = false
  ): Promise<ProbeResult> {
    const existing = this.getRecord(provider.id, modelId);
    if (
      !force &&
      existing &&
      existing.status === 'healthy' &&
      Date.now() - existing.lastCheckedAt < PROBE_CACHE_TTL_MS
    ) {
      return {
        ok: true,
        latencyMs: existing.avgLatencyMs || 0,
        status: 'healthy',
      };
    }

    const start = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);

    try {
      await provider.chat({
        model: modelId,
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 16,
        temperature: 0,
        stream: false,
        signal: controller.signal,
      });

      const latencyMs = Date.now() - start;
      const rec = this.recordSuccess(provider.id, modelId, latencyMs);
      return {
        ok: true,
        latencyMs,
        status: rec.status,
      };
    } catch (err: unknown) {
      const latencyMs = Date.now() - start;
      const rec = this.recordFailure(provider.id, modelId, err);
      return {
        ok: false,
        latencyMs,
        status: rec.status,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  // ─── Persistence ────────────────────────────────────────────────────────

  private loadFromStore(): void {
    if (!this.persistentStore) {
      return;
    }
    try {
      const saved = this.persistentStore.get<Record<string, ModelHealthRecord>>(
        PERSISTENT_LIFECYCLE_KEY,
        {}
      );
      if (saved && typeof saved === 'object') {
        for (const [k, rec] of Object.entries(saved)) {
          if (rec && rec.providerId && rec.modelId) {
            this.records.set(k, rec);
          }
        }
      }
    } catch {
      // Best-effort cache load
    }
  }

  private persistToStore(): void {
    if (!this.persistentStore) {
      return;
    }
    try {
      const obj: Record<string, ModelHealthRecord> = {};
      for (const [k, v] of this.records.entries()) {
        obj[k] = v;
      }
      Promise.resolve(this.persistentStore.update(PERSISTENT_LIFECYCLE_KEY, obj)).catch(() => {});
    } catch {
      // Best-effort persistence
    }
  }

  private log(msg: string): void {
    this.logFn(`[ModelLifecycle] ${msg}`);
  }
}
