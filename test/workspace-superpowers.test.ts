import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import {
  clearMockFs,
  getMockFile,
  Location,
  Position,
  Range,
  resetMockCommands,
  resetMockWorkspaceFolders,
  setMockCommandHandler,
  setMockFile,
  setMockWorkspaceFolders,
  SymbolKind,
  Uri,
} from './vscode-mock';
import {
  isProtectedGitPath,
  resolveWorkspacePath,
} from '../src/tools/workspace-path';
import { ToolRegistry } from '../src/tools/tool-registry';
import { CheckpointManager } from '../src/agent/checkpoint-manager';
import { AgentEngine } from '../src/agent/engine';

describe('v0.15.0 Workspace Superpowers', () => {
  const outputChannel = {
    appendLine: () => {},
    dispose: () => {},
  } as any;

  let registry: ToolRegistry;

  beforeEach(() => {
    clearMockFs();
    resetMockWorkspaceFolders();
    resetMockCommands();
    registry = new ToolRegistry(outputChannel);
  });

  afterEach(() => {
    registry.dispose();
    clearMockFs();
    resetMockWorkspaceFolders();
    resetMockCommands();
  });

  describe('Multi-Root Workspace Path Resolver', () => {
    it('should resolve @folder, prefixed, and workspaceFolder-targeted paths across multi-root setups', () => {
      setMockWorkspaceFolders([
        { name: 'frontend', path: '/mock/repos/frontend', index: 0 },
        { name: 'backend', path: '/mock/repos/backend', index: 1 },
      ]);

      const atRes = resolveWorkspacePath('@backend/src/server.ts');
      assert.ok(atRes);
      assert.strictEqual(atRes.folder.name, 'backend');
      assert.strictEqual(atRes.uri.fsPath, '/mock/repos/backend/src/server.ts');
      assert.strictEqual(atRes.relativePath, 'backend/src/server.ts');

      const prefixRes = resolveWorkspacePath('backend/src/db.ts');
      assert.ok(prefixRes);
      assert.strictEqual(prefixRes.folder.name, 'backend');
      assert.strictEqual(prefixRes.uri.fsPath, '/mock/repos/backend/src/db.ts');

      const paramRes = resolveWorkspacePath('src/app.tsx', 'frontend');
      assert.ok(paramRes);
      assert.strictEqual(paramRes.folder.name, 'frontend');
      assert.strictEqual(paramRes.uri.fsPath, '/mock/repos/frontend/src/app.tsx');

      // Block path traversal outside multi-root
      assert.strictEqual(resolveWorkspacePath('@backend/../../secret.txt'), undefined);
      assert.strictEqual(resolveWorkspacePath('/etc/passwd'), undefined);
    });

    it('should detect protected .git paths reliably', () => {
      assert.strictEqual(isProtectedGitPath('.git/config'), true);
      assert.strictEqual(isProtectedGitPath('backend/.GIT/HEAD'), true);
      assert.strictEqual(isProtectedGitPath('src/.github/workflows/ci.yml'), false);
    });
  });

  describe('Complete Filesystem Superpowers + Checkpoint Rollback', () => {
    it('should support createDirectory, writeFile, fileInfo, copyFile, moveFile, deleteFile, and full rollback', async () => {
      const ckptMgr = new CheckpointManager(outputChannel);
      registry.setCheckpointManager(ckptMgr);
      ckptMgr.createCheckpoint('FS Superpowers Task', 'agent');

      const dirRes = await registry.executeTool('ag_createDirectory', { path: 'src/modules/auth' });
      assert.ok(dirRes.includes('Successfully created directory'));

      const writeRes = await registry.executeTool('ag_writeFile', {
        path: 'src/modules/auth/service.ts',
        content: 'export function login() {\n  return true;\n}',
      });
      assert.ok(writeRes.includes('Successfully wrote 3 lines'));

      const infoRaw = await registry.executeTool('ag_fileInfo', {
        path: 'src/modules/auth/service.ts',
      });
      const info = JSON.parse(infoRaw);
      assert.strictEqual(info.exists, true);
      assert.strictEqual(info.type, 'file');
      assert.strictEqual(info.lineCount, 3);

      const copyRes = await registry.executeTool('ag_copyFile', {
        sourcePath: 'src/modules/auth/service.ts',
        destinationPath: 'src/modules/auth/service.bak.ts',
      });
      assert.ok(copyRes.includes('Successfully copied'));
      assert.ok(getMockFile('/mock/workspace/src/modules/auth/service.bak.ts'));

      const moveRes = await registry.executeTool('ag_moveFile', {
        sourcePath: 'src/modules/auth/service.bak.ts',
        destinationPath: 'src/modules/auth/service.v2.ts',
      });
      assert.ok(moveRes.includes('Successfully moved'));
      assert.strictEqual(getMockFile('/mock/workspace/src/modules/auth/service.bak.ts'), undefined);
      assert.ok(getMockFile('/mock/workspace/src/modules/auth/service.v2.ts'));

      // Deleting non-empty directory without recursive should error cleanly
      const dirDelBlocked = await registry.executeTool('ag_deleteFile', {
        path: 'src/modules/auth',
        recursive: false,
      });
      assert.ok(dirDelBlocked.includes('Pass recursive: true'));

      // Create pre-existing file tracked in checkpoint before deleting recursively
      setMockFile('/mock/workspace/src/modules/auth/keep.ts', 'original keep content');
      await ckptMgr.captureFileBeforeMutation('src/modules/auth/keep.ts');

      const dirDelOk = await registry.executeTool('ag_deleteFile', {
        path: 'src/modules/auth',
        recursive: true,
      });
      assert.ok(dirDelOk.includes('Successfully deleted directory'));
      assert.strictEqual(getMockFile('/mock/workspace/src/modules/auth/keep.ts'), undefined);

      // Rollback must restore pre-existing keep.ts and delete files created inside checkpoint
      const rollback = await ckptMgr.rollbackCheckpoint();
      assert.strictEqual(rollback.success, true);
      assert.strictEqual(
        getMockFile('/mock/workspace/src/modules/auth/keep.ts'),
        'original keep content'
      );
      assert.strictEqual(getMockFile('/mock/workspace/src/modules/auth/service.ts'), undefined);

      // Security blocks for workspace root & .git
      const rootBlock = await registry.executeTool('ag_deleteFile', { path: '.', recursive: true });
      assert.ok(rootBlock.includes('workspace root'));
      const gitBlock = await registry.executeTool('ag_deleteFile', { path: '.git/HEAD' });
      assert.ok(gitBlock.includes('protected ".git"'));

      ckptMgr.dispose();
    });
  });

  describe('Real Regex Search, Find Files & Multi-Root Listing', () => {
    it('should execute regex search with contextLines, skip node_modules, and find files by glob', async () => {
      setMockFile(
        '/mock/workspace/src/api/users.ts',
        'import { db } from "./db";\nexport async function fetchUserById(id: string) {\n  return db.find(id);\n}'
      );
      setMockFile('/mock/workspace/src/api/orders.ts', 'export function FetchOrders() {}');
      setMockFile('/mock/workspace/node_modules/pkg/index.js', 'function fetchUserById() {}');

      const regexRes = await registry.executeTool('ag_searchWorkspace', {
        query: 'function\\s+fetch\\w+',
        isRegex: true,
        caseSensitive: true,
        contextLines: 1,
      });
      assert.ok(regexRes.includes('Found 1 match(es)'));
      assert.ok(regexRes.includes('src/api/users.ts:2: export async function fetchUserById'));
      assert.ok(regexRes.includes('src/api/users.ts-1- import { db }'));
      assert.ok(!regexRes.includes('node_modules'));

      const invalidRegex = await registry.executeTool('ag_searchWorkspace', {
        query: '[unclosed(',
        isRegex: true,
      });
      assert.ok(invalidRegex.includes('Invalid regular expression'));

      const foundFiles = await registry.executeTool('ag_findFiles', {
        pattern: 'src/**/*.ts',
      });
      assert.ok(foundFiles.includes('Found 2 file(s)'));
      assert.ok(foundFiles.includes('src/api/orders.ts'));
      assert.ok(foundFiles.includes('src/api/users.ts'));

      const workspacesJson = await registry.executeTool('ag_listWorkspaces', {});
      const parsedWs = JSON.parse(workspacesJson);
      assert.strictEqual(parsedWs.count, 1);
      assert.strictEqual(parsedWs.folders[0].name, 'workspace');
    });
  });

  describe('Native LSP Code Intelligence Tools', () => {
    it('should query document/workspace symbols, definitions (sanitizing external paths), references, and hover', async () => {
      setMockFile(
        '/mock/workspace/src/service.ts',
        'export class AuthService {\n  authenticate(): boolean {\n    return true;\n  }\n}'
      );

      setMockCommandHandler('vscode.executeDocumentSymbolProvider', async () => [
        {
          name: 'AuthService',
          kind: SymbolKind.Class,
          selectionRange: new Range(new Position(0, 13), new Position(0, 24)),
          children: [
            {
              name: 'authenticate',
              kind: SymbolKind.Method,
              detail: '(): boolean',
              selectionRange: new Range(new Position(1, 2), new Position(1, 14)),
            },
          ],
        },
      ]);

      setMockCommandHandler('vscode.executeDefinitionProvider', async () => [
        new Location(
          Uri.file('/mock/workspace/src/service.ts'),
          new Range(new Position(1, 2), new Position(1, 14))
        ),
        {
          targetUri: Uri.file('/external/system/node_modules/lib/index.d.ts'),
          targetSelectionRange: new Range(new Position(10, 0), new Position(10, 10)),
        },
      ]);

      setMockCommandHandler('vscode.executeReferenceProvider', async () => [
        new Location(
          Uri.file('/mock/workspace/src/service.ts'),
          new Range(new Position(1, 2), new Position(1, 14))
        ),
      ]);

      setMockCommandHandler('vscode.executeHoverProvider', async () => [
        {
          contents: [
            { language: 'typescript', value: '(method) AuthService.authenticate(): boolean' },
            'Validates active user session.',
          ],
        },
      ]);

      const symRes = await registry.executeTool('ag_findSymbols', {
        query: '',
        path: 'src/service.ts',
      });
      assert.ok(symRes.includes('[Class] AuthService (line 1)'));
      assert.ok(symRes.includes('[Method] authenticate — (): boolean (line 2)'));

      const defRes = await registry.executeTool('ag_getDefinition', {
        path: 'src/service.ts',
        line: 2,
        character: 3,
      });
      assert.ok(defRes.includes('src/service.ts:2:3'));
      assert.ok(defRes.includes('authenticate(): boolean'));
      assert.ok(defRes.includes('[external] index.d.ts:11:1'));
      assert.ok(!defRes.includes('/external/system/node_modules'));

      const refRes = await registry.executeTool('ag_findReferences', {
        path: 'src/service.ts',
        line: 2,
        character: 3,
      });
      assert.ok(refRes.includes('References (1/1)'));
      assert.ok(refRes.includes('src/service.ts:2:3'));

      const hoverRes = await registry.executeTool('ag_getHover', {
        path: 'src/service.ts',
        line: 2,
        character: 3,
      });
      assert.ok(hoverRes.includes('AuthService.authenticate(): boolean'));
      assert.ok(hoverRes.includes('Validates active user session.'));
    });
  });

  describe('Git Read-Only & Background Terminal Lifecycles', () => {
    let tempDir: string;

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-v15-'));
      setMockWorkspaceFolders([{ name: 'temprepo', path: tempDir, index: 0 }]);
    });

    afterEach(() => {
      registry.dispose();
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // Ignore temp cleanup races on Windows
      }
    });

    it('should execute parameterized gitStatus, gitDiff, gitLog and reject git option injection', async () => {
      fs.writeFileSync(path.join(tempDir, 'hello.txt'), 'line 1\n', 'utf8');
      execFileSync('git', ['init'], { cwd: tempDir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tempDir });
      execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: tempDir });
      execFileSync('git', ['add', 'hello.txt'], { cwd: tempDir });
      execFileSync('git', ['commit', '-m', 'Initial test commit'], { cwd: tempDir, stdio: 'ignore' });

      fs.writeFileSync(path.join(tempDir, 'hello.txt'), 'line 1\nline 2 modified\n', 'utf8');

      const statusOut = await registry.executeTool('ag_gitStatus', {});
      assert.ok(statusOut.includes('M hello.txt'));

      const diffOut = await registry.executeTool('ag_gitDiff', { path: 'hello.txt' });
      assert.ok(diffOut.includes('+line 2 modified'));

      const logOut = await registry.executeTool('ag_gitLog', { limit: 5 });
      assert.ok(logOut.includes('Initial test commit'));

      // Reject git option injection in baseRef
      const injectionBlocked = await registry.executeTool('ag_gitDiff', {
        baseRef: '--output=/tmp/pwned',
      });
      assert.ok(injectionBlocked.includes('Invalid git reference'));
    });

    it('should start, read incremental output, list, and stop background processes cleanly', async () => {
      const startRaw = await registry.executeTool('ag_startBackgroundCommand', {
        command: 'node -e "console.log(\'BG_BOOT\'); setInterval(() => console.log(\'BG_TICK\'), 120);"',
      });
      const started = JSON.parse(startRaw);
      assert.ok(started.processId.startsWith('proc_'));
      assert.strictEqual(started.status, 'running');

      await new Promise((r) => setTimeout(r, 250));

      const outRaw = await registry.executeTool('ag_getCommandOutput', {
        processId: started.processId,
        sinceLastRead: true,
      });
      const out = JSON.parse(outRaw);
      assert.strictEqual(out.processId, started.processId);

      const listRaw = await registry.executeTool('ag_listBackgroundCommands', {});
      const list = JSON.parse(listRaw);
      assert.strictEqual(list.length, 1);
      assert.strictEqual(list[0].processId, started.processId);

      const stopRaw = await registry.executeTool('ag_stopBackgroundCommand', {
        processId: started.processId,
      });
      const stopped = JSON.parse(stopRaw);
      assert.strictEqual(stopped.status, 'stopped');
    });
  });

  describe('Persistent Checkpoints & AgentEngine Approval Gates', () => {
    it('should persist checkpoints to storageUri across dispose() and re-initialize() for rollback', async () => {
      const storageUri = Uri.file('/mock/storage/ag-universal-ai');
      setMockFile('/mock/workspace/src/persisted.ts', 'export const V = 1;');

      const mgr1 = new CheckpointManager(outputChannel, storageUri as any);
      const ckpt = mgr1.createCheckpoint('Persisted Refactor', 'agent');
      await mgr1.captureFileBeforeMutation('src/persisted.ts');
      setMockFile('/mock/workspace/src/persisted.ts', 'export const V = 2;');
      await mgr1.flush();
      mgr1.dispose();

      // Rehydrate in a fresh manager instance
      const mgr2 = new CheckpointManager(outputChannel, storageUri as any);
      await mgr2.initialize();
      const restoredList = mgr2.listCheckpoints();
      assert.strictEqual(restoredList.length, 1);
      assert.strictEqual(restoredList[0].id, ckpt.id);
      assert.strictEqual(restoredList[0].status, 'completed');

      const rollback = await mgr2.rollbackCheckpoint(ckpt.id);
      assert.strictEqual(rollback.success, true);
      assert.strictEqual(getMockFile('/mock/workspace/src/persisted.ts'), 'export const V = 1;');
      mgr2.dispose();
    });

    it('should gate destructive FS and background terminal tools in AgentEngine', () => {
      const mockProviderManager = {
        getActiveProvider: () => undefined,
        lifecycleManager: undefined,
      } as any;
      const engine = new AgentEngine(mockProviderManager, registry, outputChannel);

      assert.strictEqual(engine.isMutatingTool('ag_deleteFile'), true);
      assert.strictEqual(engine.isMutatingTool('ag_moveFile'), true);
      assert.strictEqual(engine.isMutatingTool('ag_copyFile'), true);
      assert.strictEqual(engine.isMutatingTool('ag_createDirectory'), true);
      assert.strictEqual(engine.isMutatingTool('ag_startBackgroundCommand'), true);
      assert.strictEqual(engine.isMutatingTool('ag_findSymbols'), false);
      assert.strictEqual(engine.isMutatingTool('ag_gitDiff'), false);

      engine.dispose();
    });
  });
});
