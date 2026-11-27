/**
 * AG Universal AI — Complete Filesystem Tools
 *
 * Workspace-confined file and directory operations: read, write, list,
 * createDirectory, deleteFile, moveFile, copyFile, and fileInfo,
 * integrated with Copy-on-Write Checkpoints and diff previews.
 */

import * as vscode from 'vscode';
import * as path from 'path';
import type { CheckpointManager } from '../agent/checkpoint-manager';
import {
  getWorkspaceRoots,
  isProtectedGitPath,
  normalizeForComparison,
  resolveWorkspacePath,
} from './workspace-path';

const MAX_READ_CHARS = 60000;
const MAX_CHECKPOINT_WALK_FILES = 200;
const MAX_STAT_LINECOUNT_BYTES = 512 * 1024;
const SKIP_RECURSIVE_DIRS = new Set(['node_modules', '.git']);

export class FileTools {
  private checkpointManager?: CheckpointManager;

  constructor(private readonly outputChannel: vscode.OutputChannel) {}

  public setCheckpointManager(manager: CheckpointManager): void {
    this.checkpointManager = manager;
  }

  /**
   * Read file contents from the workspace (full or line slice).
   */
  async readFile(
    filePath: string,
    startLine?: number,
    endLine?: number,
    workspaceFolder?: string
  ): Promise<string> {
    const resolved = resolveWorkspacePath(filePath, workspaceFolder);
    if (!resolved) {
      return `Error: Could not resolve path "${filePath}". Is a workspace folder open?`;
    }

    try {
      const doc = await vscode.workspace.openTextDocument(resolved.uri);

      if (startLine !== undefined || endLine !== undefined) {
        const effStart = Math.max(1, startLine ?? 1);
        const effEnd = Math.min(doc.lineCount, endLine ?? doc.lineCount);
        if (effStart > doc.lineCount || effEnd < effStart) {
          return `Error: Invalid line range ${effStart}-${effEnd} for "${filePath}" (${doc.lineCount} lines).`;
        }
        const startIdx = effStart - 1;
        const endIdx = effEnd - 1;
        const range = new vscode.Range(
          new vscode.Position(startIdx, 0),
          new vscode.Position(endIdx, doc.lineAt(endIdx).text.length)
        );
        let content = doc.getText(range);
        if (content.length > MAX_READ_CHARS) {
          content =
            content.slice(0, MAX_READ_CHARS) +
            `\n... [truncated at ${MAX_READ_CHARS} chars; request a smaller line range]`;
        }
        return `File: ${filePath} (lines ${effStart}-${effEnd} of ${doc.lineCount})\n\`\`\`${doc.languageId}\n${content}\n\`\`\``;
      }

      let content = doc.getText();
      const totalLines = doc.lineCount;
      let suffix = '';
      if (content.length > MAX_READ_CHARS) {
        content = content.slice(0, MAX_READ_CHARS);
        suffix = `\n... [truncated at ${MAX_READ_CHARS} chars of ${totalLines} lines; use startLine/endLine to read sections]`;
      }
      return `File: ${filePath} (${totalLines} lines, ${doc.languageId})\n\`\`\`${doc.languageId}\n${content}${suffix}\n\`\`\``;
    } catch (err: unknown) {
      return `Error reading "${filePath}": ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /**
   * Write content to a file in the workspace (auto-creates parent directories).
   */
  async writeFile(
    filePath: string,
    content: string,
    workspaceFolder?: string
  ): Promise<string> {
    const resolved = resolveWorkspacePath(filePath, workspaceFolder);
    if (!resolved) {
      return `Error: Could not resolve path "${filePath}". Is a workspace folder open?`;
    }

    try {
      await this.ensureParentDirectory(resolved.uri, resolved.folder.uri);

      if (this.checkpointManager) {
        await this.checkpointManager.captureFileBeforeMutation(resolved.relativePath);
      }

      const encoder = new TextEncoder();
      const data = encoder.encode(content);
      await vscode.workspace.fs.writeFile(resolved.uri, data);

      const lineCount = content.split('\n').length;
      this.log(`Wrote ${lineCount} lines to ${filePath}`);
      return `Successfully wrote ${lineCount} lines to ${filePath}`;
    } catch (err: unknown) {
      return `Error writing "${filePath}": ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /**
   * Create a directory (recursively creating missing parent directories inside the workspace).
   */
  async createDirectory(dirPath: string, workspaceFolder?: string): Promise<string> {
    const clean = (dirPath ?? '').trim();
    if (!clean || clean === '.') {
      return 'Error: Please specify a valid directory path to create.';
    }

    const resolved = resolveWorkspacePath(clean, workspaceFolder);
    if (!resolved) {
      return `Error: Could not resolve path "${dirPath}". Resolves outside active workspace or no workspace open.`;
    }
    if (isProtectedGitPath(resolved.relativePath)) {
      return `Error: Refusing to modify protected ".git" directory: "${dirPath}".`;
    }

    try {
      await vscode.workspace.fs.createDirectory(resolved.uri);
      this.log(`Created directory: ${resolved.relativePath}`);
      return `Successfully created directory "${resolved.relativePath}".`;
    } catch (err: unknown) {
      return `Error creating directory "${dirPath}": ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /**
   * Delete a workspace file or directory cleanly with Checkpoint preservation.
   */
  async deleteFile(
    targetPath: string,
    recursive: boolean = false,
    workspaceFolder?: string
  ): Promise<string> {
    const resolved = resolveWorkspacePath(targetPath, workspaceFolder);
    if (!resolved) {
      return `Error: Could not resolve path "${targetPath}". Resolves outside active workspace or no workspace open.`;
    }
    if (resolved.isRoot) {
      return 'Error: Refusing to delete the workspace root folder.';
    }
    if (isProtectedGitPath(resolved.relativePath)) {
      return `Error: Refusing to delete protected ".git" path: "${targetPath}".`;
    }

    try {
      const stat = await vscode.workspace.fs.stat(resolved.uri);
      const isDir = (stat.type & vscode.FileType.Directory) !== 0;

      if (isDir && !recursive) {
        return `Error: "${targetPath}" is a directory. Pass recursive: true to delete it.`;
      }

      if (this.checkpointManager) {
        await this.captureSubtreeForCheckpoint(resolved.uri, resolved.relativePath, isDir);
      }

      try {
        await vscode.workspace.fs.delete(resolved.uri, { recursive, useTrash: true });
      } catch {
        await vscode.workspace.fs.delete(resolved.uri, { recursive, useTrash: false });
      }

      this.log(`Deleted ${isDir ? 'directory' : 'file'}: ${resolved.relativePath}`);
      return `Successfully deleted ${isDir ? 'directory' : 'file'} "${resolved.relativePath}".`;
    } catch (err: unknown) {
      return `Error deleting "${targetPath}": ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /**
   * Preview a delete operation for Human-in-the-Loop diff review.
   */
  async previewDeleteFile(
    targetPath: string,
    workspaceFolder?: string
  ): Promise<{ original: string; proposed: string; isDirectory: boolean } | { error: string }> {
    const resolved = resolveWorkspacePath(targetPath, workspaceFolder);
    if (!resolved) {
      return { error: `Could not resolve path "${targetPath}".` };
    }

    try {
      const stat = await vscode.workspace.fs.stat(resolved.uri);
      const isDir = (stat.type & vscode.FileType.Directory) !== 0;
      if (isDir) {
        return { original: '', proposed: '', isDirectory: true };
      }
      const data = await vscode.workspace.fs.readFile(resolved.uri);
      return {
        original: new TextDecoder().decode(data),
        proposed: '',
        isDirectory: false,
      };
    } catch (err: unknown) {
      return { error: `Error inspecting "${targetPath}": ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  /**
   * Move or rename a file/directory within workspace bounds.
   */
  async moveFile(
    sourcePath: string,
    destinationPath: string,
    overwrite: boolean = false,
    workspaceFolder?: string
  ): Promise<string> {
    const src = resolveWorkspacePath(sourcePath, workspaceFolder);
    if (!src) {
      return `Error: Could not resolve source path "${sourcePath}" inside workspace.`;
    }
    const dst = resolveWorkspacePath(destinationPath, workspaceFolder);
    if (!dst) {
      return `Error: Could not resolve destination path "${destinationPath}" inside workspace.`;
    }
    if (src.isRoot || dst.isRoot) {
      return 'Error: Refusing to move workspace root folders.';
    }
    if (isProtectedGitPath(src.relativePath) || isProtectedGitPath(dst.relativePath)) {
      return 'Error: Refusing to modify protected ".git" paths.';
    }

    try {
      const stat = await vscode.workspace.fs.stat(src.uri);
      const isDir = (stat.type & vscode.FileType.Directory) !== 0;

      if (this.checkpointManager) {
        await this.captureSubtreeForCheckpoint(src.uri, src.relativePath, isDir);
        await this.captureDestinationForCheckpoint(dst.uri, dst.relativePath);
      }

      await this.ensureParentDirectory(dst.uri, dst.folder.uri);
      await vscode.workspace.fs.rename(src.uri, dst.uri, { overwrite });

      this.log(`Moved "${src.relativePath}" -> "${dst.relativePath}"`);
      return `Successfully moved "${src.relativePath}" to "${dst.relativePath}".`;
    } catch (err: unknown) {
      return `Error moving "${sourcePath}" to "${destinationPath}": ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /**
   * Copy a file or directory within workspace bounds.
   */
  async copyFile(
    sourcePath: string,
    destinationPath: string,
    overwrite: boolean = false,
    workspaceFolder?: string
  ): Promise<string> {
    const src = resolveWorkspacePath(sourcePath, workspaceFolder);
    if (!src) {
      return `Error: Could not resolve source path "${sourcePath}" inside workspace.`;
    }
    const dst = resolveWorkspacePath(destinationPath, workspaceFolder);
    if (!dst) {
      return `Error: Could not resolve destination path "${destinationPath}" inside workspace.`;
    }
    if (isProtectedGitPath(src.relativePath) || isProtectedGitPath(dst.relativePath)) {
      return 'Error: Refusing to copy protected ".git" paths.';
    }

    try {
      await vscode.workspace.fs.stat(src.uri);

      if (this.checkpointManager) {
        await this.captureDestinationForCheckpoint(dst.uri, dst.relativePath);
      }

      await this.ensureParentDirectory(dst.uri, dst.folder.uri);
      await vscode.workspace.fs.copy(src.uri, dst.uri, { overwrite });

      this.log(`Copied "${src.relativePath}" -> "${dst.relativePath}"`);
      return `Successfully copied "${src.relativePath}" to "${dst.relativePath}".`;
    } catch (err: unknown) {
      return `Error copying "${sourcePath}" to "${destinationPath}": ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /**
   * Inspect metadata (type, size, timestamps, lineCount for text files).
   */
  async getFileInfo(targetPath: string, workspaceFolder?: string): Promise<string> {
    const resolved = resolveWorkspacePath(targetPath, workspaceFolder);
    if (!resolved) {
      return `Error: Could not resolve path "${targetPath}".`;
    }

    try {
      const stat = await vscode.workspace.fs.stat(resolved.uri);
      const isDir = (stat.type & vscode.FileType.Directory) !== 0;
      const isSymlink = (stat.type & vscode.FileType.SymbolicLink) !== 0;
      const type = isDir ? 'directory' : isSymlink ? 'symlink' : 'file';

      let lineCount: number | undefined;
      let isBinary: boolean | undefined;
      if (!isDir && stat.size <= MAX_STAT_LINECOUNT_BYTES) {
        try {
          const raw = await vscode.workspace.fs.readFile(resolved.uri);
          const sampleLen = Math.min(raw.length, 4096);
          let hasNull = false;
          for (let i = 0; i < sampleLen; i++) {
            if (raw[i] === 0) {
              hasNull = true;
              break;
            }
          }
          isBinary = hasNull;
          if (!hasNull) {
            const text = new TextDecoder().decode(raw);
            lineCount = text.length === 0 ? 0 : text.split(/\r?\n/).length;
          }
        } catch {
          // Ignore optional lineCount error
        }
      }

      return JSON.stringify(
        {
          exists: true,
          path: resolved.relativePath,
          workspaceFolder: resolved.folder.name,
          type,
          sizeBytes: stat.size,
          ctime: stat.ctime,
          mtime: stat.mtime,
          ...(lineCount !== undefined ? { lineCount } : {}),
          ...(isBinary !== undefined ? { isBinary } : {}),
        },
        null,
        2
      );
    } catch (err: unknown) {
      return JSON.stringify(
        {
          exists: false,
          path: resolved.relativePath,
          error: err instanceof Error ? err.message : String(err),
        },
        null,
        2
      );
    }
  }

  /**
   * Preview a write operation returning original content (if file exists) and proposed content.
   */
  async previewWriteFile(
    filePath: string,
    content: string
  ): Promise<{ original: string; proposed: string; isNew: boolean } | { error: string }> {
    const resolved = resolveWorkspacePath(filePath);
    if (!resolved) {
      return { error: `Could not resolve path "${filePath}". Is a workspace folder open?` };
    }

    try {
      let original = '';
      let isNew = true;
      try {
        await vscode.workspace.fs.stat(resolved.uri);
        const doc = await vscode.workspace.openTextDocument(resolved.uri);
        original = doc.getText();
        isNew = false;
      } catch {
        original = '';
        isNew = true;
      }

      return { original, proposed: content, isNew };
    } catch (err: unknown) {
      return { error: `Error inspecting "${filePath}": ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  /**
   * List files in a directory (supports recursive maxDepth and multi-root workspaces).
   */
  async listFiles(
    dirPath: string,
    recursive: boolean,
    maxDepth: number = 3,
    workspaceFolder?: string
  ): Promise<string> {
    const roots = getWorkspaceRoots();
    if (roots.length === 0) {
      return `Error: Could not resolve path "${dirPath}". Is a workspace folder open?`;
    }

    const depthLimit = Math.min(Math.max(1, Math.floor(maxDepth || 3)), 8);
    const trimmed = (dirPath ?? '').trim();

    if (roots.length > 1 && !workspaceFolder && (trimmed === '' || trimmed === '.')) {
      const lines: string[] = [`Workspace roots (${roots.length}):\n`];
      for (const root of roots) {
        lines.push(`[ROOT] ${root.name}/`);
        if (recursive) {
          const sub = await this.listFilesRecursive(`@${root.name}`, 1, depthLimit);
          lines.push(...sub);
        }
      }
      return lines.join('\n');
    }

    const resolved = resolveWorkspacePath(trimmed || '.', workspaceFolder);
    if (!resolved) {
      return `Error: Could not resolve path "${dirPath}". Is a workspace folder open?`;
    }

    try {
      const entries = await vscode.workspace.fs.readDirectory(resolved.uri);
      const lines: string[] = [`Contents of ${dirPath || '.'}:\n`];

      const sorted = entries.sort((a, b) => {
        if (a[1] === b[1]) {
          return a[0].localeCompare(b[0]);
        }
        return a[1] === vscode.FileType.Directory ? -1 : 1;
      });

      const baseTarget = resolved.isRoot
        ? roots.length > 1
          ? `@${resolved.folder.name}`
          : ''
        : trimmed;

      for (const [name, type] of sorted) {
        const icon = type === vscode.FileType.Directory ? '[DIR]' : '[FILE]';
        lines.push(`${icon} ${name}${type === vscode.FileType.Directory ? '/' : ''}`);

        if (recursive && type === vscode.FileType.Directory) {
          if (SKIP_RECURSIVE_DIRS.has(name)) {
            lines.push('  ... (skipped)');
            continue;
          }
          const subPath = baseTarget ? `${baseTarget.replace(/\/$/, '')}/${name}` : name;
          const subEntries = await this.listFilesRecursive(subPath, 1, depthLimit);
          lines.push(...subEntries);
        }
      }

      return lines.join('\n');
    } catch (err: unknown) {
      return `Error listing "${dirPath}": ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  public resolveUri(filePath: string, workspaceFolder?: string): vscode.Uri | undefined {
    const resolved = resolveWorkspacePath(filePath, workspaceFolder);
    if (!resolved) {
      this.log(`Path traversal attempt blocked or missing workspace: "${filePath}"`);
      return undefined;
    }
    return resolved.uri;
  }

  // ─── Private ──────────────────────────────────────────────────────────────

  private async ensureParentDirectory(
    targetUri: vscode.Uri,
    folderRootUri: vscode.Uri
  ): Promise<void> {
    const targetFs = targetUri.fsPath.replace(/\\/g, '/');
    const parentPosix = path.posix.dirname(targetFs);
    const rootNorm = normalizeForComparison(folderRootUri.fsPath);
    const parentNorm = normalizeForComparison(parentPosix);

    if (parentNorm === rootNorm || !parentNorm.startsWith(rootNorm + '/')) {
      return;
    }

    try {
      await vscode.workspace.fs.createDirectory(vscode.Uri.file(parentPosix));
    } catch {
      // Directory already exists or mock handles implicit parents
    }
  }

  private async captureDestinationForCheckpoint(
    dstUri: vscode.Uri,
    dstRel: string
  ): Promise<void> {
    if (!this.checkpointManager) {
      return;
    }
    try {
      const dstStat = await vscode.workspace.fs.stat(dstUri);
      const dstIsDir = (dstStat.type & vscode.FileType.Directory) !== 0;
      await this.captureSubtreeForCheckpoint(dstUri, dstRel, dstIsDir);
    } catch {
      // Destination does not exist yet -> capture as newly created file target
      await this.checkpointManager.captureFileBeforeMutation(dstRel);
    }
  }

  private async captureSubtreeForCheckpoint(
    uri: vscode.Uri,
    relPath: string,
    isDir: boolean
  ): Promise<void> {
    if (!this.checkpointManager) {
      return;
    }
    if (!isDir) {
      await this.checkpointManager.captureFileBeforeMutation(relPath);
      return;
    }

    let captured = 0;
    const walk = async (dirUri: vscode.Uri, dirRel: string): Promise<void> => {
      if (captured >= MAX_CHECKPOINT_WALK_FILES) {
        return;
      }
      let entries: [string, vscode.FileType][];
      try {
        entries = await vscode.workspace.fs.readDirectory(dirUri);
      } catch {
        return;
      }
      for (const [name, type] of entries) {
        if (captured >= MAX_CHECKPOINT_WALK_FILES) {
          break;
        }
        const childUri = vscode.Uri.joinPath(dirUri, name);
        const childRel = `${dirRel.replace(/\/$/, '')}/${name}`;
        if ((type & vscode.FileType.Directory) !== 0) {
          await walk(childUri, childRel);
        } else {
          await this.checkpointManager!.captureFileBeforeMutation(childRel);
          captured++;
        }
      }
    };

    await walk(uri, relPath);
  }

  private async listFilesRecursive(
    dirPath: string,
    depth: number,
    maxDepth: number
  ): Promise<string[]> {
    if (depth >= maxDepth) {
      return [`${'  '.repeat(depth)}... (max depth reached)`];
    }

    const resolved = resolveWorkspacePath(dirPath);
    if (!resolved) {
      return [];
    }

    try {
      const entries = await vscode.workspace.fs.readDirectory(resolved.uri);
      const sorted = entries.sort((a, b) => {
        if (a[1] === b[1]) {
          return a[0].localeCompare(b[0]);
        }
        return a[1] === vscode.FileType.Directory ? -1 : 1;
      });
      const lines: string[] = [];
      const indent = '  '.repeat(depth);

      for (const [name, type] of sorted) {
        const icon = type === vscode.FileType.Directory ? '[DIR]' : '[FILE]';
        lines.push(`${indent}${icon} ${name}${type === vscode.FileType.Directory ? '/' : ''}`);

        if (type === vscode.FileType.Directory) {
          if (SKIP_RECURSIVE_DIRS.has(name)) {
            lines.push(`${indent}  ... (skipped)`);
            continue;
          }
          const subLines = await this.listFilesRecursive(
            `${dirPath.replace(/\/$/, '')}/${name}`,
            depth + 1,
            maxDepth
          );
          lines.push(...subLines);
        }
      }

      return lines;
    } catch {
      return [];
    }
  }

  private log(message: string): void {
    this.outputChannel.appendLine(`[FileTools] ${message}`);
  }
}
