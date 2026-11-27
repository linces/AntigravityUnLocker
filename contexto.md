# Contexto & Histórico Arquitetural — AG Universal AI

Este documento registra as decisões de arquitetura, convenções operacionais e diretrizes de governança do projeto **AG Universal AI**.

---

## Visão Geral da Arquitetura (Single Core & MCP Bidirecional)

O **AG Universal AI** atua como um motor unificado e assistente de IA multi-provedor para **VS Code** e **Antigravity IDE**.

### Decisões Arquiteturais (SSOT)
1. **Consolidação Single Core**:
   - Todo o processamento (gateway multi-provedor, loop agêntico, checkpoints, regras e servidores MCP) executa localmente dentro do Extension Host, sem daemons externos.

2. **Estratégia MCP Bidirecional**:
   - **Cliente Direto (`stdio` e `SSE`)**: conecta servidores MCP oficiais e da comunidade (Filesystem, Git/GitHub, Postgres, Playwright, SQLite, Fetch, Docker).
   - **Servidor Embarcado Sincronizado**: expõe todas as **38 ferramentas nativas** mais ferramentas customizadas forjadas via `toMCPToolDefinitions(toolRegistry)`.

3. **Gateway de IA & Ciclo de Vida de Modelos (`ModelLifecycleManager`)**:
   - Gerencia **14 provedores nativos** (2 locais: Ollama, LM Studio; 12 nuvem: OpenAI, Groq, OpenRouter, DashScope Qwen, Moonshot Kimi, DeepSeek, SiliconFlow, Together AI, Fireworks AI, NVIDIA NIM, Z.ai GLM e Google Gemini) mais provedor customizado compatível com OpenAI.
   - Executa descoberta ao vivo (`/models`), quarentena/cooldown por classe de erro, downscale defensivo em `402` (`max_tokens: 750`), `Auto-Heal + Retry` transparente com reversão (`Desfazer`) e métricas locais.

4. **SynAI Agents, Agent Engine v2, Superpoderes & Custom Tool Forge**:
   - Orquestra 5 personas (`Supervisor`, `Planner`, `Coder`, `Security`, `Reviewer`), sub-agentes paralelos, modos **`Ask | Plan | Agent`** governados por `ToolRiskLevel` (`read`, `write`, `destructive`, `exec`, `network`), loop streaming com **`Stop/Abort` real**, **Context Budgeter / Auto-Compactação**, parser JSON/XML balanceado, execução paralela de leituras (`read`), `PlanExecutor` ativo, ferramentas multi-root/LSP/Git/background e extensão declarativa via `.ag/tools/*.tool.json` com Checkpoints CoW persistidos em disco (`checkpoints.json`).

---

## Convenções & Governança (`[dev]`)

- **Privacidade & Segurança**: nenhuma chave de API, caminho absoluto local ou PII é exposta no repositório público; segredos residem em `SecretStorage` ou `.env` local (ignorado pelo Git).
- **Documentação Padronizada**: idioma **100% Português (PT-BR)**, sem YAML Frontmatter no `README.md`, sem emojis decorativos e com rodapé limpo de versão/revisão em todos os arquivos `.md`.
- **Esteira Anti-Vibe Coding (6 Camadas)**: ESLint (`npm run lint`), hook `pre-commit` oficial, auditor estático (`npm run lint:vibe`), testes de contrato UI/CSP (`npm test`), gatekeeper em `.agents/AGENTS.md` e hooks `prepackage`/`vscode:prepublish`.

---

## Repositório dos Domínios Transversais (`[dev]`)

> `%AG_DOMAIN_REPO_PATH%` (configurado via `ag-universal-ai.domainRepositoryPath`, mantendo este repositório integralmente subordinado às políticas, skills, templates e hooks canônicos).

---

**Versão:** 0.17.0 | **Última Revisão:** 2026-11-27 18:32:00
