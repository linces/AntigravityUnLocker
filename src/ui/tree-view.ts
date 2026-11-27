/**
 * AG Universal AI — Tree View Sidebar Provider
 *
 * Renders the Providers, Health, MCP Servers, Custom Tools, and Metrics
 * summary tree in the Activity Bar sidebar view.
 */

import * as vscode from 'vscode';
import type { ProviderManager } from '../providers/provider-manager';
import type { MCPClientManager } from '../mcp/client';
import type { CustomToolForge } from '../tools/custom-tool-forge';

export class AGTreeDataProvider implements vscode.TreeDataProvider<AGTreeItem>, vscode.Disposable {
  private _onDidChangeTreeData = new vscode.EventEmitter<AGTreeItem | undefined | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private disposables: vscode.Disposable[] = [];

  constructor(
    private readonly providerManager: ProviderManager,
    private readonly mcpClient?: MCPClientManager,
    private readonly customToolForge?: CustomToolForge
  ) {
    if (typeof providerManager.onDidChangeProvider === 'function') {
      this.disposables.push(providerManager.onDidChangeProvider(() => this.refresh()));
    }
    if (typeof providerManager.onDidChangeHealth === 'function') {
      this.disposables.push(providerManager.onDidChangeHealth(() => this.refresh()));
    }
    if (typeof providerManager.onDidHealModel === 'function') {
      this.disposables.push(providerManager.onDidHealModel(() => this.refresh()));
    }
    if (typeof providerManager.onDidChangeMetrics === 'function') {
      this.disposables.push(providerManager.onDidChangeMetrics(() => this.refresh()));
    }
  }

  public refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: AGTreeItem): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: AGTreeItem): Promise<AGTreeItem[]> {
    if (!element) {
      const activeProvider = this.providerManager.getActiveProvider();
      const allProvidersCount = this.providerManager.getAllProviders().size;
      const mcpStatuses = this.mcpClient ? this.mcpClient.getServerStatuses() : [];
      const mcpConnected = mcpStatuses.filter((s) => s.status === 'connected').length;
      const customTools = this.customToolForge ? this.customToolForge.getLoadedTools() : [];
      const metrics = typeof (this.providerManager as any).getMetrics === 'function'
        ? this.providerManager.getMetrics()
        : [];
      const totalTokens = metrics.reduce((sum, m) => sum + (m.totalTokens || 0), 0);

      const metricsItem = new AGTreeItem(
        'Metrics & Telemetry',
        vscode.TreeItemCollapsibleState.None,
        'metrics-root',
        new vscode.ThemeIcon('dashboard'),
        {
          command: 'ag-universal-ai.showDashboard',
          title: 'Show Dashboard',
        }
      );
      metricsItem.description = `${metrics.length} req | ${totalTokens} tok`;

      return [
        new AGTreeItem(
          `Active: ${activeProvider ? activeProvider.name : 'None'}`,
          vscode.TreeItemCollapsibleState.Expanded,
          'active-root',
          new vscode.ThemeIcon('hubot')
        ),
        new AGTreeItem(
          `All Providers (${allProvidersCount})`,
          vscode.TreeItemCollapsibleState.Expanded,
          'providers-root',
          new vscode.ThemeIcon('server')
        ),
        new AGTreeItem(
          `MCP Servers (${mcpConnected}/${mcpStatuses.length})`,
          vscode.TreeItemCollapsibleState.Collapsed,
          'mcp-root',
          new vscode.ThemeIcon('plug')
        ),
        new AGTreeItem(
          `Custom Tools (${customTools.length})`,
          vscode.TreeItemCollapsibleState.Collapsed,
          'custom-tools-root',
          new vscode.ThemeIcon('tools')
        ),
        metricsItem,
      ];
    }

    if (element.contextValue === 'active-root') {
      const activeProvider = this.providerManager.getActiveProvider();
      if (!activeProvider) {return [];}

      const healthStatus = this.providerManager.lifecycleManager
        ? this.providerManager.lifecycleManager.getEffectiveStatus(
            activeProvider.id,
            activeProvider.config.model
          )
        : 'unknown';

      return [
        new AGTreeItem(
          `Model: ${activeProvider.config.model}`,
          vscode.TreeItemCollapsibleState.None,
          'active-model',
          new vscode.ThemeIcon('symbol-property')
        ),
        new AGTreeItem(
          `Endpoint: ${activeProvider.config.baseUrl}`,
          vscode.TreeItemCollapsibleState.None,
          'active-endpoint',
          new vscode.ThemeIcon('link')
        ),
        new AGTreeItem(
          `Health: ${healthStatus}`,
          vscode.TreeItemCollapsibleState.None,
          'active-health',
          new vscode.ThemeIcon(this.iconForHealth(healthStatus))
        ),
      ];
    }

    if (element.contextValue === 'providers-root') {
      const activeId = this.providerManager.getActiveProviderId();
      const allProviders = this.providerManager.getAllProviders();
      const items: AGTreeItem[] = [];

      for (const [id, provider] of allProviders) {
        const isActive = id === activeId;
        const status = this.providerManager.lifecycleManager
          ? this.providerManager.lifecycleManager.getEffectiveStatus(id, provider.config.model)
          : 'unknown';

        const iconId = isActive
          ? 'check'
          : status === 'quarantined' || status === 'deprecated'
          ? 'error'
          : status === 'rate-limited' || status === 'credit-limited'
          ? 'warning'
          : 'circle-outline';

        const item = new AGTreeItem(
          provider.name,
          vscode.TreeItemCollapsibleState.None,
          'provider-item',
          new vscode.ThemeIcon(iconId),
          {
            command: 'ag-universal-ai.switchProvider',
            title: 'Switch Provider',
          }
        );
        item.description = status !== 'unknown'
          ? `${provider.config.model} [${status}]`
          : provider.config.model;
        items.push(item);
      }

      return items;
    }

    if (element.contextValue === 'mcp-root') {
      const statuses = this.mcpClient ? this.mcpClient.getServerStatuses() : [];
      if (statuses.length === 0) {
        return [
          new AGTreeItem(
            'No MCP servers configured',
            vscode.TreeItemCollapsibleState.None,
            'mcp-empty',
            new vscode.ThemeIcon('refresh'),
            {
              command: 'ag-universal-ai.reloadMcpServers',
              title: 'Reload MCP Servers',
            }
          ),
        ];
      }

      return statuses.map((s) => {
        const iconId = s.status === 'connected' ? 'plug' : s.status === 'error' ? 'error' : 'circle-slash';
        const item = new AGTreeItem(
          s.id,
          vscode.TreeItemCollapsibleState.None,
          'mcp-item',
          new vscode.ThemeIcon(iconId),
          {
            command: 'ag-universal-ai.reloadMcpServers',
            title: 'Reload MCP Servers',
          }
        );
        item.description = s.error
          ? `${s.status} (${s.error})`
          : `${s.status} (${s.toolCount} tools)`;
        return item;
      });
    }

    if (element.contextValue === 'custom-tools-root') {
      const loaded = this.customToolForge ? this.customToolForge.getLoadedTools() : [];
      if (loaded.length === 0) {
        return [
          new AGTreeItem(
            'No custom tools (.ag/tools/)',
            vscode.TreeItemCollapsibleState.None,
            'custom-tool-empty',
            new vscode.ThemeIcon('refresh'),
            {
              command: 'ag-universal-ai.reloadCustomTools',
              title: 'Reload Custom Tools',
            }
          ),
        ];
      }

      return loaded.map((t) => {
        const item = new AGTreeItem(
          t.spec.name,
          vscode.TreeItemCollapsibleState.None,
          'custom-tool-item',
          new vscode.ThemeIcon('tools'),
          {
            command: 'ag-universal-ai.listCustomTools',
            title: 'List Custom Tools',
          }
        );
        item.description = `[${t.spec.runtime} | ${t.spec.riskLevel}]`;
        return item;
      });
    }

    return [];
  }

  private iconForHealth(status: string): string {
    if (status === 'healthy') {return 'pass';}
    if (status === 'quarantined' || status === 'deprecated') {return 'error';}
    if (status === 'rate-limited' || status === 'credit-limited') {return 'warning';}
    return 'pulse';
  }

  public dispose(): void {
    this._onDidChangeTreeData.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}

export class AGTreeItem extends vscode.TreeItem {
  constructor(
    public override readonly label: string,
    public override readonly collapsibleState: vscode.TreeItemCollapsibleState,
    public override readonly contextValue: string,
    iconPath?: vscode.ThemeIcon,
    command?: vscode.Command
  ) {
    super(label, collapsibleState);
    if (iconPath) {this.iconPath = iconPath;}
    if (command) {this.command = command;}
  }
}
