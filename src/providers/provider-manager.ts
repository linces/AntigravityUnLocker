/**
 * AG Universal AI — Provider Manager
 *
 * Central orchestration of AI provider lifecycle:
 * - Loads provider configurations from VS Code settings
 * - Resolves API keys from VS Code SecretStorage
 * - Manages active provider selection and fallback
 * - Emits events on provider changes
 * - Performs health checks
 */

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { OpenAIAdapter } from './openai-adapter';
import { OllamaAdapter } from './ollama-adapter';
import { getPreset, getAllPresets, type ProviderPreset } from './provider-registry';
import { ModelDiscoveryService, type DiscoveryResult } from './model-discovery';
import {
  ModelLifecycleManager,
  DEFENSIVE_MAX_TOKENS_ON_402,
  type ReplacementRequirements,
} from './model-lifecycle';
import { CostRouter } from './cost-router';
import type {
  ILLMProvider,
  ProviderConfig,
  ProviderChangeEvent,
  ChatCompletionRequest,
  ChatCompletionResponse,
  HealthStatus,
  ModelInfo,
  RequestMetric,
  ModelAuditEntry,
  ModelAuditReport,
  ModelDeprecationPolicy,
  ModelHealEvent,
} from './types';

const CONFIG_SECTION = 'ag-universal-ai';
const SECRET_KEY_PREFIX = 'ag-universal-ai.apiKey.';

/**
 * Maps provider IDs to environment variable names in .env file.
 */
const ENV_KEY_MAP: Record<string, string> = {
  'openai': 'OPENAI_API_KEY',
  'groq': 'GROQ_API_KEY',
  'openrouter': 'OPENROUTER_API_KEY',
  'dashscope-qwen': 'DASHSCOPE_API_KEY',
  'moonshot-kimi': 'KIMI_API_KEY',
  'deepseek': 'DEEPSEEK_API_KEY',
  'siliconflow': 'SILICONFLOW_API_KEY',
  'together-ai': 'TOGETHER_API_KEY',
  'fireworks-ai': 'FIREWORKS_API_KEY',
  'nvidia': 'NVIDIA_API_KEY',
  'zai-glm': 'ZAI_API_KEY',
  'google-gemini': 'GEMINI_API_KEY',
  'custom': 'CUSTOM_API_KEY',
};

/**
 * Obsolete, decommissioned or non-chat model IDs mapped to active drop-in replacements
 * to prevent 404 Model Not Found and 400 parameter errors from stale workspace settings.
 */
const OBSOLETE_MODEL_MIGRATIONS: Record<string, string> = {
  // NVIDIA NIM decommissioned or phantom models -> Verified live 2026 Nemotron 3.5 Lightning
  'nvidia/llama-3.1-nemotron-51b-instruct': 'nvidia/nemotron-3.5-lightning-30b-a3b',
  'nvidia/llama-3.1-nemotron-70b-instruct': 'nvidia/nemotron-3.5-lightning-30b-a3b',
  'meta/llama-3.1-nemotron-70b-instruct': 'nvidia/nemotron-3.5-lightning-30b-a3b',
  'nemotron-4-340b-instruct': 'nvidia/nemotron-3.5-lightning-30b-a3b',
  'nvidia/nemotron-4-340b-instruct': 'nvidia/nemotron-3.5-lightning-30b-a3b',
  'meta/llama-3.3-70b-instruct': 'nvidia/nemotron-3.5-lightning-30b-a3b',
  'meta/llama-guard-4-12b': 'nvidia/nemotron-3.5-lightning-30b-a3b',
  'nvidia/llama-3.1-nemoguard-8b-content-safety': 'nvidia/nemotron-3.5-lightning-30b-a3b',
  'mistral-large-2-instruct': 'nvidia/nemotron-3.5-lightning-30b-a3b',
  'mistralai/mistral-large-2-instruct': 'nvidia/nemotron-3.5-lightning-30b-a3b',
  'mistralai/codestral-22b-instruct-v0.1': 'nvidia/nemotron-3.5-lightning-30b-a3b',
  'deepseek-ai/deepseek-coder-6.7b-instruct': 'nvidia/nemotron-3.5-lightning-30b-a3b',

  // Groq decommissioned / non-chat models -> Verified working Qwen 3.8 27B
  'llama-3.3-70b-versatile': 'qwen/qwen3.8-27b',
  'llama-3.1-8b-instant': 'openai/gpt-oss-20b',
  'meta-llama/llama-prompt-guard-2-22m': 'qwen/qwen3.8-27b',
  'meta-llama/llama-prompt-guard-2-86m': 'qwen/qwen3.8-27b',
  'openai/gpt-oss-safeguard-20b': 'qwen/qwen3.8-27b',
};


export class ProviderManager implements vscode.Disposable {
  private providers = new Map<string, ILLMProvider>();
  private activeProviderId: string | undefined;
  private secretStorage: vscode.SecretStorage;
  private outputChannel: vscode.OutputChannel;
  private disposables: vscode.Disposable[] = [];
  private metrics: RequestMetric[] = [];
  private envKeys = new Map<string, string>();
  private discoveryService: ModelDiscoveryService;
  public readonly lifecycleManager: ModelLifecycleManager;
  public readonly costRouter: CostRouter;

  private isUpdatingConfig = false;
  private lastConfigUpdateTime = 0;
  private lastHealSnapshot?: { previousProviderId: string; previousModel: string; event: ModelHealEvent };
  private backgroundCheckTimer?: ReturnType<typeof setInterval>;

  private readonly _onDidChangeProvider = new vscode.EventEmitter<ProviderChangeEvent>();
  public readonly onDidChangeProvider = this._onDidChangeProvider.event;

  private readonly _onDidChangeHealth = new vscode.EventEmitter<{ id: string; status: HealthStatus }>();
  public readonly onDidChangeHealth = this._onDidChangeHealth.event;

  private readonly _onDidChangeMetrics = new vscode.EventEmitter<RequestMetric>();
  public readonly onDidChangeMetrics = this._onDidChangeMetrics.event;

  private readonly _onDidHealModel = new vscode.EventEmitter<ModelHealEvent>();
  public readonly onDidHealModel = this._onDidHealModel.event;

  constructor(
    private readonly context: vscode.ExtensionContext,
    outputChannel: vscode.OutputChannel
  ) {
    this.secretStorage = context.secrets;
    this.outputChannel = outputChannel;

    this.lifecycleManager = new ModelLifecycleManager(
      (msg) => this.log(msg),
      context.globalState
    );
    this.costRouter = new CostRouter();

    // Initialize Model Discovery Service with persistent cache and lifecycle status
    this.discoveryService = new ModelDiscoveryService(
      (msg) => this.log(msg),
      context.globalState,
      this.lifecycleManager
    );

    // Listen for configuration changes
    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration(CONFIG_SECTION)) {
          this.handleConfigChange();
        }
      })
    );
  }

  /**
   * Initialize the provider manager — load all providers and activate the default.
   */
  public async initialize(): Promise<void> {
    this.log('Initializing Provider Manager...');

    // Bootstrap: load API keys from .env file if present
    this.loadEnvFile();

    // Initialize providers from presets
    for (const preset of getAllPresets()) {
      await this.initializeProvider(preset);
    }

    // Initialize custom provider if configured
    await this.initializeCustomProvider();

    // Activate the configured default provider
    const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
    const activeId = config.get<string>('activeProvider', 'ollama-local');

    if (this.providers.has(activeId)) {
      await this.setActiveProvider(activeId);
    } else if (this.providers.size > 0) {
      const firstId = this.providers.keys().next().value as string;
      await this.setActiveProvider(firstId);
    }

    this.startBackgroundHealthLoop();

    this.log(`Provider Manager initialized. ${this.providers.size} providers loaded. Active: ${this.activeProviderId}`);
  }

  /**
   * Get the currently active provider.
   */
  public getActiveProvider(): ILLMProvider | undefined {
    if (!this.activeProviderId) {return undefined;}
    return this.providers.get(this.activeProviderId);
  }

  /**
   * Get the active provider ID.
   */
  public getActiveProviderId(): string | undefined {
    return this.activeProviderId;
  }

  /**
   * Set the active provider by ID.
   */
   public async setActiveProvider(id: string): Promise<void> {
     const provider = this.providers.get(id);
     if (!provider) {
       this.log(`Provider "${id}" not found. Available: ${[...this.providers.keys()].join(', ')}`);
       return;
     }

     // Prevenir race condition: aguardar se já updating config
     if (this.isUpdatingConfig) {
       await new Promise<void>((resolve) => {
         const check = () => {
           if (!this.isUpdatingConfig) {
             resolve();
           } else {
             setTimeout(check, 10);
           }
         };
         check();
       });
     }

     const previousId = this.activeProviderId;
     this.activeProviderId = id;

      // Check for saved model preference for this provider or fallback to preset default
      const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
      const userOverrides = config.get<Record<string, { model?: string }>>('providers', {});
      let savedModel = userOverrides[id]?.model;
      if (savedModel && OBSOLETE_MODEL_MIGRATIONS[savedModel]) {
        savedModel = OBSOLETE_MODEL_MIGRATIONS[savedModel];
      }
     if (savedModel) {
       if (provider instanceof OpenAIAdapter) {
         provider.updateModel(savedModel);
       } else {
         provider.config.model = savedModel;
       }
     } else {
       const preset = getPreset(id);
       if (preset?.defaultModel) {
         if (provider instanceof OpenAIAdapter) {
           provider.updateModel(preset.defaultModel);
         } else {
           provider.config.model = preset.defaultModel;
         }
       }
     }

     this.isUpdatingConfig = true;
     this.lastConfigUpdateTime = Date.now();
     try {
       await Promise.all([
         config.update('activeProvider', id, vscode.ConfigurationTarget.Global),
         config.update('activeModel', provider.config.model, vscode.ConfigurationTarget.Global),
       ]);
     } catch (err) {
       this.log(`Error persisting active provider settings: ${err}`);
     } finally {
       this.isUpdatingConfig = false;
     }

     this._onDidChangeProvider.fire({
       previousId,
       newId: id,
       provider,
     });

     this.log(`Active provider switched: ${previousId} → ${id} (${provider.name}, model: ${provider.config.model})`);

     // Background model discovery & catalog reconciliation for newly active provider
     this.discoveryService
       .discoverModels(provider)
       .then((res) => {
         if (res.source === 'live' && id === this.activeProviderId) {
           return this.reconcileProviderCatalog(id, res.models);
         }
         return undefined;
       })
       .catch((err: unknown) => {
         this.log(`Background model discovery for ${id} failed: ${err instanceof Error ? err.message : String(err)}`);
       });
   }

  /**
   * Set active model for a provider and persist settings.
   */
  public async setModel(providerId: string, model: string): Promise<void> {
    const provider = this.providers.get(providerId);
    if (!provider) {
      this.log(`Provider "${providerId}" not found for setting model.`);
      return;
    }

    const effectiveModel = OBSOLETE_MODEL_MIGRATIONS[model] || model;

    if (provider instanceof OpenAIAdapter) {
      provider.updateModel(effectiveModel);
    } else {
      provider.config.model = effectiveModel;
    }

    this.isUpdatingConfig = true;
    this.lastConfigUpdateTime = Date.now();
    try {
      const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
      if (providerId === this.activeProviderId) {
        await config.update('activeModel', effectiveModel, vscode.ConfigurationTarget.Global);
      }

      const userOverrides = config.get<Record<string, { baseUrl?: string; model?: string; timeoutMs?: number }>>(
        'providers',
        {}
      );
      const currentOverride = userOverrides[providerId] || {};
      await config.update(
        'providers',
        {
          ...userOverrides,
          [providerId]: { ...currentOverride, model: effectiveModel },
        },
        vscode.ConfigurationTarget.Global
      );
    } catch (err) {
      this.log(`Error persisting model settings: ${err}`);
    } finally {
      setTimeout(() => {
        this.isUpdatingConfig = false;
      }, 500);
    }

    this._onDidChangeProvider.fire({
      previousId: this.activeProviderId,
      newId: providerId,
      provider,
    });

    this.log(`Model for provider "${providerId}" updated to: ${effectiveModel}`);
  }

  public getDeprecationPolicy(): ModelDeprecationPolicy {
    const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
    return config.get<ModelDeprecationPolicy>('modelLifecycle.onDeprecated', 'auto-heal-retry');
  }

  public getLastHealEvent(): ModelHealEvent | undefined {
    return this.lastHealSnapshot?.event;
  }

  /**
   * Revert the most recent persisted model auto-heal back to the original provider/model.
   */
  public async undoLastHeal(): Promise<boolean> {
    if (!this.lastHealSnapshot) {
      return false;
    }

    const { previousProviderId, previousModel } = this.lastHealSnapshot;
    this.lastHealSnapshot = undefined;

    this.lifecycleManager.clearQuarantine(previousProviderId, previousModel);
    if (this.activeProviderId !== previousProviderId && this.providers.has(previousProviderId)) {
      await this.setActiveProvider(previousProviderId);
    }
    await this.setModel(previousProviderId, previousModel);
    this.log(`[Auto-Healing] Reverted model heal back to ${previousProviderId}/${previousModel}`);
    return true;
  }

  /**
   * Reconcile configured models against a newly fetched live catalog.
   */
  public async reconcileProviderCatalog(providerId: string, liveModels: ModelInfo[]): Promise<void> {
    const provider = this.providers.get(providerId);
    if (!provider || liveModels.length === 0) {
      return;
    }

    const currentModel = provider.config.model;
    const missing = this.lifecycleManager.reconcileWithLiveCatalog(providerId, liveModels, [currentModel]);
    if (missing.length === 0 || providerId !== this.activeProviderId) {
      return;
    }

    const policy = this.getDeprecationPolicy();
    if (policy !== 'auto-heal-retry') {
      return;
    }

    const ranked = this.lifecycleManager.rankReplacementCandidates(providerId, currentModel, liveModels, {
      presetDefaultModel: getPreset(providerId)?.defaultModel,
    });
    const best = ranked[0];
    if (!best) {
      return;
    }

    const healEvent: ModelHealEvent = {
      providerId,
      previousModel: currentModel,
      newProviderId: providerId,
      newModel: best.id,
      reason: 'Active model is no longer present in live /models catalog',
      failureKind: 'deprecated',
      persisted: true,
      timestamp: Date.now(),
    };
    this.lastHealSnapshot = {
      previousProviderId: providerId,
      previousModel: currentModel,
      event: healEvent,
    };
    await this.setModel(providerId, best.id);
    this._onDidHealModel.fire(healEvent);
    this.log(`[Auto-Healing] Catalog reconciliation migrated ${providerId}/${currentModel} -> ${best.id}`);
  }

  /**
   * Return top recommended live/cached replacements for a failed or deprecated model.
   */
  public getRecommendedReplacements(
    providerId: string,
    failedModelId: string,
    limit = 3,
    requirements?: ReplacementRequirements
  ): ModelInfo[] {
    const cached = this.getCachedModels(providerId);
    const ranked = this.lifecycleManager.rankReplacementCandidates(providerId, failedModelId, cached, {
      ...requirements,
      presetDefaultModel: getPreset(providerId)?.defaultModel,
    });
    return ranked.slice(0, limit);
  }

  /**
   * Automatically heals from model failure (404/410/402/429/guardrail):
   * Records failure in ModelLifecycleManager, discovers & ranks live substitutes,
   * applies the configured deprecation policy, and returns the selected replacement ID.
   */
  public async handleModelFailure(
    providerId: string,
    failedModel: string,
    error?: unknown,
    requirements?: ReplacementRequirements
  ): Promise<string | undefined> {
    const classification = error ? this.lifecycleManager.classifyError(error) : { kind: 'deprecated' as const, message: 'Model failed' };
    if (error !== undefined) {
      this.lifecycleManager.recordFailure(providerId, failedModel, error);
    }

    const policy = this.getDeprecationPolicy();
    if (policy === 'prompt-user') {
      return undefined;
    }

    const provider = this.providers.get(providerId);
    let candidates = this.getCachedModels(providerId);
    const source = this.getModelDiscoverySource(providerId);

    // If we have only preset/stale models or no non-failed candidates, try live refresh once
    if (provider && (!source || source === 'preset-fallback' || candidates.length <= 1)) {
      try {
        this.discoveryService.invalidateCache(providerId);
        const live = await this.discoveryService.discoverModels(provider, true);
        if (live.models.length > 0) {
          candidates = live.models;
        }
      } catch {
        // Keep cached/preset candidates
      }
    }

    const preset = getPreset(providerId);
    const ranked = this.lifecycleManager.rankReplacementCandidates(providerId, failedModel, candidates, {
      ...requirements,
      presetDefaultModel: preset?.defaultModel,
    });

    let safeModel = ranked[0]?.id;
    if (!safeModel && preset?.defaultModel && preset.defaultModel !== failedModel && !this.lifecycleManager.isQuarantined(providerId, preset.defaultModel)) {
      safeModel = preset.defaultModel;
    }

    if (!safeModel) {
      return undefined;
    }

    const shouldPersist = policy === 'auto-heal-retry';
    const healEvent: ModelHealEvent = {
      providerId,
      previousModel: failedModel,
      newProviderId: providerId,
      newModel: safeModel,
      reason: classification.message,
      failureKind: classification.kind,
      persisted: shouldPersist,
      timestamp: Date.now(),
    };

    if (shouldPersist) {
      this.lastHealSnapshot = {
        previousProviderId: providerId,
        previousModel: failedModel,
        event: healEvent,
      };
      this.log(`[Auto-Healing] Model "${failedModel}" failed on ${providerId}. Auto-migrating to "${safeModel}"`);
      await this.setModel(providerId, safeModel);
    } else {
      this.log(`[Auto-Healing] Fallback-only substitute selected for ${providerId}: "${failedModel}" -> "${safeModel}"`);
    }

    this._onDidHealModel.fire(healEvent);
    return safeModel;
  }

  /**
   * Get a specific provider by ID.
   */
  public getProvider(id: string): ILLMProvider | undefined {
    return this.providers.get(id);
  }

  /**
   * Get all registered providers.
   */
  public getAllProviders(): Map<string, ILLMProvider> {
    return new Map(this.providers);
  }

  /**
   * Get all provider IDs.
   */
  public getProviderIds(): string[] {
    return [...this.providers.keys()];
  }

  /**
   * Store an API key securely in VS Code SecretStorage.
   */
  public async setApiKey(providerId: string, apiKey: string): Promise<void> {
    await this.secretStorage.store(`${SECRET_KEY_PREFIX}${providerId}`, apiKey);
    this.log(`API key stored for provider: ${providerId}`);

    // Update the existing provider instance
    const provider = this.providers.get(providerId);
    if (provider && provider instanceof OpenAIAdapter) {
      provider.updateApiKey(apiKey);
    }
  }

  /**
   * Get an API key from SecretStorage.
   */
  public async getApiKey(providerId: string): Promise<string | undefined> {
    return this.secretStorage.get(`${SECRET_KEY_PREFIX}${providerId}`);
  }

  /**
   * Chat with fallback: delegates to chatWithResilience so cross-provider
   * fallback always uses the target provider's own valid model.
   */
  public async chatWithFallback(
    request: ChatCompletionRequest
  ): Promise<ChatCompletionResponse> {
    const result = await this.chatWithResilience(request);
    return result.response;
  }

  /**
   * Execute a non-streaming chat request with automatic 402 token downscale,
   * model deprecation/rate-limit auto-healing, and cross-provider fallback.
   */
  public async chatWithResilience(
    request: ChatCompletionRequest,
    options?: {
      requireTools?: boolean;
      requireVision?: boolean;
      onHeal?: (event: ModelHealEvent) => void;
      signal?: AbortSignal;
    }
  ): Promise<{
    response: ChatCompletionResponse;
    providerId: string;
    model: string;
    healEvents: ModelHealEvent[];
  }> {
    const active = this.getActiveProvider();
    if (!active) {
      throw new Error('No active AI provider configured. Use the command palette to select one.');
    }

    let currentProvider: ILLMProvider = active;
    let currentModel = request.model || active.config.model;
    let effectiveMaxTokens = request.max_tokens;
    let downscaled402 = false;
    let healedFrom: string | undefined;
    const healEvents: ModelHealEvent[] = [];
    const attempted = new Set<string>();
    const sameProviderHeals = new Map<string, number>();
    const maxAttempts = 6;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const attemptKey = `${currentProvider.id}::${currentModel.toLowerCase()}::${effectiveMaxTokens ?? 'default'}`;
      attempted.add(attemptKey);

      const effectiveRequest: ChatCompletionRequest = {
        ...request,
        model: currentModel,
        ...(effectiveMaxTokens !== undefined ? { max_tokens: effectiveMaxTokens } : {}),
        ...(options?.signal ? { signal: options.signal } : {}),
      };

      const startTime = Date.now();
      try {
        const response = await currentProvider.chat(effectiveRequest);
        const latencyMs = Date.now() - startTime;
        const usedModel = response.model || currentModel;

        this.lifecycleManager.recordSuccess(currentProvider.id, currentModel, latencyMs);
        this.recordMetric({
          providerId: currentProvider.id,
          model: usedModel,
          isStream: false,
          promptTokens: response.usage?.prompt_tokens || 0,
          completionTokens: response.usage?.completion_tokens || 0,
          latencyMs,
          status: 'success',
          healedFrom,
          fallbackUsed: currentProvider.id !== active.id,
        });

        return {
          response,
          providerId: currentProvider.id,
          model: currentModel,
          healEvents,
        };
      } catch (err: unknown) {
        if (options?.signal?.aborted) {
          throw err;
        }
        const latencyMs = Date.now() - startTime;
        const classification = this.lifecycleManager.classifyError(err);
        this.log(`Provider "${currentProvider.id}" (${currentModel}) failed [${classification.kind}]: ${classification.message}`);

        this.recordMetric({
          providerId: currentProvider.id,
          model: currentModel,
          isStream: false,
          promptTokens: 0,
          completionTokens: 0,
          latencyMs,
          status: 'error',
          errorMessage: classification.message,
        });

        // 1. Defensive max_tokens downscale on 402 Payment Required before failing over
        if (
          classification.kind === 'credit-limit' &&
          !downscaled402 &&
          (effectiveMaxTokens ?? 4096) > DEFENSIVE_MAX_TOKENS_ON_402
        ) {
          downscaled402 = true;
          effectiveMaxTokens = Math.min(
            DEFENSIVE_MAX_TOKENS_ON_402,
            classification.suggestedMaxTokens || DEFENSIVE_MAX_TOKENS_ON_402
          );
          this.log(`[Auto-Healing] HTTP 402 detected on ${currentProvider.id}/${currentModel}. Retrying with max_tokens=${effectiveMaxTokens}`);
          continue;
        }

        // 2. Tools unsupported -> record capability flag & let AgentEngine downgrade to JSON tools on same model
        if (classification.kind === 'tools-unsupported') {
          this.lifecycleManager.recordFailure(currentProvider.id, currentModel, err);
          throw err;
        }

        this.lifecycleManager.recordFailure(currentProvider.id, currentModel, err);

        // 3. Same-provider auto-heal for model-level failures
        if (
          classification.kind === 'deprecated' ||
          classification.kind === 'non-chat' ||
          classification.kind === 'rate-limit' ||
          classification.kind === 'credit-limit'
        ) {
          const policy = this.getDeprecationPolicy();
          if (policy === 'prompt-user') {
            const recs = this.getRecommendedReplacements(currentProvider.id, currentModel, 3, {
              requireTools: options?.requireTools,
              requireVision: options?.requireVision,
            });
            const recList = recs.map((r) => r.id).join(', ') || 'none discovered';
            throw new Error(
              `Model "${currentModel}" on ${currentProvider.name} failed (${classification.kind}: ${classification.message}). Recommended live replacements: ${recList}`
            );
          }

          const sourceNow = this.getModelDiscoverySource(currentProvider.id);
          const maxSameHeals = sourceNow === 'live' ? 2 : 1;
          const usedSameHeals = sameProviderHeals.get(currentProvider.id) || 0;

          const nextSameProvider = usedSameHeals < maxSameHeals
            ? await this.findNextModelOnProvider(
                currentProvider,
                currentModel,
                attempted,
                {
                  requireTools: options?.requireTools,
                  requireVision: options?.requireVision,
                }
              )
            : undefined;

          if (nextSameProvider) {
            sameProviderHeals.set(currentProvider.id, usedSameHeals + 1);
            const persist = policy === 'auto-heal-retry' && currentProvider.id === this.activeProviderId;
            const healEv: ModelHealEvent = {
              providerId: currentProvider.id,
              previousModel: currentModel,
              newProviderId: currentProvider.id,
              newModel: nextSameProvider,
              reason: classification.message,
              failureKind: classification.kind,
              persisted: persist,
              timestamp: Date.now(),
            };
            if (persist) {
              this.lastHealSnapshot = {
                previousProviderId: currentProvider.id,
                previousModel: currentModel,
                event: healEv,
              };
              await this.setModel(currentProvider.id, nextSameProvider);
            }
            this._onDidHealModel.fire(healEv);
            options?.onHeal?.(healEv);
            healEvents.push(healEv);
            healedFrom = healedFrom || `${currentProvider.id}/${currentModel}`;
            currentModel = nextSameProvider;
            downscaled402 = false;
            effectiveMaxTokens = request.max_tokens;
            continue;
          }
        }

        // 4. Cross-provider fallback (ALWAYS using fallback provider's own valid model)
        const nextFallback = await this.findNextFallbackProvider(currentProvider.id, attempted);
        if (nextFallback) {
          const healEv: ModelHealEvent = {
            providerId: currentProvider.id,
            previousModel: currentModel,
            newProviderId: nextFallback.provider.id,
            newModel: nextFallback.model,
            reason: classification.message,
            failureKind: classification.kind,
            persisted: false,
            timestamp: Date.now(),
          };
          this._onDidHealModel.fire(healEv);
          options?.onHeal?.(healEv);
          healEvents.push(healEv);
          healedFrom = healedFrom || `${currentProvider.id}/${currentModel}`;
          currentProvider = nextFallback.provider;
          currentModel = nextFallback.model;
          downscaled402 = false;
          effectiveMaxTokens = request.max_tokens;
          this.log(`Trying fallback provider: ${currentProvider.name} (${currentModel})`);
          continue;
        }

        throw err;
      }
    }

    throw new Error('All AI providers and replacement models failed. Check your configuration and API keys.');
  }

  /**
   * Stream a tool-capable chat turn with 402 downscale, model auto-healing,
   * cross-provider fallback, and zero failure-recording when aborted by user.
   */
  public async chatStreamWithResilience(
    request: ChatCompletionRequest,
    options?: {
      requireTools?: boolean;
      requireVision?: boolean;
      onTextDelta?: (chunk: string) => void;
      onReasoningDelta?: (chunk: string) => void;
      onHeal?: (event: ModelHealEvent) => void;
      signal?: AbortSignal;
    }
  ): Promise<{
    response: ChatCompletionResponse;
    providerId: string;
    model: string;
    healEvents: ModelHealEvent[];
  }> {
    const active = this.getActiveProvider();
    if (!active) {
      throw new Error('No active AI provider configured. Use the command palette to select one.');
    }

    let currentProvider: ILLMProvider = active;
    let currentModel = request.model || active.config.model;
    let effectiveMaxTokens = request.max_tokens;
    let downscaled402 = false;
    let healedFrom: string | undefined;
    const healEvents: ModelHealEvent[] = [];
    const attempted = new Set<string>();
    const sameProviderHeals = new Map<string, number>();
    const maxAttempts = 6;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const attemptKey = `${currentProvider.id}::${currentModel.toLowerCase()}::${effectiveMaxTokens ?? 'default'}`;
      attempted.add(attemptKey);

      const effectiveRequest: ChatCompletionRequest = {
        ...request,
        model: currentModel,
        ...(effectiveMaxTokens !== undefined ? { max_tokens: effectiveMaxTokens } : {}),
        ...(options?.signal ? { signal: options.signal } : {}),
      };

      let emittedDelta = false;
      const startTime = Date.now();

      try {
        let response: ChatCompletionResponse;
        if (typeof currentProvider.chatStream === 'function') {
          response = await currentProvider.chatStream(
            effectiveRequest,
            {
              onTextDelta: (chunk) => {
                emittedDelta = true;
                options?.onTextDelta?.(chunk);
              },
              onReasoningDelta: (chunk) => {
                emittedDelta = true;
                options?.onReasoningDelta?.(chunk);
              },
            },
            options?.signal
          );
        } else {
          response = await currentProvider.chat({
            ...effectiveRequest,
            stream: false,
          });
          const msg = response.choices?.[0]?.message;
          if (
            msg &&
            (!msg.tool_calls || msg.tool_calls.length === 0) &&
            typeof msg.content === 'string' &&
            msg.content.length > 0
          ) {
            emittedDelta = true;
            options?.onTextDelta?.(msg.content);
          }
        }

        const latencyMs = Date.now() - startTime;
        const usedModel = response.model || currentModel;
        this.lifecycleManager.recordSuccess(currentProvider.id, currentModel, latencyMs);
        this.recordMetric({
          providerId: currentProvider.id,
          model: usedModel,
          isStream: typeof currentProvider.chatStream === 'function',
          promptTokens: response.usage?.prompt_tokens || 0,
          completionTokens: response.usage?.completion_tokens || 0,
          latencyMs,
          status: 'success',
          healedFrom,
          fallbackUsed: currentProvider.id !== active.id,
        });

        return {
          response,
          providerId: currentProvider.id,
          model: currentModel,
          healEvents,
        };
      } catch (err: unknown) {
        if (options?.signal?.aborted) {
          throw err;
        }

        const latencyMs = Date.now() - startTime;
        const classification = this.lifecycleManager.classifyError(err);
        this.log(
          `ChatStream "${currentProvider.id}" (${currentModel}) failed [${classification.kind}]: ${classification.message}`
        );

        this.recordMetric({
          providerId: currentProvider.id,
          model: currentModel,
          isStream: typeof currentProvider.chatStream === 'function',
          promptTokens: 0,
          completionTokens: 0,
          latencyMs,
          status: 'error',
          errorMessage: classification.message,
        });

        if (emittedDelta) {
          this.lifecycleManager.recordFailure(currentProvider.id, currentModel, err);
          throw err;
        }

        if (
          classification.kind === 'credit-limit' &&
          !downscaled402 &&
          (effectiveMaxTokens ?? 4096) > DEFENSIVE_MAX_TOKENS_ON_402
        ) {
          downscaled402 = true;
          effectiveMaxTokens = Math.min(
            DEFENSIVE_MAX_TOKENS_ON_402,
            classification.suggestedMaxTokens || DEFENSIVE_MAX_TOKENS_ON_402
          );
          continue;
        }

        if (classification.kind === 'tools-unsupported') {
          this.lifecycleManager.recordFailure(currentProvider.id, currentModel, err);
          throw err;
        }

        this.lifecycleManager.recordFailure(currentProvider.id, currentModel, err);

        if (
          classification.kind === 'deprecated' ||
          classification.kind === 'non-chat' ||
          classification.kind === 'rate-limit' ||
          classification.kind === 'credit-limit'
        ) {
          const policy = this.getDeprecationPolicy();
          if (policy === 'prompt-user') {
            const recs = this.getRecommendedReplacements(currentProvider.id, currentModel, 3, {
              requireTools: options?.requireTools,
              requireVision: options?.requireVision,
            });
            const recList = recs.map((r) => r.id).join(', ') || 'none discovered';
            throw new Error(
              `Model "${currentModel}" on ${currentProvider.name} failed (${classification.kind}: ${classification.message}). Recommended live replacements: ${recList}`
            );
          }

          const sourceNow = this.getModelDiscoverySource(currentProvider.id);
          const maxSameHeals = sourceNow === 'live' ? 2 : 1;
          const usedSameHeals = sameProviderHeals.get(currentProvider.id) || 0;

          const nextSameProvider =
            usedSameHeals < maxSameHeals
              ? await this.findNextModelOnProvider(currentProvider, currentModel, attempted, {
                  requireTools: options?.requireTools,
                  requireVision: options?.requireVision,
                })
              : undefined;

          if (nextSameProvider) {
            sameProviderHeals.set(currentProvider.id, usedSameHeals + 1);
            const persist = policy === 'auto-heal-retry' && currentProvider.id === this.activeProviderId;
            const healEv: ModelHealEvent = {
              providerId: currentProvider.id,
              previousModel: currentModel,
              newProviderId: currentProvider.id,
              newModel: nextSameProvider,
              reason: classification.message,
              failureKind: classification.kind,
              persisted: persist,
              timestamp: Date.now(),
            };
            if (persist) {
              this.lastHealSnapshot = {
                previousProviderId: currentProvider.id,
                previousModel: currentModel,
                event: healEv,
              };
              await this.setModel(currentProvider.id, nextSameProvider);
            }
            this._onDidHealModel.fire(healEv);
            options?.onHeal?.(healEv);
            healEvents.push(healEv);
            healedFrom = healedFrom || `${currentProvider.id}/${currentModel}`;
            currentModel = nextSameProvider;
            downscaled402 = false;
            effectiveMaxTokens = request.max_tokens;
            continue;
          }
        }

        const nextFallback = await this.findNextFallbackProvider(currentProvider.id, attempted);
        if (nextFallback) {
          const healEv: ModelHealEvent = {
            providerId: currentProvider.id,
            previousModel: currentModel,
            newProviderId: nextFallback.provider.id,
            newModel: nextFallback.model,
            reason: classification.message,
            failureKind: classification.kind,
            persisted: false,
            timestamp: Date.now(),
          };
          this._onDidHealModel.fire(healEv);
          options?.onHeal?.(healEv);
          healEvents.push(healEv);
          healedFrom = healedFrom || `${currentProvider.id}/${currentModel}`;
          currentProvider = nextFallback.provider;
          currentModel = nextFallback.model;
          downscaled402 = false;
          effectiveMaxTokens = request.max_tokens;
          continue;
        }

        throw err;
      }
    }

    throw new Error('All AI providers and replacement models failed. Check your configuration and API keys.');
  }

  /**
   * Stream chat completion with transparent 402 token downscale, model auto-healing,
   * and cross-provider fallback whenever failure occurs before user-visible chunks.
   */
  public async *streamWithResilience(
    request: ChatCompletionRequest,
    options?: {
      signal?: AbortSignal;
      requireVision?: boolean;
      onHeal?: (event: ModelHealEvent) => void;
    }
  ): AsyncIterable<string> {
    const active = this.getActiveProvider();
    if (!active) {
      throw new Error('No active AI provider configured. Use the command palette to select one.');
    }

    let currentProvider: ILLMProvider = active;
    let currentModel = request.model || active.config.model;
    let effectiveMaxTokens = request.max_tokens;
    let downscaled402 = false;
    let healedFrom: string | undefined;
    const attempted = new Set<string>();
    const sameProviderHeals = new Map<string, number>();
    const maxAttempts = 6;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const attemptKey = `${currentProvider.id}::${currentModel.toLowerCase()}::${effectiveMaxTokens ?? 'default'}`;
      attempted.add(attemptKey);

      const effectiveRequest: ChatCompletionRequest = {
        ...request,
        model: currentModel,
        stream: true,
        ...(effectiveMaxTokens !== undefined ? { max_tokens: effectiveMaxTokens } : {}),
      };

      const promptChars = request.messages.reduce(
        (acc, m) => acc + (typeof m.content === 'string' ? m.content.length : 0),
        0
      );
      const promptTokensEst = Math.ceil(promptChars / 4);
      const startTime = Date.now();
      let full = '';
      let yieldedAny = false;

      try {
        for await (const chunk of currentProvider.stream(effectiveRequest, options?.signal)) {
          yieldedAny = true;
          full += chunk;
          yield chunk;
        }

        const latencyMs = Date.now() - startTime;
        this.lifecycleManager.recordSuccess(currentProvider.id, currentModel, latencyMs);
        this.recordMetric({
          providerId: currentProvider.id,
          model: currentModel,
          isStream: true,
          promptTokens: promptTokensEst,
          completionTokens: Math.ceil(full.length / 4),
          latencyMs,
          status: 'success',
          healedFrom,
          fallbackUsed: currentProvider.id !== active.id,
        });
        return;
      } catch (err: unknown) {
        const latencyMs = Date.now() - startTime;
        const classification = this.lifecycleManager.classifyError(err);
        this.log(`Stream failed on "${currentProvider.id}" (${currentModel}) [${classification.kind}]: ${classification.message}`);

        this.recordMetric({
          providerId: currentProvider.id,
          model: currentModel,
          isStream: true,
          promptTokens: promptTokensEst,
          completionTokens: Math.ceil(full.length / 4),
          latencyMs,
          status: 'error',
          errorMessage: classification.message,
        });

        if (options?.signal?.aborted || yieldedAny) {
          if (!options?.signal?.aborted) {
            this.lifecycleManager.recordFailure(currentProvider.id, currentModel, err);
          }
          throw err;
        }

        if (
          classification.kind === 'credit-limit' &&
          !downscaled402 &&
          (effectiveMaxTokens ?? 4096) > DEFENSIVE_MAX_TOKENS_ON_402
        ) {
          downscaled402 = true;
          effectiveMaxTokens = Math.min(
            DEFENSIVE_MAX_TOKENS_ON_402,
            classification.suggestedMaxTokens || DEFENSIVE_MAX_TOKENS_ON_402
          );
          this.log(`[Auto-Healing] HTTP 402 on stream ${currentProvider.id}/${currentModel}. Retrying with max_tokens=${effectiveMaxTokens}`);
          continue;
        }

        this.lifecycleManager.recordFailure(currentProvider.id, currentModel, err);

        if (
          classification.kind === 'deprecated' ||
          classification.kind === 'non-chat' ||
          classification.kind === 'rate-limit' ||
          classification.kind === 'credit-limit'
        ) {
          const policy = this.getDeprecationPolicy();
          if (policy === 'prompt-user') {
            const recs = this.getRecommendedReplacements(currentProvider.id, currentModel, 3, {
              requireVision: options?.requireVision,
            });
            const recList = recs.map((r) => r.id).join(', ') || 'none discovered';
            throw new Error(
              `Model "${currentModel}" on ${currentProvider.name} failed (${classification.kind}: ${classification.message}). Recommended live replacements: ${recList}`
            );
          }

          const sourceNow = this.getModelDiscoverySource(currentProvider.id);
          const maxSameHeals = sourceNow === 'live' ? 2 : 1;
          const usedSameHeals = sameProviderHeals.get(currentProvider.id) || 0;

          const nextSameProvider = usedSameHeals < maxSameHeals
            ? await this.findNextModelOnProvider(
                currentProvider,
                currentModel,
                attempted,
                { requireVision: options?.requireVision }
              )
            : undefined;

          if (nextSameProvider) {
            sameProviderHeals.set(currentProvider.id, usedSameHeals + 1);
            const persist = policy === 'auto-heal-retry' && currentProvider.id === this.activeProviderId;
            const healEv: ModelHealEvent = {
              providerId: currentProvider.id,
              previousModel: currentModel,
              newProviderId: currentProvider.id,
              newModel: nextSameProvider,
              reason: classification.message,
              failureKind: classification.kind,
              persisted: persist,
              timestamp: Date.now(),
            };
            if (persist) {
              this.lastHealSnapshot = {
                previousProviderId: currentProvider.id,
                previousModel: currentModel,
                event: healEv,
              };
              await this.setModel(currentProvider.id, nextSameProvider);
            }
            this._onDidHealModel.fire(healEv);
            options?.onHeal?.(healEv);
            healedFrom = healedFrom || `${currentProvider.id}/${currentModel}`;
            currentModel = nextSameProvider;
            downscaled402 = false;
            effectiveMaxTokens = request.max_tokens;
            continue;
          }
        }

        const nextFallback = await this.findNextFallbackProvider(currentProvider.id, attempted, true);
        if (nextFallback) {
          const healEv: ModelHealEvent = {
            providerId: currentProvider.id,
            previousModel: currentModel,
            newProviderId: nextFallback.provider.id,
            newModel: nextFallback.model,
            reason: classification.message,
            failureKind: classification.kind,
            persisted: false,
            timestamp: Date.now(),
          };
          this._onDidHealModel.fire(healEv);
          options?.onHeal?.(healEv);
          healedFrom = healedFrom || `${currentProvider.id}/${currentModel}`;
          currentProvider = nextFallback.provider;
          currentModel = nextFallback.model;
          downscaled402 = false;
          effectiveMaxTokens = request.max_tokens;
          this.log(`Streaming fallback to ${currentProvider.name} (${currentModel})`);
          continue;
        }

        throw err;
      }
    }

    throw new Error('All AI providers failed during streaming. Check your configuration and API keys.');
  }

  /**
   * Audit active, inline, and fallback configured models against live catalogs
   * and optional 1-token probes. Auto-heals the active model if policy permits.
   */
  public async auditConfiguredModels(runProbes = true): Promise<ModelAuditReport> {
    const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
    const targets: Array<{ providerId: string; modelId: string; role: 'active' | 'fallback' | 'inline' }> = [];
    const seenTarget = new Set<string>();

    const addTarget = (providerId: string | undefined, modelId: string | undefined, role: 'active' | 'fallback' | 'inline') => {
      if (!providerId || !modelId) { return; }
      const key = `${providerId}::${modelId.toLowerCase()}::${role}`;
      if (!seenTarget.has(key)) {
        seenTarget.add(key);
        targets.push({ providerId, modelId, role });
      }
    };

    const active = this.getActiveProvider();
    if (active) {
      addTarget(active.id, active.config.model, 'active');
      const inlineModel = config.get<string>('inlineCompletion.model', '');
      if (inlineModel && inlineModel.trim()) {
        addTarget(active.id, inlineModel.trim(), 'inline');
      }
    }

    const fallbackIds = config.get<string[]>('fallbackProviders', []);
    for (const fbId of fallbackIds) {
      const fb = this.providers.get(fbId);
      if (fb) {
        addTarget(fb.id, fb.config.model, 'fallback');
      }
    }

    const entries: ModelAuditEntry[] = [];
    const policy = this.getDeprecationPolicy();

    for (const target of targets) {
      const provider = this.providers.get(target.providerId);
      if (!provider) { continue; }

      const preset = getPreset(provider.id);
      if (preset?.requiresApiKey && !provider.config.apiKey) {
        entries.push({
          providerId: provider.id,
          providerName: provider.name,
          modelId: target.modelId,
          role: target.role,
          catalogPresent: 'unknown',
          probeStatus: 'skipped',
          status: 'unknown',
          error: 'API key not configured',
        });
        continue;
      }

      this.discoveryService.invalidateCache(provider.id);
      const discovery = await this.discoveryService.discoverModels(provider, true);
      let catalogPresent: boolean | 'unknown' = 'unknown';

      if (discovery.source === 'live' && discovery.models.length > 0) {
        catalogPresent = discovery.models.some(
          (m) => m.id.toLowerCase() === target.modelId.toLowerCase()
        );
        this.lifecycleManager.reconcileWithLiveCatalog(provider.id, discovery.models, [target.modelId]);
      }

      let probeStatus: 'ok' | 'failed' | 'skipped' = 'skipped';
      let latencyMs: number | undefined;
      let error: string | undefined;
      let status = this.lifecycleManager.getEffectiveStatus(provider.id, target.modelId);

      if (runProbes) {
        const probe = await this.lifecycleManager.probeModel(provider, target.modelId, true);
        probeStatus = probe.ok ? 'ok' : 'failed';
        latencyMs = probe.latencyMs;
        error = probe.error;
        status = probe.status;
      } else if (catalogPresent === true) {
        status = 'healthy';
      }

      let recommendedReplacement: string | undefined;
      if (probeStatus === 'failed' || catalogPresent === false) {
        const ranked = this.lifecycleManager.rankReplacementCandidates(
          provider.id,
          target.modelId,
          discovery.models,
          { presetDefaultModel: preset?.defaultModel }
        );
        recommendedReplacement = ranked[0]?.id;

        if (target.role === 'active' && recommendedReplacement && policy === 'auto-heal-retry') {
          const healEv: ModelHealEvent = {
            providerId: provider.id,
            previousModel: target.modelId,
            newProviderId: provider.id,
            newModel: recommendedReplacement,
            reason: error || 'Model failed audit or is missing from live catalog',
            failureKind: 'deprecated',
            persisted: true,
            timestamp: Date.now(),
          };
          this.lastHealSnapshot = {
            previousProviderId: provider.id,
            previousModel: target.modelId,
            event: healEv,
          };
          await this.setModel(provider.id, recommendedReplacement);
          this._onDidHealModel.fire(healEv);
        }
      }

      entries.push({
        providerId: provider.id,
        providerName: provider.name,
        modelId: target.modelId,
        role: target.role,
        catalogPresent,
        probeStatus,
        status,
        latencyMs,
        error,
        recommendedReplacement,
      });
    }

    return {
      checkedAt: Date.now(),
      entries,
    };
  }

  /**
   * Check health of a specific provider or all providers.
   */
  public async checkHealth(providerId?: string): Promise<Map<string, HealthStatus>> {
    const results = new Map<string, HealthStatus>();

    const targetProviders = providerId
      ? [[providerId, this.providers.get(providerId)] as const]
      : [...this.providers.entries()];

    for (const [id, provider] of targetProviders) {
      if (!provider) {continue;}
      const status = await provider.health();
      results.set(id, status);
      this._onDidChangeHealth.fire({ id, status });
    }

    return results;
  }

  /**
   * List available models for a provider using the Model Discovery Service.
   * Falls back through: live → memory cache → persistent cache → preset → config model.
   */
  public async listModels(providerId: string): Promise<ModelInfo[]> {
    const provider = this.providers.get(providerId);
    if (!provider) {
      return this.discoveryService.getCachedModels(providerId);
    }
    const result = await this.discoveryService.discoverModels(provider);
    if (result.source === 'live') {
      await this.reconcileProviderCatalog(providerId, result.models);
    }
    return result.models;
  }

  /**
   * Force-refresh the model list for a provider (invalidates cache).
   */
  public async refreshModels(providerId?: string): Promise<DiscoveryResult | undefined> {
    const targetId = providerId || this.activeProviderId;
    if (!targetId) { return undefined; }

    const provider = this.providers.get(targetId);
    if (!provider) { return undefined; }

    this.discoveryService.invalidateCache(targetId);
    const result = await this.discoveryService.discoverModels(provider, true);
    if (result.source === 'live') {
      await this.reconcileProviderCatalog(targetId, result.models);
    }
    this.log(`Model refresh for ${targetId}: ${result.models.length} models (source: ${result.source})`);
    return result;
  }

  /**
   * Get cached models synchronously (no network). For instant UI rendering.
   */
  public getCachedModels(providerId: string): ModelInfo[] {
    return this.discoveryService.getCachedModels(providerId);
  }

  /**
   * Get the discovery source for the last model fetch.
   */
  public getModelDiscoverySource(providerId: string): string | undefined {
    return this.discoveryService.getLastSource(providerId);
  }

  /**
   * Get recorded metrics.
   */
  public getMetrics(): readonly RequestMetric[] {
    return this.metrics;
  }

  // ─── Private Methods ────────────────────────────────────────────────────────

  private async initializeProvider(preset: ProviderPreset): Promise<void> {
    // Resolution order: SecretStorage → .env file → empty
    let apiKey: string | undefined;
    if (preset.requiresApiKey) {
      apiKey = await this.getApiKey(preset.id);
      if (!apiKey) {
        apiKey = this.getEnvKey(preset.id);
        if (apiKey) {
          this.log(`[${preset.id}] API key loaded from .env file`);
          // Migrate to SecretStorage for next time
          await this.setApiKey(preset.id, apiKey);
        }
      }
    }

    const providerConfig: ProviderConfig = {
      id: preset.id,
      name: preset.name,
      baseUrl: preset.baseUrl,
      model: preset.model,
      timeoutMs: preset.timeoutMs,
      apiKey: apiKey || '',
    };

    // Apply user overrides from settings
    const userOverrides = vscode.workspace
      .getConfiguration(CONFIG_SECTION)
      .get<Record<string, { baseUrl?: string; model?: string; timeoutMs?: number }>>(
        'providers',
        {}
      );

    const override = userOverrides[preset.id];
    if (override) {
      if (override.baseUrl) {providerConfig.baseUrl = override.baseUrl;}
      if (override.model) {
        providerConfig.model = OBSOLETE_MODEL_MIGRATIONS[override.model] || override.model;
      }
      if (override.timeoutMs) {providerConfig.timeoutMs = override.timeoutMs;}
    }

    // Create the appropriate adapter
    const provider =
      preset.id === 'ollama-local'
        ? new OllamaAdapter(providerConfig)
        : new OpenAIAdapter(providerConfig);

    this.providers.set(preset.id, provider);
  }

  private async initializeCustomProvider(): Promise<void> {
    const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
    const custom = config.get<{ baseUrl: string; model: string }>('customProvider', {
      baseUrl: '',
      model: '',
    });

    if (!custom.baseUrl) {return;}

    const apiKey = await this.getApiKey('custom');

    const provider = new OpenAIAdapter({
      id: 'custom',
      name: 'Custom Provider',
      baseUrl: custom.baseUrl,
      model: custom.model || 'default',
      timeoutMs: 60000,
      apiKey: apiKey || '',
    });

    this.providers.set('custom', provider);
    this.log(`Custom provider initialized: ${custom.baseUrl}`);
  }

  private handleConfigChange(): void {
    if (this.isUpdatingConfig || Date.now() - this.lastConfigUpdateTime < 500) {
      return;
    }
    const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
    const newActiveId = config.get<string>('activeProvider', 'ollama-local');
    const userOverrides = config.get<Record<string, { baseUrl?: string; model?: string; timeoutMs?: number }>>(
      'providers',
      {}
    );

    let changed = false;
    const previousId = this.activeProviderId;

    // 1. Sync provider model overrides
    for (const [pId, p] of this.providers.entries()) {
      let overrideModel = userOverrides[pId]?.model;
      if (overrideModel && OBSOLETE_MODEL_MIGRATIONS[overrideModel]) {
        overrideModel = OBSOLETE_MODEL_MIGRATIONS[overrideModel];
      }
      if (overrideModel && overrideModel !== p.config.model) {
        if (p instanceof OpenAIAdapter) {
          p.updateModel(overrideModel);
        } else {
          p.config.model = overrideModel;
        }
        changed = true;
      }
    }

    // 2. Check active provider change
    if (newActiveId !== this.activeProviderId && this.providers.has(newActiveId)) {
      this.activeProviderId = newActiveId;
      changed = true;
      // Ensure model for newly active provider is correctly populated
      const activeP = this.providers.get(newActiveId);
      if (activeP) {
        const overrideModel = userOverrides[newActiveId]?.model;
        const preset = getPreset(newActiveId);
        const targetModel = overrideModel || preset?.defaultModel || activeP.config.model;
        if (activeP instanceof OpenAIAdapter) {
          activeP.updateModel(targetModel);
        } else {
          activeP.config.model = targetModel;
        }
      }
    }

    const activeProv = this.getActiveProvider();

    if (changed && activeProv) {
      this._onDidChangeProvider.fire({
        previousId,
        newId: this.activeProviderId || newActiveId,
        provider: activeProv,
      });
    }
  }

  /**
   * Record telemetry metric for a request.
   */
  public recordMetric(data: {
    providerId: string;
    model: string;
    isStream: boolean;
    promptTokens: number;
    completionTokens: number;
    latencyMs: number;
    status: 'success' | 'error';
    errorMessage?: string;
    healedFrom?: string;
    fallbackUsed?: boolean;
  }): void {
    const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
    if (!config.get<boolean>('telemetry.enabled', true)) {return;}

    const metric: RequestMetric = {
      id: `req_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      timestamp: new Date().toISOString(),
      providerId: data.providerId,
      model: data.model,
      isStream: data.isStream,
      promptTokens: data.promptTokens,
      completionTokens: data.completionTokens,
      totalTokens: data.promptTokens + data.completionTokens,
      latencyMs: data.latencyMs,
      status: data.status,
      errorMessage: data.errorMessage,
      healedFrom: data.healedFrom,
      fallbackUsed: data.fallbackUsed,
    };

    this.metrics.push(metric);

    // Keep only last 1000 metrics
    if (this.metrics.length > 1000) {
      this.metrics = this.metrics.slice(-1000);
    }

    this._onDidChangeMetrics.fire(metric);
  }

  /**
   * Clear all recorded metrics.
   */
  public clearMetrics(): void {
    this.metrics = [];
    this._onDidChangeMetrics.fire({
      id: 'clear',
      timestamp: new Date().toISOString(),
      providerId: 'system',
      model: 'system',
      isStream: false,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      latencyMs: 0,
      status: 'success',
    });
  }

  private log(message: string): void {
    const timestamp = new Date().toISOString();
    this.outputChannel.appendLine(`[${timestamp}] [ProviderManager] ${message}`);
  }

  /**
   * Load API keys from .env file in the workspace root.
   * This serves as a bootstrap mechanism for first-time setup.
   * Keys are migrated to SecretStorage on first load.
   */
  private loadEnvFile(): void {
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (!workspaceFolders || workspaceFolders.length === 0) {
      return;
    }

    const envPath = path.join(workspaceFolders[0].uri.fsPath, '.env');
    if (!fs.existsSync(envPath)) {
      // Also try extension install path
      const extEnvPath = path.join(this.context.extensionPath, '.env');
      if (!fs.existsSync(extEnvPath)) {
        return;
      }
      this.parseEnvFile(extEnvPath);
      return;
    }

    this.parseEnvFile(envPath);
  }

  private parseEnvFile(envPath: string): void {
    try {
      const content = fs.readFileSync(envPath, 'utf-8');
      let count = 0;
      for (const line of content.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) {continue;}
        const idx = trimmed.indexOf('=');
        if (idx <= 0) {continue;}

        const key = trimmed.slice(0, idx).trim();
        let val = trimmed.slice(idx + 1).trim();
        // Strip quotes
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }

        if (val.length > 0) {
          this.envKeys.set(key, val);
          count++;
        }
      }
      this.log(`.env file loaded: ${count} keys found`);
    } catch (err: unknown) {
      this.log(`.env file error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Get an API key for a provider from the .env file.
   */
  private getEnvKey(providerId: string): string | undefined {
    const envVarName = ENV_KEY_MAP[providerId];
    if (!envVarName) {return undefined;}
    return this.envKeys.get(envVarName);
  }

  private async findNextModelOnProvider(
    provider: ILLMProvider,
    failedModel: string,
    attempted: Set<string>,
    requirements?: ReplacementRequirements
  ): Promise<string | undefined> {
    let candidates = this.getCachedModels(provider.id);
    const source = this.getModelDiscoverySource(provider.id);
    if (!source || source === 'preset-fallback' || candidates.length <= 1) {
      try {
        this.discoveryService.invalidateCache(provider.id);
        const live = await this.discoveryService.discoverModels(provider, true);
        if (live.models.length > 0) {
          candidates = live.models;
        }
      } catch {
        // Use cached candidates
      }
    }

    const ranked = this.lifecycleManager.rankReplacementCandidates(provider.id, failedModel, candidates, {
      ...requirements,
      presetDefaultModel: getPreset(provider.id)?.defaultModel,
    });

    for (const candidate of ranked) {
      const keyPrefix = `${provider.id}::${candidate.id.toLowerCase()}::`;
      const alreadyTried = Array.from(attempted).some((k) => k.startsWith(keyPrefix));
      if (!alreadyTried) {
        return candidate.id;
      }
    }

    const presetDefault = getPreset(provider.id)?.defaultModel;
    if (
      presetDefault &&
      presetDefault.toLowerCase() !== failedModel.toLowerCase() &&
      !this.lifecycleManager.isQuarantined(provider.id, presetDefault)
    ) {
      const keyPrefix = `${provider.id}::${presetDefault.toLowerCase()}::`;
      const alreadyTried = Array.from(attempted).some((k) => k.startsWith(keyPrefix));
      if (!alreadyTried) {
        return presetDefault;
      }
    }

    return undefined;
  }

  private async findNextFallbackProvider(
    currentProviderId: string,
    attempted: Set<string>,
    allowOllamaAutoFallback = false
  ): Promise<{ provider: ILLMProvider; model: string } | undefined> {
    const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
    const fallbackIds = [...config.get<string[]>('fallbackProviders', [])];
    if (allowOllamaAutoFallback && currentProviderId !== 'ollama-local' && !fallbackIds.includes('ollama-local')) {
      fallbackIds.push('ollama-local');
    }

    for (const fbId of fallbackIds) {
      if (fbId === currentProviderId) { continue; }
      if (this.lifecycleManager.isProviderCircuitOpen(fbId)) {
        this.log(`Skipping fallback provider "${fbId}" (circuit breaker open).`);
        continue;
      }
      const fb = this.providers.get(fbId);
      if (!fb) { continue; }

      const preset = getPreset(fbId);
      if (preset?.requiresApiKey && !fb.config.apiKey) {
        continue;
      }

      if (fbId === 'ollama-local' && allowOllamaAutoFallback) {
        try {
          const h = await fb.health();
          if (!h.isHealthy) { continue; }
        } catch {
          continue;
        }
      }

      let targetModel = fb.config.model;
      if (this.lifecycleManager.isQuarantined(fbId, targetModel)) {
        const cached = this.getCachedModels(fbId);
        const ranked = this.lifecycleManager.rankReplacementCandidates(fbId, targetModel, cached, {
          presetDefaultModel: preset?.defaultModel,
        });
        if (ranked[0]) {
          targetModel = ranked[0].id;
        } else {
          continue;
        }
      }

      const keyPrefix = `${fbId}::${targetModel.toLowerCase()}::`;
      const alreadyTried = Array.from(attempted).some((k) => k.startsWith(keyPrefix));
      if (!alreadyTried) {
        return { provider: fb, model: targetModel };
      }
    }

    return undefined;
  }

  private startBackgroundHealthLoop(): void {
    if (this.backgroundCheckTimer) {
      clearInterval(this.backgroundCheckTimer);
      this.backgroundCheckTimer = undefined;
    }

    const config = vscode.workspace.getConfiguration(CONFIG_SECTION);
    const intervalMinutes = config.get<number>('modelLifecycle.autoCheckIntervalMinutes', 60);
    if (!intervalMinutes || intervalMinutes <= 0) {
      return;
    }

    const intervalMs = Math.max(60_000, intervalMinutes * 60 * 1000);
    this.backgroundCheckTimer = setInterval(() => {
      const active = this.getActiveProvider();
      if (!active) { return; }
      const preset = getPreset(active.id);
      if (preset?.requiresApiKey && !active.config.apiKey) {
        return;
      }
      const enableProbe = vscode.workspace
        .getConfiguration(CONFIG_SECTION)
        .get<boolean>('modelLifecycle.enableBackgroundProbe', false);

      this.auditConfiguredModels(enableProbe).catch((err: unknown) => {
        this.log(`Background model lifecycle check failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    }, intervalMs);

    // Never block Node / Mocha test process exit
    this.backgroundCheckTimer.unref?.();
  }

  public dispose(): void {
    if (this.backgroundCheckTimer) {
      clearInterval(this.backgroundCheckTimer);
      this.backgroundCheckTimer = undefined;
    }
    this._onDidChangeProvider.dispose();
    this._onDidChangeHealth.dispose();
    this._onDidChangeMetrics.dispose();
    this._onDidHealModel.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
