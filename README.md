# AG Universal AI

<p align="center">
  <img src="https://img.shields.io/badge/Status-Ativo-16a34a?style=for-the-badge&logo=github" alt="Status" />
  <img src="https://img.shields.io/badge/Plataforma-VS%20Code%20%7C%20Antigravity%20IDE-0284c7?style=for-the-badge&logo=visualstudiocode" alt="Plataforma" />
  <img src="https://img.shields.io/badge/Provedores-14%20%2B%20Custom-2563eb?style=for-the-badge&logo=openai" alt="Provedores" />
  <img src="https://img.shields.io/badge/Ferramentas-43%20Nativas-0f766e?style=for-the-badge" alt="Ferramentas" />
  <img src="https://img.shields.io/badge/Testes-144%20aprovados-16a34a?style=for-the-badge&logo=mocha" alt="Testes" />
  <img src="https://img.shields.io/badge/Versao-1.1.0-1d4ed8?style=for-the-badge" alt="Versão" />
  <img src="https://img.shields.io/badge/Licenca-MIT-334155?style=for-the-badge&logo=opensourceinitiative" alt="Licença" />
</p>

Assistente de codificação, gateway de IA multi-provedor e motor agêntico autônomo para **VS Code** e **Antigravity IDE** — operando integralmente em arquitetura **Single Core** no Extension Host, com **14 provedores nativos (+ endpoint customizado)**, **43 ferramentas nativas**, **Custom Tool Forge** (`.ag/tools/`), **Memória Persistente por Projeto** (`.ag/memory/`), **`@mentions` contextuais**, **Inline Edit (`Ctrl+I`) & Quick Fix**, **Checkpoints CoW persistidos em disco**, **Auto-Healing de modelos** e **MCP bidirecional (`stdio` e `SSE`)**.

> [!IMPORTANT]
> **Arquitetura Single Core & Zero Telemetria Externa**: todo o roteamento de modelos, controle de segredos (`SecretStorage`), histórico de sessões, checkpoints e servidores MCP rodam localmente dentro da extensão — sem daemons intermediários ou envio de métricas para terceiros.

---

## Sumário

1. [Arquitetura Single Core](#arquitetura-single-core)
2. [Provedores Suportados (14 Nativos + Customizado)](#provedores-suportados-14-nativos--customizado)
3. [Modos de Execução e Governança de Risco](#modos-de-execução-e-governança-de-risco)
4. [Catálogo de Ferramentas (43 Nativas + Custom Tool Forge)](#catálogo-de-ferramentas-43-nativas--custom-tool-forge)
5. [Principais Recursos](#principais-recursos)
6. [Início Rápido](#início-rápido)
7. [Comandos e Configurações](#comandos-e-configurações)
8. [Documentação Técnica](#documentação-técnica)
9. [Licença](#licença)

---

## Arquitetura Single Core

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│                     AG Universal AI (VS Code Extension Host)                 │
│                                                                              │
│  ┌───────────────────────┐  ┌─────────────────────┐  ┌────────────────────┐ │
│  │ Interface & Interação │  │ Gateway de IA       │  │ Motor Agêntico     │ │
│  │ - Barra Lateral       │  │ - 14 Provedores     │  │ - 5 Personas SynAI │ │
│  │   (Ask | Plan | Agent)│  │ - Auto-Discovery    │  │ - Sub-agentes      │ │
│  │ - Chat Nativo (@ag)   │  │ - ModelLifecycle    │  │ - 38 Ferramentas   │ │
│  │ - Ghost Text (FIM)    │  │   (Auto-Heal/Retry) │  │ - CustomToolForge  │ │
│  │ - Diff Inline         │  │ - Fallback Cruzado  │  │ - Checkpoints CoW  │ │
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
│  Servidores MCP Externos (Direto)       │   │  Modelos Locais & Nuvem          │
│ ─────────────────────────────────────── │   │ ──────────────────────────────── │
│ • Filesystem, Git e GitHub              │   │ • Ollama e LM Studio (Offline)   │
│ • PostgreSQL / SQLite                   │   │ • OpenAI, Gemini, Groq           │
│ • Playwright, Fetch, Memory e Docker    │   │ • OpenRouter, DeepSeek, Qwen, GLM│
└─────────────────────────────────────────┘   └──────────────────────────────────┘
```

---

## Provedores Suportados (14 Nativos + Customizado)

| Provedor | Tipo | Modelo Padrão | Destaques |
| :--- | :--- | :--- | :--- |
| **Ollama** | Local | `qwen2.5-coder:14b` | 100% offline, gratuito, descoberta automática local |
| **LM Studio** | Local | `local-model` | Execução de modelos GGUF locais via endpoint OpenAI |
| **OpenAI** | Nuvem | `gpt-4o` | Família GPT-4o, o1 e o3-mini |
| **Groq** | Nuvem | `openai/gpt-oss-120b` | Inferência ultrarrápida em LPU |
| **OpenRouter** | Nuvem | `qwen/qwen-2.5-coder-32b-instruct` | Roteamento multi-provedor e modelos `:free` |
| **DashScope** | Nuvem | `qwen-max` | Qwen Max, Plus e 2.5 Coder |
| **Moonshot AI** | Nuvem | `moonshot-v1-8k` | Família Kimi e contexto estendido |
| **DeepSeek** | Nuvem | `deepseek-chat` | DeepSeek V3 e modelos Reasoner (R1 com `<think>`) |
| **SiliconFlow** | Nuvem | `Qwen/Qwen2.5-Coder-32B-Instruct` | Hospedagem de alta velocidade para modelos abertos |
| **Together AI** | Nuvem | `Qwen/Qwen2.5-Coder-32B-Instruct` | Modelos open-source e function calling |
| **Fireworks AI** | Nuvem | `accounts/fireworks/models/qwen2p5-coder-32b-instruct` | Baixa latência e chamada de ferramentas |
| **NVIDIA NIM** | Nuvem | `mistralai/mistral-large-2-instruct` | Mistral Large 2, Codestral e Gemma |
| **Z.ai (GLM)** | Nuvem | `glm-5.2` | GLM-5.2 flagship com contexto estendido |
| **Google Gemini** | Nuvem | `gemini-2.5-flash` | Gemini 2.5 Flash e Pro (compatível OpenAI) |
| **Customizado** | Híbrido | Configurável | Qualquer servidor compatível com `v1/chat/completions` |

---

## Modos de Execução e Governança de Risco

A Barra Lateral possui seletor segmentado com **3 modos distintos**, controlados pelo avaliador universal de risco (`src/tools/tool-risk.ts`):

| Modo | Finalidade | Ferramentas Permitidas | Checkpoints CoW |
| :--- | :--- | :--- | :--- |
| **Ask** | Perguntas e respostas diretas, revisão de trechos e slash commands (`/explain`, `/rules`, `/tools`) | Sem escrita no disco ou execução autônoma | Não aplicável |
| **Plan** | Inspeção real do código e desenho de plano passo a passo | Somente ferramentas de nível `read` (FS, busca, LSP, Git read-only). Mutações recebem `[Policy Blocked]` | Não cria |
| **Agent** | Execução autônoma completa de tarefas no workspace | Todas as 38 ferramentas nativas, sub-agentes e ferramentas customizadas | Criado automaticamente a cada execução |

### Classificação Universal (`ToolRiskLevel`) e Políticas de Aprovação

| Nível de Risco | Escopo | `interactive` | `auto-edit` | `always` |
| :--- | :--- | :--- | :--- | :--- |
| **`read`** | Leitura de arquivos, busca, LSP, Git read-only, listagem | Automático (`alwaysApproveReadOnly`) | Automático (`alwaysApproveReadOnly`) | Automático |
| **`write`** | Criação/edição de arquivos, diretórios, `move`/`copy`, criar ferramenta customizada | Solicita confirmação + Diff | Automático | Automático |
| **`destructive`** | Exclusão (`ag_deleteFile`, `ag_deleteCustomTool`) e rollback | Solicita confirmação + Diff | Solicita confirmação + Diff | Automático |
| **`exec`** | Comandos foreground/background e teste de ferramentas (`ag_testCustomTool`) | Solicita confirmação | Solicita confirmação | Automático |
| **`network`** | Ferramentas HTTP declaradas no Custom Tool Forge | Solicita confirmação | Solicita confirmação | Automático |

---

## Catálogo de Ferramentas (43 Nativas + Custom Tool Forge)

Todas as ferramentas impõem confinamento estrito às raízes do workspace (`src/tools/workspace-path.ts`), com suporte transparente a **multi-root** via `@nome-da-pasta/caminho`, prefixo da pasta ou parâmetro `workspaceFolder`, além de bloqueio de acesso a `.git`.

| Categoria | Quantidade | Ferramentas Disponíveis |
| :--- | :---: | :--- |
| **Arquivos & Edição** | 10 | `ag_readFile`, `ag_writeFile`, `ag_replaceInFile`, `ag_multiReplaceInFile`, `ag_createDirectory`, `ag_deleteFile`, `ag_moveFile`, `ag_copyFile`, `ag_fileInfo`, `ag_listFiles` |
| **Terminal & Processos** | 5 | `ag_runCommand`, `ag_startBackgroundCommand`, `ag_getCommandOutput`, `ag_stopBackgroundCommand`, `ag_listBackgroundCommands` |
| **Busca, Workspace & Regras** | 7 | `ag_searchWorkspace` (regex real em até 5.000 arquivos + linhas de contexto), `ag_findFiles`, `ag_listWorkspaces`, `ag_getSelection`, `ag_getDiagnostics`, `ag_workspaceDigest`, `ag_getWorkspaceRules` |
| **LSP Nativo (VS Code)** | 4 | `ag_findSymbols`, `ag_getDefinition` (sanitiza caminhos externos), `ag_findReferences`, `ag_getHover` |
| **Git Somente Leitura** | 3 | `ag_gitStatus`, `ag_gitDiff` (com proteção contra option injection em `baseRef`), `ag_gitLog` |
| **Sub-agentes & Swarm** | 2 | `ag_delegateTask`, `ag_delegateParallelTasks` (com propagação estrita de cancelamento/`AbortSignal`) |
| **Checkpoints CoW** | 3 | `ag_createCheckpoint`, `ag_rollbackToCheckpoint`, `ag_listCheckpoints` |
| **Memória Persistente (`.ag/memory/`)** | 4 | `ag_saveMemory`, `ag_readMemory`, `ag_listMemory`, `ag_deleteMemory` |
| **Web & Proteção SSRF** | 1 | `ag_webFetch` (consulta HTTP/HTTPS com bloqueio anti-SSRF de IPs privados, loopback e metadata cloud) |
| **Custom Tool Forge** | 4 | `ag_createCustomTool`, `ag_listCustomTools`, `ag_testCustomTool`, `ag_deleteCustomTool` |

### Custom Tool Forge (`.ag/tools/*.tool.json`)

O próprio agente (ou o desenvolvedor) pode criar novas ferramentas reutilizáveis para o workspace com hot-reload automático via `FileSystemWatcher` nos runtimes `shell`, `http` ou `node-script`:

```json
{
  "name": "custom_smoke_test",
  "description": "Executa a suíte de fumaça via Node script com parâmetros tipados",
  "runtime": "node-script",
  "riskLevel": "exec",
  "scriptPath": ".ag/tools/scripts/smoke.js",
  "parameters": {
    "target": {
      "type": "string",
      "description": "Módulo alvo da verificação",
      "required": true
    }
  }
}
```

- **Segurança em tempo de execução**: rejeição de prefixo reservado `ag_*`, bloqueio de comandos shell destrutivos, bloqueio de metacaracteres (`;`, `&&`, `|`, crases, `$()`) na interpolação `{{param}}`, validação de esquema `http://`/`https://` e passagem isolada de argumentos via `AG_TOOL_ARGS` no runtime `node-script`.

---

## Principais Recursos

### Ciclo de Vida de Modelos, Auto-Discovery & Auto-Healing (`ModelLifecycleManager`)
- **Descoberta ao vivo sem mascaramento**: consulta `/models` e `/v1/models` em 3 níveis de cache (RAM 30 min, `globalState` persistente e preset seguro), filtrando modelos não-conversacionais (`isChatGenerativeModel`) sem ressuscitar IDs aposentados.
- **Classificador de falhas em 8 categorias & Quarentena**: diferencia `404/410 Gone` (quarentena de 7 dias), `402 Payment Required` (redução defensiva para `max_tokens: 750` antes de failover), `429/503` (cooldown exponencial `2m -> 10m -> 30m`), `400 tool_use unsupported` (fallback para JSON no prompt) e erros de rede/autenticação.
- **Auto-Heal + Retry Transparente**: Chat, Stream, `AgentEngine`, Planner, `@ag` e Ghost Text migram automaticamente para o melhor substituto vivo ranqueado (por capacidades, família e opção `:free`) e exibem banner com botão **`Desfazer`** na Barra Lateral.

### Human-in-the-Loop, Diff Inline & Checkpoints Persistidos em Disco (`CheckpointManager`)
- **Aprovação antes de mutar o disco**: cards interativos exibem o badge de risco (`READ`, `WRITE`, `DESTRUCTIVE`, `EXEC`, `NETWORK`), botão **`Ver Diff`** lado a lado (`ag-diff://`), **`Aprovar`**, **`Pular`** (injetando o motivo da recusa no loop para replanejamento) e opção **`Sempre nesta sessão`**.
- **Time-Travel Rollback Copy-on-Write**: captura snapshots apenas antes da primeira mutação de cada arquivo, persiste manifestos limitados em `checkpoints.json` no `context.storageUri` para sobreviver a reinicializações e restaura diretórios/arquivos inteiros ou exclui arquivos recém-criados com 1 clique (**`Reverter Tarefa`**).

### Agent Engine v2 (`src/agent/`)
- **Streaming no Loop Agêntico & Stop/Abort Real**: `OpenAIAdapter.chatStream()` e `ProviderManager.chatStreamWithResilience()` transmitem deltas de texto e `<think>` durante a execução agêntica com cancelamento imediato pelo botão **`Stop`** (sem colocar modelos saudáveis em quarentena após interrupção manual).
- **Context Budgeter & Auto-Compactação (`context-budgeter.ts`)**: truncamento de saídas longas preservando 70% início / 30% fim (`truncateToolOutput`) e compactação automática de turnos intermediários acima de 85% do orçamento sem separar `assistant(tool_calls)` de suas respostas `tool`.
- **Parser Balanceado JSON/XML (`tool-call-parser.ts`)**: leitura balanceada por caractere suportando chaves/colchetes aninhados em argumentos de código, além de `<tool_call>{...}</tool_call>` e `<invoke><parameter>`.
- **Leituras Paralelas & `PlanExecutor`**: lotes contíguos de ferramentas nível `read` executam em paralelo (concorrência até 6), mantendo execução sequencial nas etapas mutáveis, e `PlanExecutor.executePlan()` orquestra passos `[PENDING]` -> `[RUNNING]` -> `[DONE]`.

### Multi-Persona Swarm (`SynAI`) & Sub-agentes Paralelos (`SubagentManager`)
- **5 Personas especializadas**: `Supervisor`, `Planner`, `Coder`, `Security` e `Reviewer` selecionáveis na Barra Lateral ou via chips (`@supervisor`, `@coder`, `@security`).
- **Delegação hierárquica e paralela**: `ag_delegateTask` e `ag_delegateParallelTasks` (`Promise.allSettled`) executam missões com histórico isolado, herdando a política de aprovação ativa e respeitando limite configurável de profundidade (`ag-universal-ai.agent.maxSubagentDepth`).

### Motor Universal de Regras (`DomainRulesManager`)
- Auto-descoberta e injeção ponderada por precedência: `.agents/AGENTS.md`, `AGENTS.md`, `.gemini/GEMINI.md`, `.cursorrules`, `.cursor/rules/*.mdc` (com `globs` e `alwaysApply`), `.windsurfrules`, `.github/copilot-instructions.md`, `CLAUDE.md` e repositório transversal (`ag-universal-ai.domainRepositoryPath`).

### Protocolo MCP Bidirecional (`MCPClientManager` & `MCPServer`)
- **Cliente Direto (`stdio` e `SSE`)**: conecta a servidores externos configurados em `.vscode/mcp.json` ou `ag-universal-ai.mcpServers` (com suporte a `headers` customizados para SSE remoto) e registra suas ferramentas dinamicamente.
- **Servidor Embarcado Sincronizado**: `MCPServer` projeta em tempo real (`toMCPToolDefinitions`) todas as 38 ferramentas nativas mais as ferramentas customizadas criadas no Custom Tool Forge via JSON-RPC 2.0 (`tools/list`, `tools/call`, `resources/list`).

| Categoria | Servidor MCP Recomendado | Transporte | Finalidade |
| :--- | :--- | :---: | :--- |
| **Sistema de Arquivos** | `@modelcontextprotocol/server-filesystem` | `stdio` | Acesso delimitado a diretórios externos autorizados |
| **Git & Repositórios** | `@modelcontextprotocol/server-github` | `stdio` | Leitura de repositórios, issues, commits e PRs |
| **Banco de Dados** | `@modelcontextprotocol/server-postgres` / `sqlite` | `stdio` | Inspeção de schemas e consultas SQL |
| **Automação Web** | `@modelcontextprotocol/server-playwright` | `stdio` | Navegação headless, capturas e verificação E2E |
| **Requisições HTTP** | `@modelcontextprotocol/server-fetch` | `stdio` | Consumo de documentações web e APIs REST |

### Chat Multi-Provedor, `@mentions`, Inline Edit (`Ctrl+I`), Telemetria Inline & Anti-Vibe
- **Autocomplete Contextual (`@mentions`) & Memória Persistente**: digite `@file:`, `@folder:`, `@symbol:`, `@git` ou `@problems` na Barra Lateral para inserir referências resolvidas em tempo real; decisões e convenções salvas em `.ag/memory/` (`/memory`, `ag_saveMemory`) são injetadas automaticamente nas sessões.
- **Inline Edit (`Ctrl+I`) & Quick Fix**: alteração cirúrgica de código no editor ativo com pré-visualização diff + snapshot CoW (`AGInlineEditController`), e ações *Corrigir com AG AI* / *Explicar erro com AG AI* (`AGQuickFixProvider`) diretamente nos erros LSP.
- Sessões persistentes em `workspaceState`, arquitetura modular da Sidebar (`sidebar-webview.ts`, `sidebar-styles.ts`, `sidebar-template.ts`, `sidebar-script.ts`), renderização de Markdown throttled via `requestAnimationFrame`, rodapé inline por resposta (modelo, tokens, latência, custo estimado e cópia rápida em Markdown), blocos colapsáveis `<details class="think-box">`, anexos múltiplos e imagens (`Ctrl+V`).
- **TreeView & API Nativa `vscode.lm`**: painel na Activity Bar com saúde dos provedores, servidores MCP conectados e Custom Tools forjadas, além de registro condicional em `vscode.lm.registerLanguageModelChatProvider` e pipeline CI/CD no GitHub Actions (`.github/workflows/ci.yml`).
- **Esteira Sentinela Anti-Vibe (6 Camadas)**: ESLint (`npm run lint`), pre-commit hook oficial (`install_anti_vibe_hook.py` + Barreira 11), scanner estático (`npm run lint:vibe`), testes de contrato de Webview/CSP (`npm test`), gate de governança em `.agents/AGENTS.md` e `prepackage`/`vscode:prepublish` com build minificado (`npm run build:prod`).

---

## Início Rápido

### 1. Compilar, Validar e Empacotar Localmente

```bash
npm install
npx tsc --noEmit && npm run lint && npm test && npm run lint:vibe
npm run build && npm run package
```

Para instalar a extensão `.vsix` gerada no VS Code (Windows PowerShell, evitando colisão com `code.py` no `PATH`):

```powershell
& "$env:LOCALAPPDATA\Programs\Microsoft VS Code\bin\code.cmd" --install-extension ag-universal-ai-1.1.0.vsix --force
```

Depois execute `Ctrl+Shift+P` -> **`Developer: Reload Window`**.

### 2. Configurar um Provedor Local ou em Nuvem
- **Local (Ollama)**: instale o [Ollama](https://ollama.com), baixe um modelo (ex.: `ollama pull qwen2.5-coder:14b`) e selecione **Ollama** na Barra Lateral.
- **Nuvem**: abra `Ctrl+Shift+P`, execute **`AG AI: Set API Key for Provider`** (salvo em `SecretStorage`) ou configure as variáveis locais em um arquivo `.env` ignorado pelo Git.

---

## Comandos e Configurações

### Comandos Principais (`Ctrl+Shift+P`)

| Comando | ID | Função |
| :--- | :--- | :--- |
| **Alternar Provedor / Modelo** | `ag-universal-ai.switchProvider`, `switchModel` | Troca provedor ou modelo ativo com status ao vivo |
| **Auditar & Curar Modelos** | `ag-universal-ai.auditModels` | Verifica modelos aposentados (`GET /models` + micro-probe) e cura ativos |
| **Executar Agente** | `ag-universal-ai.runAgent` | Gera plano de execução e inicia loop agêntico |
| **Recarregar / Listar Custom Tools** | `ag-universal-ai.reloadCustomTools`, `listCustomTools` | Recarrega e lista manifestos `.ag/tools/*.tool.json` |
| **Checkpoints & Rollback** | `createCheckpoint`, `revertCheckpoint`, `listCheckpoints` | Cria, inspeciona e reverte snapshots CoW |
| **Regras & MCP** | `showRules`, `reloadRules`, `reloadMcpServers` | Inspeciona regras descobertas e reconecta servidores MCP |
| **Painel de Telemetria** | `ag-universal-ai.showDashboard` | Abre dashboard com métricas locais e registro de saúde dos modelos |

### Configurações Principais (`ag-universal-ai.*`)

| Chave | Padrão | Descrição |
| :--- | :---: | :--- |
| `activeProvider` / `activeModel` | `ollama-local` | Provedor e modelo padrão ativos |
| `fallbackProviders` | `[]` | Lista ordenada de provedores de fallback |
| `agent.defaultMode` | `ask` | Modo inicial da Barra Lateral (`ask`, `plan`, `agent`) |
| `agent.approvalPolicy` | `interactive` | Política de aprovação (`interactive`, `auto-edit`, `always`) |
| `agent.alwaysApproveReadOnly` | `true` | Auto-aprova ferramentas somente leitura |
| `agent.maxSubagentDepth` | `2` | Profundidade máxima de delegação entre sub-agentes |
| `agent.maxIterations` | `15` | Limite máximo de iterações por execução do agente (`1-50`) |
| `agent.maxContextTokens` | `32000` | Orçamento de tokens para disparar auto-compactação do histórico |
| `agent.enableParallelReadTools` | `true` | Executa chamadas contíguas de leitura (`read`) em paralelo |
| `modelLifecycle.onDeprecated` | `auto-heal-retry` | Comportamento ao detectar modelo obsoleto (`auto-heal-retry`, `fallback-only`, `prompt-user`) |
| `modelLifecycle.autoCheckIntervalMinutes` | `60` | Intervalo (min) da reconciliação gratuita `/models` em background |
| `domainRepositoryPath` / `enableDomainRules` | `""` / `true` | Integração com repositório central de domínios transversais |
| `mcpServers` | `{}` | Servidores MCP externos (`stdio` ou `sse`) |

---

## Documentação Técnica

- **Blueprint de Arquitetura (SSOT)**: [./docs/architecture.md](./docs/architecture.md)
- **Provedores Suportados & MCP Direto**: [./docs/providers.md](./docs/providers.md)
- **Resolução de Problemas & Pós-Morte de Incidentes**: [./docs/troubleshooting.md](./docs/troubleshooting.md)
- **Auditoria Técnica & Roadmap Canônico (`v0.17.1` / `v1.0.0` / `v1.1.0+`)**: [./PROJECT_ANALYSIS.md](./PROJECT_ANALYSIS.md)
- **Histórico de Versões**: [./CHANGELOG.md](./CHANGELOG.md)

---

## Licença

Distribuído sob a licença **MIT**. Consulte o arquivo [./LICENSE](./LICENSE) para detalhes completos.

---

**Versão:** 1.1.0 | **Última Revisão:** 2026-11-27 19:07:00
