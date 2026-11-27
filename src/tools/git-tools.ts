/**
 * AG Universal AI — Read-Only Git Inspection Tools
 *
 * Uses parameterized child_process.execFile('git', ...) without shell interpolation
 * so agents can inspect repository status, diffs, and commit history safely.
 */

import * as vscode from 'vscode';
import { execFile } from 'child_process';
import { resolveWorkspacePath } from './workspace-path';

const MAX_DIFF_LENGTH = 12000;
const GIT_TIMEOUT_MS = 15000;
const SAFE_GIT_REF_REGEX = /^[A-Za-z0-9._/~^:@{}]+$/;

export class GitTools {
  constructor(private readonly outputChannel: vscode.OutputChannel) {}

  /**
   * Inspect current Git branch and working tree status.
   */
  public async gitStatus(workspaceFolder?: string): Promise<string> {
    const root = resolveWorkspacePath('.', workspaceFolder);
    if (!root) {
      return workspaceFolder
        ? `Error: Workspace folder "${workspaceFolder}" not found.`
        : 'Error: No workspace folder open.';
    }

    const res = await this.execGit(['status', '--porcelain=v1', '-b'], root.folder.uri.fsPath);
    if (res.exitCode !== 0) {
      return `Error running git status: ${res.stderr.trim() || `Exit code ${res.exitCode}`}`;
    }

    const lines = res.stdout.split(/\r?\n/).filter((l) => l.length > 0);
    if (lines.length === 0) {
      return 'Working tree clean (no changes).';
    }

    const branchLine = lines[0].startsWith('## ') ? lines[0].slice(3) : 'unknown';
    const changes = lines[0].startsWith('## ') ? lines.slice(1) : lines;

    if (changes.length === 0) {
      return `Branch: ${branchLine}\nWorking tree clean (no pending modifications).`;
    }

    return `Branch: ${branchLine}\nChanged entries (${changes.length}):\n${changes.join('\n')}`;
  }

  /**
   * Inspect unified diff of uncommitted changes or against a valid base reference.
   */
  public async gitDiff(
    filePath?: string,
    staged: boolean = false,
    baseRef?: string,
    workspaceFolder?: string
  ): Promise<string> {
    let targetFolder: vscode.WorkspaceFolder | undefined;
    let relativeToFolder: string | undefined;

    if (filePath && filePath.trim()) {
      const resolved = resolveWorkspacePath(filePath, workspaceFolder);
      if (!resolved) {
        return `Error: Could not resolve path "${filePath}" inside active workspace.`;
      }
      targetFolder = resolved.folder;
      const rootPrefix = resolved.folder.name + '/';
      relativeToFolder =
        (vscode.workspace.workspaceFolders?.length || 0) > 1 &&
        resolved.relativePath.startsWith(rootPrefix)
          ? resolved.relativePath.slice(rootPrefix.length)
          : resolved.relativePath;
    } else {
      const root = resolveWorkspacePath('.', workspaceFolder);
      if (!root) {
        return workspaceFolder
          ? `Error: Workspace folder "${workspaceFolder}" not found.`
          : 'Error: No workspace folder open.';
      }
      targetFolder = root.folder;
    }

    if (baseRef !== undefined && baseRef.trim() !== '') {
      const trimmedRef = baseRef.trim();
      if (trimmedRef.startsWith('-') || !SAFE_GIT_REF_REGEX.test(trimmedRef)) {
        return `Error: Invalid git reference "${baseRef}". Option flags and unsafe characters are not allowed.`;
      }
    }

    const args = ['diff', '--no-ext-diff'];
    if (staged) {
      args.push('--staged');
    }
    if (baseRef && baseRef.trim()) {
      args.push(baseRef.trim());
    }
    if (relativeToFolder && relativeToFolder !== '.') {
      args.push('--', relativeToFolder);
    }

    const res = await this.execGit(args, targetFolder.uri.fsPath);
    if (res.exitCode !== 0) {
      return `Error running git diff: ${res.stderr.trim() || `Exit code ${res.exitCode}`}`;
    }

    if (!res.stdout.trim()) {
      return filePath
        ? `No diff for "${filePath}" (${staged ? 'staged' : 'working tree'}).`
        : `No ${staged ? 'staged ' : ''}changes in working tree.`;
    }

    if (res.stdout.length > MAX_DIFF_LENGTH) {
      return (
        res.stdout.slice(0, MAX_DIFF_LENGTH) +
        `\n\n... (diff truncated at ${MAX_DIFF_LENGTH} chars; specify "path" to inspect an individual file)`
      );
    }

    return res.stdout;
  }

  /**
   * Show recent Git commit history (single-line summary entries).
   */
  public async gitLog(
    limit: number = 15,
    filePath?: string,
    workspaceFolder?: string
  ): Promise<string> {
    const safeLimit = Math.min(Math.max(1, Math.floor(limit || 15)), 50);
    let targetFolder: vscode.WorkspaceFolder;
    let relativeToFolder: string | undefined;

    if (filePath && filePath.trim()) {
      const resolved = resolveWorkspacePath(filePath, workspaceFolder);
      if (!resolved) {
        return `Error: Could not resolve path "${filePath}" inside active workspace.`;
      }
      targetFolder = resolved.folder;
      const rootPrefix = resolved.folder.name + '/';
      relativeToFolder =
        (vscode.workspace.workspaceFolders?.length || 0) > 1 &&
        resolved.relativePath.startsWith(rootPrefix)
          ? resolved.relativePath.slice(rootPrefix.length)
          : resolved.relativePath;
    } else {
      const root = resolveWorkspacePath('.', workspaceFolder);
      if (!root) {
        return workspaceFolder
          ? `Error: Workspace folder "${workspaceFolder}" not found.`
          : 'Error: No workspace folder open.';
      }
      targetFolder = root.folder;
    }

    const args = [
      'log',
      '-n',
      String(safeLimit),
      '--pretty=format:%h | %ad | %an | %s',
      '--date=short',
    ];
    if (relativeToFolder && relativeToFolder !== '.') {
      args.push('--', relativeToFolder);
    }

    const res = await this.execGit(args, targetFolder.uri.fsPath);
    if (res.exitCode !== 0) {
      return `Error running git log: ${res.stderr.trim() || `Exit code ${res.exitCode}`}`;
    }

    if (!res.stdout.trim()) {
      return 'No commit history found.';
    }

    return `Git log (latest ${safeLimit}):\n\n${res.stdout.trim()}`;
  }

  private execGit(
    args: string[],
    cwd: string
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    this.log(`git ${args.join(' ')} (cwd: ${cwd})`);
    return new Promise((resolve) => {
      execFile(
        'git',
        args,
        {
          cwd,
          timeout: GIT_TIMEOUT_MS,
          maxBuffer: 2 * 1024 * 1024,
        },
        (error, stdout, stderr) => {
          if (error) {
            const code = typeof (error as any).code === 'number' ? (error as any).code : 1;
            resolve({
              stdout: stdout || '',
              stderr: stderr || error.message,
              exitCode: code,
            });
            return;
          }
          resolve({
            stdout: stdout || '',
            stderr: stderr || '',
            exitCode: 0,
          });
        }
      );
    });
  }

  private log(message: string): void {
    this.outputChannel.appendLine(`[GitTools] ${message}`);
  }
}
