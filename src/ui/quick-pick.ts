/**
 * AG Universal AI — Quick Pick Dialogs
 *
 * VS Code Quick Pick UI for provider/model selection and API key management.
 */

import * as vscode from 'vscode';
import type { ProviderManager } from '../providers/provider-manager';
import { getAllPresets } from '../providers/provider-registry';

/**
 * Show a Quick Pick to switch the active AI provider.
 */
export async function showProviderPicker(providerManager: ProviderManager): Promise<void> {
  const activeId = providerManager.getActiveProviderId();
  const presets = getAllPresets();

  const items: vscode.QuickPickItem[] = presets.map((preset) => ({
    label: preset.id === activeId ? `$(check) ${preset.name}` : `     ${preset.name}`,
    description: preset.isLocal ? '$(home) Local' : '$(cloud) Cloud',
    detail: preset.description,
    picked: preset.id === activeId,
    // Store the ID in a way we can retrieve it
    alwaysShow: true,
  }));

  // Add custom provider option
  items.push({
    label: activeId === 'custom' ? '$(check) Custom Provider' : '     Custom Provider',
    description: '$(gear) Custom endpoint',
    detail: 'Connect to any OpenAI-compatible API endpoint',
    alwaysShow: true,
  });

  const selected = await vscode.window.showQuickPick(items, {
    placeHolder: 'Select AI Provider',
    title: 'AG Universal AI — Switch Provider',
    matchOnDescription: true,
    matchOnDetail: true,
  });

  if (!selected) {return;}

  // Extract provider ID from label
  const label = selected.label.replace(/^\$\(check\)\s*/, '').replace(/^\s+/, '');

  let selectedId: string | undefined;
  if (label === 'Custom Provider') {
    selectedId = 'custom';
  } else {
    selectedId = presets.find((p) => p.name === label)?.id;
  }

  if (selectedId) {
    await providerManager.setActiveProvider(selectedId);
    vscode.window.showInformationMessage(`AG AI: Switched to ${selected.label.replace(/\$\([^)]+\)\s*/, '').trim()}`);
  }
}

/**
 * Show a Quick Pick to select a specific model for the active provider.
 * Uses the Model Discovery Service for live + cached model lists.
 */
export async function showModelPicker(providerManager: ProviderManager): Promise<void> {
  const activeProvider = providerManager.getActiveProvider();
  if (!activeProvider) {
    vscode.window.showWarningMessage('AG AI: No active provider. Select a provider first.');
    return;
  }

  const quickPick = vscode.window.createQuickPick();
  quickPick.placeholder = 'Discovering models...';
  quickPick.title = `AG Universal AI — Select Model (${activeProvider.name})`;
  quickPick.busy = true;
  quickPick.show();

  try {
    const models = await providerManager.listModels(activeProvider.id);
    const source = providerManager.getModelDiscoverySource(activeProvider.id);
    const sourceLabel = source === 'live' ? '[Live]' : source === 'memory-cache' ? '[Cached]' : source === 'persistent-cache' ? '[Saved]' : '[Preset]';

    if (models.length === 0) {
      quickPick.items = [
        {
          label: activeProvider.config.model,
          description: '(default model)',
          detail: 'No model list available from this provider.',
        },
      ];
    } else {
      quickPick.items = models.map((m) => {
        const caps: string[] = [];
        if (m.lifecycleStatus === 'deprecated') { caps.push('[DEPRECATED]'); }
        else if (m.lifecycleStatus === 'rate-limited' || m.lifecycleStatus === 'credit-limited') { caps.push('[COOLDOWN]'); }
        else if (m.lifecycleStatus === 'healthy') { caps.push('[OK]'); }
        if (m.isFree) { caps.push('[Free]'); }
        if (m.supportsReasoning) { caps.push('Reasoning'); }
        if (m.supportsVision) { caps.push('$(eye) Vision'); }
        if (m.supportsTools) { caps.push('$(tools) Tools'); }
        if (!m.supportsTools) { caps.push('$(dash) No Tools'); }
        const isActive = m.id === activeProvider.config.model ? ' $(check)' : '';
        return {
          label: m.id + isActive,
          description: caps.join(' · '),
          detail: `${sourceLabel} · Max: ${m.maxInputTokens.toLocaleString()} tokens`,
        };
      });
    }

    quickPick.busy = false;
    quickPick.placeholder = `Select a model (${sourceLabel})`;

    quickPick.onDidAccept(async () => {
      const selected = quickPick.selectedItems[0];
      if (selected && activeProvider) {
        // Strip the active indicator from label
        const modelId = selected.label.replace(/ \$\(check\)$/, '');
        await providerManager.setModel(activeProvider.id, modelId);
        vscode.window.showInformationMessage(`AG AI: Model set to ${modelId}`);
      }
      quickPick.dispose();
    });

    quickPick.onDidHide(() => quickPick.dispose());
  } catch (err: unknown) {
    quickPick.dispose();
    vscode.window.showErrorMessage(
      `AG AI: Failed to load models: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

/**
 * Show a dialog to set an API key for a provider.
 */
export async function showApiKeyDialog(providerManager: ProviderManager): Promise<void> {
  const presets = getAllPresets().filter((p) => p.requiresApiKey);

  const items: vscode.QuickPickItem[] = presets.map((preset) => ({
    label: preset.name,
    description: preset.keyProcurementUrl ? '$(link-external) Get key' : '',
    detail: preset.description,
  }));

  const selected = await vscode.window.showQuickPick(items, {
    placeHolder: 'Select provider to configure API key',
    title: 'AG Universal AI — Set API Key',
  });

  if (!selected) {return;}

  const preset = presets.find((p) => p.name === selected.label);
  if (!preset) {return;}

  // Check if user wants to get a key first
  if (preset.keyProcurementUrl) {
    const action = await vscode.window.showInformationMessage(
      `Get an API key for ${preset.name}?`,
      'Open Key Page',
      'I Have a Key'
    );

    if (action === 'Open Key Page') {
      vscode.env.openExternal(vscode.Uri.parse(preset.keyProcurementUrl));
    }
  }

  const apiKey = await vscode.window.showInputBox({
    prompt: `Enter API key for ${preset.name}`,
    placeHolder: 'sk-... or gsk_...',
    password: true,
    validateInput: (value) => {
      if (!value || value.trim().length === 0) {
        return 'API key cannot be empty';
      }
      return null;
    },
  });

  if (apiKey) {
    await providerManager.setApiKey(preset.id, apiKey.trim());
    vscode.window.showInformationMessage(`AG AI: API key saved for ${preset.name}`);
  }
}

/**
 * Show provider health check results.
 */
export async function showHealthCheck(providerManager: ProviderManager): Promise<void> {
  const progress = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'AG AI: Checking provider health...',
      cancellable: false,
    },
    async () => {
      return providerManager.checkHealth();
    }
  );

  const lines: string[] = ['# AG Universal AI — Provider Health\n'];

  for (const [id, status] of progress) {
    const statusLabel = status.isHealthy ? '[PASS]' : '[FAIL]';
    const latency = status.latencyMs ? `${status.latencyMs}ms` : 'N/A';
    const error = status.error ? ` — ${status.error}` : '';
    lines.push(`- **${id}**: ${statusLabel} — ${latency}${error}`);
  }

  const doc = await vscode.workspace.openTextDocument({
    content: lines.join('\n'),
    language: 'markdown',
  });
  await vscode.window.showTextDocument(doc, { preview: true });
}

/**
 * Audit configured models (active, inline, fallback) against live catalogs and 1-token probes.
 */
export async function showModelAudit(providerManager: ProviderManager): Promise<void> {
  const report = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'AG AI: Auditing configured models (catalog + 1-token probe)...',
      cancellable: false,
    },
    async () => providerManager.auditConfiguredModels(true)
  );

  const lines: string[] = [
    '# AG Universal AI — Model Lifecycle Audit Report',
    '',
    `Checked at: \`${new Date(report.checkedAt).toISOString()}\``,
    '',
    '| Role | Provider | Model | In Live Catalog | Probe | Status | Latency | Replacement |',
    '| :--- | :--- | :--- | :---: | :---: | :--- | :---: | :--- |',
  ];

  for (const e of report.entries) {
    const cat = e.catalogPresent === true ? 'Yes' : e.catalogPresent === false ? 'No' : 'Unknown';
    const probe = e.probeStatus.toUpperCase();
    const lat = e.latencyMs !== undefined ? `${e.latencyMs}ms` : 'N/A';
    const rep = e.recommendedReplacement ? `\`${e.recommendedReplacement}\`` : '-';
    lines.push(
      `| ${e.role} | ${e.providerName} | \`${e.modelId}\` | ${cat} | ${probe} | ${e.status} | ${lat} | ${rep} |`
    );
  }

  const failures = report.entries.filter((e) => e.error);
  if (failures.length > 0) {
    lines.push('', '## Diagnostic Details', '');
    for (const f of failures) {
      lines.push(`- **${f.providerId}/${f.modelId}** (${f.role}): ${f.error}`);
    }
  }

  const doc = await vscode.workspace.openTextDocument({
    content: lines.join('\n'),
    language: 'markdown',
  });
  await vscode.window.showTextDocument(doc, { preview: true });
}
