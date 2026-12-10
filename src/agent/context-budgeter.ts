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

const DECISION_LINE_RE =
  /(?:decid|decis|aprov|approved|aprovad|combinad|agreed|chosen|escolha|rule|regra|next step|proximo passo|pendenc|pending|todo|etapa|stage|milestone)/i;
const ID_TOKEN_RE = /\b(?:tsk|cmd|mir|ckpt|apr|dec|run)_[a-z0-9_-]{4,}\b|#[0-9]{2,}|https?:\/\/\S+/gi;

function summarizeEvictedMessages(evicted: ChatMessage[]): string {
  const counts = { assistant: 0, tool: 0, user: 0, system: 0 };
  const decisionsAndApprovals: string[] = [];
  const extractedIds = new Set<string>();
  const pendingNotes: string[] = [];
  const toolsCalled: string[] = [];
  const lowSignalNotes: string[] = [];

  for (const m of evicted) {
    if (m.role in counts) {
      counts[m.role as keyof typeof counts]++;
    }

    const rawText =
      typeof m.content === 'string'
        ? m.content
        : Array.isArray(m.content)
        ? m.content.map((p) => p.text || '').join(' ')
        : '';

    const foundIds = rawText.match(ID_TOKEN_RE);
    if (foundIds) {
      for (const idToken of foundIds) {
        extractedIds.add(idToken.slice(0, 120));
      }
    }

    if (m.tool_calls && m.tool_calls.length > 0) {
      toolsCalled.push(`- called: ${m.tool_calls.map((t) => t.function.name).join(', ')}`);
    } else if (m.role === 'tool' && rawText.trim()) {
      const firstLine = rawText.split(/\r?\n/)[0]?.trim() || '';
      if (DECISION_LINE_RE.test(rawText)) {
        decisionsAndApprovals.push(`- tool signal: ${firstLine.slice(0, 140)}`);
      } else if (firstLine) {
        toolsCalled.push(`- tool result: ${firstLine.slice(0, 110)}`);
      }
    } else if ((m.role === 'assistant' || m.role === 'user') && rawText.trim()) {
      const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      let capturedHighSignal = false;
      for (const line of lines) {
        if (/(?:pending|pendenc|proximo|next step|falt|remaining|blocker)/i.test(line)) {
          pendingNotes.push(`- ${m.role}: ${line.slice(0, 160)}`);
          capturedHighSignal = true;
        } else if (DECISION_LINE_RE.test(line)) {
          decisionsAndApprovals.push(`- ${m.role}: ${line.slice(0, 160)}`);
          capturedHighSignal = true;
        }
      }
      if (!capturedHighSignal) {
        lowSignalNotes.push(`- ${m.role} note: ${lines[0].slice(0, 100)}`);
      }
    }
  }

  const header = `[Compacted History — ${evicted.length} earlier message(s) omitted (assistant=${counts.assistant}, tool=${counts.tool}, user=${counts.user})]`;
  const prioritySections: string[] = [header];

  if (decisionsAndApprovals.length > 0) {
    prioritySections.push('Decisions & Approvals:', ...decisionsAndApprovals.slice(0, 12));
  }
  if (pendingNotes.length > 0) {
    prioritySections.push('Pending & Next Steps:', ...pendingNotes.slice(0, 10));
  }
  if (extractedIds.size > 0) {
    prioritySections.push(`Preserved IDs & Refs: ${[...extractedIds].slice(0, 20).join(', ')}`);
  }
  if (toolsCalled.length > 0) {
    prioritySections.push('Tool History:', ...toolsCalled.slice(0, 10));
  }

  let combined = prioritySections.join('\n');
  // Append low-signal chatter only if substantial summary budget remains
  if (combined.length < MAX_SUMMARY_CHARS - 300 && lowSignalNotes.length > 0) {
    const rest = ['Earlier Notes:', ...lowSignalNotes.slice(0, 4)].join('\n');
    if (combined.length + rest.length + 1 <= MAX_SUMMARY_CHARS) {
      combined = `${combined}\n${rest}`;
    }
  }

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
