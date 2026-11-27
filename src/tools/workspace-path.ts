/**
 * AG Universal AI — Unified Multi-Root Workspace Path Resolver
 *
 * Single source of truth for resolving relative, @folder-prefixed, and confined
 * absolute paths across single-root and multi-root VS Code workspaces.
 */

import * as vscode from 'vscode';
import * as path from 'path';

export interface ResolvedWorkspacePath {
  uri: vscode.Uri;
  folder: vscode.WorkspaceFolder;
  relativePath: string;
  normalizedFsPath: string;
  isRoot: boolean;
}

export interface WorkspaceRootInfo {
  name: string;
  index: number;
  uri: vscode.Uri;
  fsPath: string;
}

/**
 * Normalize a filesystem path for case-insensitive workspace confinement checks.
 */
export function normalizeForComparison(fsPath: string): string {
  const normalized = path.posix.normalize(fsPath.replace(/\\/g, '/')).toLowerCase();
  return normalized.length > 1 ? normalized.replace(/\/$/, '') : normalized;
}

/**
 * Returns true if any segment of the path targets `.git` internals.
 */
export function isProtectedGitPath(targetPath: string): boolean {
  const segments = targetPath
    .replace(/\\/g, '/')
    .split('/')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return segments.includes('.git');
}

/**
 * Return all currently open workspace folders.
 */
export function getWorkspaceRoots(): WorkspaceRootInfo[] {
  const folders = vscode.workspace.workspaceFolders || [];
  return folders.map((folder) => ({
    name: folder.name,
    index: folder.index,
    uri: folder.uri,
    fsPath: folder.uri.fsPath,
  }));
}

/**
 * Format a URI as workspace-relative (including folder prefix in multi-root workspaces).
 */
export function toWorkspaceRelativePath(uri: vscode.Uri): string {
  const folders = vscode.workspace.workspaceFolders || [];
  const includeWorkspaceFolder = folders.length > 1;
  return vscode.workspace.asRelativePath(uri, includeWorkspaceFolder);
}

function findWorkspaceFolder(
  folders: readonly vscode.WorkspaceFolder[],
  name: string
): vscode.WorkspaceFolder | undefined {
  const exact = folders.find((f) => f.name === name);
  if (exact) {
    return exact;
  }
  const lower = name.toLowerCase();
  return folders.find((f) => f.name.toLowerCase() === lower);
}

function isConfined(targetNorm: string, rootNorm: string): boolean {
  if (rootNorm === '/') {
    return targetNorm.startsWith('/');
  }
  return targetNorm === rootNorm || targetNorm.startsWith(rootNorm + '/');
}

function buildResolvedResult(
  uri: vscode.Uri,
  folder: vscode.WorkspaceFolder,
  totalFolders: number,
  targetNorm: string,
  rootNorm: string
): ResolvedWorkspacePath {
  const isRoot = targetNorm === rootNorm;
  const rootOriginal = folder.uri.fsPath.replace(/\\/g, '/').replace(/\/$/, '');
  const targetOriginal = uri.fsPath.replace(/\\/g, '/').replace(/\/$/, '');
  const subRel = isRoot
    ? ''
    : targetOriginal.slice(rootOriginal.length).replace(/^\/+/, '');

  const relativePath =
    totalFolders > 1
      ? subRel
        ? `${folder.name}/${subRel}`
        : folder.name
      : subRel || '.';

  return {
    uri,
    folder,
    relativePath,
    normalizedFsPath: targetNorm,
    isRoot,
  };
}

/**
 * Resolve a user/LLM-supplied path inside the active workspace(s) with strict confinement.
 * Supports:
 *  - Relative paths (`src/index.ts`, `.`, `""`)
 *  - `@folderName/sub/path` or `@folderName` multi-root addressing
 *  - Multi-root folder prefixing (`backend/src/index.ts`)
 *  - Explicit `workspaceFolderName` selector
 *  - Confined absolute paths inside one of the open workspace roots
 */
export function resolveWorkspacePath(
  inputPath: string,
  workspaceFolderName?: string
): ResolvedWorkspacePath | undefined {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    return undefined;
  }

  let raw = (inputPath ?? '').trim();
  let selectedFolder: vscode.WorkspaceFolder | undefined;

  if (workspaceFolderName && workspaceFolderName.trim()) {
    selectedFolder = findWorkspaceFolder(folders, workspaceFolderName.trim());
    if (!selectedFolder) {
      return undefined;
    }
  }

  // Handle @folderName/... shorthand when explicit workspaceFolderName was not provided
  if (!selectedFolder && raw.startsWith('@')) {
    const slashMatch = raw.match(/^@([^/\\]+)(?:[/\\](.*))?$/);
    if (slashMatch) {
      const candidateFolder = findWorkspaceFolder(folders, slashMatch[1]);
      if (candidateFolder) {
        selectedFolder = candidateFolder;
        raw = (slashMatch[2] ?? '').trim() || '.';
      }
    }
  }

  const normalizedSlashes = raw.replace(/\\/g, '/');
  const isAbsolute =
    path.posix.isAbsolute(normalizedSlashes) || /^[a-zA-Z]:\//.test(normalizedSlashes);

  if (isAbsolute) {
    const candidateUri = vscode.Uri.file(normalizedSlashes);
    const targetNorm = normalizeForComparison(candidateUri.fsPath);

    if (selectedFolder) {
      const rootNorm = normalizeForComparison(selectedFolder.uri.fsPath);
      if (isConfined(targetNorm, rootNorm)) {
        return buildResolvedResult(
          candidateUri,
          selectedFolder,
          folders.length,
          targetNorm,
          rootNorm
        );
      }
      return undefined;
    }

    for (const folder of folders) {
      const rootNorm = normalizeForComparison(folder.uri.fsPath);
      if (isConfined(targetNorm, rootNorm)) {
        return buildResolvedResult(
          candidateUri,
          folder,
          folders.length,
          targetNorm,
          rootNorm
        );
      }
    }
    return undefined;
  }

  // Relative path resolution
  let cleanRel = normalizedSlashes.replace(/^\/+/, '');

  if (!selectedFolder && folders.length > 1 && cleanRel && cleanRel !== '.') {
    const firstSlash = cleanRel.indexOf('/');
    const firstSeg = firstSlash === -1 ? cleanRel : cleanRel.slice(0, firstSlash);
    const matched = findWorkspaceFolder(folders, firstSeg);
    if (matched) {
      selectedFolder = matched;
      cleanRel = firstSlash === -1 ? '.' : cleanRel.slice(firstSlash + 1) || '.';
    }
  }

  const targetFolder = selectedFolder || folders[0];
  const isRootTarget = cleanRel === '' || cleanRel === '.';
  const candidateUri = isRootTarget
    ? targetFolder.uri
    : vscode.Uri.joinPath(targetFolder.uri, cleanRel);

  const rootNorm = normalizeForComparison(targetFolder.uri.fsPath);
  const targetNorm = normalizeForComparison(candidateUri.fsPath);

  if (!isConfined(targetNorm, rootNorm)) {
    return undefined;
  }

  return buildResolvedResult(
    candidateUri,
    targetFolder,
    folders.length,
    targetNorm,
    rootNorm
  );
}
