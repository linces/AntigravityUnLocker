# AG Universal AI — Parecer do Conselho de Arquitetura & Roadmap Canônico

> **Projeto:** `AG Universal AI` (`ag-universal-ai`)  
> **Escopo:** Auditoria de Arquitetura, Segurança, Engenharia de Streams, Orquestração Agêntica, Interface Webview, Qualidade/DevOps e Roadmap de Produto.  
> **Diretriz:** Protocolo Transversal `[dev]` & Cognitive Harness (`Checar -> Refazer -> Recontextualizar -> Refazer -> Rechecar -> Aprovar`).

---

## 1. Sumário Executivo & Evolução da Maturidade

A auditoria inicial do Conselho foi realizada na versão `0.6.6` (quando havia 22 testes unitários e falhas pendentes de lint e contenção). Desde então, todas as vulnerabilidades e lacunas apontadas nos ciclos iniciais foram integralmente sanadas até o marco atual **`v0.17.0`**:

- **Motor Multi-Provedor**: **14 provedores nativos** (2 locais + 12 nuvem) e suporte a endpoint customizado, com descoberta ao vivo (`ModelDiscoveryService`), streaming de `tool_calls` (`chatStream` / `chatStreamWithResilience`) e auto-healing (`ModelLifecycleManager`).
- **Agent Engine v2 & Superpoderes de Workspace**: **43 ferramentas nativas** com confinamento multi-root (`workspace-path.ts`), `ag_webFetch` com guarda anti-SSRF, **Custom Tool Forge** (`.ag/tools/*.tool.json`), **Memória Persistente por Projeto** (`.ag/memory/`), **`@mentions` contextuais**, **Inline Edit (`Ctrl+I`) & Quick Fix**, **Checkpoints CoW persistidos em disco**, streaming no loop agêntico com **`Stop/Abort` real** e propagação em sub-agentes, **Context Budgeter / Auto-Compactação**, parser JSON/XML balanceado, execução paralela de leituras (`read`), `PlanExecutor` integrado, **MCP bidirecional** e modos **`Ask | Plan | Agent`**.
- **Qualidade & Governança**: **144 testes unitários aprovados (`npm test`)**, ESLint v9 plano com **0 erros**, compilação TypeScript estrita com **0 erros** e **Esteira Anti-Vibe Coding de 6 Camadas** com **0 violações**.

### Scorecard Dimensional Consolidado

| Dimensão Auditada | Nota Inicial (`v0.6.6`) | Status Atual (`v1.1.0`) | Situação Consolidada |
| :--- | :---: | :--- | :--- |
| **1. Arquitetura & Design de Sistemas** | 8.8 | **CONCLUIDO (v1.1.0)** | Single Core limpo, `workspace-path.ts` unificado, `ToolRiskLevel` universal, `MCPServer` sincronizado e Sidebar modularizada. |
| **2. Segurança, Zero Trust & Contenção** | 8.4 | **CONCLUIDO (v1.1.0)** | Confinamento em Workspace/Terminal/Checkpoint/Forge + guarda anti-SSRF (`ag_webFetch` e `CustomToolForge` HTTP) e `taskkill /T /F`. |
| **3. Performance & Engenharia de Streams** | 8.7 | **CONCLUIDO (v1.1.0)** | Streaming híbrido, `<think>` isolado, `ContextBudgeter`, `chatStreamWithResilience`, flag `isStreaming` explícita e throttle `requestAnimationFrame`. |
| **4. Orquestração Agêntica & Protocolo MCP** | 8.6 | **CONCLUIDO (v1.1.0)** | Agent Engine v2, 43 ferramentas, Memória Persistente (`.ag/memory/`), propagação de cancelamento em `SubagentManager`, checkpoint único no `PlanExecutor`, MCP e `vscode.lm`. |
| **5. Frontend Webview & UX/DX** | 9.0 | **CONCLUIDO (v1.1.0)** | `Ask \| Plan \| Agent`, `@mentions` autocomplete, Inline Edit (`Ctrl+I`), Quick Fix LSP, telemetria inline, cópia Markdown e TreeView enriquecida. |
| **6. Qualidade, Testabilidade & DevOps** | 7.9 | **CONCLUIDO (v1.1.0)** | `eslint.config.mjs`, **`144` testes passando em ~2s**, Anti-Vibe 6 Camadas, `.vscodeignore` enxuto + `build:prod` e `.github/workflows/ci.yml`. |
| **7. Visão de Produto & Ecossistema** | 9.2 | **CONSOLIDADO** | Soberania local offline + fronteira em nuvem + paridade com editores AI de primeira linha. |

---

## 2. Matriz Histórica de Vulnerabilidades e Lacunas Sanadas (`v0.6.6` -> `v0.17.0`)

| ID | Componente | Diagnóstico Inicial | Resolução Aplicada |
| :---: | :--- | :--- | :--- |
| **BUG-01** | `package.json` & Lint | `npm run lint` falhava no ESLint v9 por ausência de `eslint.config.mjs`. | Criado `eslint.config.mjs` plano + regras Anti-Vibe (`v0.6.7`, reforçado na `v0.14.0`). |
| **BUG-02** | `package.json` vs Registry | Provedores ausentes no schema do manifesto. | Sincronizados `nvidia` (`v0.6.7`) e `google-gemini` (`v0.14.0`). |
| **SEC-01** | `./src/tools/terminal-tools.ts` | `cwd` aceitava caminhos fora da raiz. | Confinamento estrito via `resolveWorkspacePath` e bloqueio de comandos perigosos (`v0.6.7` / `v0.15.0`). |
| **SEC-02** | `./src/tools/workspace-tools.ts` | `resolveUri` sem validação de raiz. | Unificado em `./src/tools/workspace-path.ts` com proteção multi-root e `.git` (`v0.15.0`). |
| **SEC-03** | `./src/chat/participant.ts` | Exposição de `fsPath` absoluto no prompt. | Substituído por caminho relativo via `vscode.workspace.asRelativePath` (`v0.6.7`). |
| **UX-01** | `./src/providers/openai-adapter.ts` | `reasoning_content` misturado ao texto final. | Delimitado em `<think>...</think>` com bloco retrátil na UI (`v0.7.0`). |
| **ARC-01** | `./src/agent/executor.ts` | `PlanExecutor` instanciado em `./src/extension.ts` ainda sem integração ao loop principal. | Integrado ao `AgentEngine v2`, Sidebar `handleAgent` e comando `ag-universal-ai.runAgent` via `executePlan()` (`v0.17.0`). |

---

## 3. Auditoria Profunda `v0.17.0` — Bugs Reais & Lacunas Identificadas

Uma auditoria linha a linha sobre o código da `v0.17.0` revelou **10 pontos concretos** (4 de severidade alta e 6 de severidade média) a serem endereçados nas próximas fases:

### Severidade Alta

| ID | Arquivo(s) Afetado(s) | Diagnóstico | Ação Corretiva |
| :---: | :--- | :--- | :--- |
| **AUD-01** | `./src/ui/sidebar-webview.ts` (L349-L374)<br>`./src/ui/diff-provider.ts` (L41-L75) | **"Inspecionar Mudanças" do Checkpoint abre diff vazio**: `inspectCheckpointDiff` chama `diffProvider.showDiff(diffs[0].filePath, diffs[0].currentContent)` (L359 e L369). Como `AGDiffProvider.showDiff` compara o arquivo atual em disco (esquerda) contra `proposedContent` (direita), passar `currentContent` compara o arquivo com ele mesmo. Além disso, `AGDiffProvider` usa apenas `workspaceFolders[0]`, falhando em workspaces multi-root. | Passar `originalContent` (snapshot do checkpoint) ou criar modo checkpoint↔atual dedicado, usando `resolveWorkspacePath` para suportar multi-root. |
| **AUD-02** | `./src/agent/executor.ts` (L157-L206)<br>`./src/agent/engine.ts` (L160-L169)<br>`./src/ui/sidebar-webview.ts` (L851, L2110-L2112) | **Multi-checkpoint fragmentado e sobrescrita do log no `done`**: em `PlanExecutor.executePlan()`, cada etapa invoca `agentEngine.run` com `currentDepth === 0`, criando 1 checkpoint separado por etapa e retornando apenas `lastCheckpointId` (L206) — **"Reverter Tarefa"** desfaz só a última etapa. Além disso, `handleAgent` envia `{ type: 'done', text: result.response }`, fazendo `streamEl.innerHTML = md(finalText)` sobrescrever o log detalhado das ferramentas executadas em tempo real. | Criar **1 único checkpoint raiz** antes de executar o plano (com `skipCheckpoint` ou `checkpointId` compartilhado nas sub-etapas) e preservar o histórico completo do streaming ao encerrar. |
| **AUD-03** | `./src/completion/inline-provider.ts` (L163, L185-L248) | **`AGInlineCompletionProvider` penaliza `AbortError` de digitação e vaza listener**: chama `provider.chat(request)` diretamente (sem `chatWithResilience`) e o `catch` interno (L230-L244) invoca `lifecycleManager.recordFailure(...)` e grava métrica `'error'` inclusive para `AbortError` disparado quando o usuário continua digitando — tornando o check da L246 código morto. L163 também não descarta `token.onCancellationRequested` no `finally`. | Ignorar `AbortError` / `token.isCancellationRequested` antes de chamar `recordFailure` e registrar métrica de erro, descartar o `Disposable` do listener no `finally` e avaliar resiliência via `chatWithResilience`. |
| **AUD-04** | `./src/ui/sidebar-webview.ts` (L1895-L1898) | **Reset prematuro de `streamEl` após `15000 ms`**: após 15s, `doSend()` trata o stream ativo como travado e zera `streamEl`, dessincronizando execuções longas de Agent/Plan ou modelos Reasoner. | Controlar estado explícito de streaming (`isStreaming`) limpo apenas em `done`, `error`, `aborted` ou cancelamento prévio explícito. |

### Severidade Média

| ID | Arquivo(s) Afetado(s) | Diagnóstico | Ação Corretiva |
| :---: | :--- | :--- | :--- |
| **AUD-05** | `./src/lm/chat-provider.ts` (L27-L33)<br>`./package.json` (L41-L46) | **`AGLanguageModelChatProvider.register()` é stub**: o manifesto declara `contributes.languageModelChatProviders`, mas `register()` apenas grava log sem efetivar registro em `vscode.lm.registerLanguageModelChatProvider`. | Implementar registro condicional real na API `vscode.lm` quando disponível no host. |
| **AUD-06** | `./.vscodeignore` (L1-L20)<br>`./esbuild.config.mjs` (L14-L16) | **Pacote `.vsix` inflado (`1,01 MB`) e acúmulo local de builds antigos**: `!dist/**` inclui `./dist/test-bundle.cjs` (~537 KB) e configurações/documentos internos no `.vsix`; `esbuild.config.mjs` mantém `minify: false` em release. | Restringir `.vscodeignore` (excluir `dist/test-bundle.cjs`, configs de lint/build e docs internos), minificar build de release no `esbuild.config.mjs` e remover pacotes `.vsix` obsoletos do ambiente local. |
| **AUD-07** | `./src/mcp/client.ts` (L82-L87, L119-L122, L245-L256, L598-L636) | **`MCPClientManager` — processo órfão Windows, `riskLevel` fixo e single-root**: `MCPServerProcess` executa `spawn` com `shell: true` no Windows, porém `dispose()` chama só `this.process.kill()` sem `taskkill /T /F`; `registerDynamicTool` omite `riskLevel` (assume `'exec'` até para ferramentas de leitura); `clientInfo.version` permanece em `0.6.0`/`0.8.0`; `loadConfigurations()` lê apenas `workspaceFolders[0]`. | Reutilizar helper `taskkill /PID <pid> /T /F` no Windows durante `dispose()`, permitir `riskLevel` configurável, ler `.vscode/mcp.json` em todas as raízes e atualizar `clientInfo.version`. |
| **AUD-08** | `./src/providers/ollama-adapter.ts` (L75-L83) | **`OllamaAdapter.listModels()` não filtra embeddings nem marca reasoners**: ao contrário de `OpenAIAdapter`, não aplica `isChatGenerativeModel()` nem `looksLikeReasoningModel()`. | Aplicar `isChatGenerativeModel()` e `looksLikeReasoningModel()` na listagem de modelos locais Ollama. |
| **AUD-09** | `./src/chat/participant.ts` (L93-L130) | **`@ag` envia `systemPrompt` como `User`, vaza listener e ignora `AgentEngine`**: `systemPrompt` é inserido como `LanguageModelChatMessage.User(...)`, L126 vaza `token.onCancellationRequested`, e faltam `/tools` e integração com `AgentEngine`. | Descartar o listener de cancelamento no `finally`, estruturar o contexto de sistema e integrar `/tools` + `AgentEngine`. |
| **AUD-10** | `./package.json` (L9-L12) | **URL de repositório divergente**: `package.json` aponta para `ag-universal-ai` enquanto o remoto oficial é `AntigravityUnLocker.git`. | Sincronizar `repository.url` com o repositório oficial no GitHub. |

---

## 4. Roadmap Canônico de Execução (`v0.6.7` -> `v1.1.0+`)

```mermaid
flowchart LR
    A["v0.6.7: Hardening e Lint"] --> B["v0.7.0 - v0.13.2: Reasoner, Swarm, Rules, HITL e Checkpoints"]
    B --> C["v0.14.0 - v0.16.0: Lifecycle, Superpoderes e Custom Tool Forge"]
    C --> D["v0.17.0: Agent Engine v2"]
    D --> E["v0.17.1: Bugfixes AUD-01..10 e Regressao"]
    E --> F["v1.0.0: Enterprise Polish, UI Modular e CI/CD"]
    F --> G["v1.1.0+: Paridade Cursor / Windsurf / Antigravity"]
```

### Fases Concluídas (`v0.6.7` -> `v0.17.0`)
- **Fase 1 (`v0.6.7`)**: `[CONCLUIDO]` ESLint 9, contenção de caminhos, saneamento de manifestos e conexão do `AgentPlanner` (26 testes).
- **Fase 2 (`v0.7.0`)**: `[CONCLUIDO]` Thinking Blocks retráteis, plano visual e histórico de prompts por setas (28 testes).
- **Fase 3 (`v0.8.0` - `v0.13.2`)**: `[CONCLUIDO]` Transporte remoto MCP SSE, 5 personas SynAI, `WorkspaceIndexer`, `DomainRulesManager` multi-ecossistema, Human-in-the-Loop com diff inline, sub-agentes paralelos, `ModelDiscoveryService` em 3 camadas, filtro `isChatGenerativeModel` e `CheckpointManager` CoW (84 testes).
- **Fase 4 (`v0.14.0` - `v0.17.0`)**: `[CONCLUIDO]`
  - **`v0.14.0`**: Privacidade/CSP estrita, `ModelLifecycleManager` (8 classes de falha, quarentena persistente, `402` downscale 750 tokens, `Auto-Heal + Retry`, botão `Desfazer`, `Audit Models`, Dashboard Health Registry) e Esteira Anti-Vibe 6 Camadas (102 testes).
  - **`v0.15.0`**: Superpoderes de Workspace: resolvedor multi-root `workspace-path.ts`, FS completo (`ag_createDirectory`, `ag_deleteFile`, `ag_moveFile`, `ag_copyFile`, `ag_fileInfo`), grep regex real em até 5.000 arquivos + `ag_findFiles` + `ag_listWorkspaces`, LSP nativo (`ag_findSymbols`, `ag_getDefinition`, `ag_findReferences`, `ag_getHover`), Git somente leitura (`ag_gitStatus`, `ag_gitDiff`, `ag_gitLog`), processos em background no terminal e persistência de Checkpoints em `checkpoints.json` (111 testes).
  - **`v0.16.0`**: `CustomToolForge` (`.ag/tools/*.tool.json` com runtimes `shell`/`http`/`node-script` e hot-reload), meta-tools (`ag_createCustomTool`, `ag_listCustomTools`, `ag_testCustomTool`, `ag_deleteCustomTool`), política universal `ToolRiskLevel` e `AgentMode`, `MCPServer` sincronizado com o `ToolRegistry` e seletor `Ask | Plan | Agent` com badges de risco na Barra Lateral (117 testes).
  - **`v0.17.0`**: **Agent Engine v2** — `OpenAIAdapter.chatStream` + `ProviderManager.chatStreamWithResilience`, botão **`Stop`** com cancelamento real sem quarentena falsa, `ContextBudgeter` (truncamento 70/30 + auto-compactação preservando pares `tool_calls`/`tool`), parser JSON/XML balanceado (`tool-call-parser.ts`), loteamento paralelo de ferramentas nível `read` e integração ativa do `PlanExecutor` (125 testes).
  - **`v0.17.1`**: **Hardening & Bugfixes Cirúrgicos (`AUD-01`..`04`, `07`..`10`)** — `showCheckpointDiff` real em `AGDiffProvider`, checkpoint raiz único no `PlanExecutor` + preservação do log streaming (`preserveStream`), guarda de `AbortError` e `chatWithResilience` em `AGInlineCompletionProvider`, estado `isStreaming` explícito na Sidebar, cleanup Windows + multi-root + `riskLevel` no `MCPClientManager`, filtro Ollama (`isChatGenerativeModel`/`looksLikeReasoningModel`), `@ag` com `role: 'system'` + `/tools` e alinhamento de `repository.url` (132 testes).
  - **`v1.0.0`**: **Enterprise Polish, Modularização & Marketplace** — Sidebar modular (`sidebar-styles.ts`, `sidebar-template.ts`, `sidebar-script.ts`, `sidebar-webview.ts`), throttle `requestAnimationFrame`, telemetria inline persistida (`MessageTelemetry`) + botão `Copy`, `AGTreeDataProvider` enriquecida (saúde/MCP/Custom Tools/métricas), registro condicional `vscode.lm` (`AUD-05`), `build:prod` minificado + `.vscodeignore` enxuto (`681,36 KB`) (`AUD-06`) e `.github/workflows/ci.yml` (137 testes).
  - **`v1.1.0`**: **Fase C Completa (Paridade Cursor / Windsurf / Antigravity)** — `@mentions` com autocomplete na Sidebar (`@file`, `@folder`, `@symbol`, `@git`, `@problems`), Inline Edit (`Ctrl+I` + `AGDiffProvider`) & `AGQuickFixProvider` (*Corrigir com AG AI* / *Explicar erro com AG AI*), `ag_webFetch` + guarda anti-SSRF universal (inclusive em `CustomToolForge` HTTP), Memória Persistente por Projeto (`.ag/memory/`, `ag_saveMemory`/`read`/`list`/`delete`, `/memory`) e propagação estrita de cancelamento em `SubagentManager` (144 testes).

### Fases Concluídas & Próxima Fronteira

#### Fase A — `v0.17.1`: Hardening & Bugfixes Cirúrgicos `[CONCLUIDO]`
- [x] **AUD-01**: Corrigir `inspectCheckpointDiff` para exibir diff com `originalContent` + suporte multi-root em `AGDiffProvider` (`resolveWorkspacePath`).
- [x] **AUD-02**: Unificar criação de **1 checkpoint raiz** por plano no `PlanExecutor` e evitar que `{ type: 'done' }` apague os logs de execução emitidos em streaming.
- [x] **AUD-03**: Corrigir tratamento de `AbortError` e descarte do listener em `AGInlineCompletionProvider`, protegendo o `ModelLifecycleManager` e as métricas.
- [x] **AUD-04**: Substituir o timeout heurístico de 15s de `streamEl` por estado explícito de streaming.
- [x] **AUD-07 / AUD-08 / AUD-09 / AUD-10**: Portar `taskkill /T /F` e multi-root para `MCPClientManager`; filtrar embeddings/reasoners no `OllamaAdapter`; corrigir `AGChatParticipant` (`@ag`); alinhar `repository.url` no `package.json`.
- [x] **Testes de Regressão**: Cobrir todos os cenários `AUD-01`..`AUD-10` com testes unitários dedicados (`test/bugfix-v0171.test.ts` — `132 passing`).

#### Fase B — `v1.0.0`: Enterprise Polish, Modularização & Marketplace `[CONCLUIDO]`
- [x] **Modularização da Sidebar Webview**: Desmembrar `./src/ui/sidebar-webview.ts` (de 2.284 para 1.159 linhas) em `./src/ui/sidebar-styles.ts`, `./src/ui/sidebar-template.ts`, `./src/ui/sidebar-script.ts` e `./src/ui/sidebar-webview.ts`.
- [x] **Performance de Streaming**: Throttle com `requestAnimationFrame` (`scheduleStreamRender` / `flushStreamRender`) para renderização progressiva de Markdown.
- [x] **Telemetria Inline no Chat**: Rodapé discreto por mensagem (`MessageTelemetry`) com modelo, tokens, latência, custo estimado e botão `Copy` em Markdown.
- [x] **TreeView Enriquecida**: Saúde/quarentena dos provedores, servidores MCP conectados, Custom Tools forjadas (`.ag/tools/`) e métricas em `./src/ui/tree-view.ts`.
- [x] **Registro `vscode.lm` (`AUD-05`)**: Registro condicional real de `AGLanguageModelChatProvider` via `vscode.lm.registerLanguageModelChatProvider`.
- [x] **Empacotamento & CI/CD (`AUD-06`)**: `.vscodeignore` enxuto (9 arquivos, `680,52 KB`), `build:prod` minificado (`336,3 KB`) e `.github/workflows/ci.yml` (`137 passing` testes com `test/enterprise-v100.test.ts`).

#### Fase C — `v1.1.0`: Próxima Fronteira (Paridade Cursor / Windsurf / Antigravity) `[CONCLUIDO]`
- [x] **`@mentions` com Autocomplete na Sidebar**: `@file`, `@symbol`, `@git` (diff/log atual), `@problems` (diagnósticos LSP ativos) e `@folder` (`./src/chat/mention-resolver.ts`).
- [x] **Inline Edit (`Ctrl+I`) & Quick Fix**: Edição direcionada com diff inline direto no editor ativo (`./src/editor/inline-edit.ts`) e `CodeActionProvider` (*"Corrigir com AG AI"* / *"Explicar erro com AG AI"*, `./src/editor/quick-fix-provider.ts`).
- [x] **`ag_webFetch` Nativo + Guarda SSRF**: Ferramenta nativa somente leitura (`./src/tools/web-tools.ts`) com bloqueio de IPs privados, loopback e metadata cloud (`169.254.169.254`), estendendo a guarda SSRF ao runtime `http` do `CustomToolForge`.
- [x] **Memória Persistente & Cancelamento em Sub-agentes**: Persistência por projeto em `.ag/memory/` (`./src/agent/project-memory.ts`) + 4 ferramentas + `/memory`, e propagação completa de `AbortSignal`/`CancellationToken` em `SubagentManager` (`144 passing` testes com `test/frontier-v110.test.ts`).

---

**Versão:** 1.1.0 | **Última Revisão:** 2026-11-27 19:07:00
