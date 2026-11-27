# Resolução de Problemas & Pós-Morte de Incidentes — Domínio Transversal `[dev]`

---

## Pós-Morte de Incidente 1: Congelamento da UI Webview e Falha de IPC

### Descrição do Problema
Todos os botões da interface Webview (`Send`, `Dashboard`, `New Chat`, `Delete Session`, `Clear`, `Attach File`, `Save Key` e seletores dropdown) deixaram de responder a cliques e envios de formulário.

### Análise de Causa Raiz
1. **Trecho Duplicado no Script Injetado (`getScript()`)**: após o fechamento de uma função em `src/ui/sidebar-webview.ts`, havia código órfão repetido fora de escopo.
2. **Erro de Parsing no Engine Webview**: a execução de `text = esc(text);` no escopo solto lançava `Uncaught ReferenceError: text is not defined`.
3. **Listeners Não Registrados**: a falha interrompia a IIFE antes da aquisição de `acquireVsCodeApi()` e do envio do sinal `{ type: 'ready' }`.

### Solução Aplicada & Prevenção
- **Isolamento Estrito**: todo script de Webview deve permanecer encapsulado em uma única IIFE `(function(){ ... })();` sem código órfão.
- **Captura Global de Erros**: declarar `window.onerror` no topo da IIFE exibindo diagnósticos em `#agWebviewStatus`.
- **Validação Automática**: validar bundle e sintaxe via `npx tsc --noEmit`, `npm run lint` e `npm run build`.

---

## Pós-Morte de Incidente 2: Extensão Marcada como Inválida (`Unable to read package.json`)

### Descrição do Problema
Após instalar um novo `.vsix` via CLI no Windows, o VS Code exibia alerta de extensão inválida informando impossibilidade de ler o `package.json` de uma versão antiga.

### Análise de Causa Raiz
1. **Colisão no `PATH` (`code.py` vs `code.cmd`)**: quando o diretório padrão de biblioteca do Python precede o VS Code no `PATH`, chamar apenas `code --install-extension` executa silenciosamente `code.py` com código 0 sem instalar o pacote.
2. **Registro `.obsolete` Dessincronizado**: manipulações manuais com o VS Code aberto deixam entradas presas em `~/.vscode/extensions/.obsolete`.

### Solução Aplicada & Prevenção
1. **Sempre usar o caminho explícito do binário VS Code CLI**:
   `& "$env:LOCALAPPDATA\Programs\Microsoft VS Code\bin\code.cmd" --install-extension arquivo.vsix --force`
2. **Saneamento de `.obsolete`**: remover entradas obsoletas de `linces.ag-universal-ai-*` em `%USERPROFILE%\.vscode\extensions\.obsolete` e `extensions.json` antes de reinstalar, e sempre finalizar com `Developer: Reload Window`.

---

## Pós-Morte de Incidente 3: Travamento em `Loading sessions...` (Re-aquisição da API)

### Descrição do Problema
A lista de sessões permanecia travada em `Loading sessions...` sem reação de botões na barra lateral.

### Análise de Causa Raiz
1. **Chamada Repetida de `acquireVsCodeApi()`**: invocar `acquireVsCodeApi()` mais de uma vez gera `An API instance for this webview has already been acquired.` e deixava a referência nula.
2. **Bloqueio em `listModels()` Remoto**: requisições lentas sem timeout atrasavam a publicação completa do estado inicial.

### Solução Aplicada & Prevenção
1. **Singleton `window.__agVscApi`**: adquirir `acquireVsCodeApi()` exatamente uma vez no carregamento do iframe.
2. **Hidratação Otimista + Timeout Delimitado**: publicar estado imediato com cache (`0ms`, `300ms`, `1000ms`) antes da consulta remota de modelos com timeout estrito.

---

## Pós-Morte de Incidente 4: Descarte Silencioso de Mensagens IPC (`ready` perdido)

### Descrição do Problema
O painel exibia a UI normalmente, porém cliques e envios não disparavam eventos para o Extension Host.

### Análise de Causa Raiz
A referência da API do VS Code era avaliada uma única vez na inicialização (`var vsc = getVsc()`), permanecendo nula em condições de corrida do iframe.

### Solução Aplicada & Prevenção
1. **Resolução Dinâmica via `getVsc()`**: consultar `window.__agVscApi` dinamicamente em `window.__agPost(...)`.
2. **Heartbeat de Handshake (`ready`)**: reenviar `{ type: 'ready' }` a cada 1000ms (até 10 tentativas) até o recebimento da primeira mensagem `state`.

---

## Pós-Morte de Incidente 5: `Uncaught SyntaxError` por Backticks e Barras Invertidas em Template Strings

### Descrição do Problema
Botões e envio por `Enter` paravam completamente sem erro aparente no painel quando expressões regulares contendo crases (`` ` ``) ou barras invertidas (`\`) eram escritas dentro de template strings TypeScript de `getScript()`.

### Análise de Causa Raiz
Durante o empacotamento via TypeScript/esbuild, sequências escapadas dentro de template strings eram desescapadas ao compor o script cliente, injetando crases ou barras brutas que quebravam o parser JavaScript do Webview.

### Solução Aplicada & Prevenção
- **Regra Obrigatória `String.fromCharCode`**:
  - Usar `String.fromCharCode(92)` para barra invertida (`\`).
  - Usar `String.fromCharCode(96)` para crase (`` ` ``).
  - Usar `String.fromCharCode(10)` para quebra de linha (`\n`).
- Nunca escrever crases ou barras invertidas literais dentro de literais/regexes geradas em `getScript()`.

---

## Pós-Morte de Incidente 6: Adaptador Universal de Streaming (`ReadableStream` Web vs Node)

### Descrição do Problema
Chamadas em streaming para provedores em nuvem falhavam com `TypeError: response.body.getReader is not a function`.

### Análise de Causa Raiz
Dependendo do ambiente Electron/Node, `fetch` pode retornar um `ReadableStream` Web (com `.getReader()`) ou um stream Node `AsyncIterable` (`Symbol.asyncIterator`).

### Solução Aplicada & Prevenção
Implementar consumo híbrido verificando ambos os protocolos no adaptador HTTP:

```typescript
const body = response.body as any;
let asyncChunks: AsyncIterable<Uint8Array>;
if (typeof body.getReader === 'function') {
  const reader = body.getReader();
  asyncChunks = {
    async *[Symbol.asyncIterator]() {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) yield value;
      }
    }
  };
} else if (Symbol.asyncIterator in body) {
  asyncChunks = body;
}
```

---

## Pós-Morte de Incidente 7: Processos Filhos Órfãos no Windows Durante `stopBackgroundCommand` (`v0.15.0`)

### Descrição do Problema
Após encerrar processos em background (`ag_stopBackgroundCommand`), os testes no Mocha passavam (`111 passing`), porém o processo Node permanecia aberto impedindo a saída limpa do runner.

### Análise de Causa Raiz
No Windows, chamar `child.kill('SIGTERM')` no processo pai (`powershell.exe`) antes de executar `taskkill /PID <pid> /T /F` encerrava apenas o shell pai. Como o processo pai não existia mais, o comando `taskkill /T` falhava ao localizar os processos netos (`node.exe`), deixando descritores de `stdout`/`stderr` abertos no event loop do Node.

### Solução Aplicada & Prevenção
1. **Ordem Invertida no Windows**: em `TerminalTools.killChildTree()` e `dispose()`, executar `taskkill /PID <pid> /T /F` **antes** de `child.kill('SIGTERM')`, garantindo o encerramento recursivo de toda a árvore de processos.
2. **Desanexação de Streams**: sempre remover listeners, destruir `child.stdout`/`child.stderr` e invocar `child.unref()` após o encerramento.

---

**Versão:** 0.16.0 | **Última Revisão:** 2026-11-27 18:25:00
