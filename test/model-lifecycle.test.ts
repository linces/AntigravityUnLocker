import assert from 'assert';
import { ModelLifecycleManager } from '../src/providers/model-lifecycle';
import { ModelDiscoveryService } from '../src/providers/model-discovery';
import { OpenAIAdapter } from '../src/providers/openai-adapter';
import { ProviderManager } from '../src/providers/provider-manager';
import { AgentEngine } from '../src/agent/engine';
import { ToolRegistry } from '../src/tools/tool-registry';
import { CheckpointManager } from '../src/agent/checkpoint-manager';
import { DomainRulesManager } from '../src/domains/domain-rules-manager';
import { resetMockConfig, workspace } from './vscode-mock';
import type { ChatCompletionResponse, ILLMProvider, ModelHealEvent, ModelInfo } from '../src/providers/types';

function createMockPersistentStore() {
  const store: Record<string, unknown> = {};
  return {
    store,
    api: {
      get: <T>(key: string, defaultValue: T): T => (store[key] as T) ?? defaultValue,
      update: async (key: string, value: unknown): Promise<void> => {
        store[key] = value;
      },
    },
  };
}

class MockSecretStorage {
  private secrets = new Map<string, string>();
  public async get(key: string): Promise<string | undefined> {
    return this.secrets.get(key);
  }
  public async store(key: string, value: string): Promise<void> {
    this.secrets.set(key, value);
  }
}

function createOutputChannel() {
  return { appendLine: () => {}, dispose: () => {} } as any;
}

describe('Model Lifecycle, Auto-Healing & Hardening (v0.14.0)', () => {
  afterEach(() => {
    resetMockConfig();
  });

  describe('ModelLifecycleManager — Classification & Quarantine', () => {
    it('should classify all 8 error kinds accurately', () => {
      const lm = new ModelLifecycleManager();

      assert.strictEqual(lm.classifyError(new Error('HTTP 401: Invalid API key')).kind, 'auth');
      assert.strictEqual(lm.classifyError(new Error('HTTP 403: Unauthorized permission')).kind, 'auth');

      const c402 = lm.classifyError(new Error('HTTP 402: Payment Required — you can only afford 512 tokens'));
      assert.strictEqual(c402.kind, 'credit-limit');
      assert.strictEqual(c402.suggestedMaxTokens, 512);

      const cTools = lm.classifyError(new Error('HTTP 400: This model does not support tool_choice or function calling'));
      assert.strictEqual(cTools.kind, 'tools-unsupported');

      const cGuard = lm.classifyError(new Error('HTTP 400: prompt-guard cannot process — reduce the length'));
      assert.strictEqual(cGuard.kind, 'non-chat');

      assert.strictEqual(lm.classifyError(new Error('HTTP 410: Model was retired and is gone')).kind, 'deprecated');
      assert.strictEqual(lm.classifyError(new Error('HTTP 404: model_not_found')).kind, 'deprecated');
      assert.strictEqual(lm.classifyError(new Error('HTTP 403: {"code":"model_permission_blocked_project"}')).kind, 'deprecated');
      assert.strictEqual(lm.classifyError(new Error('HTTP 400: {"code":"1211","message":"模型不存在"}')).kind, 'deprecated');
      assert.strictEqual(lm.classifyError(new Error('HTTP 400: {"code":"1113","message":"余额不足"}')).kind, 'credit-limit');
      assert.strictEqual(lm.classifyError(new Error('HTTP 429: Rate limit exceeded')).kind, 'rate-limit');
      assert.strictEqual(lm.classifyError(new Error('HTTP 503: Service overloaded')).kind, 'rate-limit');
      assert.strictEqual(lm.classifyError(new Error('fetch failed ECONNREFUSED')).kind, 'network');
      assert.strictEqual(lm.classifyError(new Error('Unexpected parsing glitch')).kind, 'unknown');
    });

    it('should open provider circuit after 3 consecutive failures and reset on success', () => {
      const lm = new ModelLifecycleManager();
      const t0 = 1_000_000;
      assert.strictEqual(lm.isProviderCircuitOpen('groq', t0), false);
      assert.strictEqual(lm.recordProviderFailure('groq', 'rate-limit', t0), false);
      assert.strictEqual(lm.recordProviderFailure('groq', 'rate-limit', t0 + 1000), false);
      assert.strictEqual(lm.recordProviderFailure('groq', 'rate-limit', t0 + 2000), true);
      assert.strictEqual(lm.isProviderCircuitOpen('groq', t0 + 3000), true);
      lm.recordProviderSuccess('groq');
      assert.strictEqual(lm.isProviderCircuitOpen('groq', t0 + 4000), false);
    });

    it('should quarantine deprecated/rate-limited models with appropriate TTLs and NOT quarantine auth/network', () => {
      const store = createMockPersistentStore();
      const lm = new ModelLifecycleManager(() => {}, store.api);

      const dep = lm.recordFailure('openrouter', 'old/dead-model', new Error('HTTP 410: Gone'));
      assert.strictEqual(dep.status, 'deprecated');
      assert.ok(lm.isQuarantined('openrouter', 'old/dead-model'));

      const rl1 = lm.recordFailure('groq', 'busy-model', new Error('HTTP 429: Too many requests'));
      const rl2 = lm.recordFailure('groq', 'busy-model', new Error('HTTP 429: Too many requests'));
      assert.strictEqual(rl1.status, 'rate-limited');
      assert.ok((rl2.quarantineUntil || 0) > (rl1.quarantineUntil || 0), 'Cooldown should grow with backoff');

      lm.recordFailure('openai', 'gpt-4o', new Error('HTTP 401: Unauthorized'));
      assert.strictEqual(lm.isQuarantined('openai', 'gpt-4o'), false);

      lm.recordFailure('ollama-local', 'qwen2.5-coder:14b', new Error('ECONNREFUSED'));
      assert.strictEqual(lm.isQuarantined('ollama-local', 'qwen2.5-coder:14b'), false);

      lm.recordFailure('groq', 'no-tools-model', new Error('HTTP 400: Model does not support tool calling'));
      assert.strictEqual(lm.isQuarantined('groq', 'no-tools-model'), false);
      assert.strictEqual(lm.doesModelSupportNativeTools('groq', 'no-tools-model'), false);

      // Success clears quarantine
      lm.recordSuccess('groq', 'busy-model', 120);
      assert.strictEqual(lm.isQuarantined('groq', 'busy-model'), false);
      assert.strictEqual(lm.getEffectiveStatus('groq', 'busy-model'), 'healthy');
    });

    it('should reconcile live catalog to detect vanished models and rank optimal replacements', () => {
      const lm = new ModelLifecycleManager();
      const liveModels: ModelInfo[] = [
        { id: 'deepseek/deepseek-chat:free', name: 'DeepSeek Free', vendor: 'deepseek', maxInputTokens: 64000, maxOutputTokens: 4096, supportsTools: true, supportsVision: false, isFree: true },
        { id: 'qwen/qwen-2.5-coder-32b-instruct:free', name: 'Qwen Coder Free', vendor: 'qwen', maxInputTokens: 32000, maxOutputTokens: 4096, supportsTools: true, supportsVision: false, isFree: true },
        { id: 'openai/gpt-4o', name: 'GPT-4o', vendor: 'openai', maxInputTokens: 128000, maxOutputTokens: 4096, supportsTools: true, supportsVision: true, isFree: false },
      ];

      const missing = lm.reconcileWithLiveCatalog('openrouter', liveModels, [
        'qwen/qwen-2.5-7b-instruct:free',
        'openai/gpt-4o',
      ]);
      assert.deepStrictEqual(missing, ['qwen/qwen-2.5-7b-instruct:free']);
      assert.strictEqual(lm.getEffectiveStatus('openrouter', 'qwen/qwen-2.5-7b-instruct:free'), 'deprecated');

      const ranked = lm.rankReplacementCandidates('openrouter', 'qwen/qwen-2.5-7b-instruct:free', liveModels, {
        requireTools: true,
      });
      assert.strictEqual(ranked[0].id, 'qwen/qwen-2.5-coder-32b-instruct:free', 'Should prefer free + same family (qwen)');
    });
  });

  describe('OpenAIAdapter & ModelDiscoveryService — Clean Live Catalogs', () => {
    it('OpenAIAdapter.listModels should return empty array when endpoints fail (never fake live)', async () => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => {
        throw new Error('Network unreachable');
      }) as any;

      try {
        const adapter = new OpenAIAdapter({
          id: 'groq',
          name: 'Groq',
          baseUrl: 'https://api.groq.com/openai/v1',
          model: 'openai/gpt-oss-120b',
          timeoutMs: 1000,
        });
        const models = await adapter.listModels();
        assert.deepStrictEqual(models, []);
      } finally {
        globalThis.fetch = origFetch;
      }
    });

    it('ModelDiscoveryService should NOT resurrect retired preset models when live catalog succeeds', async () => {
      const liveOnly: ModelInfo[] = [
        {
          id: 'live-model-1',
          name: 'live-model-1',
          vendor: 'groq',
          maxInputTokens: 128000,
          maxOutputTokens: 4096,
          supportsTools: true,
          supportsVision: false,
        },
      ];
      const provider: ILLMProvider = {
        id: 'groq',
        name: 'Groq',
        config: { id: 'groq', name: 'Groq', baseUrl: '', model: 'live-model-1', timeoutMs: 5000 },
        chat: async () => { throw new Error('unused'); },
        stream: async function* () {},
        health: async () => ({ isHealthy: true, lastChecked: new Date() }),
        capabilities: () => ({ supportsStreaming: true, supportsTools: true, supportsVision: false, maxContextTokens: 128000 }),
        listModels: async () => liveOnly,
      };

      const discovery = new ModelDiscoveryService(() => {});
      const result = await discovery.discoverModels(provider, true);
      assert.strictEqual(result.source, 'live');
      assert.strictEqual(result.models.length, 1);
      assert.strictEqual(result.models[0].id, 'live-model-1');
    });
  });

  describe('ProviderManager Resilience & Auto-Healing', () => {
    async function createManager() {
      const store = createMockPersistentStore();
      const mockContext: any = {
        secrets: new MockSecretStorage(),
        globalState: store.api,
        extensionPath: process.cwd(),
      };
      const pm = new ProviderManager(mockContext, createOutputChannel());
      await pm.initialize();
      return pm;
    }

    it('should auto-heal on 410 Gone, retry transparently, emit event, and support undoLastHeal', async () => {
      const pm = await createManager();
      try {
        await pm.setActiveProvider('groq');
        await pm.setModel('groq', 'dead-retired-model');

        const groq = pm.getProvider('groq')!;
        groq.listModels = async () => [
          { id: 'openai/gpt-oss-120b', name: 'gpt-oss-120b', vendor: 'groq', maxInputTokens: 128000, maxOutputTokens: 4096, supportsTools: true, supportsVision: false },
        ];
        groq.chat = async (req) => {
          if (req.model === 'dead-retired-model') {
            throw new Error('HTTP 410: Model has been decommissioned and is gone');
          }
          return {
            id: 'ok_1',
            object: 'chat.completion',
            created: Date.now(),
            model: req.model,
            choices: [{ index: 0, message: { role: 'assistant', content: 'Recovered ok!' }, finish_reason: 'stop' }],
          } as ChatCompletionResponse;
        };

        const events: ModelHealEvent[] = [];
        pm.onDidHealModel((ev) => events.push(ev));

        const res = await pm.chatWithResilience({
          model: 'dead-retired-model',
          messages: [{ role: 'user', content: 'hello' }],
        });

        assert.strictEqual(res.response.choices[0].message.content, 'Recovered ok!');
        assert.strictEqual(res.model, 'openai/gpt-oss-120b');
        assert.strictEqual(pm.getActiveProvider()?.config.model, 'openai/gpt-oss-120b');
        assert.strictEqual(events.length, 1);
        assert.strictEqual(events[0].previousModel, 'dead-retired-model');
        assert.strictEqual(events[0].newModel, 'openai/gpt-oss-120b');

        const reverted = await pm.undoLastHeal();
        assert.strictEqual(reverted, true);
        assert.strictEqual(pm.getActiveProvider()?.config.model, 'dead-retired-model');
      } finally {
        pm.dispose();
      }
    });

    it('should downscale max_tokens to 750 on HTTP 402 before failing over', async () => {
      const pm = await createManager();
      try {
        await pm.setActiveProvider('groq');
        const groq = pm.getProvider('groq')!;
        const observedMaxTokens: Array<number | undefined> = [];
        groq.chat = async (req) => {
          observedMaxTokens.push(req.max_tokens);
          if ((req.max_tokens ?? 4096) > 750) {
            throw new Error('HTTP 402: Payment Required — insufficient credits for 4096 tokens');
          }
          return {
            id: 'ok_402',
            object: 'chat.completion',
            created: Date.now(),
            model: req.model,
            choices: [{ index: 0, message: { role: 'assistant', content: 'Downscaled ok' }, finish_reason: 'stop' }],
          } as ChatCompletionResponse;
        };

        const res = await pm.chatWithResilience({
          model: groq.config.model,
          messages: [{ role: 'user', content: 'hi' }],
          max_tokens: 4096,
        });

        assert.deepStrictEqual(observedMaxTokens, [4096, 750]);
        assert.strictEqual(res.response.choices[0].message.content, 'Downscaled ok');
      } finally {
        pm.dispose();
      }
    });

    it('should use fallback provider own model during cross-provider fallback and support streaming heal', async () => {
      const pm = await createManager();
      try {
        await workspace.getConfiguration('ag-universal-ai').update('fallbackProviders', ['deepseek']);
        await pm.setApiKey('groq', 'gsk_test');
        await pm.setApiKey('deepseek', 'sk_test');
        await pm.setActiveProvider('groq');
        await pm.setModel('groq', 'dead-only-model');

        const groq = pm.getProvider('groq')!;
        groq.listModels = async () => [];
        groq.stream = async function* () {
          throw new Error('HTTP 404: Model not found');
        };

        const deepseek = pm.getProvider('deepseek')!;
        let fallbackReceivedModel = '';
        deepseek.stream = async function* (req) {
          fallbackReceivedModel = req.model;
          yield 'Fallback stream ok';
        };

        let output = '';
        for await (const chunk of pm.streamWithResilience({
          model: 'dead-only-model',
          messages: [{ role: 'user', content: 'hello' }],
        })) {
          output += chunk;
        }

        assert.strictEqual(output, 'Fallback stream ok');
        assert.strictEqual(fallbackReceivedModel, 'deepseek-chat', 'Fallback must receive deepseek model ID, never dead-only-model');
      } finally {
        pm.dispose();
      }
    });

    it('should respect fallback-only and prompt-user policies', async () => {
      const pm = await createManager();
      try {
        await pm.setActiveProvider('groq');
        await pm.setModel('groq', 'old-model');

        const groq = pm.getProvider('groq')!;
        groq.listModels = async () => [
          { id: 'openai/gpt-oss-120b', name: 'gpt-oss-120b', vendor: 'groq', maxInputTokens: 128000, maxOutputTokens: 4096, supportsTools: true, supportsVision: false },
        ];
        groq.chat = async (req) => {
          if (req.model === 'old-model') {
            throw new Error('HTTP 410: Gone');
          }
          return {
            id: 'ok_fb',
            object: 'chat.completion',
            created: Date.now(),
            model: req.model,
            choices: [{ index: 0, message: { role: 'assistant', content: 'Temp fallback ok' }, finish_reason: 'stop' }],
          } as ChatCompletionResponse;
        };

        // 1. fallback-only: succeeds without mutating persisted active model
        await workspace.getConfiguration('ag-universal-ai').update('modelLifecycle.onDeprecated', 'fallback-only');
        const res = await pm.chatWithResilience({
          model: 'old-model',
          messages: [{ role: 'user', content: 'hi' }],
        });
        assert.strictEqual(res.model, 'openai/gpt-oss-120b');
        assert.strictEqual(pm.getActiveProvider()?.config.model, 'old-model');

        // 2. prompt-user: throws actionable recommendations
        pm.lifecycleManager.clearQuarantine();
        await workspace.getConfiguration('ag-universal-ai').update('modelLifecycle.onDeprecated', 'prompt-user');
        await assert.rejects(
          () => pm.chatWithResilience({ model: 'old-model', messages: [{ role: 'user', content: 'hi' }] }),
          /Recommended live replacements/
        );
      } finally {
        pm.dispose();
      }
    });

    it('AgentEngine should heal via chatWithResilience on 410 Gone without disabling native tools', async () => {
      const pm = await createManager();
      try {
        await pm.setActiveProvider('groq');
        await pm.setModel('groq', 'retired-model');

        const groq = pm.getProvider('groq')!;
        groq.listModels = async () => [
          { id: 'openai/gpt-oss-120b', name: 'gpt-oss-120b', vendor: 'groq', maxInputTokens: 128000, maxOutputTokens: 4096, supportsTools: true, supportsVision: false },
        ];
        let toolsPresentOnSuccess = false;
        groq.chat = async (req) => {
          if (req.model === 'retired-model') {
            throw new Error('HTTP 410: Gone');
          }
          toolsPresentOnSuccess = Array.isArray(req.tools) && req.tools.length > 0;
          return {
            id: 'agent_ok',
            object: 'chat.completion',
            created: Date.now(),
            model: req.model,
            choices: [{ index: 0, message: { role: 'assistant', content: 'Agent healed!' }, finish_reason: 'stop' }],
          } as ChatCompletionResponse;
        };

        const engine = new AgentEngine(pm, new ToolRegistry(createOutputChannel()), createOutputChannel());
        const result = await engine.run('Do task', 'System');
        assert.ok(result.response.includes('Agent healed!'));
        assert.strictEqual(toolsPresentOnSuccess, true);
      } finally {
        pm.dispose();
      }
    });
  });

  describe('Security Confinement & Privacy Hygiene', () => {
    it('CheckpointManager.resolveUri should block external absolute paths and traversal', () => {
      const cm = new CheckpointManager();
      assert.strictEqual(cm.resolveUri('../../etc/passwd'), undefined);
      assert.strictEqual(cm.resolveUri('C:\\Windows\\System32\\drivers\\etc\\hosts'), undefined);
      assert.strictEqual(cm.resolveUri('/outside/workspace/secret.txt'), undefined);
      assert.ok(cm.resolveUri('src/index.ts'));
      assert.ok(cm.resolveUri('/mock/workspace/src/index.ts'));
      cm.dispose();
    });

    it('DomainRulesManager should operate cleanly without hardcoded drive fallbacks', async () => {
      const drm = new DomainRulesManager(createOutputChannel());
      const rules = await drm.discoverRules();
      assert.ok(Array.isArray(rules));
      const md = drm.renderMarkdownSummary();
      assert.ok(!md.includes('ℹ️'));
      drm.dispose();
    });
  });
});
