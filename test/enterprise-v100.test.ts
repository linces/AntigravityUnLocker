import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { setMockLmRegister } from './vscode-mock';
import { SessionManager } from '../src/chat/session-manager';
import { AGTreeDataProvider } from '../src/ui/tree-view';
import { AGLanguageModelChatProvider } from '../src/lm/chat-provider';
import { getSidebarScript } from '../src/ui/sidebar-script';
import { getSidebarHtml } from '../src/ui/sidebar-template';

describe('v1.0.0 Enterprise Polish, Modularization & CI/CD', () => {
  const outputChannel = {
    appendLine: () => {},
    dispose: () => {},
  } as any;

  it('Sidebar Modularization, rAF Throttle, Valid Client JS Syntax & Inline Telemetry Footer', () => {
    const webviewSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'ui', 'sidebar-webview.ts'), 'utf-8');
    const lineCount = webviewSrc.split(/\r?\n/).length;

    assert.ok(webviewSrc.includes("from './sidebar-template'"));
    assert.ok(lineCount < 1250, `Expected modularized sidebar-webview.ts < 1250 lines, got ${lineCount}`);

    const clientScript = getSidebarScript();
    assert.ok(clientScript.includes('requestAnimationFrame'));
    assert.ok(clientScript.includes('scheduleStreamRender'));
    assert.ok(clientScript.includes('flushStreamRender'));
    assert.ok(clientScript.includes('attachMsgFooter'));
    assert.ok(clientScript.includes('btn-copy-md'));

    // Ensure zero Uncaught SyntaxError inside Webview template script (String.fromCharCode contract)
    assert.doesNotThrow(() => {
      new Function(clientScript);
    });

    const html = getSidebarHtml({
      cspSource: 'vscode-webview:',
      nonce: 'testnonce123',
      optionsHtml: '<option value="ollama">Ollama</option>',
      sessionOpts: '<option value="s1">Chat</option>',
      modelOpts: '<option value="qwen">qwen</option>',
      activeModel: 'qwen',
    });
    assert.ok(html.includes('.msg-footer'));
    assert.ok(html.includes('nonce-testnonce123'));
    assert.strictEqual(html.includes('unsafe-eval'), false);
  });

  it('SessionManager persists and restores inline message telemetry', async () => {
    const store = new Map<string, any>();
    const memento = {
      get: (k: string, def?: any) => (store.has(k) ? store.get(k) : def),
      update: async (k: string, v: any) => {
        store.set(k, v);
      },
      keys: () => Array.from(store.keys()),
    } as any;

    const sm = new SessionManager(memento);
    await sm.addMessage('assistant', 'Hello telemetry!', 'openrouter', 'qwen-free', {
      providerId: 'openrouter',
      model: 'qwen-free',
      promptTokens: 120,
      completionTokens: 45,
      totalTokens: 165,
      latencyMs: 640,
      estimatedCostUsd: 0,
    });

    const restored = new SessionManager(memento);
    const msgs = restored.getActiveSession().messages;
    assert.strictEqual(msgs.length, 1);
    assert.strictEqual(msgs[0].telemetry?.totalTokens, 165);
    assert.strictEqual(msgs[0].telemetry?.latencyMs, 640);
    assert.strictEqual(msgs[0].telemetry?.estimatedCostUsd, 0);

    sm.dispose();
    restored.dispose();
  });

  it('AGTreeDataProvider exposes health status, MCP servers, Custom Tools and metrics telemetry', async () => {
    const fakeProvider = {
      id: 'groq',
      name: 'Groq',
      config: { id: 'groq', name: 'Groq', model: 'llama-3.3-70b', baseUrl: 'https://api.groq.com/openai/v1', enabled: true },
    };
    const fakeProviderManager = {
      getActiveProvider: () => fakeProvider,
      getActiveProviderId: () => 'groq',
      getAllProviders: () => new Map([['groq', fakeProvider]]),
      lifecycleManager: {
        getEffectiveStatus: () => 'healthy',
      },
      getMetrics: () => [
        { totalTokens: 200 },
        { totalTokens: 300 },
      ],
    } as any;
    const fakeMcp = {
      getServerStatuses: () => [{ id: 'github', status: 'connected', toolCount: 5 }],
    } as any;
    const fakeForge = {
      getLoadedTools: () => [{ spec: { name: 'custom_ping', runtime: 'shell', riskLevel: 'exec', description: 'Ping' }, filePath: '.ag/tools/ping.tool.json' }],
    } as any;

    const tree = new AGTreeDataProvider(fakeProviderManager, fakeMcp, fakeForge);
    const roots = await tree.getChildren();

    assert.strictEqual(roots.length, 5);
    assert.strictEqual(roots[2].label, 'MCP Servers (1/1)');
    assert.strictEqual(roots[3].label, 'Custom Tools (1)');
    assert.strictEqual(roots[4].description, '2 req | 500 tok');

    const activeChildren = await tree.getChildren(roots[0]);
    assert.strictEqual(activeChildren[2].label, 'Health: healthy');

    const mcpChildren = await tree.getChildren(roots[2]);
    assert.strictEqual(mcpChildren[0].label, 'github');
    assert.strictEqual(mcpChildren[0].description, 'connected (5 tools)');

    const customChildren = await tree.getChildren(roots[3]);
    assert.strictEqual(customChildren[0].label, 'custom_ping');

    tree.dispose();
  });

  it('AUD-05: AGLanguageModelChatProvider integrates conditionally with vscode.lm API', async () => {
    let registeredVendor = '';
    let registeredProvider: any;
    let disposed = false;

    setMockLmRegister((vendor: string, provider: any) => {
      registeredVendor = vendor;
      registeredProvider = provider;
      return {
        dispose: () => {
          disposed = true;
        },
      };
    });

    try {
      const lm = new AGLanguageModelChatProvider(
        {
          getActiveProvider: () => ({
            id: 'ollama-local',
            name: 'Ollama',
            config: { id: 'ollama-local', name: 'Ollama', model: 'qwen2.5-coder:14b', baseUrl: 'http://localhost:11434', enabled: true },
          }),
          getCachedModels: () => [],
          streamWithResilience: async function* () {
            yield 'hello';
          },
        } as any,
        outputChannel
      );

      lm.register();
      assert.strictEqual(lm.isNativeLmRegistered(), true);
      assert.strictEqual(registeredVendor, 'ag-universal-ai');

      const infos = await registeredProvider.provideLanguageModelChatInformation();
      assert.strictEqual(infos.length, 1);
      assert.strictEqual(infos[0].id, 'qwen2.5-coder:14b');

      const tokEst = await registeredProvider.provideTokenCount(infos[0], '12345678');
      assert.strictEqual(tokEst, 2);

      lm.dispose();
      assert.strictEqual(disposed, true);
    } finally {
      setMockLmRegister(undefined);
    }
  });

  it('AUD-06: .vscodeignore excludes test bundles/maps/docs and CI workflow exists', () => {
    const vscodeignore = fs.readFileSync(path.join(process.cwd(), '.vscodeignore'), 'utf-8');
    assert.ok(vscodeignore.includes('dist/test-bundle.cjs'));
    assert.ok(vscodeignore.includes('**/*.map'));
    assert.ok(vscodeignore.includes('PROJECT_ANALYSIS.md'));
    assert.ok(vscodeignore.includes('scripts/'));

    const ciPath = path.join(process.cwd(), '.github', 'workflows', 'ci.yml');
    assert.strictEqual(fs.existsSync(ciPath), true);
    const ciYml = fs.readFileSync(ciPath, 'utf-8');
    assert.ok(ciYml.includes('npx tsc --noEmit'));
    assert.ok(ciYml.includes('npm test'));
    assert.ok(ciYml.includes('npm run lint:vibe'));
    assert.ok(ciYml.includes('npm run package'));
  });
});
