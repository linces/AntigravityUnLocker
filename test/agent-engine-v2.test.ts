import assert from 'assert';
import { parseToolCallsFromText } from '../src/agent/tool-call-parser';
import {
  compactConversationMessages,
  truncateToolOutput,
} from '../src/agent/context-budgeter';
import { OpenAIAdapter } from '../src/providers/openai-adapter';
import { ProviderManager } from '../src/providers/provider-manager';
import { ToolRegistry } from '../src/tools/tool-registry';
import { AgentEngine } from '../src/agent/engine';
import { PlanExecutor } from '../src/agent/executor';
import type { ChatMessage } from '../src/providers/types';
import { clearMockFs, resetMockConfig, setMockFile } from './vscode-mock';

describe('v0.17.0 Agent Engine v2', () => {
  const outputChannel = {
    appendLine: () => {},
    dispose: () => {},
  } as any;

  beforeEach(() => {
    clearMockFs();
    resetMockConfig();
  });

  describe('Balanced JSON/XML Tool-Call Parser', () => {
    it('should parse nested arrays and escaped braces inside tool_calls without truncating', () => {
      const text = [
        'I will update the file now:',
        '```json',
        '{',
        '  "tool_calls": [',
        '    {',
        '      "id": "call_nested_1",',
        '      "function": {',
        '        "name": "ag_replaceInFile",',
        '        "arguments": {',
        '          "path": "src/demo.ts",',
        '          "targetContent": "const list = [];",',
        '          "replacementContent": "const list: string[] = [\\"{alpha}\\", \\"{beta}\\"];"',
        '        }',
        '      }',
        '    }',
        '  ]',
        '}',
        '```',
      ].join('\n');

      const parsed = parseToolCallsFromText(text);
      assert.strictEqual(parsed.length, 1);
      assert.strictEqual(parsed[0].id, 'call_nested_1');
      assert.strictEqual(parsed[0].function.name, 'ag_replaceInFile');
      const args = JSON.parse(parsed[0].function.arguments);
      assert.strictEqual(args.path, 'src/demo.ts');
      assert.ok(args.replacementContent.includes('string[]'));
    });

    it('should parse <tool_call> and <invoke><parameter> XML tool blocks', () => {
      const xml1 = '<tool_call>{"name": "ag_readFile", "arguments": {"path": "README.md", "startLine": 1}}</tool_call>';
      const res1 = parseToolCallsFromText(xml1);
      assert.strictEqual(res1.length, 1);
      assert.strictEqual(res1[0].function.name, 'ag_readFile');
      assert.deepStrictEqual(JSON.parse(res1[0].function.arguments), { path: 'README.md', startLine: 1 });

      const xml2 = [
        '<invoke name="ag_multiReplaceInFile">',
        '  <parameter name="path">src/a.ts</parameter>',
        '  <parameter name="replacements">[{"targetContent":"a","replacementContent":"b"}]</parameter>',
        '</invoke>',
      ].join('\n');
      const res2 = parseToolCallsFromText(xml2);
      assert.strictEqual(res2.length, 1);
      assert.strictEqual(res2[0].function.name, 'ag_multiReplaceInFile');
      const args2 = JSON.parse(res2[0].function.arguments);
      assert.strictEqual(args2.path, 'src/a.ts');
      assert.strictEqual(Array.isArray(args2.replacements), true);
      assert.strictEqual(args2.replacements[0].replacementContent, 'b');
    });
  });

  describe('ContextBudgeter & Auto-Compaction', () => {
    it('should truncate oversized tool output preserving 70% head and 30% tail', () => {
      const longText = 'HEAD_'.repeat(300) + '_MID_'.repeat(400) + '_TAIL'.repeat(200);
      const { text, truncated } = truncateToolOutput(longText, 500);
      assert.strictEqual(truncated, true);
      assert.ok(text.startsWith('HEAD_'));
      assert.ok(text.endsWith('_TAIL'));
      assert.ok(text.includes('tool output truncated'));
    });

    it('should compact oversized middle turns while keeping assistant tool_calls paired with tool results', () => {
      const messages: ChatMessage[] = [
        { role: 'system', content: 'System directives' },
        { role: 'user', content: 'Original user goal' },
        { role: 'assistant', content: 'A'.repeat(2500) },
        { role: 'user', content: 'U'.repeat(2500) },
        { role: 'assistant', content: 'B'.repeat(2500) },
        {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 'tc_pair', type: 'function', function: { name: 'ag_readFile', arguments: '{"path":"a.ts"}' } }],
        },
        { role: 'tool', content: 'T'.repeat(200), tool_call_id: 'tc_pair' },
        { role: 'assistant', content: 'Final check' },
      ];

      // Cut of keepRecentMessages=2 would otherwise slice right between tc_pair assistant & tool
      const compacted = compactConversationMessages(messages, {
        maxContextTokens: 2000,
        keepRecentMessages: 2,
      });

      assert.strictEqual(compacted.compacted, true);
      assert.ok(compacted.removedCount >= 1);
      assert.strictEqual(compacted.messages[0].role, 'system');
      assert.strictEqual(compacted.messages[1].content, 'Original user goal');
      assert.ok(String(compacted.messages[2].content).includes('[Compacted History'));

      // Verify assistant tool_call and its tool message are kept together
      const toolIdx = compacted.messages.findIndex((m) => m.role === 'tool' && m.tool_call_id === 'tc_pair');
      assert.ok(toolIdx > 0);
      assert.strictEqual(compacted.messages[toolIdx - 1].role, 'assistant');
      assert.strictEqual(compacted.messages[toolIdx - 1].tool_calls?.[0].id, 'tc_pair');
    });
  });

  describe('OpenAIAdapter.chatStream (SSE Reasoning + Text + Incremental Tool Calls)', () => {
    it('should assemble delta reasoning, content, and split tool_calls from SSE chunks', async () => {
      const originalFetch = globalThis.fetch;
      const sseLines = [
        'data: {"id":"cmpl_1","model":"test-r1","choices":[{"index":0,"delta":{"reasoning_content":"Thinking..."}}]}\n\n',
        'data: {"id":"cmpl_1","model":"test-r1","choices":[{"index":0,"delta":{"content":"Checking file."}}]}\n\n',
        'data: {"id":"cmpl_1","model":"test-r1","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"ag_readFile","arguments":"{\\"path\\":"}}]}}]}\n\n',
        'data: {"id":"cmpl_1","model":"test-r1","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"src/app.ts\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
        'data: [DONE]\n\n',
      ];

      (globalThis as any).fetch = async () => ({
        ok: true,
        status: 200,
        body: new ReadableStream({
          start(controller) {
            const enc = new TextEncoder();
            for (const line of sseLines) {
              controller.enqueue(enc.encode(line));
            }
            controller.close();
          },
        }),
      });

      try {
        const adapter = new OpenAIAdapter({
          id: 'mock-openai',
          name: 'Mock OpenAI',
          baseUrl: 'https://mock.local/v1',
          model: 'test-r1',
          timeoutMs: 5000,
        });

        let streamedReasoning = '';
        let streamedText = '';
        const res = await adapter.chatStream(
          {
            model: 'test-r1',
            messages: [{ role: 'user', content: 'Read src/app.ts' }],
          },
          {
            onReasoningDelta: (c) => { streamedReasoning += c; },
            onTextDelta: (c) => { streamedText += c; },
          }
        );

        assert.strictEqual(streamedReasoning, 'Thinking...');
        assert.strictEqual(streamedText, 'Checking file.');
        assert.strictEqual(res.choices[0].message.content, 'Checking file.');
        assert.strictEqual(res.choices[0].message.tool_calls?.length, 1);
        assert.strictEqual(res.choices[0].message.tool_calls?.[0].function.name, 'ag_readFile');
        assert.strictEqual(
          res.choices[0].message.tool_calls?.[0].function.arguments,
          '{"path":"src/app.ts"}'
        );
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  describe('Parallel Read Batching, Real Abort & PlanExecutor Integration', () => {
    it('should execute consecutive read tools concurrently while gating write tools sequentially', async () => {
      const registry = new ToolRegistry(outputChannel);
      let inFlight = 0;
      let maxInFlight = 0;

      registry.registerDynamicTool(
        {
          type: 'function',
          function: {
            name: 'custom_slow_read',
            description: 'Simulated slow read tool',
            parameters: { type: 'object', properties: { tag: { type: 'string' } }, required: ['tag'] },
          },
        },
        async (args) => {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((r) => setTimeout(r, 40));
          inFlight--;
          return `read:${String(args.tag)}`;
        },
        'test-suite',
        'read'
      );

      let turn = 0;
      let sawOrderedResults: string[] = [];
      const mockProvider = {
        id: 'mock',
        name: 'Mock',
        config: { id: 'mock', name: 'Mock', baseUrl: '', model: 'mock-1', timeoutMs: 5000 },
        chat: async (req: any) => {
          turn++;
          if (turn === 1) {
            return {
              id: 'r1',
              object: 'chat.completion',
              created: Date.now(),
              model: 'mock-1',
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: '',
                    tool_calls: [
                      { id: 'c1', type: 'function', function: { name: 'custom_slow_read', arguments: '{"tag":"one"}' } },
                      { id: 'c2', type: 'function', function: { name: 'custom_slow_read', arguments: '{"tag":"two"}' } },
                      { id: 'c3', type: 'function', function: { name: 'ag_writeFile', arguments: '{"path":"src/out.ts","content":"x=1"}' } },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            };
          }
          sawOrderedResults = req.messages
            .filter((m: any) => m.role === 'tool')
            .map((m: any) => String(m.content));
          return {
            id: 'r2',
            object: 'chat.completion',
            created: Date.now(),
            model: 'mock-1',
            choices: [
              { index: 0, message: { role: 'assistant', content: 'Done batch.' }, finish_reason: 'stop' },
            ],
          };
        },
        stream: async function* () {},
        health: async () => ({ isHealthy: true, lastChecked: new Date() }),
        capabilities: () => ({ supportsStreaming: true, supportsTools: true, supportsVision: false, maxContextTokens: 128000 }),
      };

      const engine = new AgentEngine({ getActiveProvider: () => mockProvider } as any, registry, outputChannel);
      const approvedTools: string[] = [];

      const res = await engine.run('Run parallel read then write', 'System', undefined, undefined, undefined, {
        approvalPolicy: 'interactive',
        onToolApproval: async (req) => {
          approvedTools.push(req.toolName);
          return { action: 'allow' };
        },
      });

      assert.strictEqual(maxInFlight, 2, 'Consecutive read tools must run concurrently');
      assert.deepStrictEqual(approvedTools, ['ag_writeFile']);
      assert.strictEqual(sawOrderedResults[0], 'read:one');
      assert.strictEqual(sawOrderedResults[1], 'read:two');
      assert.ok(sawOrderedResults[2].includes('Successfully wrote'));
      assert.strictEqual(res.toolCalls.length, 3);

      engine.dispose();
      registry.dispose();
    });

    it('should abort AgentEngine cleanly and NOT quarantine model on user abort in streamWithResilience', async () => {
      const registry = new ToolRegistry(outputChannel);
      setMockFile('/mock/workspace/src/x.ts', 'const x = 1;');

      const controller = new AbortController();
      controller.abort();

      const mockProvider = {
        id: 'mock',
        name: 'Mock',
        config: { id: 'mock', name: 'Mock', baseUrl: '', model: 'healthy-model', timeoutMs: 5000 },
        chat: async () => {
          throw new Error('Should not execute after pre-abort');
        },
        stream: async function* (_req: any, signal?: AbortSignal) {
          if (signal?.aborted) {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            throw err;
          }
          yield 'chunk';
        },
        health: async () => ({ isHealthy: true, lastChecked: new Date() }),
        capabilities: () => ({ supportsStreaming: true, supportsTools: true, supportsVision: false, maxContextTokens: 128000 }),
      };

      const engine = new AgentEngine({ getActiveProvider: () => mockProvider } as any, registry, outputChannel);
      const res = await engine.run('Aborted mission', 'System', undefined, undefined, undefined, {
        signal: controller.signal,
      });

      assert.strictEqual(res.aborted, true);
      assert.strictEqual(res.iterations, 0);

      // Verify streamWithResilience does NOT recordFailure or quarantine on AbortSignal
      const fakeContext: any = {
        secrets: { get: async () => undefined, store: async () => {} },
        globalState: { get: () => undefined, update: async () => {} },
        subscriptions: [],
      };
      const pm = new ProviderManager(fakeContext, outputChannel);
      (pm as any).providers.set('groq', mockProvider);
      (pm as any).activeProviderId = 'groq';

      let caughtAbort = false;
      try {
        for await (const _c of pm.streamWithResilience(
          { model: 'healthy-model', messages: [{ role: 'user', content: 'hi' }] },
          { signal: controller.signal }
        )) {
          // no-op
        }
      } catch {
        caughtAbort = true;
      }

      assert.strictEqual(caughtAbort, true);
      assert.strictEqual(pm.lifecycleManager.isQuarantined('groq', 'healthy-model'), false);

      pm.dispose();
      engine.dispose();
      registry.dispose();
    });

    it('should execute multi-step plans via PlanExecutor with live state transitions', async () => {
      const registry = new ToolRegistry(outputChannel);
      let stepCall = 0;
      const mockProvider = {
        id: 'mock',
        name: 'Mock',
        config: { id: 'mock', name: 'Mock', baseUrl: '', model: 'mock-1', timeoutMs: 5000 },
        chat: async () => {
          stepCall++;
          return {
            id: `p_${stepCall}`,
            object: 'chat.completion',
            created: Date.now(),
            model: 'mock-1',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: `Executed phase ${stepCall}` },
                finish_reason: 'stop',
              },
            ],
          };
        },
        stream: async function* () {},
        health: async () => ({ isHealthy: true, lastChecked: new Date() }),
        capabilities: () => ({ supportsStreaming: true, supportsTools: true, supportsVision: false, maxContextTokens: 128000 }),
      };

      const engine = new AgentEngine({ getActiveProvider: () => mockProvider } as any, registry, outputChannel);
      const executor = new PlanExecutor(registry);

      const plan = {
        goal: 'Inspect and verify module',
        rationale: 'Two-step verification',
        steps: [
          { id: 1, description: 'Read target module', toolName: 'ag_readFile', expectedOutcome: 'Module read', status: 'pending' as const },
          { id: 2, description: 'Check diagnostics', toolName: 'ag_getDiagnostics', expectedOutcome: 'Zero errors', status: 'pending' as const },
        ],
      };

      let streamLog = '';
      const out = await executor.executePlan(
        plan,
        engine,
        'Execute steps',
        (chunk) => { streamLog += chunk; },
        undefined,
        'supervisor',
        { approvalPolicy: 'always' }
      );

      assert.strictEqual(out.plan.steps[0].status, 'completed');
      assert.strictEqual(out.plan.steps[1].status, 'completed');
      assert.strictEqual(executor.getProgressSummary(out.plan).completed, 2);
      assert.ok(streamLog.includes('[RUNNING] **Step 1:**'));
      assert.ok(streamLog.includes('[DONE] **Step 2:**'));
      assert.ok(out.result.response.includes('Executed phase 2'));

      engine.dispose();
      registry.dispose();
    });
  });
});
