/**
 * AG Universal AI — Balanced JSON & XML Tool-Call Parser
 *
 * Parses tool calls emitted inside free-form text from non-native models,
 * supporting nested braces/arrays, escaped strings, <tool_call> tags,
 * and <invoke><parameter> XML blocks.
 */

export interface ExtractedToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

/**
 * Extract top-level balanced JSON object substrings from arbitrary text,
 * accurately tracking string literals and backslash escapes.
 */
export function extractBalancedJsonObjects(text: string): string[] {
  if (!text || typeof text !== 'string') {
    return [];
  }

  const objects: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      if (depth > 0) {
        inString = true;
      }
      continue;
    }

    if (ch === '{') {
      if (depth === 0) {
        start = i;
      }
      depth++;
    } else if (ch === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start !== -1) {
          objects.push(text.slice(start, i + 1));
          start = -1;
        }
      }
    }
  }

  return objects;
}

function normalizeParsedObject(
  parsed: unknown,
  seqStart: number
): ExtractedToolCall[] {
  if (!parsed || typeof parsed !== 'object') {
    return [];
  }

  const obj = parsed as Record<string, unknown>;
  const results: ExtractedToolCall[] = [];

  const toCall = (
    nameRaw: unknown,
    argsRaw: unknown,
    idRaw: unknown,
    offset: number
  ): ExtractedToolCall | undefined => {
    if (typeof nameRaw !== 'string' || !nameRaw.trim()) {
      return undefined;
    }
    const serializedArgs =
      typeof argsRaw === 'string'
        ? argsRaw
        : JSON.stringify(argsRaw && typeof argsRaw === 'object' ? argsRaw : {});

    return {
      id:
        typeof idRaw === 'string' && idRaw.trim()
          ? idRaw
          : `call_parsed_${seqStart + offset}`,
      type: 'function',
      function: {
        name: nameRaw.trim(),
        arguments: serializedArgs,
      },
    };
  };

  if (Array.isArray(obj.tool_calls)) {
    obj.tool_calls.forEach((entry, idx) => {
      if (!entry || typeof entry !== 'object') {
        return;
      }
      const tc = entry as Record<string, any>;
      const fnName = tc.function?.name ?? tc.name;
      const fnArgs = tc.function?.arguments ?? tc.arguments ?? tc.args ?? {};
      const call = toCall(fnName, fnArgs, tc.id, idx);
      if (call) {
        results.push(call);
      }
    });
    return results;
  }

  if (obj.function && typeof obj.function === 'object') {
    const fn = obj.function as Record<string, unknown>;
    const call = toCall(fn.name, fn.arguments ?? {}, obj.id, 0);
    if (call) {
      results.push(call);
    }
    return results;
  }

  if (
    typeof obj.name === 'string' &&
    (obj.arguments !== undefined || obj.args !== undefined)
  ) {
    const call = toCall(obj.name, obj.arguments ?? obj.args, obj.id, 0);
    if (call) {
      results.push(call);
    }
  }

  return results;
}

function parseXmlParamValue(raw: string): unknown {
  const trimmed = raw.trim();
  if (
    trimmed === 'true' ||
    trimmed === 'false' ||
    trimmed === 'null' ||
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']')) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    /^-?\d+(?:\.\d+)?$/.test(trimmed)
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

/**
 * Extract tool calls wrapped in <tool_call>{...}</tool_call> or <invoke name="..."><parameter ...> tags.
 */
export function extractXmlToolCalls(text: string): ExtractedToolCall[] {
  if (!text || typeof text !== 'string') {
    return [];
  }

  const calls: ExtractedToolCall[] = [];
  let seq = 0;

  // 1. <tool_call>...</tool_call>
  const toolCallTagRegex = /<tool_call>([\s\S]*?)<\/tool_call>/gi;
  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = toolCallTagRegex.exec(text)) !== null) {
    const candidates = extractBalancedJsonObjects(tagMatch[1]);
    for (const candidate of candidates) {
      try {
        const parsed = JSON.parse(candidate);
        const normalized = normalizeParsedObject(parsed, seq);
        seq += normalized.length;
        calls.push(...normalized);
      } catch {
        // Ignore malformed JSON inside <tool_call>
      }
    }
  }

  // 2. <invoke name="toolName"><parameter name="arg">value</parameter></invoke>
  const invokeRegex = /<invoke\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/invoke>/gi;
  let invokeMatch: RegExpExecArray | null;
  while ((invokeMatch = invokeRegex.exec(text)) !== null) {
    const toolName = invokeMatch[1].trim();
    if (!toolName) {
      continue;
    }
    const body = invokeMatch[2];
    const argsObj: Record<string, unknown> = {};
    const paramRegex = /<parameter\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/parameter>/gi;
    let paramMatch: RegExpExecArray | null;
    while ((paramMatch = paramRegex.exec(body)) !== null) {
      argsObj[paramMatch[1].trim()] = parseXmlParamValue(paramMatch[2]);
    }

    calls.push({
      id: `call_xml_${seq++}`,
      type: 'function',
      function: {
        name: toolName,
        arguments: JSON.stringify(argsObj),
      },
    });
  }

  return calls;
}

/**
 * Parse tool calls from assistant free-form response combining XML tags,
 * fenced code blocks, and top-level balanced JSON objects without truncation bugs.
 */
export function parseToolCallsFromText(content: string): ExtractedToolCall[] {
  if (!content || typeof content !== 'string') {
    return [];
  }

  const collected: ExtractedToolCall[] = [];
  let seq = 0;

  // 1. XML tool calls first
  for (const xmlCall of extractXmlToolCalls(content)) {
    collected.push(xmlCall);
    seq++;
  }

  // 2. Fenced blocks + full-text balanced JSON candidates
  const candidateSources: string[] = [];
  const fenceRegex = /```(?:json|tool_call)?\s*([\s\S]*?)```/gi;
  let fenceMatch: RegExpExecArray | null;
  while ((fenceMatch = fenceRegex.exec(content)) !== null) {
    candidateSources.push(fenceMatch[1]);
  }
  candidateSources.push(content);

  for (const src of candidateSources) {
    const jsonStrings = extractBalancedJsonObjects(src);
    for (const jsonStr of jsonStrings) {
      try {
        const parsed = JSON.parse(jsonStr);
        const normalized = normalizeParsedObject(parsed, seq);
        if (normalized.length > 0) {
          seq += normalized.length;
          collected.push(...normalized);
        }
      } catch {
        // Ignore non-tool or invalid JSON snippets
      }
    }
  }

  // Deduplicate identical tool call payloads preserving first seen order
  const seen = new Set<string>();
  const unique: ExtractedToolCall[] = [];
  for (const tc of collected) {
    const key = `${tc.function.name}::${tc.function.arguments}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(tc);
    }
  }

  return unique;
}
