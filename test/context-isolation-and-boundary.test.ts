import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  isIsolatedTaskPrompt,
  shouldAttachActiveEditor,
  shouldAttachProjectContextFiles,
} from '../src/chat/context-guard';
import { loadPrivateProfile } from '../src/core/private-extensions';
import { RuleHarness } from '../src/domains/rule-harness';
import { QueueTaskRunner } from '../src/agent/queue-runner';
import { AgentEngine } from '../src/agent/engine';
import { ToolRegistry } from '../src/tools/tool-registry';

describe('Context Isolation & Public/Private Boundary', () => {
  const outputChannel = {
    appendLine: () => {},
    dispose: () => {},
  } as any;

  it('Prevents unrelated active editor tabs from leaking into isolated tasks or general prompts', () => {
    const checklistPrompt =
      '[CONTEXTO ISOLADO] Execute a tarefa tsk_abc12345 (ag-free). Responda checklist sem ler PVSOL aberto.';
    assert.strictEqual(isIsolatedTaskPrompt(checklistPrompt), true);
    assert.strictEqual(shouldAttachActiveEditor(checklistPrompt, false), false);
    assert.strictEqual(shouldAttachProjectContextFiles(checklistPrompt), false);

    // General prompt without file reference must NOT silently inject open editor tab
    assert.strictEqual(shouldAttachActiveEditor('Qual a diferenca entre licenca anual e assinatura?', false), false);

    // Explicit selection, slash code command, or explicit file reference DOES attach editor
    assert.strictEqual(shouldAttachActiveEditor('Ignore text', true), true);
    assert.strictEqual(shouldAttachActiveEditor('Explain how this works', false, 'explain'), true);
    assert.strictEqual(shouldAttachActiveEditor('Revise este arquivo @file agora', false), true);
    assert.strictEqual(shouldAttachProjectContextFiles('Explicar arquitetura deste projeto'), true);
  });

  it('Loads private profile cleanly when present and falls back to empty object when absent', () => {
    const emptyWs = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-public-clean-'));
    const privateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-private-ext-'));
    try {
      const cleanProfile = loadPrivateProfile(emptyWs, path.join(emptyWs, 'missing-dir'));
      assert.deepStrictEqual(cleanProfile, {});

      fs.writeFileSync(
        path.join(privateDir, 'private-profile.json'),
        JSON.stringify({
          profileName: 'acme-private',
          brandDomains: ['acme-brand'],
          brandKeywords: ['acme suite'],
          protectedRootUrls: ['https://acme.example.com'],
          busBaseUrl: 'https://bus.acme.example.com',
        }),
        'utf8'
      );

      const loaded = loadPrivateProfile(emptyWs, privateDir);
      assert.strictEqual(loaded.profileName, 'acme-private');
      assert.deepStrictEqual(loaded.brandDomains, ['acme-brand']);
      assert.strictEqual(loaded.busBaseUrl, 'https://bus.acme.example.com');

      const prevEnv = process.env.AG_PRIVATE_MODULES_DIR;
      process.env.AG_PRIVATE_MODULES_DIR = privateDir;
      try {
        const harness = new RuleHarness({ workspaceRoot: emptyWs });
        const check = harness.evaluateAction({
          toolName: 'ag_writeFile',
          args: {
            path: 'notes.txt',
            content: 'Confira a oferta acme suite em https://acme.example.com/',
          },
          riskLevel: 'write',
        });
        assert.strictEqual(check.allowed, false);
        assert.ok(check.violations.some((v) => v.ruleId === 'COMMERCIAL_BARE_HOME_FORBIDDEN'));
      } finally {
        if (prevEnv === undefined) {
          delete process.env.AG_PRIVATE_MODULES_DIR;
        } else {
          process.env.AG_PRIVATE_MODULES_DIR = prevEnv;
        }
      }
    } finally {
      fs.rmSync(emptyWs, { recursive: true, force: true });
      fs.rmSync(privateDir, { recursive: true, force: true });
    }
  });

  it('QueueTaskRunner.buildPrompt prepends isolated queue context guard', () => {
    const registry = new ToolRegistry(outputChannel);
    const engine = new AgentEngine({ getActiveProvider: () => undefined } as any, registry, outputChannel);
    const runner = new QueueTaskRunner(engine);
    const prompt = runner.buildPrompt({
      id: 'tsk_iso_01',
      title: 'Checklist de conformidade',
      description: 'Validar somente os itens desta tarefa.',
    });
    assert.ok(prompt.startsWith('[ISOLATED QUEUE CONTEXT]'));
    assert.ok(prompt.includes('Ignore any unrelated open editor tabs'));
  });
});
