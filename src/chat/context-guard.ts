/**
 * AG Universal AI - Context Isolation Guard
 *
 * Prevents unrelated open editor tabs, workspace context notes, or previous session
 * turns from silently leaking into isolated queue tasks, checklists, or general prompts.
 */

const ISOLATED_TASK_PATTERNS: RegExp[] = [
  /\[CONTEXTO ISOLADO/i,
  /\[ISOLATED QUEUE CONTEXT/i,
  /\btsk_[a-z0-9]{6,}\b/i,
  /\bag-free\b/i,
  /ignore(?:r)?\s+(?:qualquer\s+)?(?:arquivo|aba|editor|contexto|hist[oó]rico)\s+(?:aberto|anterior|externo)/i,
  /responda\s+(?:somente|apenas)\s+com\s+base\s+neste\s+enunciado/i,
];

const CODE_SLASH_COMMANDS = new Set([
  'explain',
  'refactor',
  'test',
  'fix',
  'docs',
  'review',
]);

const EXPLICIT_EDITOR_REFERENCE_RE =
  /(?:@file\b|este\s+arquivo|neste\s+arquivo|this\s+file|current\s+file|active\s+file|arquivo\s+aberto|aba\s+aberta|selected\s+code|c[oó]digo\s+selecionado|na\s+sele[cç][aã]o|nesse\s+trecho|este\s+c[oó]digo|this\s+code|linha\s+\d+)/i;

export function isIsolatedTaskPrompt(promptText: string): boolean {
  const clean = String(promptText || '').trim();
  if (!clean) {
    return false;
  }
  return ISOLATED_TASK_PATTERNS.some((re) => re.test(clean));
}

export function shouldAttachActiveEditor(
  promptText: string,
  hasNonEmptySelection: boolean,
  slashCommand?: string
): boolean {
  if (hasNonEmptySelection) {
    return true;
  }
  if (isIsolatedTaskPrompt(promptText)) {
    return false;
  }
  const normalizedSlash = (slashCommand || '').trim().toLowerCase().replace(/^\//, '');
  if (normalizedSlash && CODE_SLASH_COMMANDS.has(normalizedSlash)) {
    return true;
  }
  return EXPLICIT_EDITOR_REFERENCE_RE.test(String(promptText || ''));
}

export function shouldAttachProjectContextFiles(promptText: string): boolean {
  return !isIsolatedTaskPrompt(promptText);
}
