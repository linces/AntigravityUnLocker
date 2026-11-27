# Workspace Rules - Antigravity Universal AI Provider

## 🏛️ DOMAIN [DEV] MANDATE & COGNITIVE HARNESS

This project strictly operates under the **`[dev]` Transversal Domain Rules**:
0. **Irrevocable Subordination to Transversal Domains**:
   - Every repository in the ecosystem is strictly subordinate to the canonical policies, skills, templates, triggers, and hooks hosted in the Transversal Domain Repository (`%AG_DOMAIN_REPO_PATH%`).
   - Local `.agents/` files NEVER duplicate, fork, or override transversal rules; they only bind and enforce the canonical SSOT gates in this workspace.
1. **Primitive Cognitive Harness**:
   `Checar -> Refazer -> Recontextualizar -> Refazer -> Rechecar -> Aprovar`
   - Always verify requirements & dependencies before coding.
   - Re-evaluate macro context (impact on other modules, memory/stream leaks, event emitters).
   - Test mental regression & verify against strict workspace rules before completion.
2. **Zero Stubs / Production Ready**:
   - Never output incomplete code, dummy fallbacks, or TODOs.
3. **Domain Evolution Protocol**:
   - All breakthroughs, architecture patterns, and troubleshooting procedures must be harvested and promoted through the Domain Evolution Engine (`projects_registry.yaml` & domain knowledge/skills).

---

## 🗺️ LOCALIZAÇÃO ABSOLUTA DO REPOSITÓRIO DE DOMÍNIOS TRANSVERSAIS (MANDATO INVIOLÁVEL)

> **REGRA NÚMERO 0 — LEI ABSOLUTA PARA QUALQUER AGENTE / PROMPT / SESSÃO / PROJETO**:
> O repositório central dos domínios de estrutura transversal (`[dev]`, `juridico`, `websites`, `zaptvupt`, `linces`, `intelligence`), scripts DEE (`promote_knowledge.py`, `verify_dee_compliance.py`) e cadastro SSOT de projetos (`projects_registry.yaml`) está **ESTRITAMENTE E INVARIABLEMENTE** localizado em:
>
> `E:\00Dev\agent skills e mais prod`
>
> **NUNCA** procurar em outro caminho, **NUNCA** esquecer esta localização e **SEMPRE** utilizar este diretório raiz para qualquer promoção de conhecimento, consulta de KIs ou execução de scripts do Domain Evolution Engine (DEE).

---

## 🔒 PUBLIC GITHUB REPOSITORY SAFETY & PRIVACY RULE

This repository is **100% PUBLIC on GitHub**.
- **NEVER** expose local file paths, personal usernames, local drive letters, or internal environment PII anywhere in markdown files, source code, comments, or generated outputs.
- All file references must use clean, relative paths (e.g. `./docs/architecture.md`) or generic environment placeholders (e.g. `%LOCALAPPDATA%`, `~/.antigravity`).

---

## 🎨 Mandatory Transversal Anti-Vibe Coding Process (6-Layer Sentinel & Gate Triggers)

Every agent, subagent, and contributor operating in this repository MUST ALWAYS execute the canonical **SoftArena `[dev]` 6-Layer Transversal Anti-Vibe Sentinel System** (SSOT configured via `AG_DOMAIN_REPO_PATH` / `ag-universal-ai.domainRepositoryPath`):

### Canonical Transversal References
- **Policy SSOT**: `policies/dev/blueprint_uiux_anti_vibe_coding.md`
- **Skill SSOT**: `skills/dev/anti_vibe_design_system.md`
- **ESLint Preset SSOT**: `templates/dev/eslint-anti-vibe.config.json`
- **Canonical Auditor**: `scripts/audit_anti_vibe_coding.py --path . --include-ts --strict`
- **Canonical Hook Installer**: `scripts/install_anti_vibe_hook.py --repo <repo>`

### 6-Layer Sentinel Architecture & Active Triggers in This Repo
| Layer | Mechanism | Active Trigger & Implementation |
| :--- | :--- | :--- |
| **Camada 1 — IDE / On-Edit** | ESLint Anti-Vibe rules (`eslint-anti-vibe.config.json`) | Active in `./eslint.config.mjs` (`npm run lint`) — blocks emojis, AI magic icons/jargon, `backdrop-filter: blur`, `background-clip: text`, and violet/indigo LLM hexes inside literals & template strings. |
| **Camada 2 — Git Hook** | Canonical Pre-Commit Sentinel | Installed via `install_anti_vibe_hook.py` in `.git/hooks/pre-commit` — executes Barreira 11 secret/canary guard + `audit_anti_vibe_coding.py --strict` before any commit. |
| **Camada 3 — Static Scan** | Canonical Static Auditor + Privacy Gate | `npm run lint:vibe` (`./scripts/check-vibe.mjs`) — runs privacy/CSP checks and invokes `audit_anti_vibe_coding.py --path . --include-ts --strict` via `AG_DOMAIN_REPO_PATH` / `AG_VIBE_LINTER`. |
| **Camada 4 — Runtime Contract** | Automated UI/Webview Theme & CSP Suite | `./test/anti-vibe-contract.test.ts` (run on every `npm test`) — programmatically validates neutral `rgba(0,0,0,x)` shadows, opaque cards, zero emojis, and strict CSP across `src/ui/*.ts`. |
| **Camada 5 — Gov Gate** | Pre-Flight / Post-Edit & DEE-CCP Discipline | Mandatory manual + automated check before closing **any** turn touching UI/Webview/CSS/HTML (`0` violations). |
| **Camada 6 — Release Gate** | Build & VSIX Pre-Package Gatekeeper | `prepackage` & `vscode:prepublish` hooks in `package.json` automatically run `npm run lint && npm run lint:vibe` before `npm run build` and `vsce package`. |

### 3-Level Enforcement Gates (`Floor` / `Reflex` / `Finish`)
- **Floor Gates (Blocking)**: Zero Unicode emojis, zero colored `box-shadow` glow, zero `backdrop-filter: blur` outside modal overlays, zero `'unsafe-eval'` in CSP.
- **Reflex Gates (AI Cliché Interception)**: Zero `Sparkles`/`Wand2`/AI magic jargon, zero `background-clip: text`, zero multi-color brand gradients, zero cliché `#6366f1`/`#8b5cf6`/`#a855f7` primary palettes.
- **Finish Gates (B2B Polish)**: Opaque surfaces (`--card-bg`, `#18202c`), inline vector SVGs (`viewBox="0 0 24 24"`), explicit CSS transitions, and concise non-redundant copy.

---

## 📜 Mandatory Documentation Policy

### 1. NO YAML Frontmatter on README.md
- **NEVER** add YAML frontmatter blocks (`--- ... ---`) to `README.md`.
- `README.md` must start directly with the main title (`# Title`) and project badges for standard public GitHub rendering.

### 2. Clean Metadata Footer (Version & Timestamp Only)
All `.md` documents must end with the clean metadata footer:
```markdown
---

**Versão:** <X.Y.Z> | **Última Revisão:** <YYYY-MM-DD HH:mm:ss>
```

### 3. Continuous Automatic README Synchronization
Whenever any feature, code adapter, route, backend model, or documentation file is modified or added, `README.md` MUST be updated immediately in the same turn/step.

---

## ⚙️ Protocolo de Release & Correção de Webview (VSIX Deployment Workflow)

### 1. Webview Event Binds & Input Trapping Rule
- Todos os manipuladores de entrada em Webviews do VS Code (especialmente `<textarea>` e botões da toolbar) devem possuir captura direta (`addEventListener` nos elementos específicos com `e.preventDefault()` e `e.stopPropagation()`) para garantir o acionamento na tecla `Enter` (sem `Shift`) e impedir inserção involuntária de quebra de linha.
- O objeto de IPC `acquireVsCodeApi()` deve ser capturado exatamente **uma vez** na inicialização do script e mantido em cache seguro (`window.__agVscApi`) para evitar exceções por re-aquisição no ciclo do Webview.

### 2. Prevenção Absoluta de Colisão de Escape, Backticks e Barras Invertidas em Template Strings (String.fromCharCode Rule)
- NUNCA utilizar barras invertidas literais (`'\\'` ou `\\`) ou crases/backticks literais (`\`\`\`` ou `\``) diretamente dentro de strings ou expressões regulares em template strings TypeScript/JavaScript geradoras de script Webview (`getScript()`).
- O bundler (`esbuild`) e o compilador TS desescapam caracteres especiais na montagem do bundle (ex: `includes('\\')` vira `includes('\')`), gerando `Uncaught SyntaxError: Invalid or unexpected token` / `Unterminated string literal` no navegador do Webview e congelando silenciosamente todo o script (nenhum `addEventListener` roda).
- SEMPRE utilizar:
  - `String.fromCharCode(92)` para barras invertidas (`\`) — ex: `langOrPath.indexOf(String.fromCharCode(92)) >= 0`.
  - `String.fromCharCode(96)` para crases/backticks (`` ` ``) — ex: `new RegExp(String.fromCharCode(96) + ...)`.
  - `String.fromCharCode(10)` para quebras de linha (`\n`).
- Todo script de Webview DEVE injetar um handler `window.onerror` e helpers no topo da IIFE para capturar erros e exibir aviso visual de diagnóstico (`#agWebviewStatus`).

### 3. Adaptador Universal de Streaming (Node vs Web ReadableStream)
- Requisições HTTP streaming (`fetch`) no ambiente Node/Electron do VS Code NUNCA devem assumir apenas `response.body.getReader()`. Devem sempre implementar suporte híbrido a `body.getReader()` e `Symbol.asyncIterator in body` para evitar a exceção `TypeError: response.body.getReader is not a function`.

### 4. Ciclo Obrigatório de Release & Atualização de Extensão (VSIX)
Sempre que uma alteração ou correção em componentes da extensão ou Webview for efetuada:
1. Incrementar a versão no `package.json` (ex: `0.13.2` -> `0.14.0`).
2. Atualizar badges de versão e rodapé de timestamp no `README.md` (`Continuous Automatic README Synchronization`).
3. Executar a esteira de qualidade completa (`npx tsc --noEmit && npm run lint && npm test && npm run lint:vibe`) com 0 erros e 0 violações Anti-Vibe.
4. Executar o build completo (`npm run build`).
5. Empacotar o novo VSIX (`npx @vscode/vsce package --no-dependencies --allow-star-activation`).
6. Reinstalar a extensão com override (`code --install-extension ag-universal-ai-<versao>.vsix --force`).
7. Instruir o recarregamento da janela (`Ctrl+Shift+P` -> `Developer: Reload Window`).

### 5. Protocolo de Aprovação e Commit no Repositório Transversal (DEE-CCP)
- Sempre que houver edição ou promoção de KIs/skills no repositório transversal (`E:\00Dev\agent skills e mais prod`), deve-se executar imediatamente `python scripts/generate_approval_token.py` (ou `python scripts/promote_knowledge.py --manual`) para gerar o token de aprovação (`.git/dee_session_token`), garantindo que o hook de pré-commit do Git aprove a operação sem bloqueios.

---

**Versão:** 0.14.0 | **Última Revisão:** 2026-11-27 17:45:00
