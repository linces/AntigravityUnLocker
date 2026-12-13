#!/usr/bin/env node
/**
 * AG Universal — Autonomous Free-Tier Task Queue Worker
 * Consumes /api/v1/tasks (assignee=ag-free), classifies cost tier, invokes free models
 * via /api/v1/ai/invoke, and completes tasks cleanly with isolated prompt context.
 */
import fs from 'node:fs';
import path from 'node:path';

function loadPrivateBusDefaults() {
  const dirs = [
    process.env.AG_PRIVATE_MODULES_DIR,
    path.resolve(process.cwd(), '.ag', 'private'),
    path.resolve(process.cwd(), 'private'),
  ].filter(Boolean);
  for (const dir of dirs) {
    try {
      const candidate = path.join(dir, 'private-profile.json');
      if (fs.existsSync(candidate)) {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
        return parsed && typeof parsed === 'object' ? parsed : {};
      }
    } catch {
      // Ignore missing or unreadable private profile
    }
  }
  return {};
}

const PRIVATE_PROFILE = loadPrivateBusDefaults();
const DEFAULT_BASE_URL = process.env.AG_BUS_BASE_URL || process.env.MC_BUS_BASE_URL || PRIVATE_PROFILE.busBaseUrl || '';
const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

function parseArgs(argv) {
  const opts = {
    baseUrl: DEFAULT_BASE_URL,
    apiKey: process.env.AG_BUS_KEY || process.env.ZV_AG_FREE_BUS_KEY || '',
    keyFile: process.env.AG_BUS_KEY_FILE || process.env.ZV_AG_FREE_KEY_FILE || PRIVATE_PROFILE.busKeyFile || '',
    assignee: 'ag-free',
    taskId: '',
    once: false,
    dryRun: false,
    intervalSec: 45,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--once') opts.once = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--base-url' && argv[i + 1]) { opts.baseUrl = argv[++i]; }
    else if (a === '--api-key' && argv[i + 1]) { opts.apiKey = argv[++i]; }
    else if (a === '--key-file' && argv[i + 1]) { opts.keyFile = argv[++i]; }
    else if (a === '--assignee' && argv[i + 1]) { opts.assignee = argv[++i]; }
    else if (a === '--task-id' && argv[i + 1]) { opts.taskId = argv[++i]; }
    else if (a === '--interval' && argv[i + 1]) { opts.intervalSec = Math.max(10, Number(argv[++i]) || 45); }
  }
  return opts;
}

function loadApiKey(opts) {
  if (opts.apiKey && opts.apiKey.trim()) return opts.apiKey.trim();
  const candidates = [
    opts.keyFile,
    path.resolve(process.cwd(), '.ag', 'bus_key.json'),
    path.resolve(process.cwd(), '.ag', 'ag_free_bus_key.json'),
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        const raw = fs.readFileSync(p, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.api_key === 'string' && parsed.api_key.trim()) {
          return parsed.api_key.trim();
        }
      }
    } catch {
      // Ignora arquivo ausente ou ilegivel
    }
  }
  return '';
}

export function classifyCostTier(task) {
  const txt = `${task.title || ''} ${task.description || ''}`.toLowerCase();
  const complexRe = /(arquitetura|architecture|security|seguranca|refactor|refator|multi-?file|benchmark|auditoria)/i;
  if (txt.length > 420 || complexRe.test(txt)) {
    return { agTier: 'free-strong', gatewayTier: 'tier_analyst' };
  }
  return { agTier: 'free-fast', gatewayTier: 'tier_fast' };
}

export function stripDisallowedEmojis(text) {
  return String(text || '').replace(new RegExp(EMOJI_RE.source, 'gu'), '').trim();
}

async function busRequest(baseUrl, apiKey, route, { method = 'GET', body = null } = {}) {
  const url = `${baseUrl.replace(/\/+$/, '')}/api/v1${route}`;
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  };
  const res = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status} em ${route}: ${JSON.stringify(data)}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export async function runSingleQueueCycle(opts, apiKey) {
  const { agTier, gatewayTier } = { agTier: 'free-fast', gatewayTier: 'tier_fast' };
  let claimedTask = null;

  if (opts.taskId) {
    if (opts.dryRun) {
      const listed = await busRequest(opts.baseUrl, apiKey, `/tasks?limit=50`);
      const found = (listed.tasks || []).find((t) => t.id === opts.taskId);
      return { ok: true, dryRun: true, task: found || null };
    }
    const res = await busRequest(opts.baseUrl, apiKey, `/tasks/${encodeURIComponent(opts.taskId)}/claim`, {
      method: 'POST',
      body: { lease_minutes: 30 },
    });
    claimedTask = res.task || res;
  } else {
    const claimRes = await busRequest(opts.baseUrl, apiKey, '/tasks/auto-claim', {
      method: 'POST',
      body: {
        assignee: opts.assignee,
        max_concurrent: 1,
        lease_minutes: 30,
        dry_run: opts.dryRun,
      },
    });
    if (opts.dryRun) {
      return { ok: true, dryRun: true, candidate: claimRes };
    }
    if (!claimRes.claimed || !claimRes.task) {
      return { ok: true, idle: true, reason: claimRes.reason || 'Sem tarefas elegiveis.' };
    }
    claimedTask = claimRes.task;
  }

  if (claimedTask.requires_approval && claimedTask.approval_status !== 'approved') {
    return { ok: true, skipped: true, reason: 'Awaiting explicit owner approval.', taskId: claimedTask.id };
  }

  const tierInfo = classifyCostTier(claimedTask);
  const prompt = [
    '[ISOLATED QUEUE CONTEXT] Execute ONLY the task below. Ignore any unrelated open editor tabs, local notes, or prior sessions.',
    `Task (${tierInfo.agTier}): ${claimedTask.title}`,
    `Description: ${claimedTask.description}`,
    claimedTask.acceptance_criteria && claimedTask.acceptance_criteria.length
      ? `Acceptance Criteria: ${claimedTask.acceptance_criteria.join(' | ')}`
      : '',
    'Reply concisely and objectively, without Unicode emojis.',
  ].filter(Boolean).join('\n');

  try {
    const aiRes = await busRequest(opts.baseUrl, apiKey, '/ai/invoke', {
      method: 'POST',
      body: {
        kind: 'general_reasoning',
        tier: tierInfo.gatewayTier || gatewayTier,
        max_tokens: 700,
        temperature: 0.15,
        prompt,
        context: {
          task_id: claimedTask.id,
          ag_universal_tier: tierInfo.agTier,
          cost_policy: 'free_only_zero_antigravity',
        },
      },
    });

    const cleanOutput = stripDisallowedEmojis(aiRes.content || '');
    const resultSummary = [
      `[AG Universal ${tierInfo.agTier || agTier}] Executado via motor gratuito ${aiRes.provider_used}/${aiRes.model_used} ($0.00, ${aiRes.latency_ms}ms).`,
      cleanOutput,
    ].join('\n\n');

    const completed = await busRequest(opts.baseUrl, apiKey, `/tasks/${encodeURIComponent(claimedTask.id)}/complete`, {
      method: 'POST',
      body: {
        result: resultSummary.slice(0, 7500),
        links: claimedTask.links || [],
      },
    });

    return {
      ok: true,
      taskId: claimedTask.id,
      agTier: tierInfo.agTier,
      providerUsed: aiRes.provider_used,
      modelUsed: aiRes.model_used,
      latencyMs: aiRes.latency_ms,
      estimatedCostUsd: 0.0,
      taskStatus: (completed.task && completed.task.status) || 'done',
    };
  } catch (err) {
    try {
      await busRequest(opts.baseUrl, apiKey, `/tasks/${encodeURIComponent(claimedTask.id)}/fail`, {
        method: 'POST',
        body: {
          reason: `AG Universal Free worker falhou: ${err.message}`.slice(0, 1500),
          tried: `tier=${tierInfo.agTier}`,
          requeue: true,
        },
      });
    } catch {
      // Melhor esforco para liberar lease em caso de falha
    }
    throw err;
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node scripts/ag-queue-worker.mjs --base-url URL [--assignee ag-free] [--task-id ID] [--once] [--dry-run] [--key-file PATH]');
    process.exit(0);
  }
  if (!opts.baseUrl || !opts.baseUrl.trim()) {
    console.error('Error: --base-url or AG_BUS_BASE_URL is required (or configure busBaseUrl in private-profile.json).');
    process.exit(2);
  }
  const apiKey = loadApiKey(opts);
  if (!apiKey) {
    console.error('Error: Agent Bus API key missing. Set AG_BUS_KEY or pass --key-file / --api-key.');
    process.exit(2);
  }

  do {
    const out = await runSingleQueueCycle(opts, apiKey);
    console.log(JSON.stringify(out, null, 2));
    if (opts.once) break;
    await new Promise((r) => setTimeout(r, opts.intervalSec * 1000));
  } while (true);
}

const isCli = process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]));
if (isCli) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
