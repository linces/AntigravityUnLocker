/**
 * AG Universal AI — Inline Edit Controller (Ctrl+I / Quick Diff)
 *
 * Prompts for targeted code modification on the active editor selection or line,
 * opens a side-by-side AGDiffProvider preview, and applies with Checkpoint CoW safety.
 */

import * as vscode from 'vscode';
import type { ProviderManager } from '../providers/provider-manager';
import type { CheckpointManager } from '../agent/checkpoint-manager';
import { AGDiffProvider } from '../ui/diff-provider';

export function extractInlineEditCode(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    return '';
  }

  const fenceMatch = trimmed.match(/^```[A-Za-z0-9_+-]*\r?\n([\s\S]*?)\r?\n?```$/);
  if (fenceMatch) {
    return fenceMatch[1];
  }
  return trimmed;
}

export function buildInlineEditPrompt(params: {
  filePath: string;
  languageId: string;
  instruction: string;
  selectedCode: string;
  prefixContext: string;
  suffixContext: string;
}): { systemPrompt: string; userPrompt: string } {
  const systemPrompt =
    'You are AG Universal AI Inline Code Editor. ' +
    'Return ONLY the updated replacement code snippet for the target block — no markdown commentary, no explanations, preserving style and indentation.';

  const userPrompt = [
    `File: ${params.filePath} (${params.languageId})`,
    `Instruction: ${params.instruction}`,
    '',
    'Prefix Context:',
    '```' + params.languageId,
    params.prefixContext,
    '```',
    '',
    'Target Code to Modify:',
    '```' + params.languageId,
    params.selectedCode,
    '```',
    '',
    'Suffix Context:',
    '```' + params.languageId,
    params.suffixContext,
    '```',
    '',
    'Output ONLY the exact replacement text for the Target Code block.',
  ].join('\n');

  return { systemPrompt, userPrompt };
}

export class AGInlineEditController implements vscode.Disposable {
  constructor(
    private readonly providerManager: ProviderManager,
    private readonly outputChannel: vscode.OutputChannel,
    private readonly checkpointManager?: CheckpointManager
  ) {}

  public async triggerInlineEdit(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showWarningMessage('AG AI Inline Edit: Open a text file first.');
      return;
    }

    const instruction = await vscode.window.showInputBox({
      prompt: 'Describe the change to apply at the selection/cursor (Ctrl+I)',
      placeHolder: 'e.g., "Add input validation and handle empty array case"',
    });
    if (!instruction || !instruction.trim()) {
      return;
    }

    const targetRange = editor.selection.isEmpty
      ? editor.document.lineAt(editor.selection.active.line).range
      : new vscode.Range(editor.selection.start, editor.selection.end);

    await this.runInlineEdit(editor, targetRange, instruction.trim());
  }

  public async runInlineEdit(
    editor: vscode.TextEditor,
    targetRange: vscode.Range,
    instruction: string
  ): Promise<boolean> {
    const provider = this.providerManager.getActiveProvider();
    if (!provider) {
      vscode.window.showErrorMessage('AG AI Inline Edit: No active AI provider configured.');
      return false;
    }

    const doc = editor.document;
    const relPath = vscode.workspace.asRelativePath(doc.uri);
    const fullText = doc.getText();
    const startOffset = doc.offsetAt(targetRange.start);
    const endOffset = doc.offsetAt(targetRange.end);

    const startLine = Math.max(0, targetRange.start.line - 40);
    const endLine = Math.min(doc.lineCount - 1, targetRange.end.line + 40);

    const prefixContext = doc.getText(
      new vscode.Range(new vscode.Position(startLine, 0), targetRange.start)
    );
    const selectedCode = doc.getText(targetRange);
    const suffixContext = doc.getText(
      new vscode.Range(targetRange.end, new vscode.Position(endLine, doc.lineAt(endLine).text.length))
    );

    const { systemPrompt, userPrompt } = buildInlineEditPrompt({
      filePath: relPath,
      languageId: doc.languageId,
      instruction,
      selectedCode,
      prefixContext,
      suffixContext,
    });

    let cleanCode = '';
    const abortController = new AbortController();

    try {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `AG AI Inline Edit (${relPath})`,
          cancellable: true,
        },
        async (progress, token) => {
          progress.report({ message: 'Generating targeted diff...' });
          const cancelSub = token.onCancellationRequested(() => abortController.abort());
          try {
            const request = {
              model: provider.config.model,
              messages: [
                { role: 'system' as const, content: systemPrompt },
                { role: 'user' as const, content: userPrompt },
              ],
              temperature: 0.2,
              stream: false,
              signal: abortController.signal,
            };

            let rawReply = '';
            if (typeof (this.providerManager as any).chatWithResilience === 'function') {
              const res = await this.providerManager.chatWithResilience(request, {
                requireTools: false,
                signal: abortController.signal,
              });
              rawReply = (res.response.choices[0]?.message?.content as string) || '';
            } else {
              const res = await provider.chat(request);
              rawReply = (res.choices[0]?.message?.content as string) || '';
            }
            cleanCode = extractInlineEditCode(rawReply);
          } finally {
            cancelSub.dispose();
          }
        }
      );
    } catch (err: unknown) {
      if (abortController.signal.aborted) {
        return false;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`Inline edit error: ${msg}`);
      vscode.window.showErrorMessage(`AG AI Inline Edit failed: ${msg}`);
      return false;
    }

    if (!cleanCode) {
      vscode.window.showInformationMessage('AG AI Inline Edit produced no code changes.');
      return false;
    }

    const proposedFullContent = fullText.slice(0, startOffset) + cleanCode + fullText.slice(endOffset);
    const diffProvider = AGDiffProvider.getInstance();
    if (diffProvider) {
      await diffProvider.showDiff(relPath, proposedFullContent, `AG Inline Edit: ${relPath}`);
    }

    const choice = await vscode.window.showInformationMessage(
      `Apply AG AI Inline Edit to ${relPath}?`,
      { modal: false },
      'Apply Edit',
      'Cancel'
    );

    if (choice !== 'Apply Edit') {
      return false;
    }

    let createdTempCkptId: string | undefined;
    if (this.checkpointManager) {
      if (!this.checkpointManager.getActiveCheckpoint()) {
        const ckpt = this.checkpointManager.createCheckpoint(`Inline Edit: ${relPath}`, 'user');
        createdTempCkptId = ckpt.id;
      }
      await this.checkpointManager.captureFileBeforeMutation(relPath);
    }

    const applied = await editor.edit((builder) => {
      builder.replace(targetRange, cleanCode);
    });

    if (createdTempCkptId && this.checkpointManager) {
      this.checkpointManager.completeCheckpoint(createdTempCkptId);
    }

    if (applied) {
      vscode.window.showInformationMessage(`AG AI Inline Edit applied to ${relPath}.`);
    }
    return applied;
  }

  private log(message: string): void {
    this.outputChannel.appendLine(`[InlineEdit] ${message}`);
  }

  public dispose(): void {
    // Stateless disposable controller
  }
}
