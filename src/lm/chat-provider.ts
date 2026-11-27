/**
 * AG Universal AI — Language Model Chat Provider
 *
 * Implements the VS Code LanguageModelChatProvider interface to register
 * custom AI models in the native model picker. This makes all configured
 * providers available through the standard `vscode.lm.selectChatModels()` API.
 */

import * as vscode from 'vscode';
import type { ProviderManager } from '../providers/provider-manager';
import type { ChatMessage, ToolDefinition } from '../providers/types';

export class AGLanguageModelChatProvider implements vscode.Disposable {
  private disposables: vscode.Disposable[] = [];
  private outputChannel: vscode.OutputChannel;
  private nativeLmRegistered = false;

  constructor(
    private readonly providerManager: ProviderManager,
    outputChannel: vscode.OutputChannel
  ) {
    this.outputChannel = outputChannel;
  }

  public isNativeLmRegistered(): boolean {
    return this.nativeLmRegistered;
  }

  /**
   * Register this provider with VS Code.
   * Integrates with vscode.lm.registerLanguageModelChatProvider when available in the host API.
   */
  public register(): void {
    const lmApi = (vscode as any).lm;
    if (lmApi && typeof lmApi.registerLanguageModelChatProvider === 'function') {
      try {
        const reg = lmApi.registerLanguageModelChatProvider('ag-universal-ai', {
          provideLanguageModelChatInformation: async () => {
            const active = this.providerManager.getActiveProvider();
            if (!active) {
              return [];
            }

            const cached =
              typeof this.providerManager.getCachedModels === 'function'
                ? this.providerManager.getCachedModels(active.id)
                : [];

            const modelMap = new Map<
              string,
              { id: string; name: string; maxInput: number; maxOutput: number; vision: boolean }
            >();
            modelMap.set(active.config.model, {
              id: active.config.model,
              name: `${active.name}: ${active.config.model}`,
              maxInput: 128000,
              maxOutput: 8192,
              vision: false,
            });
            for (const m of cached) {
              if (!modelMap.has(m.id)) {
                modelMap.set(m.id, {
                  id: m.id,
                  name: `${active.name}: ${m.name || m.id}`,
                  maxInput: m.maxInputTokens || 128000,
                  maxOutput: m.maxOutputTokens || 4096,
                  vision: Boolean(m.supportsVision),
                });
              }
            }

            return Array.from(modelMap.values()).map((entry) => ({
              id: entry.id,
              name: entry.name,
              family: active.id,
              version: '1.0.0',
              maxInputTokens: entry.maxInput,
              maxOutputTokens: entry.maxOutput,
              capabilities: {
                toolCalling: true,
                imageInput: entry.vision,
              },
            }));
          },
          provideLanguageModelChatResponse: async (
            model: { id?: string },
            messages: vscode.LanguageModelChatMessage[],
            _options: unknown,
            progress: { report: (part: unknown) => void },
            token: vscode.CancellationToken
          ) => {
            const abortController = new AbortController();
            const cancelSub =
              token && typeof token.onCancellationRequested === 'function'
                ? token.onCancellationRequested(() => abortController.abort())
                : { dispose: () => {} };

            try {
              const stream = await this.sendChatRequest(messages, {
                model: model?.id,
                signal: abortController.signal,
              });
              const TextPartCtor = (vscode as any).LanguageModelTextPart;
              for await (const chunk of stream) {
                if (token?.isCancellationRequested) {
                  break;
                }
                progress.report(TextPartCtor ? new TextPartCtor(chunk) : { value: chunk });
              }
            } finally {
              cancelSub.dispose();
            }
          },
          provideTokenCount: async (_model: unknown, text: string | vscode.LanguageModelChatMessage) => {
            const raw =
              typeof text === 'string'
                ? text
                : JSON.stringify(text || '');
            return Math.ceil(raw.length / 4);
          },
        });

        if (reg && typeof reg.dispose === 'function') {
          this.disposables.push(reg);
        }
        this.nativeLmRegistered = true;
        this.log('Language Model Chat Provider registered with vscode.lm API');
        return;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.log(`vscode.lm registration skipped (${msg}); running in participant fallback mode`);
        return;
      }
    }

    this.log('Language Model Chat Provider active in participant fallback mode (vscode.lm.registerLanguageModelChatProvider unavailable)');
  }

  /**
   * Send a chat request to the active provider and return a streaming response.
   * This is the main method used by chat participants and other consumers.
   */
  public async sendChatRequest(
    messages: vscode.LanguageModelChatMessage[],
    options: {
      systemPrompt?: string;
      model?: string;
      temperature?: number;
      maxTokens?: number;
      tools?: ToolDefinition[];
      signal?: AbortSignal;
    } = {}
  ): Promise<AsyncIterable<string>> {
    const provider = this.providerManager.getActiveProvider();
    if (!provider) {
      throw new Error('No active AI provider. Configure one in AG Universal AI settings.');
    }

    const chatMessages = this.convertMessages(messages);
    if (options.systemPrompt && options.systemPrompt.trim()) {
      chatMessages.unshift({ role: 'system', content: options.systemPrompt });
    }
    const config = vscode.workspace.getConfiguration('ag-universal-ai');

    const request = {
      model: options.model || provider.config.model,
      messages: chatMessages,
      temperature: options.temperature ?? config.get<number>('chat.temperature', 0.7),
      max_tokens: options.maxTokens ?? config.get<number>('chat.maxTokens', 4096),
      tools: options.tools,
      stream: true,
    };

    this.log(`Chat request → ${provider.name} (${request.model}), ${chatMessages.length} messages`);

    const startTime = Date.now();
    const promptChars = chatMessages.reduce((acc, m) => acc + (typeof m.content === 'string' ? m.content.length : 0), 0);
    const promptTokensEst = Math.ceil(promptChars / 4);
    const providerManager = this.providerManager;
    const hasResilience = typeof (providerManager as any).streamWithResilience === 'function';

    async function* streamWrapper() {
      if (hasResilience) {
        for await (const chunk of providerManager.streamWithResilience(request, { signal: options.signal })) {
          yield chunk;
        }
        return;
      }

      let full = '';
      try {
        const stream = provider!.stream(request, options.signal);
        for await (const chunk of stream) {
          full += chunk;
          yield chunk;
        }
        providerManager.recordMetric({
          providerId: provider!.id,
          model: request.model,
          isStream: true,
          promptTokens: promptTokensEst,
          completionTokens: Math.ceil(full.length / 4),
          latencyMs: Date.now() - startTime,
          status: 'success',
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        providerManager.recordMetric({
          providerId: provider!.id,
          model: request.model,
          isStream: true,
          promptTokens: promptTokensEst,
          completionTokens: 0,
          latencyMs: Date.now() - startTime,
          status: 'error',
          errorMessage: msg,
        });
        throw err;
      }
    }

    return streamWrapper();
  }

  /**
   * Send a non-streaming chat request.
   */
  public async sendChatRequestNonStreaming(
    messages: vscode.LanguageModelChatMessage[],
    options: {
      model?: string;
      temperature?: number;
      maxTokens?: number;
      tools?: ToolDefinition[];
    } = {}
  ): Promise<string> {
    const provider = this.providerManager.getActiveProvider();
    if (!provider) {
      throw new Error('No active AI provider. Configure one in AG Universal AI settings.');
    }

    const chatMessages = this.convertMessages(messages);
    const config = vscode.workspace.getConfiguration('ag-universal-ai');

    const request = {
      model: options.model || provider.config.model,
      messages: chatMessages,
      temperature: options.temperature ?? config.get<number>('chat.temperature', 0.7),
      max_tokens: options.maxTokens ?? config.get<number>('chat.maxTokens', 4096),
      tools: options.tools,
      stream: false,
    };

    const startTime = Date.now();
    const promptChars = chatMessages.reduce((acc, m) => acc + (typeof m.content === 'string' ? m.content.length : 0), 0);
    const promptTokensEst = Math.ceil(promptChars / 4);

    try {
      const hasResilience = typeof (this.providerManager as any).chatWithResilience === 'function';
      if (hasResilience) {
        const res = await this.providerManager.chatWithResilience(request);
        return (res.response.choices[0]?.message?.content as string) || '';
      }

      const response = await provider.chat(request);
      const content = (response.choices[0]?.message?.content as string) || '';
      this.providerManager.recordMetric({
        providerId: provider.id,
        model: request.model,
        isStream: false,
        promptTokens: response.usage?.prompt_tokens || promptTokensEst,
        completionTokens: response.usage?.completion_tokens || Math.ceil(content.length / 4),
        latencyMs: Date.now() - startTime,
        status: 'success',
      });
      return content;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.providerManager.recordMetric({
        providerId: provider.id,
        model: request.model,
        isStream: false,
        promptTokens: promptTokensEst,
        completionTokens: 0,
        latencyMs: Date.now() - startTime,
        status: 'error',
        errorMessage: msg,
      });
      throw err;
    }
  }

  // ─── Private Methods ────────────────────────────────────────────────────────

  /**
   * Convert VS Code chat messages to our internal ChatMessage format.
   */
  private convertMessages(messages: vscode.LanguageModelChatMessage[]): ChatMessage[] {
    return messages.map((msg) => {
      let role: ChatMessage['role'];
      switch (msg.role) {
        case vscode.LanguageModelChatMessageRole.User:
          role = 'user';
          break;
        case vscode.LanguageModelChatMessageRole.Assistant:
          role = 'assistant';
          break;
        default:
          role = 'user';
      }

      // Extract text content from message parts
      let content = '';
      for (const part of msg.content) {
        if (part instanceof vscode.LanguageModelTextPart) {
          content += part.value;
        }
      }

      return { role, content };
    });
  }

  private log(message: string): void {
    const timestamp = new Date().toISOString();
    this.outputChannel.appendLine(`[${timestamp}] [LMChatProvider] ${message}`);
  }

  public dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
