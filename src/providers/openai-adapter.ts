/**
 * AG Universal AI — OpenAI-Compatible Provider Adapter
 *
 * Universal adapter that works with any OpenAI API-compatible endpoint:
 * OpenAI, Ollama, Groq, OpenRouter, DashScope, Kimi, DeepSeek, LM Studio,
 * vLLM, SiliconFlow, Together AI, Fireworks AI, and more.
 */

import type {
  ILLMProvider,
  ProviderConfig,
  ProviderCapabilities,
  ChatCompletionRequest,
  ChatCompletionResponse,
  StreamChatCallbacks,
  ToolCall,
  UsageInfo,
  HealthStatus,
  ModelInfo,
} from './types';
import { isChatGenerativeModel } from './model-discovery';
import { looksLikeReasoningModel } from './model-lifecycle';

export class OpenAIAdapter implements ILLMProvider {
  public readonly id: string;
  public readonly name: string;
  public readonly config: ProviderConfig;

  private baseUrl: string;
  private apiKey: string;
  private model: string;
  private timeoutMs: number;

  constructor(config: ProviderConfig) {
    this.id = config.id;
    this.name = config.name;
    this.config = config;
    this.baseUrl = config.baseUrl.replace(/\/$/, '');
    this.apiKey = config.apiKey || '';
    this.model = config.model;
    this.timeoutMs = config.timeoutMs || 60000;
  }

  public updateApiKey(apiKey: string): void {
    this.apiKey = apiKey;
    this.config.apiKey = apiKey;
  }

  public updateModel(model: string): void {
    this.model = model;
    this.config.model = model;
  }

  public capabilities(): ProviderCapabilities {
    return {
      supportsStreaming: true,
      supportsTools: true,
      supportsVision: true,
      maxContextTokens: 128000,
    };
  }

  public async chat(request: ChatCompletionRequest): Promise<ChatCompletionResponse> {
    const url = `${this.baseUrl}/chat/completions`;
    const payload = this.buildPayload(request, false);

    let lastError: Error | undefined;
    const maxRetries = 2;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (attempt > 0) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      const abortHandler = () => controller.abort();
      if (request.signal) {
        request.signal.addEventListener('abort', abortHandler);
      }

      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: this.buildHeaders(),
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        if (!response.ok) {
          const errorText = await response.text();
          let formattedError = errorText;
          try {
            const parsedErr = JSON.parse(errorText);
            if (parsedErr?.error?.message) {
              formattedError = parsedErr.error.message;
            }
          } catch {
            // Keep raw text if not JSON
          }
          const isTransient = [429, 502, 503, 504].includes(response.status);
          const err = new Error(`HTTP ${response.status}: ${formattedError}`);
          if (isTransient && attempt < maxRetries) {
            lastError = err;
            continue;
          }
          throw err;
        }

        return (await response.json()) as ChatCompletionResponse;
      } catch (err: unknown) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (request.signal?.aborted) {
          throw lastError;
        }
        if (attempt < maxRetries && lastError.message.includes('fetch failed')) {
          continue;
        }
        throw lastError;
      } finally {
        clearTimeout(timer);
        if (request.signal) {
          request.signal.removeEventListener('abort', abortHandler);
        }
      }
    }

    throw lastError || new Error('Request failed after retries.');
  }

  public async *stream(
    request: ChatCompletionRequest,
    signal?: AbortSignal
  ): AsyncIterable<string> {
    const url = `${this.baseUrl}/chat/completions`;
    const payload = this.buildPayload(request, true);

    const controller = new AbortController();
    let isFirstChunkTimeout = false;
    const FIRST_CHUNK_TIMEOUT_MS = 25000;
    let firstChunkTimer: NodeJS.Timeout | undefined = setTimeout(() => {
      isFirstChunkTimeout = true;
      controller.abort();
    }, FIRST_CHUNK_TIMEOUT_MS);

    const globalTimer = setTimeout(() => controller.abort(), Math.max(this.timeoutMs, 120000));

    const abortHandler = () => controller.abort();
    if (signal) {
      signal.addEventListener('abort', abortHandler);
    }

    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!response.ok || !response.body) {
        let errorText = 'No response body';
        try {
          const rawText = await response.text();
          errorText = rawText;
          try {
            const parsed = JSON.parse(rawText);
            if (parsed?.error?.message) {
              errorText = parsed.error.message;
            }
          } catch {
            // ignore JSON parse error
          }
        } catch {
          // ignore
        }
        throw new Error(`HTTP ${response.status}: ${errorText}`);
      }

      const body = response.body as any;
      let asyncChunks: AsyncIterable<Uint8Array>;

      if (typeof body.getReader === 'function') {
        const r = body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
        reader = r;
        asyncChunks = {
          async *[Symbol.asyncIterator]() {
            while (true) {
              const { done, value } = await r.read();
              if (done) { break; }
              if (value) { yield value; }
            }
          },
        };
      } else if (Symbol.asyncIterator in body) {
        asyncChunks = body as AsyncIterable<Uint8Array>;
      } else {
        throw new Error('Response body is not streamable in this environment.');
      }

      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      let inReasoning = false;

      for await (const chunk of asyncChunks) {
        // Clear first chunk connection timeout once data starts streaming
        if (firstChunkTimer) {
          clearTimeout(firstChunkTimer);
          firstChunkTimer = undefined;
        }

        buffer += decoder.decode(chunk, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed.startsWith('data:')) {
            const dataStr = trimmed.slice(5).trim();
            if (dataStr === '[DONE]') {
              if (inReasoning) {
                yield '\n</think>\n\n';
                inReasoning = false;
              }
              return;
            }
            try {
              const parsed = JSON.parse(dataStr);
              const choice = parsed.choices?.[0];
              if (choice) {
                const delta = choice.delta;
                const content = delta?.content;
                const reasoning = delta?.reasoning_content || delta?.reasoning;
                const text = choice.text;

                if (typeof reasoning === 'string' && reasoning.length > 0) {
                  if (!inReasoning) {
                    yield '<think>\n';
                    inReasoning = true;
                  }
                  yield reasoning;
                } else if (typeof content === 'string' && content.length > 0) {
                  if (inReasoning) {
                    yield '\n</think>\n\n';
                    inReasoning = false;
                  }
                  yield content;
                } else if (typeof text === 'string' && text.length > 0) {
                  if (inReasoning) {
                    yield '\n</think>\n\n';
                    inReasoning = false;
                  }
                  yield text;
                }
              }
            } catch {
              // Skip malformed chunks
            }
          }
        }
      }

      if (inReasoning) {
        yield '\n</think>\n\n';
        inReasoning = false;
      }
    } catch (err: unknown) {
      if (isFirstChunkTimeout) {
        throw new Error(
          `O provedor ${this.name} (${payload.model}) não respondeu nos primeiros 25 segundos (conexão travada ou fila sobrecarregada). Selecione outro modelo no menu abaixo.`
        );
      }
      throw err;
    } finally {
      if (firstChunkTimer) {
        clearTimeout(firstChunkTimer);
      }
      clearTimeout(globalTimer);
      if (signal) {
        signal.removeEventListener('abort', abortHandler);
      }
      if (reader) {
        try {
          reader.releaseLock();
        } catch {
          // ignore
        }
      }
    }
  }

  /**
   * Stream a completion while accumulating text deltas, reasoning deltas, and incremental tool_calls
   * into a unified ChatCompletionResponse (ideal for AgentEngine v2 streaming loops).
   */
  public async chatStream(
    request: ChatCompletionRequest,
    callbacks?: StreamChatCallbacks,
    signal?: AbortSignal
  ): Promise<ChatCompletionResponse> {
    const url = `${this.baseUrl}/chat/completions`;
    const payload = this.buildPayload(request, true);
    const effectiveSignal = signal || request.signal;

    const controller = new AbortController();
    let isFirstChunkTimeout = false;
    const FIRST_CHUNK_TIMEOUT_MS = 25000;
    let firstChunkTimer: NodeJS.Timeout | undefined = setTimeout(() => {
      isFirstChunkTimeout = true;
      controller.abort();
    }, FIRST_CHUNK_TIMEOUT_MS);

    const globalTimer = setTimeout(() => controller.abort(), Math.max(this.timeoutMs, 120000));
    const abortHandler = () => controller.abort();

    if (effectiveSignal) {
      if (effectiveSignal.aborted) {
        controller.abort();
      } else {
        effectiveSignal.addEventListener('abort', abortHandler);
      }
    }

    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (!response.ok || !response.body) {
        let errorText = 'No response body';
        try {
          const rawText = await response.text();
          errorText = rawText;
          try {
            const parsed = JSON.parse(rawText);
            if (parsed?.error?.message) {
              errorText = parsed.error.message;
            }
          } catch {
            // Keep raw error text
          }
        } catch {
          // Ignore body read error
        }
        throw new Error(`HTTP ${response.status}: ${errorText}`);
      }

      const body = response.body as any;
      let asyncChunks: AsyncIterable<Uint8Array>;

      if (typeof body.getReader === 'function') {
        const r = body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
        reader = r;
        asyncChunks = {
          async *[Symbol.asyncIterator]() {
            while (true) {
              const { done, value } = await r.read();
              if (done) { break; }
              if (value) { yield value; }
            }
          },
        };
      } else if (Symbol.asyncIterator in body) {
        asyncChunks = body as AsyncIterable<Uint8Array>;
      } else {
        throw new Error('Response body is not streamable in this environment.');
      }

      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let contentText = '';
      let finishReason: string | null = 'stop';
      let responseId = `stream_${Date.now()}`;
      let responseModel = String(payload.model || this.model);
      let created = Math.floor(Date.now() / 1000);
      let usage: UsageInfo | undefined;
      const toolCallsMap = new Map<number, ToolCall>();

      const processLine = (line: string): void => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) {
          return;
        }
        const dataStr = trimmed.slice(5).trim();
        if (!dataStr || dataStr === '[DONE]') {
          return;
        }

        try {
          const parsed = JSON.parse(dataStr);
          if (parsed.id) { responseId = parsed.id; }
          if (parsed.model) { responseModel = parsed.model; }
          if (typeof parsed.created === 'number') { created = parsed.created; }
          if (parsed.usage) { usage = parsed.usage as UsageInfo; }

          const choice = parsed.choices?.[0];
          if (!choice) {
            return;
          }
          if (choice.finish_reason !== undefined && choice.finish_reason !== null) {
            finishReason = choice.finish_reason;
          }

          const delta = choice.delta || {};
          const reasoning = delta.reasoning_content || delta.reasoning;
          if (typeof reasoning === 'string' && reasoning.length > 0) {
            callbacks?.onReasoningDelta?.(reasoning);
          }

          const deltaContent =
            typeof delta.content === 'string'
              ? delta.content
              : typeof choice.text === 'string'
              ? choice.text
              : undefined;

          if (typeof deltaContent === 'string' && deltaContent.length > 0) {
            contentText += deltaContent;
            callbacks?.onTextDelta?.(deltaContent);
          }

          if (Array.isArray(delta.tool_calls)) {
            for (const tcDelta of delta.tool_calls) {
              const idx = typeof tcDelta.index === 'number' ? tcDelta.index : 0;
              let existing = toolCallsMap.get(idx);
              if (!existing) {
                existing = {
                  id: tcDelta.id || `call_stream_${Date.now()}_${idx}`,
                  type: 'function',
                  function: {
                    name: '',
                    arguments: '',
                  },
                };
                toolCallsMap.set(idx, existing);
              }
              if (tcDelta.id) {
                existing.id = tcDelta.id;
              }
              if (tcDelta.function?.name) {
                existing.function.name += tcDelta.function.name;
              }
              if (tcDelta.function?.arguments) {
                existing.function.arguments += tcDelta.function.arguments;
              }
            }
          }
        } catch {
          // Skip malformed SSE delta chunks
        }
      };

      for await (const chunk of asyncChunks) {
        if (firstChunkTimer) {
          clearTimeout(firstChunkTimer);
          firstChunkTimer = undefined;
        }

        buffer += decoder.decode(chunk, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
          processLine(line);
        }
      }

      if (buffer.trim()) {
        processLine(buffer);
      }

      const toolCalls = Array.from(toolCallsMap.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([, call]) => call)
        .filter((call) => call.function.name.length > 0);

      return {
        id: responseId,
        object: 'chat.completion',
        created,
        model: responseModel,
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: contentText,
              ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
            },
            finish_reason: toolCalls.length > 0 && finishReason === 'stop' ? 'tool_calls' : finishReason,
          },
        ],
        ...(usage ? { usage } : {}),
      };
    } catch (err: unknown) {
      if (isFirstChunkTimeout && !effectiveSignal?.aborted) {
        throw new Error(
          `O provedor ${this.name} (${payload.model}) não respondeu nos primeiros 25 segundos (conexão travada ou fila sobrecarregada). Selecione outro modelo no menu abaixo.`
        );
      }
      throw err;
    } finally {
      if (firstChunkTimer) {
        clearTimeout(firstChunkTimer);
      }
      clearTimeout(globalTimer);
      if (effectiveSignal) {
        effectiveSignal.removeEventListener('abort', abortHandler);
      }
      if (reader) {
        try {
          reader.releaseLock();
        } catch {
          // ignore
        }
      }
    }
  }

  public async health(): Promise<HealthStatus> {
    const start = Date.now();
    // Try multiple endpoints in order of preference
    const endpoints = [
      '/models',           // OpenAI padrão
      '/api/tags',         // Ollama
      '/v1/models',       // Outros compatíveis com OpenAI
    ];
    
    for (const endpoint of endpoints) {
      try {
        const response = await fetch(`${this.baseUrl}${endpoint}`, {
          method: 'GET',
          headers: this.buildHeaders(),
          signal: AbortSignal.timeout(3000),
        });
        
        if (response.ok) {
          return {
            isHealthy: true,
            latencyMs: Date.now() - start,
            lastChecked: new Date(),
          };
        }
      } catch {
        continue; // Tentar próximo endpoint
      }
    }
    
    return {
      isHealthy: false,
      latencyMs: Date.now() - start,
      error: 'Todos os endpoints de health check falharam',
      lastChecked: new Date(),
    };
  }

  public async listModels(): Promise<ModelInfo[]> {
    // Try multiple endpoint patterns — some providers nest differently
    const endpoints = ['/models', '/v1/models'];

    for (const endpoint of endpoints) {
      try {
        const url = `${this.baseUrl}${endpoint}`;
        const response = await fetch(url, {
          method: 'GET',
          headers: this.buildHeaders(),
          signal: AbortSignal.timeout(10000),
        });

        if (!response.ok) { continue; }

        const data = (await response.json()) as {
          data?: Array<{
            id: string;
            name?: string;
            owned_by?: string;
            created?: number;
            object?: string;
            context_length?: number;
            max_context_length?: number;
            context_window?: number;
            max_output_tokens?: number;
            max_tokens?: number;
            top_provider?: { context_length?: number; max_completion_tokens?: number };
            pricing?: { prompt?: string | number; completion?: string | number };
            supported_parameters?: string[];
            architecture?: { modality?: string; input_modalities?: string[] };
          }>;
        };

        if (!data.data || !Array.isArray(data.data) || data.data.length === 0) {
          continue;
        }

        return data.data
          .filter((m) => isChatGenerativeModel(m.id))
          .map((m) => {
            const maxInputTokens =
              m.context_length ||
              m.max_context_length ||
              m.context_window ||
              m.top_provider?.context_length ||
              128000;
            const maxOutputTokens =
              m.top_provider?.max_completion_tokens ||
              m.max_output_tokens ||
              m.max_tokens ||
              4096;

            const promptPrice = m.pricing?.prompt !== undefined ? Number(m.pricing.prompt) : NaN;
            const completionPrice = m.pricing?.completion !== undefined ? Number(m.pricing.completion) : NaN;
            const pricingPromptPer1M = !Number.isNaN(promptPrice) ? Math.round(promptPrice * 1_000_000 * 1000) / 1000 : undefined;
            const pricingCompletionPer1M = !Number.isNaN(completionPrice) ? Math.round(completionPrice * 1_000_000 * 1000) / 1000 : undefined;
            const isFree =
              m.id.toLowerCase() === 'openrouter/free' ||
              m.id.toLowerCase().endsWith(':free') ||
              (pricingPromptPer1M === 0 && pricingCompletionPer1M === 0);

            const supportsTools = Array.isArray(m.supported_parameters)
              ? m.supported_parameters.includes('tools') || m.supported_parameters.includes('tool_choice')
              : this.looksLikeToolCapable(m.id);

            const inputModalities = m.architecture?.input_modalities;
            const modality = m.architecture?.modality || '';
            const supportsVision = Array.isArray(inputModalities)
              ? inputModalities.includes('image')
              : modality.includes('image') || this.looksLikeVisionCapable(m.id);

            return {
              id: m.id,
              name: m.name || m.id,
              vendor: m.owned_by || this.id,
              maxInputTokens,
              maxOutputTokens,
              supportsTools,
              supportsVision,
              supportsReasoning: looksLikeReasoningModel(m.id),
              isFree,
              pricingPromptPer1M,
              pricingCompletionPer1M,
            };
          });
      } catch {
        continue; // Try next endpoint
      }
    }

    // Never mask unreachable /models endpoints as live data
    return [];
  }

  private looksLikeToolCapable(modelId: string): boolean {
    const lower = modelId.toLowerCase();
    // Embedding/audio/image-only models don't support tool calling
    if (lower.includes('embed') || lower.includes('tts') || lower.includes('whisper') ||
        lower.includes('dall-e') || lower.includes('cogview') || lower.includes('moderation')) {
      return false;
    }
    return true;
  }

  private looksLikeVisionCapable(modelId: string): boolean {
    const lower = modelId.toLowerCase();
    return lower.includes('vision') || lower.includes('vl') || lower.includes('llava') ||
           lower.includes('gpt-4o') || lower.includes('gpt-4-turbo') ||
           lower.includes('claude-3') || lower.includes('gemini');
  }

  // ─── Private Helpers ────────────────────────────────────────────────────────

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.apiKey) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    }
    if (this.id === 'openrouter') {
      headers['HTTP-Referer'] = 'https://github.com/linces/AntigravityUnLocker';
      headers['X-Title'] = 'AG Universal AI';
    }
    return headers;
  }

  private buildPayload(
    request: ChatCompletionRequest,
    stream: boolean
  ): Record<string, unknown> {
    const payload: Record<string, unknown> = {
      model: request.model || this.model,
      messages: this.normalizeMessages(request.messages),
      temperature: request.temperature ?? 0.7,
      stream,
      // Default to 4096 tokens if not specified to prevent TensorRT/vLLM deadlocks
      max_tokens: request.max_tokens ?? 4096,
    };
    if (request.top_p !== undefined) {
      payload.top_p = request.top_p;
    }
    if (request.stop) {
      payload.stop = request.stop;
    }
    if (request.tools && request.tools.length > 0) {
      payload.tools = request.tools;
      if (request.tool_choice) {
        payload.tool_choice = request.tool_choice;
      }
    }

    return payload;
  }

  private normalizeMessages(
    messages: Array<any>
  ): Array<Record<string, unknown>> {
    const isVisionSupported = this.isVisionCapable();

    return messages.map((m) => {
      if (Array.isArray(m.content)) {
        if (!isVisionSupported) {
          // Provider/Model does not support vision payload array — flatten to string
          const textPart = m.content.find((c: any) => c && c.type === 'text')?.text || '';
          const imgCount = m.content.filter((c: any) => c && c.type === 'image_url').length;
          const imgNote = imgCount > 0 ? `\n\n[Attached Screenshot/Image (${imgCount} image(s))]` : '';
          return { ...m, content: textPart + imgNote };
        }
      }
      return { ...m };
    });
  }

  private isVisionCapable(): boolean {
    const currentModel = (this.model || '').toLowerCase();
    if (this.id === 'openai') {
      return currentModel.includes('gpt-4') || currentModel.includes('o1') || currentModel.includes('vision');
    }
    if (this.id === 'openrouter') {
      return currentModel.includes('vision') || currentModel.includes('claude-3') || currentModel.includes('gemini') || currentModel.includes('vl');
    }
    return currentModel.includes('vision') || currentModel.includes('vl');
  }
}
