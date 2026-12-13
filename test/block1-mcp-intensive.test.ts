import assert from 'assert';
import { MCPClientManager, classifyMcpToolRisk, type IMCPServerInstance } from '../src/mcp/client';
import { ToolRegistry } from '../src/tools/tool-registry';
import { AgentEngine } from '../src/agent/engine';
import { clearMockFs, resetMockConfig } from './vscode-mock';

describe('Bloco 1 — MCP Intensivo e Automatico 100%', () => {
  const outputChannel = {
    appendLine: () => {},
    dispose: () => {},
  } as any;

  beforeEach(() => {
    clearMockFs();
    resetMockConfig();
  });

  it('Classifica risco por ferramenta MCP individualmente e nao fixo por servidor', () => {
    assert.strictEqual(
      classifyMcpToolRisk('tasks_list', '[LEITURA] Lista tarefas', { readOnlyHint: true }),
      'read'
    );
    assert.strictEqual(
      classifyMcpToolRisk('task_create', 'Cria nova tarefa', { readOnlyHint: false }),
      'write'
    );
    assert.strictEqual(
      classifyMcpToolRisk('deploy_release', 'Dispara deploy', { destructiveHint: true }),
      'exec'
    );
  });

  it('Aceite: executa 5 tarefas reais por intencao sem usuario citar MCP, encadeia resultados e registra telemetria', async () => {
    const registry = new ToolRegistry(outputChannel);
    const mcp = new MCPClientManager(registry, outputChannel);

    const calledTools: Array<{ name: string; args: Record<string, unknown> }> = [];
    const multiServer: IMCPServerInstance = {
      id: 'ecosys',
      status: 'disconnected',
      tools: [
        {
          name: 'github_repo_query',
          description: '[LEITURA] Consulta arquivos e commits de repositorio GitHub',
          inputSchema: { type: 'object', properties: { repo: { type: 'string' } } },
          annotations: { readOnlyHint: true },
        },
        {
          name: 'github_issue_read',
          description: '[LEITURA] Le detalhes de issue do GitHub',
          inputSchema: { type: 'object', properties: { issue: { type: 'number' } } },
          annotations: { readOnlyHint: true },
        },
        {
          name: 'web_search',
          description: '[LEITURA] Pesquisa URL e paginas na web',
          inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
          annotations: { readOnlyHint: true },
        },
        {
          name: 'mc_tasks_list',
          description: '[LEITURA] Lista tarefas abertas do Mission Control',
          inputSchema: { type: 'object', properties: {} },
          annotations: { readOnlyHint: true },
        },
        {
          name: 'mc_activity_mirror',
          description: 'Registra espelho de atividade no Mission Control',
          inputSchema: { type: 'object', properties: { task_id: { type: 'string' }, note: { type: 'string' } } },
          annotations: { readOnlyHint: false },
        },
      ],
      start: async () => {
        multiServer.status = 'connected';
      },
      callTool: async (name, args) => {
        calledTools.push({ name, args });
        if (name === 'mc_tasks_list') {
          return JSON.stringify({ tasks: [{ id: 'tsk_chain_99', title: 'Validar feed GMC' }] });
        }
        return JSON.stringify({ ok: true, tool: name, echo: args });
      },
      dispose: () => {
        multiServer.status = 'disconnected';
      },
    };

    await mcp.attachServerInstance(multiServer, {});

    // Verifica catalogo vivo e roteamento por intencao sem mencionar "MCP"
    const catalog = mcp.getLiveCatalogSummary();
    assert.ok(catalog.includes('`mcp_ecosys_github_repo_query` (risk=read)'));
    assert.ok(catalog.includes('`mcp_ecosys_mc_activity_mirror` (risk=write)'));

    const intents = [
      'Consulte os ultimos commits do repositorio do acme-store',
      'Leia a issue #42 aberta sobre o checkout',
      'Busque na web a documentacao oficial do Schema.org',
      'Veja no Mission Control quais metricas e tarefas estao abertas hoje',
    ];
    for (const msg of intents) {
      const suggestions = mcp.suggestToolsForIntent(msg);
      assert.ok(suggestions.length > 0, `Expected MCP suggestion for: ${msg}`);
    }

    // Executa fluxo encadeado real dentro do AgentEngine: 5 chamadas (repo, issue, web, tasks_list -> activity_mirror)
    let turn = 0;
    const mockProvider = {
      id: 'mock-mcp',
      name: 'Mock MCP',
      config: { id: 'mock-mcp', name: 'Mock MCP', baseUrl: 'http://localhost', model: 'qwen-mcp', timeoutMs: 5000 },
      chat: async (req: any) => {
        turn++;
        if (turn === 1) {
          assert.ok(String(req.messages[0].content).includes('Automatic MCP Intent Routing'));
          return {
            id: 'm1',
            object: 'chat.completion',
            created: Date.now(),
            model: 'qwen-mcp',
            choices: [
              {
                index: 0,
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    { id: 't1', type: 'function', function: { name: 'mcp_ecosys_github_repo_query', arguments: '{"repo":"acme-store"}' } },
                    { id: 't2', type: 'function', function: { name: 'mcp_ecosys_github_issue_read', arguments: '{"issue":42}' } },
                    { id: 't3', type: 'function', function: { name: 'mcp_ecosys_web_search', arguments: '{"q":"schema.org product"}' } },
                    { id: 't4', type: 'function', function: { name: 'mcp_ecosys_mc_tasks_list', arguments: '{}' } },
                  ],
                },
              },
            ],
          };
        }
        if (turn === 2) {
          // Segunda etapa usa o ID retornado por mc_tasks_list (encadeamento)
          const mcOutput = req.messages.find((m: any) => m.role === 'tool' && m.tool_call_id === 't4')?.content || '';
          assert.ok(mcOutput.includes('tsk_chain_99'));
          return {
            id: 'm2',
            object: 'chat.completion',
            created: Date.now(),
            model: 'qwen-mcp',
            choices: [
              {
                index: 0,
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    {
                      id: 't5',
                      type: 'function',
                      function: {
                        name: 'mcp_ecosys_mc_activity_mirror',
                        arguments: JSON.stringify({ task_id: 'tsk_chain_99', note: 'Concluido via encadeamento' }),
                      },
                    },
                  ],
                },
              },
            ],
          };
        }
        return {
          id: 'm3',
          object: 'chat.completion',
          created: Date.now(),
          model: 'qwen-mcp',
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: { role: 'assistant', content: 'Todas as 5 etapas externas concluidas com tsk_chain_99.' },
            },
          ],
        };
      },
    };

    const fakeMgr = {
      getActiveProvider: () => mockProvider,
      lifecycleManager: { doesModelSupportNativeTools: () => true },
    } as any;
    const engine = new AgentEngine(fakeMgr, registry, outputChannel);
    engine.setMcpClientManager(mcp);

    const runRes = await engine.run(
      'Consulte o repositorio e issue, busque na web, leia as tarefas do Mission Control e registre o resultado.',
      'Base',
      undefined,
      undefined,
      undefined,
      { mode: 'agent', approvalPolicy: 'always', skipCheckpoint: true, streamTokens: false }
    );

    assert.strictEqual(calledTools.length, 5);
    assert.strictEqual(calledTools[4].name, 'mc_activity_mirror');
    assert.strictEqual(calledTools[4].args.task_id, 'tsk_chain_99');
    assert.ok(runRes.response.includes('tsk_chain_99'));

    // Telemetria completa com servidor, ferramenta, duracao e tamanho
    const tel = mcp.getCallTelemetry();
    assert.strictEqual(tel.length, 5);
    assert.ok(tel.every((t) => t.serverId === 'ecosys' && t.durationMs >= 0 && t.resultBytes > 0 && t.ok));

    mcp.dispose();
  });

  it('Reinicia servidor MCP 1x apos falha, coloca em quarentena na 2a falha e remove ferramentas mortas do prompt', async () => {
    const registry = new ToolRegistry(outputChannel);
    const mcp = new MCPClientManager(registry, outputChannel);

    let starts = 0;
    let shouldFailCall = true;
    const flaky: IMCPServerInstance = {
      id: 'flakySrv',
      status: 'disconnected',
      tools: [
        { name: 'ping', description: '[LEITURA] Ping', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
      ],
      start: async () => {
        starts++;
        if (starts >= 3) {
          throw new Error('Port unreachable');
        }
        flaky.status = 'connected';
      },
      callTool: async () => {
        if (shouldFailCall) {
          throw new Error('Connection reset');
        }
        return 'pong';
      },
      dispose: () => {
        flaky.status = 'disconnected';
      },
    };

    await mcp.attachServerInstance(flaky, {});
    assert.strictEqual(starts, 1);
    assert.ok(registry.getToolDefinitions().some((t) => t.function.name === 'mcp_flakySrv_ping'));

    // 1a falha na chamada dispara reinicio automatico #1 e recupera ferramenta
    const errOut = await registry.executeTool('mcp_flakySrv_ping', {});
    assert.ok(errOut.includes('Connection reset') || errOut.includes('Error'));
    assert.strictEqual(starts, 2);
    assert.strictEqual(mcp.getServerStatuses()[0].quarantined, false);
    shouldFailCall = false;
    assert.strictEqual(await registry.executeTool('mcp_flakySrv_ping', {}), 'pong');

    // 2a queda apos ja ter reiniciado 1x coloca servidor em quarentena e remove ferramenta morta
    await mcp.handleServerFailure('flakySrv', 'Unexpected exit 1');
    const st = mcp.getServerStatuses()[0];
    assert.strictEqual(st.quarantined, true);
    assert.strictEqual(st.status, 'error');
    assert.strictEqual(registry.getToolDefinitions().some((t) => t.function.name === 'mcp_flakySrv_ping'), false);
    assert.ok(mcp.getLiveCatalogSummary().includes('QUARANTINED'));

    mcp.dispose();
  });
});
