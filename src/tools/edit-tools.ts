/**
 * AG Universal AI — Edit Tools
 *
 * Precise file editing tools for replacing specific code blocks (substring matching)
 * without rewriting entire files.
 */

import * as vscode from 'vscode';
import type { CheckpointManager } from '../agent/checkpoint-manager';
import { resolveWorkspacePath } from './workspace-path';

export interface ReplacementChunk {
  targetContent: string;
  replacementContent: string;
}

export class EditTools {
  private checkpointManager?: CheckpointManager;

  constructor(private readonly outputChannel: vscode.OutputChannel) {}

  public setCheckpointManager(manager: CheckpointManager): void {
    this.checkpointManager = manager;
  }

  /**
   * Replace a specific target string in a file with replacement string.
   * Requires targetContent to be unique in the file.
   */
  async replaceInFile(
    filePath: string,
    targetContent: string,
    replacementContent: string
  ): Promise<string> {
    const uri = this.resolveUri(filePath);
    if (!uri) {
      return `Error: Could not resolve path "${filePath}". Is a workspace folder open?`;
    }

    try {
      const doc = await vscode.workspace.openTextDocument(uri);
      const fullText = doc.getText();

      const occurrences = fullText.split(targetContent).length - 1;
      if (occurrences === 0) {
        return `Error: Target content not found in "${filePath}". Ensure exact character-for-character matching.`;
      }
      if (occurrences > 1) {
        return `Error: Target content found ${occurrences} times in "${filePath}". Include more surrounding code context to make targetContent unique.`;
      }

      if (this.checkpointManager) {
        await this.checkpointManager.captureFileBeforeMutation(filePath);
      }

      const updatedText = fullText.replace(targetContent, replacementContent);
      const encoder = new TextEncoder();
      await vscode.workspace.fs.writeFile(uri, encoder.encode(updatedText));

      this.log(`Successfully replaced text block in ${filePath}`);
      return `Successfully replaced text block in "${filePath}".`;
    } catch (err: unknown) {
      return `Error replacing text in "${filePath}": ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /**
   * Apply multiple non-contiguous replacements in a single file.
   */
  async multiReplaceInFile(
    filePath: string,
    replacements: ReplacementChunk[]
  ): Promise<string> {
    const uri = this.resolveUri(filePath);
    if (!uri) {
      return `Error: Could not resolve path "${filePath}". Is a workspace folder open?`;
    }

    if (!replacements || replacements.length === 0) {
      return `Error: No replacements provided for "${filePath}".`;
    }

    try {
      const doc = await vscode.workspace.openTextDocument(uri);
      let updatedText = doc.getText();
      let appliedCount = 0;

      for (let i = 0; i < replacements.length; i++) {
        const { targetContent, replacementContent } = replacements[i];
        const occurrences = updatedText.split(targetContent).length - 1;

        if (occurrences === 0) {
          return `Error at replacement #${i + 1}: Target content not found in "${filePath}".`;
        }
        if (occurrences > 1) {
          return `Error at replacement #${i + 1}: Target content found ${occurrences} times in "${filePath}". Provide unique context.`;
        }

        updatedText = updatedText.replace(targetContent, replacementContent);
        appliedCount++;
      }

      if (this.checkpointManager) {
        await this.checkpointManager.captureFileBeforeMutation(filePath);
      }

      const encoder = new TextEncoder();
      await vscode.workspace.fs.writeFile(uri, encoder.encode(updatedText));

      this.log(`Successfully applied ${appliedCount} replacement chunks to ${filePath}`);
      return `Successfully applied ${appliedCount} replacement chunk(s) to "${filePath}".`;
    } catch (err: unknown) {
      return `Error multi-replacing in "${filePath}": ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /**
   * Preview a replacement in a file without modifying disk.
   */
  async previewReplace(
    filePath: string,
    targetContent: string,
    replacementContent: string
  ): Promise<{ original: string; proposed: string } | { error: string }> {
    const uri = this.resolveUri(filePath);
    if (!uri) {
      return { error: `Could not resolve path "${filePath}". Is a workspace folder open?` };
    }

    try {
      const doc = await vscode.workspace.openTextDocument(uri);
      const fullText = doc.getText();

      const occurrences = fullText.split(targetContent).length - 1;
      if (occurrences === 0) {
        return { error: `Target content not found in "${filePath}". Ensure exact character-for-character matching.` };
      }
      if (occurrences > 1) {
        return { error: `Target content found ${occurrences} times in "${filePath}". Include more surrounding code context.` };
      }

      const proposed = fullText.replace(targetContent, replacementContent);
      return { original: fullText, proposed };
    } catch (err: unknown) {
      return { error: `Error opening "${filePath}": ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  /**
   * Preview multiple non-contiguous replacements in a single file without modifying disk.
   */
  async previewMultiReplace(
    filePath: string,
    replacements: ReplacementChunk[]
  ): Promise<{ original: string; proposed: string } | { error: string }> {
    const uri = this.resolveUri(filePath);
    if (!uri) {
      return { error: `Could not resolve path "${filePath}". Is a workspace folder open?` };
    }

    if (!replacements || replacements.length === 0) {
      return { error: `No replacements provided for "${filePath}".` };
    }

    try {
      const doc = await vscode.workspace.openTextDocument(uri);
      const original = doc.getText();
      let updatedText = original;

      for (let i = 0; i < replacements.length; i++) {
        const { targetContent, replacementContent } = replacements[i];
        const occurrences = updatedText.split(targetContent).length - 1;

        if (occurrences === 0) {
          return { error: `Error at replacement #${i + 1}: Target content not found in "${filePath}".` };
        }
        if (occurrences > 1) {
          return { error: `Error at replacement #${i + 1}: Target content found ${occurrences} times in "${filePath}".` };
        }

        updatedText = updatedText.replace(targetContent, replacementContent);
      }

      return { original, proposed: updatedText };
    } catch (err: unknown) {
      return { error: `Error opening "${filePath}": ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  // ─── Private ──────────────────────────────────────────────────────────────

  private resolveUri(filePath: string): vscode.Uri | undefined {
    const resolved = resolveWorkspacePath(filePath);
    if (!resolved) {
      this.log(`Path resolution blocked or missing workspace for "${filePath}"`);
      return undefined;
    }
    return resolved.uri;
  }

  private log(message: string): void {
    this.outputChannel.appendLine(`[EditTools] ${message}`);
  }
}
