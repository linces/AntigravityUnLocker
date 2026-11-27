import assert from 'assert';
import * as vscode from 'vscode';
import {
  isPrivateOrReservedIp,
  validatePublicHttpUrl,
  WebTools,
  htmlToReadableText,
} from '../src/tools/web-tools';
import { CustomToolForge } from '../src/tools/custom-tool-forge';
import { ToolRegistry } from '../src/tools/tool-registry';
import { ProjectMemoryManager, normalizeMemoryKey } from '../src/agent/project-memory';
import { SubagentManager } from '../src/agent/subagent-manager';
import { getMentionSuggestions, resolveMentionsInPrompt } from '../src/chat/mention-resolver';
import { extractInlineEditCode, buildInlineEditPrompt } from '../src/editor/inline-edit';
import { AGQuickFixProvider } from '../src/editor/quick-fix-provider';
import { getSidebarScript } from '../src/ui/sidebar-script';
import { clearMockFs, getMockFile, resetMockConfig, setMockFile } from './vscode-mock';

describe('v1.1.0 Fase C — Paridade Cursor / Windsurf / Antigravity', () => {
  const outputChannel = {
    appendLine: () => {},
    dispose: () => {},
  } as any;

  beforeEach(() => {
    clearMockFs();
    resetMockConfig();
  });

  describe('SSRF Guard & ag_webFetch', () => {
    it('blocks private, loopback, CGNAT, cloud metadata, embedded credentials, and non-http schemes', () => {
      assert.strictEqual(isPrivateOrReservedIp('127.0.0.1'), true);
      assert.strictEqual(isPrivateOrReservedIp('10.20.30.40'), true);
      assert.strictEqual(isPrivateOrReservedIp('169.254.169.254'), true);
      assert.strictEqual(isPrivateOrReservedIp('172.16.0.5'), true);
      assert.strictEqual(isPrivateOrReservedIp('192.168.1.10'), true);
      assert.strictEqual(isPrivateOrReservedIp('100.64.1.2'), true);
      assert.strictEqual(isPrivateOrReservedIp('::1'), true);
      assert.strictEqual(isPrivateOrReservedIp('fe80::1'), true);
      assert.strictEqual(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
      assert.strictEqual(isPrivateOrReservedIp('93.184.216.34'), false);

      assert.strictEqual(validatePublicHttpUrl('http://localhost:3000').ok, false);
      assert.strictEqual(validatePublicHttpUrl('http://169.254.169.254/latest/meta-data').ok, false);
      assert.strictEqual(validatePublicHttpUrl('http://user:pass@example.com').ok, false);
      assert.strictEqual(validatePublicHttpUrl('file:///etc/passwd').ok, false);
      assert.strictEqual(validatePublicHttpUrl('https://example.com/docs/api').ok, true);
    });

    it('extracts readable HTML text and blocks redirects targeting metadata/private IPs', async () => {
      const parsedHtml = htmlToReadableText(
        '<html><head><title>API Docs</title><style>body{}</style></head><body><h1>Hello</h1><script>alert(1)</script><p>World &amp; More</p></body></html>'
      );
      assert.strictEqual(parsedHtml.title, 'API Docs');
      assert.ok(parsedHtml.text.includes('Hello'));
      assert.ok(parsedHtml.text.includes('World & More'));
      assert.strictEqual(parsedHtml.text.includes('alert(1)'), false);

      const tools = new WebTools(outputChannel);
      const originalFetch = globalThis.fetch;

      try {
        // 1. Public HTML fetch
        globalThis.fetch = (async () => ({
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: new Map([['content-type', 'text/html; charset=utf-8']]),
          text: async () => '<title>Guide</title><main><p>Use safe defaults.</p></main>',
        })) as any;

        const out = await tools.fetchUrl('https://93.184.216.34/guide', { resolveDns: false });
        const json = JSON.parse(out);
        assert.strictEqual(json.status, 200);
        assert.strictEqual(json.title, 'Guide');
        assert.ok(json.content.includes('Use safe defaults.'));

        // 2. Redirect to metadata IP must be blocked
        globalThis.fetch = (async () => ({
          ok: false,
          status: 302,
          statusText: 'Found',
          headers: new Map([['location', 'http://169.254.169.254/latest/meta-data']]),
          text: async () => '',
        })) as any;

        const redirectOut = await tools.fetchUrl('https://93.184.216.34/redirect', { resolveDns: false });
        assert.ok(redirectOut.startsWith('Error: SSRF guard blocked'));
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it('extends SSRF protection to CustomToolForge http runtime by default', async () => {
      const registry = new ToolRegistry(outputChannel);
      const forge = new CustomToolForge(registry, outputChannel);
      registry.setCustomToolForge(forge);

      await forge.createCustomTool({
        name: 'custom_internal_probe',
        description: 'Probe URL',
        runtime: 'http',
        riskLevel: 'network',
        urlTemplate: 'http://169.254.169.254/latest/{{path}}',
        parameters: {
          path: { type: 'string', description: 'Path segment', required: true },
        },
      });

      const res = await registry.executeTool('custom_internal_probe', { path: 'meta-data' });
      assert.ok(res.includes('SSRF guard blocked'));

      forge.dispose();
      registry.dispose();
    });
  });

  describe('Persistent Project Memory (.ag/memory/)', () => {
    it('persists JSON + MEMORY.md across reload, builds prompt context, and exposes ToolRegistry CRUD', async () => {
      const registry = new ToolRegistry(outputChannel);
      const memoryMgr = new ProjectMemoryManager(outputChannel);
      registry.setProjectMemoryManager(memoryMgr);

      assert.strictEqual(normalizeMemoryKey('Auth JWT Rules!'), 'auth_jwt_rules');

      const saveOut = await registry.executeTool('ag_saveMemory', {
        key: 'Auth JWT Rules!',
        title: 'JWT RS256 Standard',
        category: 'architecture',
        content: 'All microservices verify RS256 tokens using JWKS.',
        tags: ['auth', 'security'],
      });
      assert.ok(saveOut.includes('"saved"'));

      const jsonRaw = getMockFile('/mock/workspace/.ag/memory/memories.json');
      const mdRaw = getMockFile('/mock/workspace/.ag/memory/MEMORY.md');
      assert.ok(jsonRaw && jsonRaw.includes('auth_jwt_rules'));
      assert.ok(mdRaw && mdRaw.includes('JWT RS256 Standard'));

      const reloaded = new ProjectMemoryManager(outputChannel);
      await reloaded.initialize();
      const loaded = reloaded.readMemory('auth_jwt_rules');
      assert.ok(loaded);
      assert.strictEqual(loaded?.category, 'architecture');

      const prompt = reloaded.getAggregatedMemoryPrompt();
      assert.ok(prompt.includes('Persistent Project Memory'));
      assert.ok(prompt.includes('All microservices verify RS256 tokens'));

      const listOut = await registry.executeTool('ag_listMemory', { category: 'architecture' });
      assert.ok(listOut.includes('"count": 1'));

      const delOut = await registry.executeTool('ag_deleteMemory', { key: 'auth_jwt_rules' });
      assert.ok(delOut.includes('"deleted": true'));

      reloaded.dispose();
      memoryMgr.dispose();
      registry.dispose();
    });
  });

  describe('Subagent Cancellation Propagation', () => {
    it('aborts subagents immediately when parent AbortSignal is aborted or abortAll() is called', async () => {
      const registry = new ToolRegistry(outputChannel);
      let llmCalled = false;
      const mockProviderManager = {
        getActiveProvider: () => ({
          id: 'mock',
          name: 'Mock',
          config: { id: 'mock', name: 'Mock', model: 'mock-1', baseUrl: 'http://localhost', enabled: true },
          chat: async () => {
            llmCalled = true;
            return { id: '1', model: 'mock-1', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] };
          },
        }),
      } as any;

      const subMgr = new SubagentManager(mockProviderManager, registry, outputChannel);
      const controller = new AbortController();
      controller.abort();

      const report = await subMgr.runParallelSubagents(
        [
          { personaId: 'coder', taskDescription: 'Edit module A' },
          { personaId: 'reviewer', taskDescription: 'Review module B' },
        ],
        undefined,
        { signal: controller.signal }
      );

      assert.strictEqual(llmCalled, false);
      assert.strictEqual(report.totalTasks, 2);
      assert.strictEqual(report.failedTasks, 2);
      assert.strictEqual(report.results.every((r) => r.aborted === true), true);

      subMgr.dispose();
      registry.dispose();
    });
  });

  describe('@Mentions Autocomplete & Resolution', () => {
    it('suggests categories and workspace files and resolves @file/@folder prompts', async () => {
      setMockFile('/mock/workspace/src/auth.ts', 'export function verifyToken() { return true; }');
      setMockFile('/mock/workspace/src/utils/hash.ts', 'export const h = 1;');

      const registry = new ToolRegistry(outputChannel);

      const rootSuggestions = await getMentionSuggestions('@', registry);
      assert.ok(rootSuggestions.some((s) => s.insertText === '@file:'));
      assert.ok(rootSuggestions.some((s) => s.insertText === '@git '));
      assert.ok(rootSuggestions.some((s) => s.insertText === '@problems '));

      const fileSuggestions = await getMentionSuggestions('@file:auth', registry);
      assert.strictEqual(fileSuggestions.length, 1);
      assert.strictEqual(fileSuggestions[0].insertText, '@file:src/auth.ts ');

      const resolved = await resolveMentionsInPrompt(
        'Check @file:src/auth.ts and list @folder:src please',
        registry
      );
      assert.strictEqual(resolved.resolvedMentions.length, 2);
      assert.ok(resolved.contextBlock.includes('### @file:src/auth.ts'));
      assert.ok(resolved.contextBlock.includes('verifyToken'));
      assert.ok(resolved.contextBlock.includes('### @folder:src'));

      const script = getSidebarScript();
      assert.ok(script.includes('mentionQuery'));
      assert.ok(script.includes('mentionSuggestions'));
      assert.ok(script.includes('applyMentionSelection'));
      assert.doesNotThrow(() => {
        new Function(script);
      });

      registry.dispose();
    });
  });

  describe('Inline Edit & Quick Fix Code Actions', () => {
    it('strips markdown fences for inline edit and generates Quick Fix actions on diagnostics', () => {
      const stripped = extractInlineEditCode('```typescript\nconst a = 42;\nreturn a;\n```');
      assert.strictEqual(stripped, 'const a = 42;\nreturn a;');

      const prompt = buildInlineEditPrompt({
        filePath: 'src/index.ts',
        languageId: 'typescript',
        instruction: 'Add null guard',
        selectedCode: 'return x.length;',
        prefixContext: 'function f(x?: string) {',
        suffixContext: '}',
      });
      assert.ok(prompt.userPrompt.includes('Add null guard'));
      assert.ok(prompt.userPrompt.includes('return x.length;'));

      const qf = new AGQuickFixProvider();
      const doc = { uri: vscode.Uri.file('/mock/workspace/src/index.ts') } as any;
      const range = new vscode.Range(new vscode.Position(1, 0), new vscode.Position(1, 10));

      const emptyActions = qf.provideCodeActions(doc, range, { diagnostics: [] } as any);
      assert.strictEqual(emptyActions.length, 0);

      const actions = qf.provideCodeActions(doc, range, {
        diagnostics: [
          {
            message: 'Object is possibly undefined.',
            severity: vscode.DiagnosticSeverity.Error,
            range,
          },
        ],
      } as any);
      assert.strictEqual(actions.length, 2);
      assert.strictEqual(actions[0].title, 'Corrigir com AG AI');
      assert.strictEqual(actions[0].command?.command, 'ag-universal-ai.quickFixDiagnostic');
      assert.strictEqual(actions[1].title, 'Explicar erro com AG AI');
      assert.strictEqual(actions[1].command?.command, 'ag-universal-ai.explainDiagnostic');

      qf.dispose();
    });
  });
});
