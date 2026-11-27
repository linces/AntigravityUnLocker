/**
 * AG Universal AI — Context Budgeter & Auto-Compaction Engine
 *
 * Enforces deterministic context-window token budgets by truncating oversized tool outputs
 * (preserving 70% head + 30% tail) and compacting older middle turns while keeping
 * assistant tool_calls paired with their corresponding tool result messages.
 */

import type { ChatMessage } from '../providers/types';

export interface ContextBudgetConfig {
  maxContextTokens: number;
  maxToolOutputChars: number;
  keepRecentMessages: number;
}

export interface CompactionResult {
  messages: ChatMessage[];
  compacted: boolean;
  removedCount: number;
  estimatedTokensBefore: number;
  estimatedTokensAfter: number;
}

const DEFAULT_MAX_CONTEXT_TOKENS = 32000;
const DEFAULT_MAX_TOOL_OUTPUT_CHARS = 12000;
const DEFAULT_KEEP_RECENT_MESSAGES = 6;
const MAX_SUMMARY_CHARS = 3000;

/**
 * Estimate token usage for a single chat message.
 */
export function estimateMessageTokens(msg: ChatMessage): number {
  let chars = 0;

  if (typeof msg.content === 'string') {
    chars += msg.content.length;
  } else if (Array.isArray(msg.content)) {
    chars += JSON.stringify(msg.content).length;
  }

  if (msg.tool_calls && msg.tool_calls.length > 0) {
    chars += JSON.stringify(msg.tool_calls).length;
  }

  if (msg.tool_call_id) {
    chars += msg.tool_call_id.length;
  }

  return Math.ceil(chars / 3.8) + 8;
}

/**
 * Estimate total token usage across a conversation message array.
 */
export function estimateConversationTokens(messages: ChatMessage[]): number {
  let total = 0;
  for (const m of messages) {
    total += estimateMessageTokens(m);
  }
  return total;
}

/**
 * Truncate oversized tool output preserving 70% head and 30% tail context.
 */
export function truncateToolOutput(
  output: string,
  maxChars: number = DEFAULT_MAX_TOOL_OUTPUT_CHARS
): { text: string; truncated: boolean } {
  if (!output || maxChars <= 0 || output.length <= maxChars) {
    return { text: output, truncated: false };
  }

  const headLen = Math.max(100, Math.floor(maxChars * 0.7));
  const tailLen = Math.max(50, maxChars - headLen);
  const omitted = output.length - headLen - tailLen;

  const text =
    output.slice(0, headLen) +
    `\n\n... [tool output truncated: omitted ${omitted} of ${output.length} chars; request targeted line ranges or narrower filters] ...\n\n` +
    output.slice(output.length - tailLen);

  return { text, truncated: true };
}

function summarizeEvictedMessages(evicted: ChatMessage[]): string {
  const counts = { assistant: 0, tool: 0, user: 0, system: 0 };
  const highlights: string[] = [];

  for (const m of evicted) {
    if (m.role in counts) {
      counts[m.role as keyof typeof counts]++;
    }
    if (m.tool_calls && m.tool_calls.length > 0) {
      highlights.push(`- assistant called: ${m.tool_calls.map((t) => t.function.name).join(', ')}`);
    } else if (m.role === 'tool' && typeof m.content === 'string') {
      const firstLine = m.content.split(/\r?\n/)[0]?.trim() || '';
      if (firstLine) {
        highlights.push(`- tool output: ${firstLine.slice(0, 120)}`);
      }
    } else if (m.role === 'assistant' && typeof m.content === 'string' && m.content.trim()) {
      highlights.push(`- assistant note: ${m.content.trim().slice(0, 120)}`);
    } else if (m.role === 'user' && typeof m.content === 'string' && m.content.trim()) {
      highlights.push(`- user follow-up: ${m.content.trim().slice(0, 120)}`);
    }
  }

  const header = `[Compacted History — ${evicted.length} earlier message(s) omitted (assistant=${counts.assistant}, tool=${counts.tool}, user=${counts.user})]`;
  const body = highlights.join('\n');
  const combined = body ? `${header}\n${body}` : header;

  if (combined.length > MAX_SUMMARY_CHARS) {
    return combined.slice(0, MAX_SUMMARY_CHARS - 20) + '\n... [summary clipped]';
  }
  return combined;
}

/**
 * Compact older middle turns when estimated conversation tokens exceed 85% of budget,
 * keeping system prompt, original user goal, recent messages, and tool_call/tool pairs intact.
 */
export function compactConversationMessages(
  messages: ChatMessage[],
  config?: Partial<ContextBudgetConfig>
): CompactionResult {
  const maxContextTokens = Math.max(
    1024,
    config?.maxContextTokens ?? DEFAULT_MAX_CONTEXT_TOKENS
  );
  const keepRecent = Math.max(2, config?.keepRecentMessages ?? DEFAULT_KEEP_RECENT_MESSAGES);
  const estimatedTokensBefore = estimateConversationTokens(messages);
  const threshold = Math.floor(maxContextTokens * 0.85);

  if (estimatedTokensBefore <= threshold || messages.length <= keepRecent + 2) {
    return {
      messages,
      compacted: false,
      removedCount: 0,
      estimatedTokensBefore,
      estimatedTokensAfter: estimatedTokensBefore,
    };
  }

  const prefixEnd = messages[1]?.role === 'user' ? 2 : 1;
  let cutIdx = Math.max(prefixEnd, messages.length - keepRecent);

  // Never leave orphan 'tool' messages separated from their owning assistant tool_calls
  while (cutIdx > prefixEnd && messages[cutIdx]?.role === 'tool') {
    cutIdx--;
  }

  if (cutIdx <= prefixEnd) {
    return {
      messages,
      compacted: false,
      removedCount: 0,
      estimatedTokensBefore,
      estimatedTokensAfter: estimatedTokensBefore,
    };
  }

  const evicted = messages.slice(prefixEnd, cutIdx);
  if (evicted.length === 0) {
    return {
      messages,
      compacted: false,
      removedCount: 0,
      estimatedTokensBefore,
      estimatedTokensAfter: estimatedTokensBefore,
    };
  }

  const summaryMessage: ChatMessage = {
    role: 'system',
    content: summarizeEvictedMessages(evicted),
  };

  const compactedMessages = [
    ...messages.slice(0, prefixEnd),
    summaryMessage,
    ...messages.slice(cutIdx),
  ];

  const estimatedTokensAfter = estimateConversationTokens(compactedMessages);

  return {
    messages: compactedMessages,
    compacted: true,
    removedCount: evicted.length,
    estimatedTokensBefore,
    estimatedTokensAfter,
  };
}
