# AG Universal AI — Parecer do Conselho de Arquitetura & Roadmap Estratégico

> **Projeto:** `AG Universal AI` (`ag-universal-ai`)  
> **Escopo:** Auditoria de Arquitetura, Segurança, Engenharia de Streams, Orquestração Agêntica, Interface Webview, Qualidade/DevOps e Visão de Produto.  
> **Diretriz:** Protocolo Transversal `[dev]` & Cognitive Harness (`Checar -> Refazer -> Recontextualizar -> Refazer -> Rechecar -> Aprovar`).

---

## 1. Sumário Executivo & Evolução da Maturidade

A auditoria inicial do Conselho foi realizada na versão `0.6.6` (quando havia 22 testes unitários e falhas pendentes de lint e contenção). Desde então, todas as vulnerabilidades e lacunas apontadas nos ciclos iniciais foram integralmente sanadas até o marco atual **`v0.17.0`**:

- **Motor Multi-Provedor**: **14 provedores nativos** (2 locais + 12 nuvem) e suporte a endpoint customizado, com descoberta ao vivo (`ModelDiscoveryService`), streaming de `tool_calls` (`chatStream`) e auto-healing (`ModelLifecycleManager`).
- **Agent Engine v2 & Superpoderes de Workspace**: **38 ferramentas nativas**, **Custom Tool Forge** (`.ag/tools/*.tool.json`), **Checkpoints CoW persistidos em disco**, streaming no loop agêntico com **`Stop/Abort` real**, **Context Budgeter / Auto-Compactação**, parser JSON/XML balanceado, execução paralela de leituras (`read`), `PlanExecutor` integrado, **MCP bidirecional** e modos **`Ask | Plan | Agent`**.
- **Qualidade & Governança**: **125 testes unitários aprovados (`npm test`)**, ESLint v9 plano com **0 erros**, compilação TypeScript estrita com **0 erros** e **Esteira Anti-Vibe Coding de 6 Camadas** com **0 violações**.

### Scorecard Dimensional Consolidado

| Dimensão Auditada | Nota Inicial (`v0.6.6`) | Status Atual (`v0.16.0`) | Situação Consolidada |
| :--- | :---: | :--- | :--- |
| **1. Arquitetura & Design de Sistemas** | 8.8 | **CONCLUIDO (v0.16.0)** | Single Core limpo, `workspace-path.ts` unificado, `ToolRiskLevel` universal e `MCPServer` sincronizado. |
| **2. Segurança, Zero Trust & Contenção** | 8.4 | **CONCLUIDO (v0.16.0)** | Confinamento em `FileTools`, `EditTools`, `WorkspaceTools`, `TerminalTools` (`cwd`), `CheckpointManager` e `CustomToolForge`. |
| **3. Performance & Engenharia de Streams** | 8.7 | **CONCLUIDO (v0.14.0)** | Streaming híbrido (Node/Web), `<think>` isolado para Reasoners e timeout fail-fast de primeiro token. |
| **4. Orquestração Agêntica & Protocolo MCP** | 8.6 | **CONCLUIDO (v0.16.0)** | Cliente MCP (`stdio` + `SSE`), Servidor MCP sincronizado, 5 personas SynAI, sub-agentes paralelos, LSP, Git e Custom Tool Forge. |
| **5. Frontend Webview & UX/DX** | 9.0 | **CONCLUIDO (v0.16.0)** | Singleton IPC, `Ask | Plan | Agent`, cards Human-in-the-Loop com diff inline e badge de risco, `Desfazer` Auto-Heal e zero emojis. |
| **6. Qualidade, Testabilidade & DevOps** | 7.9 | **EM EVOLUCAO (CI em v1.0)** | `eslint.config.mjs`, `117` testes passando em ~2s, Anti-Vibe 6 Camadas e `prepackage`/`vscode:prepublish`; falta GitHub Actions CI. |
| **7. Visão de Produto & Ecossistema** | 9.2 | **CONSOLIDADO** | Soberania local offline (Ollama/LM Studio) + modelos de fronteira em nuvem + extensibilidade nativa no workspace. |

---

## 2. Matriz Histórica de Vulnerabilidades e Lacunas Sanadas (`v0.6.6` -> `v0.16.0`)

| ID | Componente | Diagnóstico Inicial | Resolução Aplicada |
| :---: | :--- | :--- | :--- |
| **BUG-01** | `package.json` & Lint | `npm run lint` falhava no ESLint v9 por ausência de `eslint.config.mjs`. | Criado `eslint.config.mjs` plano + regras Anti-Vibe (`v0.6.7`, reforçado na `v0.14.0`). |
| **BUG-02** | `package.json` vs Registry | Provedores ausentes no schema do manifesto. | Sincronizados `nvidia` (`v0.6.7`) e `google-gemini` (`v0.14.0`). |
| **SEC-01** | `src/tools/terminal-tools.ts` | `cwd` aceitava caminhos fora da raiz. | Confinamento estrito via `resolveWorkspacePath` e bloqueio de comandos perigosos (`v0.6.7` / `v0.15.0`). |
| **SEC-02** | `src/tools/workspace-tools.ts` | `resolveUri` sem validação de raiz. | Unificado em `src/tools/workspace-path.ts` com proteção multi-root e `.git` (`v0.15.0`). |
| **SEC-03** | `src/chat/participant.ts` | Exposição de `fsPath` absoluto no prompt. | Substituído por caminho relativo via `vscode.workspace.asRelativePath` (`v0.6.7`). |
| **UX-01** | `src/providers/openai-adapter.ts` | `reasoning_content` misturado ao texto final. | Delimitado em `<think>...</think>` com bloco retrátil na UI (`v0.7.0`). |
| **ARC-01** | `src/agent/executor.ts` | `PlanExecutor` instanciado em `src/extension.ts` ainda sem integração ao loop principal. | Integrado ao `AgentEngine v2`, Sidebar `handleAgent` e comando `ag-universal-ai.runAgent` via `executePlan()` (`v0.17.0`). |

---

## 3. Roadmap Estratégico (`v0.6.7` -> `v1.0.0`)

```mermaid
flowchart LR
    A["v0.6.7: Hardening & Lint"] --> B["v0.7.0 - v0.13.2: Reasoner, Swarm, Rules, HITL & Checkpoints"]
    B --> C["v0.14.0 - v0.16.0: Lifecycle, Superpoderes & Custom Tool Forge"]
    C --> D["v0.17.0: Agent Engine v2"]
    D --> E["v1.0.0: Enterprise Polish & CI/CD"]
```

### Fases Concluídas
- **Fase 1 (`v0.6.7`)**: `[CONCLUIDO]` ESLint 9, contenção de caminhos, saneamento de manifestos e conexão do `AgentPlanner` (26 testes).
- **Fase 2 (`v0.7.0`)**: `[CONCLUIDO]` Thinking Blocks retráteis, plano visual e histórico de prompts por setas (28 testes).
- **Fase 3 (`v0.8.0` - `v0.13.2`)**: `[CONCLUIDO]` Transporte remoto MCP SSE, 5 personas SynAI, `WorkspaceIndexer`, `DomainRulesManager` multi-ecossistema, Human-in-the-Loop com diff inline, sub-agentes paralelos, `ModelDiscoveryService` em 3 camadas, filtro `isChatGenerativeModel` e `CheckpointManager` CoW (84 testes).
- **Fase 4 (`v0.14.0` - `v0.16.0`)**: `[CONCLUIDO]`
  - **`v0.14.0`**: Privacidade/CSP estrita, `ModelLifecycleManager` (8 classes de falha, quarentena persistente, `402` downscale 750 tokens, `Auto-Heal + Retry`, botão `Desfazer`, `Audit Models`, Dashboard Health Registry) e Esteira Anti-Vibe 6 Camadas (102 testes).
  - **`v0.15.0`**: Superpoderes de Workspace: resolvedor multi-root `workspace-path.ts`, FS completo (`ag_createDirectory`, `ag_deleteFile`, `ag_moveFile`, `ag_copyFile`, `ag_fileInfo`), grep regex real em até 5.000 arquivos + `ag_findFiles` + `ag_listWorkspaces`, LSP nativo (`ag_findSymbols`, `ag_getDefinition`, `ag_findReferences`, `ag_getHover`), Git somente leitura (`ag_gitStatus`, `ag_gitDiff`, `ag_gitLog`), processos em background no terminal e persistência de Checkpoints em `checkpoints.json` (111 testes).
  - **`v0.16.0`**: `CustomToolForge` (`.ag/tools/*.tool.json` com runtimes `shell`/`http`/`node-script` e hot-reload), meta-tools (`ag_createCustomTool`, `ag_listCustomTools`, `ag_testCustomTool`, `ag_deleteCustomTool`), política universal `ToolRiskLevel` e `AgentMode`, `MCPServer` sincronizado com o `ToolRegistry` e seletor `Ask | Plan | Agent` com badges de risco na Barra Lateral (117 testes).
  - **`v0.17.0`**: **Agent Engine v2** — `OpenAIAdapter.chatStream` + `ProviderManager.chatStreamWithResilience`, botão **`Stop`** com cancelamento real sem quarentena falsa, `ContextBudgeter` (truncamento 70/30 + auto-compactação preservando pares `tool_calls`/`tool`), parser JSON/XML balanceado (`tool-call-parser.ts`), loteamento paralelo de ferramentas nível `read` e integração ativa do `PlanExecutor` (125 testes).

### Próximo Roadmap (`v1.0.0`)
- **`v1.0.0` — Enterprise Polish & Marketplace**:
  - [ ] Telemetria inline de tokens e latência no rodapé das mensagens na Barra Lateral.
  - [ ] Throttle com `requestAnimationFrame` para renderização progressiva de Markdown.
  - [ ] Modularização dos scripts/estilos da Webview e verificação completa do registro `vscode.lm`.
  - [ ] Pipeline CI/CD no GitHub Actions executando `tsc`, `eslint`, testes unitários, `lint:vibe` e empacotamento `.vsix`.

---

**Versão:** 0.17.0 | **Última Revisão:** 2026-11-27 18:32:00
