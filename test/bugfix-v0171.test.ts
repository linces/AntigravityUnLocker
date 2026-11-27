import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { AGDiffProvider, DIFF_SCHEME } from '../src/ui/diff-provider';
import { CheckpointManager } from '../src/agent/checkpoint-manager';
import { AgentEngine } from '../src/agent/engine';
import { PlanExecutor } from '../src/agent/executor';
import { ToolRegistry } from '../src/tools/tool-registry';
import { AGInlineCompletionProvider } from '../src/completion/inline-provider';
import { OllamaAdapter } from '../src/providers/ollama-adapter';
import { MCPClientManager } from '../src/mcp/client';
import { AGLanguageModelChatProvider } from '../src/lm/chat-provider';
import type { ChatMessage } from '../src/providers/types';
import {
  clearMockFs,
  getMockFile,
  resetMockCommands,
  resetMockConfig,
  resetMockWorkspaceFolders,
  setMockCommandHandler,
  setMockFile,
  setMockWorkspaceFolders,
} from './vscode-mock';

describe('v0.17.1 Bugfix Regression Suite (AUD-01..10)', () => {
  const outputChannel = {
    appendLine: () => {},
    dispose: () => {},
  } as any;

  beforeEach(() => {
    clearMockFs();
    resetMockConfig();
    resetMockCommands();
    resetMockWorkspaceFolders();
  });

  it('AUD-01: showCheckpointDiff stores distinct before/after virtual docs and invokes vscode.diff', async () => {
    const diffProvider = new AGDiffProvider();
    diffProvider.register({ subscriptions: [] } as any);

    const diffCalls: any[][] = [];
    setMockCommandHandler('vscode.diff', (...args: any[]) => {
      diffCalls.push(args);
    });

    await diffProvider.showCheckpointDiff(
      'src/app.ts',
      'const oldVal = 1;',
      'const newVal = 2;',
      'Checkpoint Compare'
    );

    assert.strictEqual(diffCalls.length, 1);
    const [leftUri, rightUri, title] = diffCalls[0];
    assert.strictEqual(leftUri.scheme, DIFF_SCHEME);
    assert.strictEqual(rightUri.scheme, DIFF_SCHEME);
    assert.strictEqual(leftUri.path, '/checkpoint-before/src/app.ts');
    assert.strictEqual(rightUri.path, '/checkpoint-after/src/app.ts');
    assert.strictEqual(title, 'Checkpoint Compare');
    assert.strictEqual(diffProvider.provideTextDocumentContent(leftUri), 'const oldVal = 1;');
    assert.strictEqual(diffProvider.provideTextDocumentContent(rightUri), 'const newVal = 2;');
  });

  it('AUD-02: PlanExecutor creates a single root checkpoint across all steps and reverts both steps', async () => {
    setMockFile('/mock/workspace/a.txt', 'orig-a');
    setMockFile('/mock/workspace/b.txt', 'orig-b');

    const toolRegistry = new ToolRegistry(outputChannel);
    const checkpointManager = new CheckpointManager(outputChannel);
    toolRegistry.setCheckpointManager(checkpointManager);

    let turn = 0;
    const mockProvider = {
      id: 'mock',
      name: 'Mock',
      config: { id: 'mock', name: 'Mock', model: 'mock-1', baseUrl: 'http://localhost', enabled: true },
      chat: async () => {
        turn++;
        if (turn === 1) {
          return {
            id: 'r1',
            model: 'mock-1',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    {
                      id: 'tc_a',
                      type: 'function',
                      function: {
                        name: 'ag_writeFile',
                        arguments: JSON.stringify({ path: 'a.txt', content: 'step1-a' }),
                      },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          };
        }
        if (turn === 2) {
          return {
            id: 'r2',
            model: 'mock-1',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'Step 1 done.' },
                finish_reason: 'stop',
              },
            ],
          };
        }
        if (turn === 3) {
          return {
            id: 'r3',
            model: 'mock-1',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    {
                      id: 'tc_b',
                      type: 'function',
                      function: {
                        name: 'ag_writeFile',
                        arguments: JSON.stringify({ path: 'b.txt', content: 'step2-b' }),
                      },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          };
        }
        return {
          id: 'r4',
          model: 'mock-1',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'Step 2 done.' },
              finish_reason: 'stop',
            },
          ],
        };
      },
    };

    const providerManager = {
      getActiveProvider: () => mockProvider,
      recordMetric: () => {},
    } as any;

    const engine = new AgentEngine(providerManager, toolRegistry, outputChannel, checkpointManager);
    const executor = new PlanExecutor(toolRegistry, checkpointManager);

    const summary = await executor.executePlan(
      {
        goal: 'Update two files',
        rationale: 'Modify a then b',
        steps: [
          { id: 1, description: 'Edit a.txt', expectedOutcome: 'a updated', status: 'pending' },
          { id: 2, description: 'Edit b.txt', expectedOutcome: 'b updated', status: 'pending' },
        ],
      },
      engine,
      'Execute cleanly.',
      undefined,
      undefined,
      undefined,
      { mode: 'agent', approvalPolicy: 'always', streamTokens: false }
    );

    assert.strictEqual(checkpointManager.listCheckpoints().length, 1);
    assert.ok(summary.result.checkpointId);
    assert.strictEqual(getMockFile('/mock/workspace/a.txt'), 'step1-a');
    assert.strictEqual(getMockFile('/mock/workspace/b.txt'), 'step2-b');

    const rollback = await checkpointManager.rollbackCheckpoint(summary.result.checkpointId);
    assert.strictEqual(rollback.success, true);
    assert.strictEqual(getMockFile('/mock/workspace/a.txt'), 'orig-a');
    assert.strictEqual(getMockFile('/mock/workspace/b.txt'), 'orig-b');

    engine.dispose();
    checkpointManager.dispose();
    toolRegistry.dispose();
  });

  it('AUD-03: AGInlineCompletionProvider does not recordFailure on AbortError', async () => {
    let failureCalls = 0;
    const metrics: any[] = [];

    const mockProviderManager = {
      getActiveProvider: () => ({
        id: 'groq',
        name: 'Groq',
        config: { id: 'groq', name: 'Groq', model: 'llama-3', baseUrl: 'https://api.groq.com/openai/v1', enabled: true },
        chat: async () => {
          const err = new Error('Request aborted');
          err.name = 'AbortError';
          throw err;
        },
      }),
      lifecycleManager: {
        isQuarantined: () => false,
        recordFailure: () => {
          failureCalls++;
        },
      },
      recordMetric: (m: any) => {
        metrics.push(m);
      },
    } as any;

    const inlineProvider = new AGInlineCompletionProvider(mockProviderManager, outputChannel);
    const doc = {
      languageId: 'typescript',
      fileName: '/mock/workspace/src/test.ts',
      uri: vscode.Uri.file('/mock/workspace/src/test.ts'),
      lineCount: 1,
      lineAt: () => ({ text: 'const sum = ' }),
      getText: () => 'const sum = ',
    } as any;

    await vscode.workspace.getConfiguration('ag-universal-ai').update('inlineCompletion.debounceMs', 0);

    const token = {
      isCancellationRequested: false,
      onCancellationRequested: () => ({ dispose: () => {} }),
    } as any;

    const result = await inlineProvider.provideInlineCompletionItems(
      doc,
      new vscode.Position(0, 12),
      {} as any,
      token
    );

    assert.strictEqual(result, undefined);
    assert.strictEqual(failureCalls, 0);
    assert.strictEqual(metrics.length, 0);

    inlineProvider.dispose();
  });

  it('AUD-08: OllamaAdapter.listModels filters embeddings and tags reasoning models', async () => {
    const adapter = new OllamaAdapter({
      id: 'ollama',
      name: 'Ollama',
      baseUrl: 'http://localhost:11434',
      model: 'qwen2.5-coder:14b',
      enabled: true,
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => ({
      ok: true,
      json: async () => ({
        models: [
          { name: 'nomic-embed-text:latest', size: 100 },
          { name: 'mxbai-embed-large:latest', size: 200 },
          { name: 'deepseek-r1:14b', size: 300 },
          { name: 'llava:13b', size: 400 },
        ],
      }),
    })) as any;

    try {
      const models = await adapter.listModels();
      const ids = models.map((m) => m.id);
      assert.strictEqual(ids.includes('nomic-embed-text:latest'), false);
      assert.strictEqual(ids.includes('mxbai-embed-large:latest'), false);
      assert.strictEqual(ids.includes('deepseek-r1:14b'), true);
      assert.strictEqual(ids.includes('llava:13b'), true);

      const r1 = models.find((m) => m.id === 'deepseek-r1:14b');
      const llava = models.find((m) => m.id === 'llava:13b');
      assert.strictEqual(r1?.supportsReasoning, true);
      assert.strictEqual(llava?.supportsVision, true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('AUD-07: MCPClientManager respects config.riskLevel and loads multi-root .vscode/mcp.json', () => {
    const tmpA = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-mcp-a-'));
    const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-mcp-b-'));

    try {
      fs.mkdirSync(path.join(tmpA, '.vscode'), { recursive: true });
      fs.mkdirSync(path.join(tmpB, '.vscode'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpA, '.vscode', 'mcp.json'),
        JSON.stringify({ mcpServers: { docsReader: { command: 'node', args: ['-v'], riskLevel: 'read' } } })
      );
      fs.writeFileSync(
        path.join(tmpB, '.vscode', 'mcp.json'),
        JSON.stringify({ mcpServers: { runner: { command: 'node', args: ['-e', '1'], riskLevel: 'exec' } } })
      );

      setMockWorkspaceFolders([
        { name: 'rootA', path: tmpA },
        { name: 'rootB', path: tmpB },
      ]);

      const toolRegistry = new ToolRegistry(outputChannel);
      const mcpClient = new MCPClientManager(toolRegistry, outputChannel);
      const configs = mcpClient.loadConfigurations();

      assert.ok(configs.docsReader);
      assert.strictEqual(configs.docsReader.riskLevel, 'read');
      assert.ok(configs.runner);
      assert.strictEqual(configs.runner.riskLevel, 'exec');

      const d1 = toolRegistry.registerDynamicTool(
        {
          type: 'function',
          function: {
            name: 'mcp_docsReader_lookup',
            description: 'Read docs',
            parameters: { type: 'object', properties: {} },
          },
        },
        async () => 'ok',
        'docsReader',
        configs.docsReader.riskLevel
      );

      const planTools = toolRegistry.getToolDefinitionsForMode('plan').map((t) => t.function.name);
      assert.strictEqual(planTools.includes('mcp_docsReader_lookup'), true);

      d1.dispose();
      mcpClient.dispose();
      toolRegistry.dispose();
    } finally {
      fs.rmSync(tmpA, { recursive: true, force: true });
      fs.rmSync(tmpB, { recursive: true, force: true });
    }
  });

  it('AUD-09: AGLanguageModelChatProvider prepends system role when systemPrompt option is passed', async () => {
    let capturedMessages: ChatMessage[] = [];
    const mockProvider = {
      id: 'openai',
      name: 'OpenAI',
      config: { id: 'openai', name: 'OpenAI', model: 'gpt-4o', baseUrl: 'https://api.openai.com/v1', enabled: true },
      stream: async function* (req: { messages: ChatMessage[] }) {
        capturedMessages = req.messages;
        yield 'ok';
      },
    };

    const lm = new AGLanguageModelChatProvider(
      {
        getActiveProvider: () => mockProvider,
        recordMetric: () => {},
      } as any,
      outputChannel
    );

    const stream = await lm.sendChatRequest(
      [vscode.LanguageModelChatMessage.User('Hello')],
      { systemPrompt: 'You are concise.' }
    );

    for await (const _chunk of stream) {
      // consume stream
    }

    assert.strictEqual(capturedMessages.length, 2);
    assert.strictEqual(capturedMessages[0].role, 'system');
    assert.strictEqual(capturedMessages[0].content, 'You are concise.');
    assert.strictEqual(capturedMessages[1].role, 'user');
    assert.strictEqual(capturedMessages[1].content, 'Hello');

    lm.dispose();
  });

  it('AUD-04 & AUD-02 UI contract: sidebar avoids 15s stream reset heuristic and checks preserveStream on done', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src', 'ui', 'sidebar-webview.ts'), 'utf-8');
    assert.strictEqual(src.includes('lastStreamStartTime > 15000'), false);
    assert.ok(src.includes('m.preserveStream && currentStreamText'));
  });
});
