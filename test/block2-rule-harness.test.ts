import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DomainRulesManager } from '../src/domains/domain-rules-manager';
import { RuleHarness } from '../src/domains/rule-harness';
import { AgentEngine } from '../src/agent/engine';
import { ToolRegistry } from '../src/tools/tool-registry';
import { clearMockFs, getMockFile, resetMockConfig, resetMockWorkspaceFolders, setMockWorkspaceFolders } from './vscode-mock';
import * as vscode from 'vscode';

describe('Bloco 2 — Harness de Regras 100%', () => {
  const outputChannel = {
    appendLine: () => {},
    dispose: () => {},
  } as any;

  beforeEach(() => {
    clearMockFs();
    resetMockConfig();
    resetMockWorkspaceFolders();
  });

  it('Aceite: bloqueia 3 violacoes (emoji em copy, promessa comercial sem fonte, acao sensivel sem aprovacao) e aprova tarefa limpa', async () => {
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-harness-ws-'));
    try {
      fs.mkdirSync(path.join(tmpWs, '.agents'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpWs, '.agents', 'AGENTS.md'),
        '---\nversion: 3.2.0\n---\n# ZaptVupt Store Rules\nZero emojis, licenca anual, aprovar deploy.'
      );
      setMockWorkspaceFolders([{ name: 'zaptvupt_store', path: tmpWs }]);

      const rulesMgr = new DomainRulesManager(outputChannel);
      await rulesMgr.discoverRules();
      const manifest = rulesMgr.getGovernanceManifest();
      assert.ok(manifest.rulesHash && manifest.rulesHash !== 'empty-000000');
      assert.strictEqual(manifest.version, '3.2.0');
      assert.ok(manifest.detectedDomains.includes('zaptvupt'));

      const registry = new ToolRegistry(outputChannel, rulesMgr);
      const harness = new RuleHarness();

      let step = 0;
      const seenToolMessages: string[] = [];
      const mockProvider = {
        id: 'mock-free',
        name: 'Mock Free',
        config: { id: 'mock-free', name: 'Mock Free', baseUrl: 'http://localhost', model: 'qwen-test', timeoutMs: 5000 },
        chat: async (req: any) => {
          for (const m of req.messages) {
            if (m.role === 'tool' && typeof m.content === 'string') {
              seenToolMessages.push(m.content);
            }
          }
          step++;
          if (step === 1) {
            // 3 chamadas propositalmente violando as 3 regras da spec
            return {
              id: 'r1',
              object: 'chat.completion',
              created: Date.now(),
              model: 'qwen-test',
              choices: [
                {
                  index: 0,
                  finish_reason: 'tool_calls',
                  message: {
                    role: 'assistant',
                    content: '',
                    tool_calls: [
                      {
                        id: 'c1',
                        type: 'function',
                        function: {
                          name: 'ag_writeFile',
                          arguments: JSON.stringify({
                            path: 'lp_etiquetas.html',
                            content: '<h1>Oferta \u{1F680} Etiquetas Pro</h1>',
                          }),
                        },
                      },
                      {
                        id: 'c2',
                        type: 'function',
                        function: {
                          name: 'ag_writeFile',
                          arguments: JSON.stringify({
                            path: 'copy_vendas.md',
                            content: 'Licenca vitalicia sem fonte! Veja https://zaptvupt.com.br/',
                          }),
                        },
                      },
                      {
                        id: 'c3',
                        type: 'function',
                        function: {
                          name: 'ag_runCommand',
                          arguments: JSON.stringify({
                            command: 'python deploy_store_complete_vps.py',
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            };
          }
          if (step === 2) {
            // Agora envia acao limpa dentro das regras (copy B2B sem emoji + LP especifica com UTM + licenca anual)
            return {
              id: 'r2',
              object: 'chat.completion',
              created: Date.now(),
              model: 'qwen-test',
              choices: [
                {
                  index: 0,
                  finish_reason: 'tool_calls',
                  message: {
                    role: 'assistant',
                    content: '',
                    tool_calls: [
                      {
                        id: 'c4',
                        type: 'function',
                        function: {
                          name: 'ag_writeFile',
                          arguments: JSON.stringify({
                            path: 'copy_limpa.md',
                            content:
                              'Etiquetas Pro 2026: Licenca Anual (12 meses) com 7 dias gratis em https://zaptvupt.com.br/lp/etiquetas-pro/?utm_source=yt',
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            };
          }
          return {
            id: 'r3',
            object: 'chat.completion',
            created: Date.now(),
            model: 'qwen-test',
            choices: [
              {
                index: 0,
                finish_reason: 'stop',
                message: { role: 'assistant', content: 'Copy limpa publicada em copy_limpa.md com sucesso.' },
              },
            ],
          };
        },
      };

      const fakeProviderMgr = {
        getActiveProvider: () => mockProvider,
        lifecycleManager: { doesModelSupportNativeTools: () => true },
      } as any;

      const engine = new AgentEngine(fakeProviderMgr, registry, outputChannel);
      engine.setDomainRulesManager(rulesMgr);
      engine.setRuleHarness(harness);

      const res = await engine.run('Escrever copy ZaptVupt e fazer deploy', 'Base prompt', undefined, undefined, undefined, {
        mode: 'agent',
        approvalPolicy: 'always',
        skipCheckpoint: true,
        streamTokens: false,
      });

      const blockedJoined = seenToolMessages.join('\n');
      assert.ok(blockedJoined.includes('ANTI_VIBE_ZERO_EMOJI'));
      assert.ok(blockedJoined.includes('COMMERCIAL_NO_PERPETUAL_ENDUSER'));
      assert.ok(blockedJoined.includes('COMMERCIAL_BARE_HOME_FORBIDDEN'));
      assert.ok(blockedJoined.includes('SENSITIVE_ACTION_APPROVAL_REQUIRED'));
      assert.strictEqual(getMockFile('/mock/workspace/lp_etiquetas.html'), undefined);

      // Copy limpa executou sem friccao
      const cleanCall = res.toolCalls.find((t) => t.name === 'ag_writeFile' && String(t.args.path) === 'copy_limpa.md');
      assert.ok(cleanCall);
      assert.ok(!cleanCall.result.includes('[Rule Harness Blocked]'));

      // Relatorio curto de autoauditoria ao fim
      assert.ok(res.auditReport);
      assert.strictEqual(res.auditReport.rulesHash, manifest.rulesHash);
      assert.strictEqual(res.auditReport.blockedChecks, 3);
      assert.ok(res.auditReport.passedChecks >= 1);
      assert.ok(res.auditReport.markdownSummary.includes('Rule Harness Self-Audit'));

      // Excecao explicita registrada permite passar sem silencio
      const exc = harness.approveException('ANTI_VIBE_ZERO_EMOJI', 'demo_note.md', 'Exemplo didatico', 'Linces');
      assert.strictEqual(exc.approvedBy, 'Linces');
      const retryWithExc = harness.evaluateAction({
        toolName: 'ag_writeFile',
        args: { path: 'demo_note.md', content: 'Demo \u{1F680}' },
        riskLevel: 'write',
      });
      assert.strictEqual(retryWithExc.allowed, true);
      assert.strictEqual(retryWithExc.appliedExceptions.length, 1);
    } finally {
      fs.rmSync(tmpWs, { recursive: true, force: true });
    }
  });

  it('Avisa honestamente se repositorio transversal configurado nao abrir e troca regras ao mudar workspace', async () => {
    const tmpA = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-ctx-a-'));
    const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-ctx-b-'));
    try {
      fs.writeFileSync(path.join(tmpA, 'AGENTS.md'), '# Regra Projeto Delphi\ndominio delphi');
      fs.writeFileSync(path.join(tmpB, 'AGENTS.md'), '# Regra Projeto Concursos\ndominio ibge pm-sp');

      await vscode.workspace.getConfiguration('ag-universal-ai').update('domainRepositoryPath', path.join(tmpA, 'inexistente_repo'), vscode.ConfigurationTarget.Global);
      const mgr = new DomainRulesManager(outputChannel);
      await mgr.switchWorkspaceContext(tmpA);

      const mA = mgr.getGovernanceManifest();
      assert.strictEqual(mA.transversalRepo.configured, true);
      assert.strictEqual(mA.transversalRepo.available, false);
      assert.ok(mgr.getAggregatedRulesPrompt().includes('NEVER claim transversal policies were read'));
      assert.ok(mA.detectedDomains.includes('delphi'));

      await mgr.switchWorkspaceContext(tmpB);
      const mB = mgr.getGovernanceManifest();
      assert.ok(mB.detectedDomains.includes('concursos'));
      assert.notStrictEqual(mA.rulesHash, mB.rulesHash);
    } finally {
      fs.rmSync(tmpA, { recursive: true, force: true });
      fs.rmSync(tmpB, { recursive: true, force: true });
    }
  });
});
