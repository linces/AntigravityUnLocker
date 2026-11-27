# Provedores Suportados & MCP Direto — AG Universal AI

## Visão Geral

O **AG Universal AI** oferece suporte nativo a **14 backends de IA** além de provedor **customizado** compatível com o padrão OpenAI API (`v1/chat/completions`), gerenciados pela interface universal `ILLMProvider` com auto-discovery ao vivo (`ModelDiscoveryService`) e auto-healing de modelos (`ModelLifecycleManager`), além de conexão direta a servidores MCP externos via `stdio` e `SSE`.

---

## Provedores Locais (Gratuitos e Offline)

| Provedor | ID | Modelo Padrão | Base URL | Observações |
| :--- | :--- | :--- | :--- | :--- |
| **Ollama** | `ollama-local` | `qwen2.5-coder:14b` | `http://localhost:11434` | Descoberta automática de modelos instalados, 100% offline |
| **LM Studio** | `lmstudio-local` | `local-model` | `http://localhost:1234/v1` | Execução local de modelos GGUF via servidor compatível OpenAI |

---

## Provedores em Nuvem (12 Nativos)

| Provedor | ID | Modelo Padrão | Base URL | Onde Obter a Chave |
| :--- | :--- | :--- | :--- | :--- |
| **OpenAI** | `openai` | `gpt-4o` | `https://api.openai.com/v1` | [platform.openai.com](https://platform.openai.com/api-keys) |
| **Groq** | `groq` | `openai/gpt-oss-120b` | `https://api.groq.com/openai/v1` | [console.groq.com](https://console.groq.com/keys) |
| **OpenRouter** | `openrouter` | `qwen/qwen-2.5-coder-32b-instruct` | `https://openrouter.ai/api/v1` | [openrouter.ai](https://openrouter.ai/settings/keys) |
| **DashScope** | `dashscope-qwen` | `qwen-max` | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` | [dashscope.console.aliyun.com](https://dashscope.console.aliyun.com/apiKey) |
| **Moonshot AI** | `moonshot-kimi` | `moonshot-v1-8k` | `https://api.moonshot.ai/v1` | [platform.moonshot.cn](https://platform.moonshot.cn/console/api-keys) |
| **DeepSeek** | `deepseek` | `deepseek-chat` | `https://api.deepseek.com/v1` | [platform.deepseek.com](https://platform.deepseek.com/api_keys) |
| **SiliconFlow** | `siliconflow` | `Qwen/Qwen2.5-Coder-32B-Instruct` | `https://api.siliconflow.cn/v1` | [cloud.siliconflow.cn](https://cloud.siliconflow.cn/account/ak) |
| **Together AI** | `together-ai` | `Qwen/Qwen2.5-Coder-32B-Instruct` | `https://api.together.xyz/v1` | [together.xyz](https://api.together.xyz/settings/api-keys) |
| **Fireworks AI** | `fireworks-ai` | `accounts/fireworks/models/qwen2p5-coder-32b-instruct` | `https://api.fireworks.ai/inference/v1` | [fireworks.ai](https://fireworks.ai/account/api-keys) |
| **NVIDIA NIM** | `nvidia` | `mistralai/mistral-large-2-instruct` | `https://integrate.api.nvidia.com/v1` | [build.nvidia.com](https://build.nvidia.com) |
| **Z.ai (GLM)** | `zai-glm` | `glm-5.2` | `https://open.bigmodel.cn/api/paas/v4` | [z.ai](https://z.ai/manage-apikey/apikey-list) |
| **Google Gemini** | `google-gemini` | `gemini-2.5-flash` | `https://generativelanguage.googleapis.com/v1beta/openai` | [aistudio.google.com](https://aistudio.google.com/apikey) |

---

## Provedor Customizado

Para conectar a qualquer servidor compatível com OpenAI (vLLM, LocalAI, proxy corporativo, etc.), configure no `settings.json`:

```json
{
  "ag-universal-ai.activeProvider": "custom",
  "ag-universal-ai.customProvider": {
    "baseUrl": "http://seu-servidor-local:8080/v1",
    "model": "nome-do-modelo"
  }
}
```

---

## Descoberta ao Vivo & Ciclo de Vida de Modelos

- **`ModelDiscoveryService`**: consulta `/models` e `/v1/models` em tempo real com 3 níveis de cache (`RAM` 30 min, `globalState` persistente e preset de contingência), coalescendo chamadas paralelas e filtrando apenas modelos generativos conversacionais.
- **`ModelLifecycleManager`**: detecta automaticamente modelos descontinuados (`404`/`410 Gone`), limites de crédito (`402` -> redução defensiva para `max_tokens: 750`), rate limits (`429`/`503`) e incompatibilidade com tool calling nativo, executando auto-heal + retry transparente com opção de reversão (`Desfazer`).

---

## Configuração Direta de MCP (`stdio` e `SSE`)

Os servidores MCP externos podem ser declarados em `.vscode/mcp.json` ou via configuração `ag-universal-ai.mcpServers` (suporta transporte local `stdio` e remoto `SSE` com `headers`):

```json
{
  "ag-universal-ai.mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "."]
    },
    "postgres": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-postgres", "postgresql://localhost/mydb"]
    },
    "remote-docs": {
      "transport": "sse",
      "url": "https://seu-servidor-mcp.exemplo/sse",
      "headers": {
        "Authorization": "Bearer SEU_TOKEN"
      }
    }
  }
}
```

---

## Interface Universal de Provedores (`ILLMProvider`)

```typescript
export interface ILLMProvider {
  readonly id: string;
  readonly name: string;
  readonly config: ProviderConfig;

  chat(request: ChatCompletionRequest): Promise<ChatCompletionResponse>;
  stream(request: ChatCompletionRequest, signal?: AbortSignal): AsyncIterable<string>;
  health(): Promise<HealthStatus>;
  capabilities(): ProviderCapabilities;
  listModels?(): Promise<ModelInfo[]>;
  updateModel?(model: string): void;
}
```

---

**Versão:** 0.16.0 | **Última Revisão:** 2026-11-27 18:25:00
