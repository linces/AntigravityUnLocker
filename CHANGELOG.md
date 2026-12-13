# Histórico de Alterações (Changelog) — AG Universal AI

Todas as alterações relevantes da extensão **AG Universal AI** são documentadas neste arquivo.

O formato segue o padrão [Keep a Changelog](https://keepachangelog.com/pt-BR/1.0.0/),
e o projeto adota [Versionamento Semântico (SemVer)](https://semver.org/lang/pt-BR/spec/v2.0.0.html).

## [1.3.0] - 2026-12-13

### Adicionado & Endurecido
- **Isolamento de Contexto por Workspace (`src/chat/context-guard.ts`)**: blindagem de escopo para sessões, arquivos e memórias de projeto, evitando cruzamento entre repositórios locais distintos.
- **Guarda de Fronteira Pública (`scripts/audit-public-boundary.mjs`, `npm run lint:public`)**: auditoria automatizada de código, scripts, testes e documentação para impedir vazamento de caminhos locais, identificadores privados ou prefixos de tokens no repositório público.
- **Higienização de Documentação e Domínios**: remoção de caminhos absolutos de máquina e referências internas em `.agents/AGENTS.md`, `CHANGELOG.md`, módulos de domínio e testes.

### Validado
- `npx tsc --noEmit`, `npm run lint`, `npm run lint:public`, `npm run lint:vibe`, `npm test` (`157 passing`) e `npm run build:prod`.

## [1.1.0] - 2026-11-27

### Adicionado
- **`@mentions` com Autocomplete Contextual** (`src/chat/mention-resolver.ts`, `src/ui/sidebar-*`): popup flutuante na Barra Lateral com navegação por teclado para `@file:`, `@folder:`, `@symbol:`, `@git`, `@problems` e personas, resolvendo automaticamente trechos e diagnósticos para `Chat`, `Plan` e `Agent`.
- **Inline Edit (`Ctrl+I` / Quick Diff) & Quick Fix LSP** (`src/editor/inline-edit.ts`, `src/editor/quick-fix-provider.ts`, `package.json`, `src/extension.ts`): edição direcionada com preview lado a lado e snapshot CoW via `AGDiffProvider`, além de ações de lâmpada *"Corrigir com AG AI"* e *"Explicar erro com AG AI"* sobre diagnósticos LSP.
- **Ferramenta Nativa `ag_webFetch` & Guarda Anti-SSRF Universal** (`src/tools/web-tools.ts`, `src/tools/custom-tool-forge.ts`): leitura segura de URLs HTTP/HTTPS com extração de texto HTML, revalidação de redirecionamentos (máx. 3) e bloqueio estrito de localhost, loopback, redes privadas, CGNAT e metadata cloud (`169.254.169.254`), estendido também ao runtime `http` do `CustomToolForge` (`ag-universal-ai.security.allowPrivateNetworkCustomTools`).
- **Memória Persistente por Projeto (`.ag/memory/`)** (`src/agent/project-memory.ts`, `src/tools/tool-registry.ts`): persistência em `.ag/memory/memories.json` e `MEMORY.md` com ferramentas nativas `ag_saveMemory`, `ag_readMemory`, `ag_listMemory` e `ag_deleteMemory`, comando `/memory` e injeção automática no contexto das sessões.
- **Propagação de Cancelamento em Sub-agentes** (`src/agent/subagent-manager.ts`, `src/ui/sidebar-webview.ts`): propagação estrita de `AbortSignal`/`CancellationToken` para todos os sub-agentes em paralelo e acionamento de `abortAll()` pelo botão **`Stop`**.

### Validado
- `144 passing` testes unitários (`npm test`, incluindo [test/frontier-v110.test.ts](test/frontier-v110.test.ts)), zero erros de TypeScript/ESLint e zero violações do contrato visual UI/UX.

## [1.0.0] - 2026-11-27

### Adicionado
- **Modularização da Barra Lateral Webview** (`src/ui/sidebar-styles.ts`, `src/ui/sidebar-template.ts`, `src/ui/sidebar-script.ts`, `src/ui/sidebar-webview.ts`): extração completa de CSS, HTML CSP estrito e script cliente em módulos dedicados, reduzindo o controlador de 2.284 para 1.159 linhas.
- **Throttle `requestAnimationFrame` & Telemetria Inline** (`src/providers/types.ts`, `src/chat/session-manager.ts`, `src/ui/sidebar-script.ts`, `src/ui/sidebar-webview.ts`): renderização progressiva de Markdown agendada via `requestAnimationFrame` (`scheduleStreamRender` / `flushStreamRender`) e rodapé discreto persistido por resposta (`MessageTelemetry`: modelo, tokens, latência, custo estimado e botão de cópia rápida Markdown via clipboard).
- **TreeView Enriquecida** (`src/ui/tree-view.ts`, `src/extension.ts`): exibição em tempo real de saúde/quarentena dos provedores, status dos servidores MCP conectados, Custom Tools forjadas (`.ag/tools/`) e resumo de requisições/tokens.
- **Registro Condicional `vscode.lm` (`AUD-05`)** (`src/lm/chat-provider.ts`): integração com `vscode.lm.registerLanguageModelChatProvider` para expor modelos no seletor nativo quando suportado pelo host, mantendo fallback transparente para `@ag`.
- **Empacotamento Enxuto & CI/CD no GitHub Actions (`AUD-06`)** (`.vscodeignore`, `esbuild.config.mjs`, `package.json`, `.github/workflows/ci.yml`): inclusão do modo minificado de produção (`build:prod`, `dist/extension.js` em 336,3 KB), exclusão de bundles de teste, sourcemaps e arquivos internos no `.vscodeignore` (`.vsix` final com 9 arquivos, 680,52 KB) e pipeline automatizado em `.github/workflows/ci.yml`.

### Validado
- `137 passing` testes unitários (`npm test`, incluindo [test/enterprise-v100.test.ts](test/enterprise-v100.test.ts) e cobertura dos 5 módulos UI em [test/anti-vibe-contract.test.ts](test/anti-vibe-contract.test.ts)), zero erros de TypeScript/ESLint e zero violações do contrato visual UI/UX.

## [0.17.1] - 2026-11-27

### Corrigido
- **Inspeção Real de Diff em Checkpoints (`AUD-01`)** (`src/ui/diff-provider.ts`, `src/ui/sidebar-webview.ts`): adicionado `AGDiffProvider.showCheckpointDiff()` comparando `/checkpoint-before/...` (`originalContent`) contra `/checkpoint-after/...` (`currentContent`), além de resolução multi-root via `resolveWorkspacePath`.
- **Checkpoint Único no `PlanExecutor` & Log do Stream (`AUD-02`)** (`src/agent/executor.ts`, `src/agent/engine.ts`, `src/agent/approval.ts`, `src/extension.ts`, `src/ui/sidebar-webview.ts`): `PlanExecutor.executePlan()` agora gerencia um único checkpoint raiz para todas as etapas do plano (`skipCheckpoint` nas sub-etapas), garantindo rollback completo de planos multi-etapa; `handlePlan`/`handleAgent` preservam o log streaming via `preserveStream: true`.
- **Proteção de `AbortError` no Inline Completion (`AUD-03`)** (`src/completion/inline-provider.ts`, `src/providers/provider-manager.ts`): ignorado `AbortError`/cancelamento ao digitar antes de registrar falhas ou métricas no `ModelLifecycleManager`, descartado o listener `onCancellationRequested` e adotado `chatWithResilience` com guarda de aborto antecipada.
- **Estado Explícito de Streaming na Barra Lateral (`AUD-04`)** (`src/ui/sidebar-webview.ts`): removido o reset heurístico prematuro de 15s para `streamEl` em favor da flag explícita `isStreaming`.
- **MCP Client Multi-Root & Cleanup Windows (`AUD-07`)** (`src/mcp/client.ts`): adicionado `taskkill /T /F` e limpeza de streams no `dispose()`, suporte a `riskLevel` configurável por servidor, leitura de `.vscode/mcp.json` em todos os workspace folders e `clientInfo.version` atualizado para `0.17.1`.
- **Filtro Ollama (`AUD-08`)** (`src/providers/ollama-adapter.ts`): filtragem de modelos de embedding via `isChatGenerativeModel()` e marcação `supportsReasoning` via `looksLikeReasoningModel()`.
- **Participante `@ag` & Metadados (`AUD-09`, `AUD-10`)** (`src/chat/participant.ts`, `src/lm/chat-provider.ts`, `src/providers/openai-adapter.ts`, `package.json`): `systemPrompt` enviado com `role: 'system'`, suporte a `/tools`, descarte de listener de cancelamento e alinhamento da URL oficial do repositório.

### Validado
- `132 passing` testes unitários (`npm test`, incluindo [test/bugfix-v0171.test.ts](test/bugfix-v0171.test.ts)), zero erros de TypeScript/ESLint e zero violações do contrato visual UI/UX.

## [0.17.0] - 2026-11-27

### Adicionado
- **Parser Balanceado JSON/XML** (`src/agent/tool-call-parser.ts`): extração por varredura balanceada de chaves/strings (`extractBalancedJsonObjects`), blocos `<tool_call>{...}</tool_call>` e `<invoke name="..."><parameter>` (`parseToolCallsFromText`), eliminando truncamentos em código com arrays ou chaves aninhadas.
- **Orçamento de Contexto & Auto-Compactação** (`src/agent/context-budgeter.ts`): truncamento cabeça/cauda (`70%/30%`) para saídas extensas (`truncateToolOutput`) e compactação determinística acima de 85% do orçamento (`compactConversationMessages`), preservando integralmente pares `assistant(tool_calls)` + `tool`.
- **Streaming com Tool Calls & Segurança de Abort** (`src/providers/types.ts`, `src/providers/openai-adapter.ts`, `src/providers/provider-manager.ts`): adicionados `OpenAIAdapter.chatStream()` e `ProviderManager.chatStreamWithResilience()`, além da proteção em `streamWithResilience()` para que cancelamentos manuais (`AbortSignal`) nunca coloquem modelos saudáveis em quarentena.
- **Agent Engine v2 & `PlanExecutor` Integrado** (`src/agent/engine.ts`, `src/agent/executor.ts`, `src/agent/approval.ts`): streaming em tempo real no loop, cancelamento unificado via `AbortSignal` / `CancellationToken`, loteamento paralelo automático de ferramentas nível `read` (até 6 simultâneas), integração real de `PlanExecutor.executePlan()` com estados `[PENDING]` / `[RUNNING]` / `[DONE]` / `[FAILED]`.
- **Botão `Stop` na Barra Lateral & Configurações** (`src/ui/sidebar-webview.ts`, `src/extension.ts`, `package.json`): controle de aborto em tempo real (`abort` / `aborted`) para Chat, Plan e Agent, e configurações `agent.maxIterations`, `agent.maxContextTokens` e `agent.enableParallelReadTools`.

### Validado
- `125 passing` testes unitários (`npm test`, incluindo [test/agent-engine-v2.test.ts](test/agent-engine-v2.test.ts)), zero erros de TypeScript/ESLint e zero violações do contrato visual UI/UX.

## [0.16.0] - 2026-11-27

### Adicionado
- **Política Universal `ToolRiskLevel` & `AgentMode`** (`src/agent/approval.ts`, `src/tools/tool-risk.ts`): classificação de todas as ferramentas nativas e dinâmicas em `read`, `write`, `destructive`, `exec` e `network`, com bloqueio estrito de mutações nos modos `ask` e `plan` (`[Policy Blocked]`) e controle granular em `agent` (`interactive`, `auto-edit`, `always`).
- **Custom Tool Forge** (`src/tools/custom-tool-forge.ts`): carregamento declarativo de ferramentas de workspace em `.ag/tools/*.tool.json` com hot-reload automático, runtimes `shell`, `http` e `node-script`, validação anti-injeção de metacaracteres/URLs/comandos perigosos e meta-ferramentas nativas (`ag_createCustomTool`, `ag_listCustomTools`, `ag_testCustomTool`, `ag_deleteCustomTool`) com Checkpoint CoW e pré-visualização de diff.
- **Servidor MCP Embarcado Sincronizado** (`src/mcp/server.ts`, `src/mcp/tools.ts`): projeção dinâmica em `tools/list` via `toMCPToolDefinitions(toolRegistry)`, expondo todas as 38 ferramentas nativas e ferramentas forjadas em tempo real.
- **Modos `Ask / Plan / Agent` & Badges de Risco na Barra Lateral** (`src/ui/sidebar-webview.ts`, `src/extension.ts`, `package.json`): seletor segmentado `Ask | Plan | Agent`, fluxo dedicado somente leitura `handlePlan()`, comando `/tools`, badge `Tools` no cabeçalho, badges de nível de risco nos cards de aprovação, configuração `ag-universal-ai.agent.defaultMode` e comandos `ag-universal-ai.reloadCustomTools` / `ag-universal-ai.listCustomTools`.

### Validado
- `117 passing` testes unitários (`npm test`, incluindo [test/custom-tool-forge.test.ts](test/custom-tool-forge.test.ts)), zero erros de TypeScript/ESLint e zero violações do contrato visual UI/UX.

## [0.15.0] - 2026-11-27

### Adicionado
- **Resolvedor Unificado de Caminhos Multi-Root** (`src/tools/workspace-path.ts`): fonte única de verdade para caminhos relativos, prefixo `@pasta/caminho` e caminhos absolutos confinados em workspaces single-root e multi-root, com proteção estrita contra alterações em `.git`.
- **Ferramentas Completas de Filesystem Confinado** (`src/tools/file-tools.ts`, `src/tools/edit-tools.ts`): adicionadas `ag_createDirectory`, `ag_deleteFile` (recursivo com captura CoW de subárvore e preview de diff), `ag_moveFile`, `ag_copyFile` e `ag_fileInfo`, além de criação automática de diretórios pai em `ag_writeFile`, leitura fatiada e teto de 60K chars em `ag_readFile`, e `ag_listFiles` com `maxDepth` e suporte multi-root.
- **Grep Regex Real & Descoberta por Glob** (`src/tools/workspace-tools.ts`, `src/agent/workspace-indexer.ts`): remoção do limite de 100 arquivos (varredura de até 5.000 arquivos via `workspace.fs.readFile` com salto de binários), suporte a `isRegex`, `caseSensitive`, `excludes`, `contextLines`, `ag_findFiles`, `ag_listWorkspaces` e resumo multi-root.
- **Inteligência de Código LSP Nativa** (`src/tools/lsp-tools.ts`): adicionadas `ag_findSymbols`, `ag_getDefinition` (sanitizando caminhos externos), `ag_findReferences` e `ag_getHover`.
- **Inspeção Git Somente Leitura** (`src/tools/git-tools.ts`): adicionadas `ag_gitStatus`, `ag_gitDiff` (com bloqueio de option injection em `baseRef`) e `ag_gitLog` via `execFile` parametrizado.
- **Ciclo de Vida de Processos em Background** (`src/tools/terminal-tools.ts`): adicionadas `ag_startBackgroundCommand`, `ag_getCommandOutput`, `ag_stopBackgroundCommand` (limpeza de árvore de processos no Windows com `/T /F`), `ag_listBackgroundCommands` e `timeoutMs` configurável em `ag_runCommand`.
- **Checkpoints Persistidos em Disco** (`src/agent/checkpoint-manager.ts`, `src/extension.ts`): adicionados `initialize()`, `flush()`, persistência limitada em `checkpoints.json` no `context.storageUri` e recriação segura de diretórios pai durante rollback.
- **Expansão de Aprovação & Personas** (`src/agent/engine.ts`, `src/agent/personas.ts`): expansão de `isMutatingTool`, gating em `auto-edit` (`ag_deleteFile`, `ag_startBackgroundCommand`), preview de exclusão e `suggestedTools` nas personas.

### Validado
- `111 passing` testes (`npm test`, incluindo [test/workspace-superpowers.test.ts](test/workspace-superpowers.test.ts)), zero erros de TypeScript, ESLint e Anti-Vibe Sentinel.

## [0.14.0] - 2026-11-27

### Adicionado
- **Motor de Ciclo de Vida & Auto-Healing de Modelos** (`src/providers/model-lifecycle.ts`): classificação de falhas em 8 categorias (`retired`, `billing`, `quota`, `rate_limit`, `auth`, `timeout`, `network`, `unknown`), quarentena/cooldown persistente (`ag.modelLifecycle.records`), reconciliação com catálogo `/models` ao vivo, ranqueamento de substitutos por capacidade e micro-probe opcional de 1 token.
- **Orquestração Resiliente de Provedores**: implementados `chatWithResilience()`, `streamWithResilience()`, `reconcileProviderCatalog()`, `auditConfiguredModels()`, `undoLastHeal()`, `onDidHealModel`, comando `ag-universal-ai.auditModels`, preset `google-gemini` e banner de reversão (`Desfazer`) na Barra Lateral.
- **Integração Sentinel UI/UX em 6 Camadas**: regras ESLint UI/UX (`eslint.config.mjs`), verificador canônico (`scripts/check-vibe.mjs`, `npm run lint:vibe`), testes de contrato de UI/CSP (`test/anti-vibe-contract.test.ts`) e bloqueio automático em `prepackage` / `vscode:prepublish`.

### Alterado & Endurecido
- **Descoberta Estrita ao Vivo**: `OpenAICompatibleAdapter.listModels()` e `ModelDiscoveryService` deixam de ressuscitar presets obsoletos ou simular respostas `[Live]` em falhas.
- **Endurecimento de Segurança & Privacidade**: remoção de `'unsafe-inline'` e `'unsafe-eval'` da CSP do Webview lateral, confinamento estrito ao workspace em `CheckpointManager.resolveUri()`, remoção de emojis residuais, remoção de fallbacks de caminhos locais e exclusão de arquivo interno não-público do repositório.

### Validado
- `102 passing` testes (`npm test`), zero violações de TypeScript, ESLint e Anti-Vibe.

## [0.13.1] - 2026-09-09

### Fixed
- **Filtro Inteligente de Modelos de Chat (`isChatGenerativeModel`)**:
  - Elimina modelos não-conversacionais (guardrails, prompt-guards, classificadores de segurança, embeddings, rerankers, modelos de áudio whisper, síntese de voz TTS e detectores de vídeo sintético) das listas de auto-descoberta.
  - Corrige erros `HTTP 400: Please reduce the length of the messages or completion` causados por modelos como `meta-llama/llama-prompt-guard-2-22m` no Groq.
- **Fail-Fast & Timeout Amigável de Primeiro Token (25s)**:
  - Substitui o congelamento cego de 120 segundos por um timeout de primeiro token de 25 segundos no streaming (`OpenAIAdapter.stream`).
  - Emite diagnóstico claro e acionável em caso de fila sobrecarregada ou modelos em cold-start (ex: `meta/llama-3.2-90b-vision-instruct`).
- **Injeção de `max_tokens: 4096` Padrão**:
  - Evita deadlocks de backends de inferência (como TensorRT-LLM e vLLM na NVIDIA NIM) que congelam quando `max_tokens` não é explicitado no payload de `/chat/completions`.
- **Presets Atualizados com Endpoints Ativos**:
  - **NVIDIA NIM**: Atualizado para `mistralai/mistral-large-2-instruct` (128k contexto, estável), `mistralai/codestral-22b-instruct-v0.1`, `mistralai/mistral-7b-instruct-v0.3`, `deepseek-ai/deepseek-coder-6.7b-instruct` e `google/gemma-3-12b-it`.
  - **Groq**: Atualizado para `openai/gpt-oss-120b`, `qwen/qwen3.8-27b`, `openai/gpt-oss-20b`, `groq/compound`, `groq/compound-mini`.
- **Auto-Healing & Migração Automática de Modelos Mortos**:
  - Sanitização automática de modelos obsoletos (`nvidia/llama-3.1-nemotron-51b-instruct`, `llama-3.1-nemotron-70b-instruct`, `meta/llama-3.3-70b-instruct`) redirecionando para `mistralai/mistral-large-2-instruct`.
  - Recuperação automática em tempo de execução quando a API retorna erro 404 (`Function not found for account`) ou erro 400 (prompt-guard), migrando a sessão para o modelo padrão estável e notificando o usuário.

---

## [0.13.0] - 2026-09-09

### Added
- **Workspace Checkpointing & Time-Travel Rollback Engine (`src/agent/checkpoint-manager.ts`)**: Sistema de proteção e reversão atômica de alterações no workspace com Copy-on-Write (CoW):
  - **Captura Copy-on-Write Ultrarrápida**: Captura o estado original de arquivos apenas no momento em que uma ferramenta mutadora tenta alterá-los (`ag_writeFile`, `ag_replaceInFile`, `ag_multiReplaceInFile`), garantindo latência imperceptível (< 2ms) e zero desperdício de memória em projetos grandes.
  - **Rastreamento de Criações e Modificações**: Distingue com precisão arquivos pré-existentes modificados (que devem ser restaurados) de arquivos novos criados pelo agente (que devem ser excluídos no rollback).
  - **Reversão com 1 Clique na Sidebar Webview**: Card interativo após cada missão agêntica exibindo o checkpoint e o botão `⏪ Reverter Tarefa`, desfazendo instantaneamente todas as alterações.
  - **Inspeção de Diff pré-reversão (`🔍 Inspecionar Mudanças`)**: Integração visual com `ag-diff://` permitindo comparar lado a lado o estado original do checkpoint contra as mutações no disco antes de decidir desfazer.
  - **Ferramentas Nativas para Agentes**:
    - `ag_createCheckpoint`: Permite a personas como Planner ou Supervisor criar salvaguardas programáticas antes de rotinas de alto risco.
    - `ag_rollbackToCheckpoint`: Permite ao agente reverter suas próprias mutações em caso de falha de validação ou erro de compilação.
    - `ag_listCheckpoints`: Fornece a lista de pontos de restauração e histórico de arquivos tocados.
  - **Comandos na Command Palette**:
    - `AG AI: Create Workspace Checkpoint`: Criação de checkpoint manual pelo usuário.
    - `AG AI: Revert Workspace to Checkpoint`: Seleção e restauração interativa via QuickPick com modal de confirmação.
    - `AG AI: List Workspace Checkpoints`: Histórico visual dos últimos 20 checkpoints.

### Tests
- Adicionada suíte de testes unitários `test/checkpoint-manager.test.ts` cobrindo snapshots CoW, idempotência de mutações múltiplas, rollback de arquivos modificados e criados, cálculo de diff, e integração direta com `ToolRegistry` e `AgentEngine`, elevando a suíte para **83 testes automatizados 100% aprovados**.

---

## [0.12.0] - 2026-09-09

### Added
- **Model Auto-Discovery System (`src/providers/model-discovery.ts`)**: Sistema de busca e sincronização dinâmica de catálogos de modelos direto das APIs dos provedores em tempo de execução:
  - **Cache Multi-Nível Resiliente**:
    - *L1 Cache em Memória*: TTL de 30 minutos com invalidação por refresh manual.
    - *L2 Cache Persistente (`globalState`)*: Preserva o último catálogo funcional entre sessões e reinicializações do VS Code.
    - *L3 Fallback Chain de 5 Camadas*: Live Query ➔ Inflight Coalescing ➔ Memory Cache ➔ Persistent Storage ➔ Preset Estático.
  - **Inflight Request Coalescing**: Prevenção de tempestades de requisições simultâneas para o mesmo provedor através de promessa compartilhada única.
  - **Multi-Endpoint Adapter Resilient Fetching (`src/providers/openai-adapter.ts`)**: Varredura automática e sequencial dos padrões `/models` e `/v1/models` com parsing enriquecido (`owned_by`, heurísticas de capacidades).
  - **Heurísticas Automáticas de Capacidades**: Detecção de suporte a Function Calling (`looksLikeToolCapable`) e Visão Multimodal (`looksLikeVisionCapable`) baseada em metadados semânticos do modelo.
  - **Transparência e Rastreabilidade na UI**:
    - QuickPick com rótulos visuais de procedência (`✓ Live`, `⚡ Cached`, `💾 Saved`, `📋 Preset`) e indicadores de capacidades (`🛠️ Tools`, `👁️ Vision`).
    - Sidebar Webview com tooltip dinâmico de procedência e botão dedicado de atualização rápida (`🔄 Refresh Models`).
  - **Comando Nativo no VS Code**: `ag-universal-ai.refreshModels` registrado na Command Palette para sincronização forçada sob demanda.
- **Higienização de Modelos Obsoletos (`OBSOLETE_MODEL_MIGRATIONS`)**: Sanitização automática de modelos descontinuados (`nemotron-4-340b-instruct`, `llama-3.1-nemotron-70b-instruct`, `mistral-large-2-instruct`) substituídos de forma transparente por `meta/llama-3.3-70b-instruct`, eliminando permanentemente erros 404 Model Not Found.

### Removed
- Removidos modelos obsoletos do catálogo estático da NVIDIA NIM no `provider-registry.ts`.

### Tests
- Adicionada suíte de testes unitários `test/model-discovery.test.ts` com 16 novos testes cobrindo live fetch, hierarquia de cache, request coalescing, offline fallback e ordenação inteligente, elevando a suíte para **68 testes automatizados 100% aprovados**.

---

## [0.11.0] - 2026-09-09

### Added
- **Subagent Delegation & Parallel Swarm Manager (`src/agent/subagent-manager.ts`)**: Motor de orquestração hierárquica e execução concorrente de sub-agentes especializados:
  - **Isolamento de Contexto**: Cada sub-agente executa em seu próprio histórico de diálogo (`messages[]`) e escopo de ferramentas, preservando o contexto principal do orquestrador livre de ruídos.
  - **Delegação Especializada (`ag_delegateTask`)**: Permite ao Supervisor ou Planner delegar missões dedicadas para sub-agentes com personas especializadas (`coder`, `security`, `reviewer`, `planner`).
  - **Execução Concorrente em Paralelo (`ag_delegateParallelTasks`)**: Orquestração simultânea de tarefas via `Promise.allSettled`, permitindo executar verificações independentes (ex: auditoria de segurança + QA de testes) de forma concorrente com agregação automática de relatórios.
  - **Herança de Segurança & Human-in-the-Loop**: Sub-agentes herdam a política de aprovação interativa e pré-visualização de diff (`approvalPolicy`), garantindo que mutações de arquivo disparadas por sub-agentes continuem sob estrito controle humano.
  - **Prevenção de Recursão Infinita**: Limite determinístico de profundidade com parâmetro configurável `ag-universal-ai.agent.maxSubagentDepth` (padrão: `2`).
- **Enriquecimento de Personas Swarm (`src/agent/personas.ts`)**: Instruções e ferramentas sugeridas atualizadas nos perfis `supervisor` e `planner` para orientar a delegação modular de tarefas complexas.

### Tests
- Adicionada suíte de testes unitários `test/subagent.test.ts` cobrindo isolamento de contexto de personas, execução concorrente paralela, bloqueio de recursão infinita e invocação via `ToolRegistry`, elevando a suíte para **51 testes automatizados 100% aprovados**.

---

## [0.10.0] - 2026-09-09

### Added
- **Human-in-the-Loop Tool Approval (`src/agent/approval.ts`)**: Sistema de aprovação interativa para controle humano de mutações de disco e comandos de shell, alinhado à experiência de ferramentas como Cline e Cursor:
  - Interrupção segura do loop autônomo antes de executar ferramentas mutadoras (`ag_writeFile`, `ag_replaceInFile`, `ag_multiReplaceInFile`) ou comandos de terminal (`ag_runCommand`).
  - Execução automática sem bloqueio de ferramentas somente leitura (`ag_readFile`, `ag_listFiles`, `ag_searchWorkspace`, `ag_workspaceDigest`, `ag_getWorkspaceRules`).
  - Novas configurações no VS Code: `ag-universal-ai.agent.approvalPolicy` (`'interactive' | 'auto-edit' | 'always'`) e `ag-universal-ai.agent.alwaysApproveReadOnly` (`boolean`).
- **Pré-visualização de Diff em Memória (`EditTools.previewReplace`, `EditTools.previewMultiReplace`, `FileTools.previewWriteFile`)**:
  - Geração de diffs simulados em memória sem persistir alterações preliminares no disco.
  - Integração com `AGDiffProvider` para abertura instantânea do editor side-by-side (`vscode.diff`) pelo botão `🔍 Ver Diff`.
- **Interface de Aprovação na Webview (`AGSidebarWebviewProvider`)**:
  - Cards visuais dedicados (`.approval-card`) exibindo nome da ferramenta, resumo dos argumentos e arquivo alvo.
  - Ações diretas: `✅ Aprovar (Executar)`, `⏭️ Pular` e checkbox `Sempre nesta sessão` para habilitar auto-aprovação na sessão ativa.
  - Resolução assíncrona por promessa em IPC (`toolApprovalResponse`), destravando o engine sem recarregar o estado.
- **Feedback Adaptativo ao LLM em Recusas**:
  - Caso o usuário decline ou pule uma ferramenta, o modelo recebe mensagem explicativa como observação (`[Tool Skipped by User] Tool declined. Reason: ...`) para replanejar ou tentar abordagens alternativas.

### Tests
- Adicionada suíte de testes unitários `test/tool-approval.test.ts` cobrindo cálculo in-memory de diffs, validação de arquivos novos/existentes e ciclo completo de aprovação/pulo/auto-aprovação no `AgentEngine`, elevando a suíte para **47 testes automatizados 100% aprovados**.

---

## [0.9.0] - 2026-09-09

### Added
- **Universal Domain & Rule Engine (`src/domains/domain-rules-manager.ts`)**: Suporte unificado e transparente a regras de projeto em todos os ecossistemas líderes de IA:
  - 🤖 **Antigravity / Gemini**: `.agents/AGENTS.md`, `AGENTS.md`, `.agents/rules/*.md`, `.gemini/GEMINI.md`, `GEMINI.md`.
  - ⚡ **Cursor**: `.cursorrules`, `.cursor/rules/*.md`, `.cursor/rules/*.mdc` (com parsing de frontmatter YAML, `description`, `globs` e `alwaysApply`).
  - 🏄 **Windsurf / Codeium**: `.windsurfrules`, `.windsurf/rules/*.md`.
  - 🐙 **GitHub Copilot**: `.github/copilot-instructions.md`.
  - **CLAUDE Rules**: `CLAUDE.md`, `.claude/rules/*.md`.
  - 🌐 **Domínios Transversais**: Repositório central com scripts DEE (`ag-universal-ai.domainRepositoryPath`).
- **Injeção de Contexto & Precedência Ponderada**: Regras agregadas são injetadas automaticamente no System Prompt do Chat (`@ag`), Sidebar Webview e `AgentEngine`, com ordenação de prioridade (`agents (100)` > `cursor (90)` > `windsurf (80)` > `copilot (70)` > `claude (65)` > `transversal-domain (60)`).
- **Matching Dinâmico de Globs em Tempo Real**: Avaliação dinâmica de padrões de arquivo (`*.ts`, `src/api/**/*.ts`, `**/*.tsx`) contra o documento ativo no editor, garantindo que regras específicas de tecnologia sejam aplicadas apenas quando relevante.
- **Ferramenta Nativa `ag_getWorkspaceRules`**: Inspeção estruturada e programática de diretivas de workspace para agentes autônomos e automações de engenharia.
- **Comandos & Slash Command `/rules`**:
  - `/rules` no Chat e Sidebar para exibir resumo tabular de regras ativas.
  - `AG AI: Show Workspace & Domain Rules` (`ag-universal-ai.showRules`): Visualização em documento Markdown detalhado.
  - `AG AI: Reload Rules & Domains` (`ag-universal-ai.reloadRules`): Recarga instantânea de regras sem reiniciar a janela.
- **Webview Rule Indicator & Badge**: Badge interativo no cabeçalho da Webview (`📜 X Rules`) com tooltip e chip rápido `📜 /rules`.

### Tests
- Adicionada suíte de testes unitários `test/domain-rules.test.ts` cobrindo descoberta multi-ecossistema, parsing MDC, globs em caminhos aninhados, precedência e ferramenta de regras, elevando a suíte para **40 testes automatizados 100% aprovados**.

---

## [0.8.0] - 2026-09-09

### Added
- **Remote MCP Transport (`transport: 'sse'`)**: Suporte a servidores MCP remotos via Server-Sent Events (SSE) e HTTP POST JSON-RPC 2.0 em `MCPClientManager`, permitindo conectar ferramentas MCP hospedadas em nuvem ou containers Docker remotos com cabeçalhos de autorização customizados (`headers`).
- **SynAI Multi-Persona Swarm Engine (`src/agent/personas.ts`)**: Implementação de 5 personas especializadas:
  - 👑 **Supervisor (`supervisor`)**: Orquestração executiva, decomposição de metas complexas e síntese de resultados.
  - 📋 **Architect & Planner (`planner`)**: Mapeamento de estrutura de arquivos, diagrama de dependências e planos por passos.
  - 💻 **Software Engineer (`coder`)**: Implementação de código pronto para produção, sem stubs e com edições cirúrgicas.
  - 🛡️ **Zero Trust Auditor (`security`)**: Validação de segurança, contenção de path traversal e prevenção de vazamento de credenciais e PII.
  - 🔍 **QA & Sentinel (`reviewer`)**: Análise de conformidade, integridade de testes unitários e prevenção de regressões.
- **Workspace Context Indexer & Tool (`ag_workspaceDigest`)**: Varredura inteligente da topologia do workspace excluindo pastas ruído (`node_modules`, `.git`, `dist`, `.vsix`), com agrupamento de arquivos por categorias (código fonte, configurações, documentação) para enriquecer o contexto do agente.
- **Persona Selector & Chips na Webview**: Seletor dropdown de Persona (`🎭 Persona`) no Input Card e chips rápidos (`👑 @supervisor`, `💻 @coder`, `🛡️ @security`) com sincronização automática e badge no stream do agente.

### Tests
- Adicionadas suítes de testes unitários `test/personas.test.ts`, `test/mcp-sse.test.ts` e `test/workspace-indexer.test.ts`, elevando a suíte para **36 testes automatizados 100% aprovados**.

---

## [0.7.0] - 2026-09-09

### Added
- **Reasoner UX & Thinking Blocks (`<details class="think-box">`)**: Native collapsible thinking blocks for reasoning models (DeepSeek R1, Kimi K1.5). Streaming parser in `OpenAIAdapter` automatically wraps `reasoning_content` in `<think>...</think>`, and the Sidebar Webview renders them dynamically into interactive collapsible details panels with dedicated styling and badge.
- **Prompt Navigation History**: Terminal-style input history in the sidebar chat textarea using `ArrowUp` (at start of input) and `ArrowDown`, preserving draft inputs and accelerating iterative prompt workflows.
- **Agent Planner Visual Integration**: Integrated `AgentPlanner` into `🤖 Agent` mode in `AGSidebarWebviewProvider`. Goals are structured into step-by-step execution plans (`### 📋 Execution Plan`) before tool execution starts, giving complete visibility over autonomous agent actions.

### Tests
- Added `test/reasoner-stream.test.ts` for reasoner stream demarcation testing, raising the test suite to 28 passing tests.

---

## [0.6.7] - 2026-09-09

### Added & Fixed
- **ESLint 9 Flat Configuration (`eslint.config.mjs`)**: Configured flat config for ESLint v9 integrated with `typescript-eslint`, eliminating the deprecated `--ext ts` invocation and restoring 100% green linter pass (`npm run lint`).
- **Path Traversal Security Hardening**: Enforced strict workspace root containment validation on `cwd` in `TerminalTools.runCommand` and on `filePath` in `WorkspaceTools.resolveUri`, blocking directory traversal attempts (`../../`).
- **Zero Exposure Policy Compliance**: Sanitized file references in `ChatParticipant.buildReferencesContext` by replacing raw system `fsPath` with `vscode.workspace.asRelativePath`, preventing local environment paths from leaking into LLM prompts.
- **Provider Registry & Manifest Alignment**: Added `nvidia` (NVIDIA NIM) to `package.json` under `ag-universal-ai.activeProvider` (`enum` and `enumDescriptions`).
- **Expanded Security Test Suite**: Added dedicated tests in `test/security-containment.test.ts` bringing the automated test suite to 26 passing tests.

---

## [0.6.6] - 2026-08-31

### Fixed
- **Template String Escape Immunization**: Immunized Webview template string generator using `String.fromCharCode(92)` and `String.fromCharCode(96)` to prevent compiler and bundler backslash de-escaping errors in client script.

---

## [0.6.3] - 2026-08-31

### Fixed
- **Webview Script Syntax Error Elimination**: Resolved fatal regular expression syntax error (`Invalid regular expression: /(file:/: Unterminated group`) in Webview template string compilation by replacing literal regex with safe escaped constructor `new RegExp(...)`. This restores complete initialization of `acquireVsCodeApi()`, `bindClick()`, event delegation, and all action buttons.

---

## [0.6.2] - 2026-08-31

### Fixed & Hardened
- **Webview Context Retention (`retainContextWhenHidden`)**: Registered `AGSidebarWebviewProvider` with `retainContextWhenHidden: true` to prevent VS Code from tearing down and discarding Webview DOM state, focus, and listeners during tab/editor switches.
- **Webview Script Resilience**: Moved core functions (`esc`, `md`, `addMsg`, `bot`) to top-level of IIFE to prevent `ReferenceError` during early errors. Added resilient message handler fallback in `done`, `chunk`, and `error` so messages are never silently dropped even if `streamEl` reference is reset.
- **Proactive Cloud API Key Guidance**: Added pre-request API key validation with clear in-chat guidance on saving keys via the `🔑` toolbar button or switching to free local providers (Ollama / LM Studio).
- **Interactive Code Block Diff**: Integrated `Diff 🔍` button directly in code block headers for one-click side-by-side inspection (`vscode.diff`).

---

## [0.6.1] - 2026-08-30

### Fixed
- **Extension Activation Resilience**: Fixed variable name typo (`workspaceFolder` -> `workspaceFolders`) in `MCPClientManager.loadConfigurations()` that was causing `ReferenceError` on extension startup.
- **Asynchronous Non-Blocking MCP Initialization**: Configured `mcpClient.initialize()` to run in background without blocking the synchronous registration of Sidebar Webview (`ag-universal-ai.sidebarView`) and Tree View (`ag-universal-ai.treeView`).

---

## [0.6.0] - 2026-08-30

### Added & Enhanced
- **Direct MCP Client Engine (`MCPClientManager`)**: Implemented full JSON-RPC 2.0 client over stdio, connecting directly to external MCP servers (Postgres, Git, Filesystem, Playwright, SQLite, Fetch) configured in `.vscode/mcp.json` or settings (`ag-universal-ai.mcpServers`), and dynamically binding tools into `ToolRegistry`.
- **Interactive Diff Preview (`AGDiffProvider`)**: Added virtual document content provider on scheme `ag-diff://` for side-by-side inspection (`vscode.diff`) before applying proposed code edits.
- **Embedded MCP Server Full Alignment**: Added official schemas for `ag_replaceInFile`, `ag_multiReplaceInFile`, `ag_getSelection`, and `ag_getDiagnostics` to `getMCPToolDefinitions()`.
- **Dynamic Tool Dispatching**: Extended `ToolRegistry` with `registerDynamicTool` and `unregisterDynamicTools` to support real-time MCP tool additions and removals.
- **Expanded Test Suite**: Added `test/mcp-client.test.ts` and `test/diff-provider.test.ts` bringing the automated test suite to 22 passing tests.

---

## [0.5.8] - 2026-08-30

### Added & Fixed
- **Agent Engine Fallback Tool Parser**: Implemented robust text JSON and codeblock tool call extraction (`extractToolCallsFromText`) in `AgentEngine`, allowing models without native function calling support (e.g. local Ollama models) to execute tools autonomously.
- **ToolRegistry Cleanup & Sanitization**: Removed duplicated properties and eliminated phantom `getCachedCompletion` / `buildCompletionPrompt` references from `ToolRegistry`.
- **Path Traversal Hardening**: Enforced strict root path containment with `path.posix.normalize` in `FileTools.resolveUri` and `EditTools.resolveUri`.
- **AbortSignal Propagation**: Added optional `signal` support in `ChatCompletionRequest`, `OpenAIAdapter.chat()`, and `AGInlineCompletionProvider` for immediate cancellation of in-flight completion requests.
- **Expanded Unit Test Suite**: Added dedicated unit tests for `EditTools` (`replaceInFile`, `multiReplaceInFile`, traversal blocking) and `AgentEngine` text JSON execution, expanding coverage to 20 automated tests.

---

## [0.5.3] - 2026-08-07

### Added & Fixed
- **Webview Event Binds & Input Trapping**: Direct `addEventListener` input trapping on `<textarea>` and toolbar buttons with `preventDefault()` and `stopPropagation()` to prevent unwanted newline insertions on Enter key.
- **IPC API Singleton Caching**: Captured `acquireVsCodeApi()` once into `window.__agVscApi` to prevent re-acquisition runtime exceptions.
- **Unit Test Suite**: 14 mocha/esbuild unit tests covering Provider Registry, MCP Protocol, OpenAI Adapter, ProviderManager, and SessionManager.
- **Status Bar Integration**: Enhanced latency and active model status display.

---

## [0.5.2] - 2026-08-06

### Added & Fixed
- **Precision Code Edits**: Added `ag_replaceInFile` and `ag_multiReplaceInFile` substring replacement tools.
- **Robust Path Validation**: Enhanced workspace relative path resolution and error trapping across file tools.

---

## [0.5.1] - 2026-08-06

### Added & Fixed
- **Multi-Session Dynamic Switcher**: Multi-session management with auto-titling and session persistence in `workspaceState`.
- **Webview Script Optimization**: Bundled webview script template generation for sub-5ms render response.

---

## [0.5.0] - 2026-08-06

### Added & Fixed
- **Multi-Persona SynAI Agent Harness**: Support for Supervisor, Planner, Code, Review, Security, Docs, and Database agent personas.
- **Direct MCP Integration**: Protocol handling for official and community MCP servers over `stdio` and `SSE`.
- **12+ AI Provider Presets**: Presets including Ollama, LM Studio, OpenAI, Groq, OpenRouter, DashScope Qwen, Kimi K3, DeepSeek, SiliconFlow, Together AI, Fireworks AI, and Z.ai GLM-5.2.

---

## [0.4.5] - 2026-08-06

### Fixed & Self-Healing Webview IPC Handshake
- **Dynamic API Acquisition (`getVsc()`)**: Replaced static `vsc = getVsc()` initialization with dynamic runtime resolution across all click handlers, dropdown listeners, and send routines to eliminate silent UI drops.
- **Heartbeat Self-Healing Handshake**: Implemented 1000ms periodic `{ type: 'ready' }` retry loop during webview initialization to guarantee state hydration (`selSession`, `history`, `providers`) even under iframe mount latency.
- **Resilient Stream Lock Recovery**: Ensured `streamEl` state resets immediately (`streamEl = null`) if IPC is unavailable during `doSend()`, preventing 12-second UI button blockages.

---

## [0.4.4] - 2026-08-06

### Fixed & Bulletproof IPC Architecture
- **Dual-Layer Redundant IPC Event Delegation**: Added inline `onclick="window.__agPost('...')"` handlers to HTML buttons alongside document-level event delegation.
- **Dynamic API Acquisition (`getVsc`)**: Added `getVsc()` lazy API resolver on client script execution and exposed `window.__agPost` and `window.__agSend` globally.
- **Visual Connection Error Diagnostics**: Added `#agWebviewStatus` banner to render immediate actionable error messages if VS Code API is ever disconnected.
- **Unrestricted CSP Policy**: Expanded CSP policy header to permit `script-src 'unsafe-inline' 'unsafe-eval'` to guarantee zero CSP script blocks in VS Code / Antigravity IDE.

---

## [0.4.3] - 2026-08-06

### Fixed & Critical Resolution
- **Eliminated Webview Runtime Syntax Error**: Replaced double-escaped `new RegExp(...)` constructor strings with compile-safe RegExp literals (`/.../g`). Fixed silent runtime `SyntaxError: Invalid escape` in Chromium Webview script that killed `ready` IPC signals and button event listeners.

---

## [0.4.2] - 2026-08-06

### Fixed & Enhanced
- **Failsafe Webview API Singleton**: Implemented `window.__agVscApi` singleton caching pattern to prevent duplicate `acquireVsCodeApi()` exceptions during Webview re-renders and IPC silent drops.
- **Bounded Model Listing (`Promise.race`)**: Enforced a strict 3000ms timeout on provider model queries (`listModels()`), eliminating session select deadlocks when remote AI cloud services experience network latency.
- **Multi-Stage Hydration Retries**: Added scheduled optimistic state updates at 0ms, 300ms, and 1000ms to eliminate Webview mounting race conditions.
- **Stale Stream Auto-Reset**: Added 12-second stale stream indicator reset in `doSend()` to prevent UI button lockups.

---

## [0.4.1] - 2026-08-06

### Fixed & Enhanced
- **Webview UI Syntax Resilience**: Solved root-level script parsing crash in webview template string generator (`getScript()`). Restored 100% IPC responsiveness for Send, Dashboard, Clear, New Session, and Attach File buttons.
- **Central Domain Synchronization**: Promoted Webview IPC resilience invariants and Direct MCP Architecture patterns to the central transversal domain hub (`%AG_DOMAIN_REPO_PATH%`).

---

## [0.4.0] - 2026-08-06

### Added
- **Single Core Architecture & Direct MCP Strategy**:
  - Direct connection to official and open-source MCP servers (`@modelcontextprotocol/sdk`) via `stdio`/`SSE`.
  - Matrix of recommended MCP servers (Filesystem, Git/GitHub, Postgres, Playwright, SQLite, Fetch, Docker, Memory).
  - Embedded AI Gateway layer for native multi-provider routing and token usage tracking.
  - Embedded SynAI sub-agent harness with multi-persona capability (Supervisor, Planner, Code, Review, Security, Database).

### Fixed
- Fixed TypeScript compilation errors (`TS2345`, `TS2353`, `TS2304`, `TS2341`) in `provider-manager.ts`, `session-manager.ts`, `types.ts`, `file-tools.ts`, and `sidebar-webview.ts`.
- Restored Markdown rendering and code block styling in sidebar chat webview.
- Enforced clean metadata footers across all `.md` documentation files according to `[dev]` transversal domain rules.

---

## [0.1.0] - 2026-07-30

### Added
- **Multi-Provider Engine**: Support for Ollama, LM Studio, OpenAI, Groq, OpenRouter, DashScope, Moonshot AI, DeepSeek, SiliconFlow, Together AI, Fireworks AI.
- **Interactive AI Chat (`@ag`)**: Native chat participant and custom sidebar webview panel.
- **Ghost Text Inline Completion**: Real-time Fill-in-the-Middle code suggestions.
- **Embedded MCP Server**: JSON-RPC 2.0 workspace tools and resources server.

---

**Versão:** 0.13.1 | **Última Revisão:** 2026-09-09 08:58:00
