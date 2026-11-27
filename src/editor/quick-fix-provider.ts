/**
 * AG Universal AI — Quick Fix Code Action Provider
 *
 * Contributes Lightbulb quick fixes ("Corrigir com AG AI" and "Explicar erro com AG AI")
 * on TypeScript/LSP errors and warnings in the active editor.
 */

import * as vscode from 'vscode';

export class AGQuickFixProvider implements vscode.CodeActionProvider, vscode.Disposable {
  public static readonly providedCodeActionKinds = [vscode.CodeActionKind.QuickFix];
  private disposables: vscode.Disposable[] = [];

  public register(context: vscode.ExtensionContext): void {
    const reg = vscode.languages.registerCodeActionsProvider(
      { scheme: 'file' },
      this,
      { providedCodeActionKinds: AGQuickFixProvider.providedCodeActionKinds }
    );
    this.disposables.push(reg);
    context.subscriptions.push(reg);
  }

  public provideCodeActions(
    document: vscode.TextDocument,
    range: vscode.Range,
    context: vscode.CodeActionContext
  ): vscode.CodeAction[] {
    const relevant = (context.diagnostics || []).filter(
      (d) =>
        d.severity === vscode.DiagnosticSeverity.Error ||
        d.severity === vscode.DiagnosticSeverity.Warning
    );

    if (relevant.length === 0) {
      return [];
    }

    const fixAction = new vscode.CodeAction('Corrigir com AG AI', vscode.CodeActionKind.QuickFix);
    fixAction.diagnostics = relevant;
    fixAction.isPreferred = false;
    fixAction.command = {
      command: 'ag-universal-ai.quickFixDiagnostic',
      title: 'Corrigir com AG AI',
      arguments: [document.uri, range, relevant],
    };

    const explainAction = new vscode.CodeAction(
      'Explicar erro com AG AI',
      vscode.CodeActionKind.QuickFix
    );
    explainAction.diagnostics = relevant;
    explainAction.command = {
      command: 'ag-universal-ai.explainDiagnostic',
      title: 'Explicar erro com AG AI',
      arguments: [document.uri, relevant],
    };

    return [fixAction, explainAction];
  }

  public dispose(): void {
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
