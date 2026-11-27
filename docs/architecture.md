# Documento de Arquitetura — AG Universal AI (SSOT)

## 1. Visão Geral & Princípios

O **AG Universal AI** é uma plataforma unificada e assistente de engenharia por IA de alta performance operando diretamente como extensão nativa no **VS Code** e **Antigravity IDE**.

### Princípios Arquiteturais (`[dev]`)
* **Motor Single Core**: toda a orquestração e execução reside no Extension Host do VS Code, dispensando microsserviços ou daemons externos.
* **Estratégia MCP Bidirecional**: cliente direto via JSON-RPC 2.0 (`stdio` e `SSE`) para servidores externos, aliado a servidor MCP embarcado sincronizado em tempo real com o `ToolRegistry`.
* **Gateway de IA Embarcado**: roteamento multi-provedor (**14 provedores nativos + customizado**), auto-discovery em 3 camadas, ciclo de vida/auto-healing e fallback cruzado.
* **SynAI Agents & Custom Tool Forge**: loop agêntico com 5 personas especializadas (`Supervisor`, `Planner`, `Coder`, `Security`, `Reviewer`), sub-agentes paralelos, **38 ferramentas nativas**, ferramentas declarativas `.ag/tools/*.tool.json` e governança universal por nível de risco (`ToolRiskLevel`).
* **Zero Trust & Privacidade**: chaves armazenadas em `SecretStorage` ou `.env` local (ignorado pelo Git), confinamento estrito ao workspace (`resolveWorkspacePath`), proteção de `.git` e zero vazamento de caminhos locais em código ou documentação.

---

## 2. Diagrama Arquitetural Geral

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│                     AG Universal AI (VS Code Extension Host)                 │
│                                                                              │
│  ┌───────────────────────┐  ┌─────────────────────┐  ┌────────────────────┐ │
│  │ UI & Interação        │  │ Gateway de IA       │  │ Motor Agêntico     │ │
│  │ - Barra Lateral       │  │ - 14 Provedores     │  │ - 5 Personas SynAI │ │
│  │   (Ask | Plan | Agent)│  │ - Auto-Discovery    │  │ - Sub-agentes      │ │
│  │ - Chat Nativo (@ag)   │  │ - ModelLifecycle    │  │ - 38 Ferramentas   │ │
│  │ - Ghost Text (FIM)    │  │   (Auto-Heal/Retry) │  │ - CustomToolForge  │ │
│  │ - QuickPick & Painel  │  │ - Telemetria Local  │  │ - Checkpoints CoW  │ │
│  └───────────┬───────────┘  └──────────┬──────────┘  └─────────┬──────────┘ │
│              │                         │                       │            │
│              └─────────────────────────┼───────────────────────┘            │
│                                        │                                    │
│             ┌──────────────────────────┴──────────────────────────┐         │
│             │   MCP Bidirecional (Cliente stdio/SSE + Servidor)    │         │
│             └──────────────────────────┬──────────────────────────┘         │
└────────────────────────────────────────┼────────────────────────────────────┘
                                         │
         ┌───────────────────────────────┴───────────────────────────────┐
         ▼                                                               ▼
┌─────────────────────────────────────────┐   ┌──────────────────────────────────┐
│ Servidores MCP Externos (Direto)        │   │ Clientes de IA (Local & Nuvem)   │
│ ─────────────────────────────────────── │   │ ──────────────────────────────── │
│ • Filesystem, Git e GitHub              │   │ • Ollama / LM Studio (Local)     │
│ • PostgreSQL / MySQL / SQLite           │   │ • OpenAI / Gemini / Groq         │
│ • Playwright (Automação & E2E)          │   │ • OpenRouter / DeepSeek / Qwen   │
│ • Fetch, Memory e Docker                │   │ • NVIDIA NIM / Together / Z.ai   │
└─────────────────────────────────────────┘   └──────────────────────────────────┘
```

---

## 3. Matriz de Servidores MCP Oficiais / Open-Source

Integração direta via `stdio` ou `SSE` sem necessidade de servidores intermediários:

| Categoria | Servidor MCP | Protocolo | Utilidade Principal |
| :--- | :--- | :---: | :--- |
| **Filesystem** | `@modelcontextprotocol/server-filesystem` | `stdio` | Acesso seguro e delimitado a diretórios adicionais |
| **Git & Versionamento** | `@modelcontextprotocol/server-github` / `git-mcp` | `stdio` | Leitura de repositórios, commits, PRs e histórico |
| **Banco de Dados** | `@modelcontextprotocol/server-postgres` | `stdio` | Inspeção de schemas e execução controlada de queries |
| **Navegação & E2E** | `@modelcontextprotocol/server-playwright` | `stdio` | Automação de browser, screenshots e verificação visual |
| **Banco Leve / Cache** | `@modelcontextprotocol/server-sqlite` / `server-memory` | `stdio` | Memória persistente de sessões e grafos |
| **Requisições Web** | `@modelcontextprotocol/server-fetch` | `stdio` | Consumo de documentação técnica e APIs REST |
| **Containers & DevOps** | `docker-mcp` / `k8s-mcp` | `stdio` | Inspeção de containers, logs e estado de serviços |

---

## 4. Camadas e Componentes Internos

### 4.1 Camada de Interface & Workspace (`src/ui/`, `src/chat/`)
- **Barra Lateral Webview (`src/ui/sidebar-webview.ts`)**: interface reativa com CSP estrita (sem `unsafe-eval`), seletor segmentado de modos **`Ask | Plan | Agent`**, histórico navegável por `ArrowUp`/`ArrowDown`, blocos retráteis de raciocínio (`<details class="think-box">`), seletor de personas SynAI, anexos e colagem de imagens (`Ctrl+V`), badge de regras (`Rules`) e ferramentas customizadas (`Tools`), além de cards de aprovação com nível de risco e banner `Auto-Heal` com ação `Desfazer`.
- **Chat Nativo (`src/chat/session-manager.ts`)**: integração com `@ag` e persistência de sessões no `workspaceState`.

### 4.2 Camada Gateway de IA Embarcado (`src/providers/`, `src/mcp/client.ts`)
- **Provider Manager (`src/providers/provider-manager.ts`)**: gerencia conexões e chaves de **14 provedores nativos** (Ollama, LM Studio, OpenAI, Groq, OpenRouter, DashScope Qwen, Moonshot Kimi, DeepSeek, SiliconFlow, Together AI, Fireworks AI, NVIDIA NIM, Z.ai GLM e Google Gemini) mais provedor customizado compatível com OpenAI.
- **Auto-Heal & Fallback Cruzado**: alternância automática por falhas transitórias, créditos (`402` -> downscale `max_tokens: 750`), descontinuação (`404/410`) ou rate limit (`429/503`).
- **Cliente MCP Direto (`src/mcp/client.ts`)**: conexão híbrida JSON-RPC 2.0 via `stdio` e `SSE` remoto com headers customizados.

### 4.3 Camada Agêntica SynAI & Delegação Swarm (`src/agent/`)
- **Agent Engine (`src/agent/engine.ts`)**: loop iterativo ferramenta-observação com fallback JSON para modelos sem function calling nativo, Self-Correction Harness e checagem universal de risco (`evaluateToolPolicy`).
- **Subagent Manager (`src/agent/subagent-manager.ts`)**: delegação isolada (`ag_delegateTask`) e paralela (`ag_delegateParallelTasks` via `Promise.allSettled`) com limite configurável de profundidade (`agent.maxSubagentDepth`).
- **Multi-Persona Swarm (`src/agent/personas.ts`)**: catálogo com `Supervisor`, `Planner`, `Coder`, `Security` e `Reviewer`.
- **Workspace Indexer (`src/agent/workspace-indexer.ts`)**: mapeamento token-eficiente do projeto (`ag_workspaceDigest`) com suporte single-root e multi-root.
- **Agent Planner (`src/agent/planner.ts`)**: decomposição estruturada de metas no modo `Agent` e inspeção segura no modo `Plan`.

### 4.4 Motor Universal de Regras & Domínios (`src/domains/domain-rules-manager.ts`)
- Auto-descoberta e precedência determinística entre `.agents/AGENTS.md` (100), `.cursor/rules/*.mdc` (90), `.windsurf` (80), `.github/copilot-instructions.md` (70), `CLAUDE.md` (65) e repositório transversal (60), com avaliação de `globs` pelo arquivo ativo e exposição via `ag_getWorkspaceRules` e `/rules`.

### 4.5 Aprovação Human-in-the-Loop & Pré-visualização de Diff (`src/agent/approval.ts`, `src/ui/diff-provider.ts`)
- Simulação de diff em memória sem alterar o disco (`previewReplace`, `previewMultiReplace`, `previewWriteFile`, `previewDeleteFile`, `previewCreateCustomTool`).
- Inspeção lado a lado via esquema virtual `ag-diff://` e feedback reflexivo ao modelo quando uma ação é pulada.

### 4.6 Auto-Descoberta de Modelos em Tempo Real (`src/providers/model-discovery.ts`)
- Consulta ao vivo aos endpoints `/models` e `/v1/models` com 3 níveis de cache (`RAM` 30 min, `globalState` persistente e preset seguro), coalesce de requisições concorrentes e filtragem estrita de modelos generativos de chat (`isChatGenerativeModel`).

### 4.7 Checkpoints & Time-Travel Rollback (`src/agent/checkpoint-manager.ts`)
- Snapshots **Copy-on-Write (CoW)** idempotentes capturados antes da primeira mutação (incluindo exclusão recursiva de subárvores), persistidos de forma limitada em `checkpoints.json` dentro de `context.storageUri` para sobreviver a recarregamentos do VS Code e reverter criações, edições ou exclusões.

### 4.8 Ciclo de Vida, Sondagem & Auto-Healing (`src/providers/model-lifecycle.ts`)
- Classificador em 8 categorias (`retired`, `billing`, `quota`, `rate_limit`, `auth`, `timeout`, `network`, `unknown`), quarentena persistente, reconciliação periódica com catálogos vivos, ranqueamento de substitutos, micro-probe de 1 token e comando `AG AI: Audit & Heal Models`.

### 4.9 Superpoderes de Workspace (`src/tools/`)
- **Resolvedor Multi-Root (`src/tools/workspace-path.ts`)**: unifica endereçamento relativo, `@pasta/caminho`, prefixo e `workspaceFolder`, protegendo `.git`.
- **Filesystem, Busca, LSP & Git (`file-tools.ts`, `edit-tools.ts`, `workspace-tools.ts`, `lsp-tools.ts`, `git-tools.ts`)**: conjunto completo das **38 ferramentas nativas** incluindo operações de diretórios/arquivos, grep regex real em até 5.000 arquivos, símbolos/definição/referências/hover via LSP nativo e Git somente leitura via `execFile`.
- **Terminal em Background (`src/tools/terminal-tools.ts`)**: execução persistente com buffer circular de 64 KB, leitura incremental (`sinceLastRead`) e encerramento completo de árvore de processos no Windows (`taskkill /T /F` antes de `child.kill()`).

### 4.10 Custom Tool Forge, Governança de Risco & Modos (`v0.16.0`)
- **Avaliador de Risco (`src/tools/tool-risk.ts`)**: classifica todas as ferramentas em `read`, `write`, `destructive`, `exec` e `network`, impondo bloqueio automático de escrita/execução nos modos `ask` e `plan`.
- **Custom Tool Forge (`src/tools/custom-tool-forge.ts`)**: manifestos `.ag/tools/*.tool.json` com hot-reload (`shell`, `http`, `node-script`), proteção contra metacaracteres e meta-ferramentas (`ag_createCustomTool`, `ag_listCustomTools`, `ag_testCustomTool`, `ag_deleteCustomTool`).
- **MCP Registry Sync (`src/mcp/server.ts`, `src/mcp/tools.ts`)**: `toMCPToolDefinitions(toolRegistry)` mantém o catálogo `tools/list` sincronizado em tempo real com ferramentas built-in e customizadas.

### 4.11 Agent Engine v2 (`v0.17.0`)
- **Streaming & Cancelamento Real (`openai-adapter.ts`, `provider-manager.ts`, `sidebar-webview.ts`)**: deltas de texto e `<think>` em tempo real no loop agêntico via `chatStreamWithResilience()` com botão **`Stop`** e `AbortSignal` sem falsos positivos de quarentena.
- **Context Budgeter & Parser Balanceado (`context-budgeter.ts`, `tool-call-parser.ts`)**: truncamento `70%/30%`, compactação de turnos preservando integridade de `tool_calls`/`tool`, extração balanceada de JSON aninhado e suporte a tags XML `<tool_call>`/`<invoke>`.
- **Leituras Paralelas & `PlanExecutor` (`engine.ts`, `executor.ts`)**: lotes contíguos de ferramentas nível `read` em paralelo (máx. 6) e execução passo a passo rastreada via `PlanExecutor.executePlan()`.

---

## 5. Diretrizes de Segurança & Telemetria

1. **Política de Exposição Zero**: caminhos locais absolutos e identificadores pessoais nunca são expostos em código-fonte, logs públicos ou documentação.
2. **Armazenamento de Chaves**: segredos mantidos no `SecretStorage` nativo do VS Code.
3. **Telemetria Estritamente Local**: métricas de requisições, latência e uso de tokens permanecem locais para exibição no Painel de Telemetria.

---

**Versão:** 0.17.0 | **Última Revisão:** 2026-11-27 18:32:00
