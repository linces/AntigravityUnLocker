/**
 * AG Universal AI — Terminal & Background Process Tools
 *
 * Executes foreground shell commands and manages persistent background processes
 * confined strictly to active workspace roots with bounded output ring buffers.
 */

import * as vscode from 'vscode';
import { exec, execFile, spawn, type ChildProcess } from 'child_process';
import { resolveWorkspacePath } from './workspace-path';

const MAX_OUTPUT_LENGTH = 8000;
const DEFAULT_TIMEOUT_MS = 30000;
const MIN_TIMEOUT_MS = 1000;
const MAX_TIMEOUT_MS = 300000;
const MAX_BG_PROCESSES = 8;
const MAX_BG_BUFFER_CHARS = 65536;
const BG_INITIAL_WAIT_MS = 300;

interface BackgroundProcessEntry {
  id: string;
  pid: number | undefined;
  command: string;
  cwd: string;
  process: ChildProcess;
  output: string;
  readOffset: number;
  status: 'running' | 'exited' | 'stopped';
  exitCode: number | null;
  startedAt: number;
  endedAt?: number;
}

export class TerminalTools implements vscode.Disposable {
  private backgroundProcesses = new Map<string, BackgroundProcessEntry>();
  private nextBgSeq = 1;

  constructor(private readonly outputChannel: vscode.OutputChannel) {}

  /**
   * Run a command in the workspace and return stdout/stderr.
   */
  async runCommand(
    command: string,
    cwd?: string,
    timeoutMs?: number
  ): Promise<string> {
    const resolvedCwd = this.resolveWorkingDirectory(cwd);
    if ('error' in resolvedCwd) {
      return resolvedCwd.error;
    }

    if (this.isDangerous(command)) {
      return `Error: Command blocked for safety. Potentially destructive command detected: "${command}"`;
    }

    const effectiveTimeout = Math.min(
      Math.max(MIN_TIMEOUT_MS, timeoutMs || DEFAULT_TIMEOUT_MS),
      MAX_TIMEOUT_MS
    );

    this.log(`Running: ${command} (cwd: ${resolvedCwd.workingDir}, timeout: ${effectiveTimeout}ms)`);

    return new Promise((resolve) => {
      exec(
        command,
        {
          cwd: resolvedCwd.workingDir,
          timeout: effectiveTimeout,
          maxBuffer: 1024 * 1024,
          shell: process.platform === 'win32' ? 'powershell.exe' : '/bin/bash',
        },
        (error, stdout, stderr) => {
          const parts: string[] = [];
          parts.push(`$ ${command}\n`);

          if (stdout) {
            const trimmedStdout =
              stdout.length > MAX_OUTPUT_LENGTH
                ? stdout.substring(0, MAX_OUTPUT_LENGTH) + '\n... (output truncated)'
                : stdout;
            parts.push(`stdout:\n${trimmedStdout}`);
          }

          if (stderr) {
            const trimmedStderr =
              stderr.length > MAX_OUTPUT_LENGTH
                ? stderr.substring(0, MAX_OUTPUT_LENGTH) + '\n... (output truncated)'
                : stderr;
            parts.push(`stderr:\n${trimmedStderr}`);
          }

          if (error) {
            parts.push(`Exit code: ${error.code || 1}`);
            if (error.killed) {
              parts.push('Process was killed (timeout or signal).');
            }
          } else {
            parts.push('Exit code: 0 (success)');
          }

          resolve(parts.join('\n'));
        }
      );
    });
  }

  /**
   * Start a persistent background process (dev servers, file watchers, long tests).
   */
  async startBackgroundCommand(command: string, cwd?: string): Promise<string> {
    const resolvedCwd = this.resolveWorkingDirectory(cwd);
    if ('error' in resolvedCwd) {
      return resolvedCwd.error;
    }

    if (this.isDangerous(command)) {
      return `Error: Command blocked for safety. Potentially destructive command detected: "${command}"`;
    }

    const runningCount = Array.from(this.backgroundProcesses.values()).filter(
      (p) => p.status === 'running'
    ).length;
    if (runningCount >= MAX_BG_PROCESSES) {
      return `Error: Maximum concurrent background processes (${MAX_BG_PROCESSES}) reached. Stop an existing process first.`;
    }

    const id = `proc_${Date.now()}_${this.nextBgSeq++}`;
    const isWin = process.platform === 'win32';
    const shellBin = isWin ? 'powershell.exe' : '/bin/bash';
    const shellArgs = isWin ? ['-NoProfile', '-Command', command] : ['-c', command];

    this.log(`Starting background [${id}]: ${command} (cwd: ${resolvedCwd.workingDir})`);

    let child: ChildProcess;
    try {
      child = spawn(shellBin, shellArgs, {
        cwd: resolvedCwd.workingDir,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err: unknown) {
      return `Error starting background command: ${err instanceof Error ? err.message : String(err)}`;
    }

    const entry: BackgroundProcessEntry = {
      id,
      pid: child.pid,
      command,
      cwd: resolvedCwd.workingDir,
      process: child,
      output: '',
      readOffset: 0,
      status: 'running',
      exitCode: null,
      startedAt: Date.now(),
    };

    const appendOutput = (chunk: Buffer | string) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      entry.output += text;
      if (entry.output.length > MAX_BG_BUFFER_CHARS) {
        const overflow = entry.output.length - MAX_BG_BUFFER_CHARS;
        entry.output = entry.output.slice(overflow);
        entry.readOffset = Math.max(0, entry.readOffset - overflow);
      }
    };

    child.stdout?.on('data', appendOutput);
    child.stderr?.on('data', appendOutput);

    let settledInitial = false;
    const waitPromise = new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (!settledInitial) {
          settledInitial = true;
          resolve();
        }
      }, BG_INITIAL_WAIT_MS);
      if (typeof timer.unref === 'function') {
        timer.unref();
      }

      child.once('exit', (code) => {
        if (entry.status === 'running') {
          entry.status = 'exited';
        }
        entry.exitCode = code;
        entry.endedAt = Date.now();
        this.log(`Background process [${id}] exited with code ${code}`);
        if (!settledInitial) {
          settledInitial = true;
          clearTimeout(timer);
          resolve();
        }
      });

      child.once('error', (err) => {
        appendOutput(`\n[process error] ${err.message}\n`);
        entry.status = 'exited';
        entry.exitCode = 1;
        entry.endedAt = Date.now();
        if (!settledInitial) {
          settledInitial = true;
          clearTimeout(timer);
          resolve();
        }
      });
    });

    this.backgroundProcesses.set(id, entry);
    await waitPromise;

    entry.readOffset = entry.output.length;

    return JSON.stringify(
      {
        processId: entry.id,
        pid: entry.pid,
        command: entry.command,
        status: entry.status,
        exitCode: entry.exitCode,
        initialOutput: entry.output.slice(-MAX_OUTPUT_LENGTH),
      },
      null,
      2
    );
  }

  /**
   * Read captured stdout/stderr from a background process.
   */
  getCommandOutput(
    processId: string,
    tailLines: number = 100,
    sinceLastRead: boolean = false
  ): string {
    const entry = this.backgroundProcesses.get(processId);
    if (!entry) {
      return `Error: Background process "${processId}" not found.`;
    }

    let outputSlice: string;
    if (sinceLastRead) {
      outputSlice = entry.output.slice(entry.readOffset);
      entry.readOffset = entry.output.length;
    } else {
      const lines = entry.output.split(/\r?\n/);
      const maxLines = Math.min(Math.max(1, tailLines || 100), 1000);
      outputSlice = lines.slice(-maxLines).join('\n');
    }

    if (outputSlice.length > MAX_OUTPUT_LENGTH) {
      outputSlice = '... (truncated)\n' + outputSlice.slice(-MAX_OUTPUT_LENGTH);
    }

    return JSON.stringify(
      {
        processId: entry.id,
        pid: entry.pid,
        status: entry.status,
        exitCode: entry.exitCode,
        runningMs: (entry.endedAt || Date.now()) - entry.startedAt,
        output: outputSlice,
      },
      null,
      2
    );
  }

  /**
   * Terminate a running background process cleanly.
   */
  async stopBackgroundCommand(processId: string): Promise<string> {
    const entry = this.backgroundProcesses.get(processId);
    if (!entry) {
      return `Error: Background process "${processId}" not found.`;
    }

    if (entry.status !== 'running') {
      return JSON.stringify(
        {
          processId: entry.id,
          status: entry.status,
          exitCode: entry.exitCode,
          message: 'Process already terminated.',
        },
        null,
        2
      );
    }

    entry.status = 'stopped';
    entry.endedAt = Date.now();
    await this.killChildTree(entry.process, entry.pid);
    this.log(`Stopped background process [${processId}]`);

    return JSON.stringify(
      {
        processId: entry.id,
        pid: entry.pid,
        status: entry.status,
        message: 'Background process stopped.',
      },
      null,
      2
    );
  }

  /**
   * List all tracked background processes and their live states.
   */
  listBackgroundCommands(): string {
    const list = Array.from(this.backgroundProcesses.values()).map((e) => ({
      processId: e.id,
      pid: e.pid,
      command: e.command,
      status: e.status,
      exitCode: e.exitCode,
      startedAt: e.startedAt,
      endedAt: e.endedAt,
      bufferedBytes: e.output.length,
    }));

    return JSON.stringify(list, null, 2);
  }

  public dispose(): void {
    for (const entry of this.backgroundProcesses.values()) {
      if (entry.status === 'running') {
        entry.status = 'stopped';
        entry.endedAt = Date.now();
        if (process.platform === 'win32' && entry.pid) {
          try {
            execFile('taskkill', ['/PID', String(entry.pid), '/T', '/F'], () => {});
          } catch {
            // Ignore taskkill errors during dispose
          }
        }
        try {
          entry.process.kill();
        } catch {
          // Ignore kill errors during dispose
        }
      }
      this.detachStreams(entry.process);
    }
    this.backgroundProcesses.clear();
  }

  // ─── Private ──────────────────────────────────────────────────────────────

  private resolveWorkingDirectory(cwd?: string): { workingDir: string } | { error: string } {
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (!workspaceFolders || workspaceFolders.length === 0) {
      return { error: 'Error: No workspace folder open.' };
    }

    if (cwd && cwd.trim()) {
      const resolved = resolveWorkspacePath(cwd.trim());
      if (!resolved) {
        this.log(`Path traversal attempt blocked: cwd "${cwd}" resolves outside workspace`);
        return {
          error: `Error: Working directory "${cwd}" resolves outside the active workspace. Execution blocked.`,
        };
      }
      return { workingDir: resolved.uri.fsPath };
    }

    return { workingDir: workspaceFolders[0].uri.fsPath };
  }

  private detachStreams(child: ChildProcess): void {
    try {
      child.stdout?.removeAllListeners();
      child.stderr?.removeAllListeners();
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.unref();
    } catch {
      // Ignore stream cleanup errors
    }
  }

  private async killChildTree(child: ChildProcess, pid?: number): Promise<void> {
    // On Windows, walk the process tree via taskkill BEFORE killing parent PID so grandchildren do not orphan
    if (process.platform === 'win32' && pid) {
      await new Promise<void>((resolve) => {
        execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => resolve());
      });
    }

    try {
      child.kill('SIGTERM');
    } catch {
      // Ignore if already dead
    }

    this.detachStreams(child);
  }

  /**
   * Basic safety check for potentially destructive commands.
   */
  private isDangerous(command: string): boolean {
    const lower = command.toLowerCase().trim();
    const dangerous = [
      'rm -rf /',
      'rm -rf *',
      'format c:',
      'del /s /q c:',
      'rmdir /s /q c:',
      'del /f /s /q',
      'mkfs',
      ':(){:|:&};:',
      'dd if=/dev/zero',
      'shutdown',
      'reboot',
      'halt',
      'init 0',
    ];
    return dangerous.some((d) => lower.includes(d));
  }

  private log(message: string): void {
    this.outputChannel.appendLine(`[TerminalTools] ${message}`);
  }
}
