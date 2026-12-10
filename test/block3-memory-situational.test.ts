import assert from 'assert';
import { ProjectMemoryManager } from '../src/agent/project-memory';
import { compactConversationMessages } from '../src/agent/context-budgeter';
import type { ChatMessage } from '../src/providers/types';
import { clearMockFs, resetMockConfig, resetMockWorkspaceFolders } from './vscode-mock';

describe('Bloco 3 — Memoria e Consciencia Situacional 100%', () => {
  const outputChannel = {
    appendLine: () => {},
    dispose: () => {},
  } as any;

  beforeEach(() => {
    clearMockFs();
    resetMockConfig();
    resetMockWorkspaceFolders();
  });

  it('Aceite: retoma tarefa em 3 etapas na etapa exata ao fechar e reabrir, cita decisao com fonte/data e evita reperguntar', async () => {
    // Sessao 1: avanca ate a etapa 2 de 3 e salva decisao com fonte e IDs
    const session1 = new ProjectMemoryManager(outputChannel);
    await session1.initialize();

    await session1.saveMemory({
      key: 'zaptvupt_licenca_desktop',
      title: 'Modelo de Licenciamento Desktop Pro',
      category: 'decision',
      content: 'Licenca anual 12 meses + 7 dias trial para usuario final sem fontes.',
      tags: ['zaptvupt', 'licenciamento'],
      source: { actor: 'Linces', origin: 'user' },
    });

    await session1.recordMilestone({
      goal: 'Publicar Etiquetas Pro nos 3 canais ZaptVupt (Etapa 1..3)',
      stage: 'Etapa 2/3 — Publicacao nos canais YouTube concluida',
      decision: 'Separacao estrita 1:1: Delphi -> Linces Marques, B2B -> ZaptVupt, Concursos -> ZapConcursos',
      source: 'Capivara + Linces',
      pendingItems: ['Etapa 3/3: Sincronizar metricas e fechar tsk_e44945505c88'],
      nextStep: 'Rodar sync_social_metrics via atlas_command_create e concluir tsk_e44945505c88',
      ids: ['tsk_e44945505c88', 'cmd_0ca278f2bab4'],
    });

    // Fato novo contradizendo versao inicial deve substituir mantendo historico
    const updated = await session1.saveMemory({
      key: 'zaptvupt_licenca_desktop',
      title: 'Modelo de Licenciamento Desktop Pro',
      category: 'decision',
      content: 'Licenca anual 12 meses + 7 dias trial sem marca dagua, marca dagua apos dia 7 e trava apos dia 14.',
      source: { actor: 'Linces', origin: 'user' },
      supersedeReason: 'Regra detalhada de trial 7d -> marca dagua -> bloqueio dia 14',
    });

    assert.ok(updated.supersededHistory && updated.supersededHistory.length === 1);
    assert.ok(updated.supersededHistory[0].content.includes('7 dias trial para usuario final'));

    // Sessao 2 ("fechar e reabrir"): nova instancia carrega tudo do disco (.ag/memory/)
    const session2 = new ProjectMemoryManager(outputChannel);
    await session2.initialize();

    const state = session2.getSessionState();
    assert.ok(state);
    assert.strictEqual(state.currentStage, 'Etapa 2/3 — Publicacao nos canais YouTube concluida');
    assert.ok(state.activeIds.includes('tsk_e44945505c88'));
    assert.ok(state.pendingItems[0].includes('Etapa 3/3'));

    const resume = session2.buildResumeBriefing();
    assert.ok(resume.includes('Etapa 2/3'));
    assert.ok(resume.includes('Capivara + Linces'));
    assert.ok(resume.includes('Next Step (confirm to continue):'));

    // Busca na memoria antes de perguntar ao usuario
    const lookup = session2.searchBeforeAsking('Qual o modelo de licenca desktop pro e qual canal usa Etiquetas?');
    assert.strictEqual(lookup.found, true);
    assert.ok(lookup.hits.some((h) => h.key === 'zaptvupt_licenca_desktop'));
    assert.ok(lookup.matchedDecisions.some((d) => d.includes('Separacao estrita 1:1')));

    const promptCtx = session2.getAggregatedMemoryPrompt();
    assert.ok(promptCtx.includes('Situational Resume Briefing'));
    assert.ok(promptCtx.includes('[source: Linces @'));
  });

  it('Compactacao inteligente preserva decisoes, aprovacoes, IDs e pendencias e mantem pares tool_calls/tool intactos', () => {
    const filler = 'Conversa fiada repetida de verificacao de status geral. '.repeat(25);
    const messages: ChatMessage[] = [
      { role: 'system', content: 'System prompt AG Universal AI.' },
      { role: 'user', content: 'Objetivo principal: concluir integracao MC v2.' },
      { role: 'user', content: `Oi tudo bem? ${filler}` },
      { role: 'assistant', content: `Tudo certo por aqui. ${filler}` },
      {
        role: 'assistant',
        content: 'Decisao registrada: manter host mc.zaptvupt.com.br para tsk_e44945505c88.',
      },
      { role: 'user', content: 'Pendencia: rodar deploy --mc-only apos teste unitario. cmd_abc9988' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'call_mcp_1',
            type: 'function',
            function: { name: 'mcp_mc_tasks_list', arguments: '{}' },
          },
        ],
      },
      {
        role: 'tool',
        tool_call_id: 'call_mcp_1',
        content: 'Resultado MCP tsk_e44945505c88 com sucesso. ' + filler,
      },
      { role: 'assistant', content: 'Ultimo resumo recente mantido.' },
    ];

    const res = compactConversationMessages(messages, {
      maxContextTokens: 600,
      keepRecentMessages: 2,
    });

    assert.strictEqual(res.compacted, true);
    const summaryMsg = res.messages.find(
      (m) => m.role === 'system' && typeof m.content === 'string' && m.content.includes('[Compacted History')
    );
    assert.ok(summaryMsg && typeof summaryMsg.content === 'string');
    assert.ok(summaryMsg.content.includes('Decisions & Approvals'));
    assert.ok(summaryMsg.content.includes('Pending & Next Steps'));
    assert.ok(summaryMsg.content.includes('tsk_e44945505c88'));
    assert.ok(summaryMsg.content.includes('cmd_abc9988'));

    // Nao deve deixar mensagem role=tool orfa sem sua assistant tool_calls
    const toolIdx = res.messages.findIndex((m) => m.role === 'tool' && m.tool_call_id === 'call_mcp_1');
    if (toolIdx !== -1) {
      assert.strictEqual(res.messages[toolIdx - 1]?.role, 'assistant');
      assert.ok(res.messages[toolIdx - 1]?.tool_calls?.some((tc) => tc.id === 'call_mcp_1'));
    }
  });
});
