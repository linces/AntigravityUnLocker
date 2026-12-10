import assert from 'assert';
import { CostRouter, type CostRouteCandidate } from '../src/providers/cost-router';
import { QueueTaskRunner } from '../src/agent/queue-runner';
import { AgentEngine } from '../src/agent/engine';
import { ToolRegistry } from '../src/tools/tool-registry';
import { RuleHarness } from '../src/domains/rule-harness';
import { clearMockFs, resetMockConfig } from './vscode-mock';

describe('Bloco 4 — Roteamento por Custo, Medidor de Retrabalho e Modo Fila', () => {
  const outputChannel = {
    appendLine: () => {},
    dispose: () => {},
  } as any;

  beforeEach(() => {
    clearMockFs();
    resetMockConfig();
  });

  const candidates: CostRouteCandidate[] = [
    { presetId: 'groq-fast', providerId: 'groq', model: 'openai/gpt-oss-20b', tier: 'free-fast', healthy: true },
    { presetId: 'nvidia-strong', providerId: 'nvidia', model: 'nvidia/nemotron-3.5-lightning-30b-a3b', tier: 'free-strong', healthy: true },
    { presetId: 'openrouter-free', providerId: 'openrouter', model: 'openrouter/free', tier: 'free-strong', healthy: true },
    { presetId: 'paid-fallback', providerId: 'openai', model: 'gpt-4o', tier: 'paid-escalation', estimatedCostPer1MTokens: 10, healthy: true },
  ];

  it('Seleciona preset por custo, rebaixa preset com retrabalho alto e exporta telemetria semanal', () => {
    const router = new CostRouter();

    const fastChoice = router.selectPreset('Resumir changelog simples', candidates);
    assert.strictEqual(fastChoice.selected.tier, 'free-fast');

    const strongChoice = router.selectPreset(
      'Refatorar arquitetura multi-modulo e validar seguranca antes do deploy em producao',
      candidates
    );
    assert.strictEqual(strongChoice.selected.presetId, 'nvidia-strong');

    // Registra 3 falhas/retrabalhos em nvidia-strong -> rebaixamento automatico para openrouter-free
    for (let i = 0; i < 3; i++) {
      router.recordOutcome({
        taskId: `t_${i}`,
        presetId: 'nvidia-strong',
        providerId: 'nvidia',
        model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
        tier: 'free-strong',
        promptTokens: 400,
        completionTokens: 200,
        estimatedUsd: 0,
        durationMs: 1200,
        success: false,
        isRework: true,
      });
    }

    const afterDemotion = router.selectPreset('Refatorar arquitetura de servico', candidates);
    assert.strictEqual(afterDemotion.selected.presetId, 'openrouter-free');
    assert.ok(afterDemotion.demotedPresets.includes('nvidia-strong'));

    router.recordOutcome({
      taskId: 't_paid',
      presetId: 'paid-fallback',
      providerId: 'openai',
      model: 'gpt-4o',
      tier: 'paid-escalation',
      promptTokens: 1000,
      completionTokens: 500,
      estimatedUsd: 0.015,
      durationMs: 2100,
      success: true,
      isRework: false,
    });

    const weekly = router.exportWeeklyTelemetry();
    assert.strictEqual(weekly.totalTasks, 4);
    assert.strictEqual(weekly.byTier['free-strong'].reworks, 3);
    assert.strictEqual(weekly.byTier['paid-escalation'].tasks, 1);
    assert.ok(weekly.totalEstimatedUsd >= 0.015);
    assert.ok(weekly.markdownSummary.includes('Weekly Cost & Rework Telemetry'));
  });

  it('Modo fila consome tarefa no formato Capivara/MC e devolve resultado verificavel', async () => {
    const router = new CostRouter();
    const registry = new ToolRegistry(outputChannel);
    const harness = new RuleHarness();

    const mockProvider = {
      id: 'nvidia',
      name: 'NVIDIA NIM',
      config: { id: 'nvidia', name: 'NVIDIA NIM', baseUrl: 'http://localhost', model: 'nvidia/nemotron-3.5-lightning-30b-a3b', timeoutMs: 5000 },
      chat: async () => ({
        id: 'q1',
        object: 'chat.completion',
        created: Date.now(),
        model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
        choices: [
          {
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: 'Critérios verificados com sucesso em https://mc.zaptvupt.com.br/api/v1/capabilities.',
            },
          },
        ],
      }),
    };
    const fakeMgr = {
      getActiveProvider: () => mockProvider,
      lifecycleManager: { doesModelSupportNativeTools: () => true },
    } as any;

    const engine = new AgentEngine(fakeMgr, registry, outputChannel);
    engine.setRuleHarness(harness);
    const runner = new QueueTaskRunner(engine, router);

    const out = await runner.runTask(
      {
        id: 'tsk_queue_demo',
        title: 'Auditar endpoint /capabilities e validar contrato',
        description: 'Verificar contrato completo do Mission Control em arquitetura modular.',
        acceptance_criteria: ['Responder status HTTP 200', 'Sem erro de contrato'],
        allowed_scope: ['core/routers/agent_bus_v1.py'],
      },
      undefined,
      candidates
    );

    assert.strictEqual(out.task_id, 'tsk_queue_demo');
    assert.strictEqual(out.status, 'done');
    assert.strictEqual(out.evidence.tierUsed, 'free-strong');
    assert.ok(out.links.includes('https://mc.zaptvupt.com.br/api/v1/capabilities'));
    assert.ok(router.getPresetStats('nvidia-strong')[0].totalRuns === 1);
  });
});
