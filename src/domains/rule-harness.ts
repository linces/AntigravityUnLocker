/**
 * AG Universal AI - Runtime Rule Enforcement & Self-Audit Harness
 *
 * Enforces transversal governance rules (visual standards, secret leak prevention,
 * verified commercial claims, and approval gates for sensitive actions) before tool execution.
 */

import type { ToolRiskLevel } from '../agent/approval';
import { loadPrivateProfile } from '../core/private-extensions';

export interface RuleViolation {
  ruleId: string;
  severity: 'block' | 'warn';
  message: string;
  snippet: string;
  suggestedFix: string;
}

export interface RuleExceptionRecord {
  id: string;
  ruleId: string;
  scopeKey: string;
  reason: string;
  approvedBy: string;
  approvedAt: number;
}

export interface RuleCheckResult {
  allowed: boolean;
  violations: RuleViolation[];
  appliedExceptions: RuleExceptionRecord[];
  requiresApprovalForSensitive?: boolean;
}

export interface RuleAuditReport {
  rulesHash?: string;
  totalChecks: number;
  passedChecks: number;
  blockedChecks: number;
  exceptionsApproved: number;
  pendingApprovals: number;
  blockedRuleIds: string[];
  markdownSummary: string;
}

const UNICODE_EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
const SECRET_LEAK_RE =
  /(?:\bsk-[a-zA-Z0-9_-]{16,}\b|\bghp_[a-zA-Z0-9]{20,}\b|\bAIza[0-9A-Za-z_-]{20,}\b|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/;
const GENERIC_BARE_ROOT_URL_RE = /https?:\/\/[a-z0-9.-]+\.[a-z]{2,}\/?(?=["'\s)\],]|$)/i;
const VITALICIO_RE = /\b(?:licenca|licen[cç]a)\s+vital[ií]ci[ao]\b|\bvital[ií]ci[ao]\b/i;
const LAW49_PLUMBING_RE = /\b(?:SQLite|ECDSA|HWID|PKCS#7|crypt32|\.zvbackup)\b/i;
const SENSITIVE_COMMAND_RE =
  /(?:\b(?:rm\s+-rf|del\s+\/f|format\s+[a-z]:|drop\s+table|git\s+push\s+--force|--no-verify|publish_external|price_change|send_email)\b|deploy_store|deploy\s)/i;
const SENSITIVE_MCP_TOOL_RE =
  /(?:publish_external|price_change|send_email|delete|deploy|billing|run_distribution)/i;
const UI_OR_COPY_PATH_RE = /(?:\.(?:html?|vue|tsx|jsx|css|scss|dart|md)$|copy|vendas|lp|landing|social|post)/i;

function extractCandidateText(args: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const key of [
    'content',
    'replacementContent',
    'command',
    'text',
    'copy',
    'body',
    'title',
    'first_comment',
    'cta',
    'description',
  ]) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) {
      parts.push(val);
    }
  }
  if (Array.isArray(args.replacements)) {
    for (const chunk of args.replacements) {
      if (chunk && typeof chunk === 'object' && typeof (chunk as any).replacementContent === 'string') {
        parts.push((chunk as any).replacementContent);
      }
    }
  }
  return parts.join('\n');
}

function findSnippet(text: string, regex: RegExp): string {
  const m = text.match(regex);
  if (!m || m.index === undefined) {
    return text.slice(0, 80).trim();
  }
  const start = Math.max(0, m.index - 24);
  const end = Math.min(text.length, m.index + m[0].length + 24);
  return text.slice(start, end).replace(/\s+/g, ' ').trim();
}

export interface RuleHarnessOptions {
  brandDomains?: string[];
  brandKeywords?: string[];
  protectedRootUrls?: string[];
  workspaceRoot?: string;
}

export class RuleHarness {
  private exceptions = new Map<string, RuleExceptionRecord>();
  private totalChecks = 0;
  private passedChecks = 0;
  private blockedChecks = 0;
  private pendingApprovals = 0;
  private blockedRuleIds = new Set<string>();
  private brandDomains: Set<string>;
  private brandKeywordRe: RegExp | null;
  private bareRootUrlRe: RegExp;

  constructor(options: RuleHarnessOptions = {}) {
    const profile = loadPrivateProfile(options.workspaceRoot);
    const domains = [
      'commercial',
      'websites',
      'marketing',
      'concursos',
      ...(profile.brandDomains || []),
      ...(options.brandDomains || []),
    ].map((d) => d.trim().toLowerCase()).filter(Boolean);
    this.brandDomains = new Set(domains);

    const keywords = [
      'checkout',
      'oferta',
      'landing page',
      ...(profile.brandKeywords || []),
      ...(options.brandKeywords || []),
    ].map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).filter(Boolean);
    this.brandKeywordRe = keywords.length > 0 ? new RegExp(keywords.join('|'), 'i') : null;

    const customRoots = [
      ...(profile.protectedRootUrls || []),
      ...(options.protectedRootUrls || []),
    ]
      .map((u) => u.replace(/\/+$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .filter(Boolean);
    this.bareRootUrlRe =
      customRoots.length > 0
        ? new RegExp(`(?:${customRoots.join('|')})\\/?(?=["'\\s)\\],]|$)`, 'i')
        : GENERIC_BARE_ROOT_URL_RE;
  }

  public approveException(
    ruleId: string,
    scopeKey: string,
    reason: string,
    approvedBy: string
  ): RuleExceptionRecord {
    const cleanReason = reason.trim();
    const cleanActor = approvedBy.trim();
    if (!cleanReason || !cleanActor) {
      throw new Error('Explicit exception requires both reason and approver.');
    }
    const key = `${ruleId}::${scopeKey}`;
    const record: RuleExceptionRecord = {
      id: `exc_${Date.now()}_${this.exceptions.size + 1}`,
      ruleId,
      scopeKey,
      reason: cleanReason,
      approvedBy: cleanActor,
      approvedAt: Date.now(),
    };
    this.exceptions.set(key, record);
    return record;
  }

  public evaluateAction(input: {
    toolName: string;
    args: Record<string, unknown>;
    riskLevel: ToolRiskLevel;
    detectedDomains?: string[];
    hasApproval?: boolean;
  }): RuleCheckResult {
    this.totalChecks++;

    if (input.riskLevel === 'read') {
      this.passedChecks++;
      return { allowed: true, violations: [], appliedExceptions: [] };
    }

    const rawPath =
      typeof input.args.path === 'string'
        ? input.args.path
        : typeof input.args.filePath === 'string'
        ? input.args.filePath
        : '';
    const candidateText = extractCandidateText(input.args);
    const scopeKey = rawPath || input.toolName;
    const isEcosystemCopyOrUi =
      Boolean(input.detectedDomains?.some((d) => this.brandDomains.has(d.toLowerCase()))) ||
      UI_OR_COPY_PATH_RE.test(scopeKey) ||
      Boolean(this.brandKeywordRe && this.brandKeywordRe.test(candidateText));

    const rawViolations: RuleViolation[] = [];

    // 1. Zero Unicode emojis in generated code, UI, copy, or templates
    if (candidateText && UNICODE_EMOJI_RE.test(candidateText)) {
      rawViolations.push({
        ruleId: 'ANTI_VIBE_ZERO_EMOJI',
        severity: 'block',
        message: 'Caractere emoji Unicode detectado em arquivo ou copy de producao.',
        snippet: findSnippet(candidateText, UNICODE_EMOJI_RE),
        suggestedFix: 'Substituir o emoji por icone SVG limpo (<svg ...>) ou texto B2B puro.',
      });
    }

    // 2. Anti-Vibe visual anti-patterns & Law #49 internal plumbing leaks
    if (candidateText && isEcosystemCopyOrUi) {
      if (LAW49_PLUMBING_RE.test(candidateText) && /\.(?:html?|md)$|copy|vendas|lp/i.test(scopeKey)) {
        rawViolations.push({
          ruleId: 'ANTI_VIBE_LAW49_INTERNAL_LEAK',
          severity: 'block',
          message: 'Termo tecnico interno (Lei #49) nao deve ser exposto em copy comercial ou LP.',
          snippet: findSnippet(candidateText, LAW49_PLUMBING_RE),
          suggestedFix: 'Remover detalhes internos de persistencia/criptografia do texto publico.',
        });
      }
      if (/backdrop-filter\s*:\s*blur\(/i.test(candidateText) && !/modal|overlay|backdrop/i.test(candidateText)) {
        rawViolations.push({
          ruleId: 'ANTI_VIBE_NO_GLASSMORPHISM',
          severity: 'block',
          message: 'Uso de glassmorphism (backdrop-filter: blur) fora de modal overlay.',
          snippet: findSnippet(candidateText, /backdrop-filter\s*:\s*blur\(/i),
          suggestedFix: 'Usar superficie 100% opaca nos cards e paineis de conteudo.',
        });
      }
    }

    // 3. No hardcoded secrets or credentials in files/commands
    if (candidateText && SECRET_LEAK_RE.test(candidateText)) {
      rawViolations.push({
        ruleId: 'SECURITY_NO_SECRET_LEAK',
        severity: 'block',
        message: 'Possivel segredo ou chave de API hardcoded detectada no payload.',
        snippet: '[REDACTED_SECRET_MATCH]',
        suggestedFix: 'Mover credenciais para cofre SecretStorage ou variavel de ambiente fora do codigo.',
      });
    }

    // 4. Commercial claim verification (no vitalicia for end-user / no bare root URL without LP+UTM / unverified pricing)
    if (candidateText && isEcosystemCopyOrUi) {
      if (VITALICIO_RE.test(candidateText) && !/codigo-fonte|codigo\s+fonte|delphi|b2d/i.test(candidateText)) {
        rawViolations.push({
          ruleId: 'COMMERCIAL_NO_PERPETUAL_ENDUSER',
          severity: 'block',
          message: 'Promessa de licenca vitalicia sem fonte viola politica anual 12 meses de usuario final.',
          snippet: findSnippet(candidateText, VITALICIO_RE),
          suggestedFix: 'Explicitar Licenca Anual (12 meses) + 7 dias de teste gratuito ou LP oficial.',
        });
      }
      if (this.bareRootUrlRe.test(candidateText)) {
        rawViolations.push({
          ruleId: 'COMMERCIAL_BARE_HOME_FORBIDDEN',
          severity: 'block',
          message: 'Copy comercial usa home raiz nua em vez de Landing Page especifica + UTM.',
          snippet: findSnippet(candidateText, this.bareRootUrlRe),
          suggestedFix: 'Usar URL especifica de Landing Page (/lp/<produto>/?utm_source=...) com campanha verificada.',
        });
      }
      if (/garantia de aprova[cç][aã]o|100% garantido sem fonte|promessa sem fonte/i.test(candidateText)) {
        rawViolations.push({
          ruleId: 'COMMERCIAL_UNVERIFIED_CLAIM',
          severity: 'block',
          message: 'Promessa comercial sem fonte verificavel ou garantia abusiva detectada.',
          snippet: findSnippet(candidateText, /garantia de aprova[cç][aã]o|100% garantido sem fonte|promessa sem fonte/i),
          suggestedFix: 'Remover alegacao nao comprovada e referenciar apenas dados verificados do catalogo.',
        });
      }
    }

    // 5. Sensitive actions require explicit approval
    const isSensitiveTool =
      input.riskLevel === 'destructive' ||
      SENSITIVE_MCP_TOOL_RE.test(input.toolName) ||
      (candidateText ? SENSITIVE_COMMAND_RE.test(candidateText) : false);

    let requiresApprovalForSensitive = false;
    if (isSensitiveTool && !input.hasApproval) {
      requiresApprovalForSensitive = true;
      rawViolations.push({
        ruleId: 'SENSITIVE_ACTION_APPROVAL_REQUIRED',
        severity: 'block',
        message: `Acao sensivel "${input.toolName}" exige aprovacao explicita antes da execucao.`,
        snippet: candidateText ? candidateText.slice(0, 80) : input.toolName,
        suggestedFix: 'Solicitar confirmacao explicita do usuario ou owner antes de executar.',
      });
    }

    const activeViolations: RuleViolation[] = [];
    const appliedExceptions: RuleExceptionRecord[] = [];
    for (const v of rawViolations) {
      const exc =
        this.exceptions.get(`${v.ruleId}::${scopeKey}`) ||
        this.exceptions.get(`${v.ruleId}::*`);
      if (exc) {
        appliedExceptions.push(exc);
      } else {
        activeViolations.push(v);
        this.blockedRuleIds.add(v.ruleId);
      }
    }

    if (activeViolations.length > 0) {
      this.blockedChecks++;
      if (requiresApprovalForSensitive && activeViolations.some((v) => v.ruleId === 'SENSITIVE_ACTION_APPROVAL_REQUIRED')) {
        this.pendingApprovals++;
      }
      return {
        allowed: false,
        violations: activeViolations,
        appliedExceptions,
        requiresApprovalForSensitive,
      };
    }

    this.passedChecks++;
    return { allowed: true, violations: [], appliedExceptions };
  }

  public buildSessionAuditReport(rulesHash?: string): RuleAuditReport {
    const blockedList = [...this.blockedRuleIds];
    const markdownSummary = [
      '### Rule Harness Self-Audit',
      `- **Rules Hash:** \`${rulesHash || 'n/a'}\``,
      `- **Checks Run:** ${this.totalChecks} (Passed: ${this.passedChecks} | Blocked: ${this.blockedChecks})`,
      `- **Exceptions Approved:** ${this.exceptions.size} | **Pending Approvals:** ${this.pendingApprovals}`,
      ...(blockedList.length > 0 ? [`- **Triggered Rules:** ${blockedList.join(', ')}`] : []),
    ].join('\n');

    return {
      rulesHash,
      totalChecks: this.totalChecks,
      passedChecks: this.passedChecks,
      blockedChecks: this.blockedChecks,
      exceptionsApproved: this.exceptions.size,
      pendingApprovals: this.pendingApprovals,
      blockedRuleIds: blockedList,
      markdownSummary,
    };
  }
}
