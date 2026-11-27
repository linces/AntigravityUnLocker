/**
 * AG Universal AI — Tool Registry
 *
 * Registers Language Model Tools that the AI agent can invoke
 * during chat interactions. These tools enable agentic workflows
 * like reading files, running commands, and searching the workspace.
 */

import * as vscode from 'vscode';
import { FileTools } from './file-tools';
import { EditTools, ReplacementChunk } from './edit-tools';
import { TerminalTools } from './terminal-tools';
import { WorkspaceTools } from './workspace-tools';
import { LspTools } from './lsp-tools';
import { GitTools } from './git-tools';
import { WebTools } from './web-tools';
import { getBuiltInToolRiskLevel } from './tool-risk';
import type { CustomToolForge } from './custom-tool-forge';
import { WorkspaceIndexer } from '../agent/workspace-indexer';
import type { DomainRulesManager } from '../domains/domain-rules-manager';
import type { SubagentManager } from '../agent/subagent-manager';
import type { CheckpointManager } from '../agent/checkpoint-manager';
import type { ProjectMemoryCategory, ProjectMemoryManager } from '../agent/project-memory';
import type { AgentMode, AgentRunOptions, ToolRiskLevel } from '../agent/approval';

export class ToolRegistry implements vscode.Disposable {
  private disposables: vscode.Disposable[] = [];
  private outputChannel: vscode.OutputChannel;
  private domainRulesManager?: DomainRulesManager;
  private subagentManager?: SubagentManager;
  private checkpointManager?: CheckpointManager;
  private customToolForge?: CustomToolForge;
  private memoryManager?: ProjectMemoryManager;

  public readonly fileTools: FileTools;
  public readonly editTools: EditTools;
  public readonly terminalTools: TerminalTools;
  public readonly workspaceTools: WorkspaceTools;
  public readonly lspTools: LspTools;
  public readonly gitTools: GitTools;
  public readonly webTools: WebTools;

  private dynamicTools = new Map<
    string,
    {
      definition: {
        type: 'function';
        function: { name: string; description: string; parameters: Record<string, unknown> };
      };
      handler: (args: Record<string, unknown>) => Promise<string>;
      serverId?: string;
      riskLevel?: ToolRiskLevel;
    }
  >();

  constructor(
    outputChannel: vscode.OutputChannel,
    domainRulesManager?: DomainRulesManager
  ) {
    this.outputChannel = outputChannel;
    this.domainRulesManager = domainRulesManager;
    this.fileTools = new FileTools(outputChannel);
    this.editTools = new EditTools(outputChannel);
    this.terminalTools = new TerminalTools(outputChannel);
    this.workspaceTools = new WorkspaceTools(outputChannel);
    this.lspTools = new LspTools(outputChannel);
    this.gitTools = new GitTools(outputChannel);
    this.webTools = new WebTools(outputChannel);
  }

  public setDomainRulesManager(manager: DomainRulesManager): void {
    this.domainRulesManager = manager;
  }

  public setSubagentManager(manager: SubagentManager): void {
    this.subagentManager = manager;
  }

  public getSubagentManager(): SubagentManager | undefined {
    return this.subagentManager;
  }

  public setCheckpointManager(manager: CheckpointManager): void {
    this.checkpointManager = manager;
    this.fileTools.setCheckpointManager(manager);
    this.editTools.setCheckpointManager(manager);
    this.customToolForge?.setCheckpointManager(manager);
    this.memoryManager?.setCheckpointManager(manager);
  }

  public setProjectMemoryManager(manager: ProjectMemoryManager): void {
    this.memoryManager = manager;
  }

  public getProjectMemoryManager(): ProjectMemoryManager | undefined {
    return this.memoryManager;
  }

  public setCustomToolForge(forge: CustomToolForge): void {
    this.customToolForge = forge;
  }

  public getCustomToolForge(): CustomToolForge | undefined {
    return this.customToolForge;
  }

  /**
   * Register a dynamic tool (from an external MCP server or CustomToolForge).
   */
  public registerDynamicTool(
    definition: {
      type: 'function';
      function: { name: string; description: string; parameters: Record<string, unknown> };
    },
    handler: (args: Record<string, unknown>) => Promise<string>,
    serverId?: string,
    riskLevel?: ToolRiskLevel
  ): vscode.Disposable {
    const toolName = definition.function.name;
    this.dynamicTools.set(toolName, { definition, handler, serverId, riskLevel });
    this.log(`Dynamic tool registered: ${toolName}${serverId ? ` (source: ${serverId})` : ''}`);

    return {
      dispose: () => {
        const cur = this.dynamicTools.get(toolName);
        if (cur && cur.handler === handler) {
          this.dynamicTools.delete(toolName);
          this.log(`Dynamic tool unregistered: ${toolName}`);
        }
      },
    };
  }

  /**
   * Resolve the effective risk level for any built-in or dynamic tool.
   */
  public getToolRiskLevel(toolName: string): ToolRiskLevel {
    const dyn = this.dynamicTools.get(toolName);
    if (dyn) {
      return dyn.riskLevel ?? 'exec';
    }
    return getBuiltInToolRiskLevel(toolName);
  }

  /**
   * Return tool definitions filtered for the active AgentMode (Plan/Ask keep read-only tools only).
   */
  public getToolDefinitionsForMode(mode: AgentMode): Array<{
    type: 'function';
    function: { name: string; description: string; parameters: Record<string, unknown> };
  }> {
    const all = this.getToolDefinitions();
    if (mode === 'agent') {
      return all;
    }
    return all.filter((t) => this.getToolRiskLevel(t.function.name) === 'read');
  }

  /**
   * Unregister all dynamic tools registered by a specific server.
   */
  public unregisterDynamicTools(serverId: string): void {
    for (const [toolName, tool] of this.dynamicTools.entries()) {
      if (tool.serverId === serverId) {
        this.dynamicTools.delete(toolName);
        this.log(`Dynamic MCP tool removed for server "${serverId}": ${toolName}`);
      }
    }
  }

  /**
   * Register all tools with VS Code.
   */
  public register(context: vscode.ExtensionContext): void {
    // Register tool commands that the chat participant can invoke
    this.registerToolCommands(context);
    this.log('Tool registry initialized with file, terminal, and workspace tools');
  }

  /**
   * Get the tool definitions for passing to the LLM.
   */
  public getToolDefinitions(): Array<{
    type: 'function';
    function: { name: string; description: string; parameters: Record<string, unknown> };
  }> {
    const baseTools: Array<{
      type: 'function';
      function: { name: string; description: string; parameters: Record<string, unknown> };
    }> = [
      // ─── File Tools ───────────────────────────────────────────────────────
      {
        type: 'function' as const,
        function: {
          name: 'ag_readFile',
          description:
            'Read the contents of a file in the workspace. Returns the full file text or a requested line slice.',
          parameters: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description:
                  'Relative path from workspace root (or @folder/path in multi-root workspaces).',
              },
              startLine: {
                type: 'number',
                description: 'Optional start line (1-indexed).',
              },
              endLine: {
                type: 'number',
                description: 'Optional end line (1-indexed, inclusive).',
              },
              workspaceFolder: {
                type: 'string',
                description: 'Optional workspace root folder name in multi-root setups.',
              },
            },
            required: ['path'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_writeFile',
          description:
            'Write content to a file in the workspace. Creates parent directories and the file if needed.',
          parameters: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description: 'Relative path from workspace root (or @folder/path).',
              },
              content: {
                type: 'string',
                description: 'The full content to write to the file.',
              },
              workspaceFolder: {
                type: 'string',
                description: 'Optional workspace root folder name in multi-root setups.',
              },
            },
            required: ['path', 'content'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_createDirectory',
          description:
            'Create a directory (and missing parent directories) inside the workspace.',
          parameters: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description: 'Relative directory path to create.',
              },
              workspaceFolder: {
                type: 'string',
                description: 'Optional workspace root folder name.',
              },
            },
            required: ['path'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_deleteFile',
          description:
            'Delete a file or directory from the workspace (captured in active Checkpoint for rollback).',
          parameters: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description: 'Relative path of the file or directory to delete.',
              },
              recursive: {
                type: 'boolean',
                description: 'Required true when deleting a directory and its contents. Default: false.',
              },
              workspaceFolder: {
                type: 'string',
                description: 'Optional workspace root folder name.',
              },
            },
            required: ['path'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_moveFile',
          description:
            'Move or rename a file or directory within the workspace.',
          parameters: {
            type: 'object',
            properties: {
              sourcePath: {
                type: 'string',
                description: 'Existing relative path to move or rename.',
              },
              destinationPath: {
                type: 'string',
                description: 'Target relative path.',
              },
              overwrite: {
                type: 'boolean',
                description: 'Whether to overwrite destination if it already exists. Default: false.',
              },
              workspaceFolder: {
                type: 'string',
                description: 'Optional workspace root folder name.',
              },
            },
            required: ['sourcePath', 'destinationPath'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_copyFile',
          description:
            'Copy a file or directory to another location inside the workspace.',
          parameters: {
            type: 'object',
            properties: {
              sourcePath: {
                type: 'string',
                description: 'Existing relative path to copy.',
              },
              destinationPath: {
                type: 'string',
                description: 'Destination relative path.',
              },
              overwrite: {
                type: 'boolean',
                description: 'Whether to overwrite destination if it exists. Default: false.',
              },
              workspaceFolder: {
                type: 'string',
                description: 'Optional workspace root folder name.',
              },
            },
            required: ['sourcePath', 'destinationPath'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_fileInfo',
          description:
            'Inspect metadata (existence, type, byte size, timestamps, lineCount) for a workspace file or folder.',
          parameters: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description: 'Relative path to inspect.',
              },
              workspaceFolder: {
                type: 'string',
                description: 'Optional workspace root folder name.',
              },
            },
            required: ['path'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_replaceInFile',
          description:
            'Precise code edit tool. Replace a specific unique code block in a file with new replacement code.',
          parameters: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description: 'Relative path to the file from workspace root.',
              },
              targetContent: {
                type: 'string',
                description: 'Exact text substring to find and replace. Must match target file uniquely.',
              },
              replacementContent: {
                type: 'string',
                description: 'Exact text replacement string.',
              },
            },
            required: ['path', 'targetContent', 'replacementContent'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_multiReplaceInFile',
          description:
            'Apply multiple non-contiguous substring code block replacements in a single file.',
          parameters: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description: 'Relative path to the file from workspace root.',
              },
              replacements: {
                type: 'array',
                description: 'Array of replacement objects with targetContent and replacementContent.',
                items: {
                  type: 'object',
                  properties: {
                    targetContent: { type: 'string', description: 'Exact target text to find.' },
                    replacementContent: { type: 'string', description: 'Replacement text.' },
                  },
                  required: ['targetContent', 'replacementContent'],
                },
              },
            },
            required: ['path', 'replacements'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_listFiles',
          description:
            'List files and directories in a workspace folder (supports depth control and multi-root).',
          parameters: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description:
                  'Relative path to list (e.g., "src/"). Use "" or "." for workspace root(s).',
              },
              recursive: {
                type: 'boolean',
                description: 'If true, list files recursively. Default: false.',
              },
              maxDepth: {
                type: 'number',
                description: 'Maximum recursion depth (1-8). Default: 3.',
              },
              workspaceFolder: {
                type: 'string',
                description: 'Optional workspace root folder name.',
              },
            },
            required: ['path'],
          },
        },
      },

      // ─── Terminal Tools ───────────────────────────────────────────────────
      {
        type: 'function' as const,
        function: {
          name: 'ag_runCommand',
          description:
            'Run a foreground shell command in the workspace terminal. Returns stdout and stderr.',
          parameters: {
            type: 'object',
            properties: {
              command: {
                type: 'string',
                description: 'The shell command to execute.',
              },
              cwd: {
                type: 'string',
                description: 'Working directory (relative to workspace). Default: workspace root.',
              },
              timeoutMs: {
                type: 'number',
                description: 'Execution timeout in milliseconds (1000-300000). Default: 30000.',
              },
            },
            required: ['command'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_startBackgroundCommand',
          description:
            'Start a persistent background process (dev server, watcher, long task) and return its processId and initial output.',
          parameters: {
            type: 'object',
            properties: {
              command: {
                type: 'string',
                description: 'The shell command to launch in the background.',
              },
              cwd: {
                type: 'string',
                description: 'Working directory (relative to workspace).',
              },
            },
            required: ['command'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_getCommandOutput',
          description:
            'Read captured stdout/stderr and live status from a background process started via ag_startBackgroundCommand.',
          parameters: {
            type: 'object',
            properties: {
              processId: {
                type: 'string',
                description: 'The processId returned by ag_startBackgroundCommand.',
              },
              tailLines: {
                type: 'number',
                description: 'Number of trailing lines to return when sinceLastRead is false. Default: 100.',
              },
              sinceLastRead: {
                type: 'boolean',
                description: 'If true, return only new output captured since the previous read.',
              },
            },
            required: ['processId'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_stopBackgroundCommand',
          description: 'Terminate a running background process by processId.',
          parameters: {
            type: 'object',
            properties: {
              processId: {
                type: 'string',
                description: 'The processId to stop.',
              },
            },
            required: ['processId'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_listBackgroundCommands',
          description: 'List all tracked background processes and their current status.',
          parameters: {
            type: 'object',
            properties: {},
            required: [],
          },
        },
      },

      // ─── Workspace Tools ──────────────────────────────────────────────────
      {
        type: 'function' as const,
        function: {
          name: 'ag_searchWorkspace',
          description:
            'Search for literal text or regular expressions across workspace files with optional context lines.',
          parameters: {
            type: 'object',
            properties: {
              query: {
                type: 'string',
                description: 'Search string or regular expression pattern.',
              },
              includes: {
                type: 'string',
                description: 'Glob pattern for files to include (e.g., "**/*.ts"). Default: all files.',
              },
              maxResults: {
                type: 'number',
                description: 'Maximum matches to return (1-500). Default: 50.',
              },
              isRegex: {
                type: 'boolean',
                description: 'Treat query as a regular expression. Default: false.',
              },
              caseSensitive: {
                type: 'boolean',
                description: 'Perform case-sensitive matching. Default: false.',
              },
              excludes: {
                type: 'string',
                description: 'Comma-separated glob patterns to exclude in addition to default ignores.',
              },
              contextLines: {
                type: 'number',
                description: 'Number of surrounding context lines (0-3). Default: 0.',
              },
            },
            required: ['query'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_findFiles',
          description: 'Find workspace files matching a glob pattern.',
          parameters: {
            type: 'object',
            properties: {
              pattern: {
                type: 'string',
                description: 'Glob pattern (e.g., "**/*.test.ts" or "src/**/*.tsx").',
              },
              excludes: {
                type: 'string',
                description: 'Optional comma-separated exclude globs.',
              },
              maxResults: {
                type: 'number',
                description: 'Maximum file paths to return (1-500). Default: 100.',
              },
            },
            required: ['pattern'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_listWorkspaces',
          description: 'List open workspace root folders and multi-root addressing hints.',
          parameters: {
            type: 'object',
            properties: {},
            required: [],
          },
        },
      },

      // ─── Native LSP Code Intelligence Tools ───────────────────────────────
      {
        type: 'function' as const,
        function: {
          name: 'ag_findSymbols',
          description:
            'Find symbols in a file outline (when path is given) or across the workspace via native LSP.',
          parameters: {
            type: 'object',
            properties: {
              query: {
                type: 'string',
                description: 'Symbol name filter (empty string returns all document symbols).',
              },
              path: {
                type: 'string',
                description: 'Optional relative file path to inspect its document symbol outline.',
              },
              maxResults: {
                type: 'number',
                description: 'Maximum symbols to return (1-200). Default: 50.',
              },
            },
            required: ['query'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_getDefinition',
          description: 'Resolve symbol definition location(s) at 1-indexed line and character via native LSP.',
          parameters: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description: 'Relative path to the source file.',
              },
              line: {
                type: 'number',
                description: '1-indexed line number.',
              },
              character: {
                type: 'number',
                description: '1-indexed column character offset. Default: 1.',
              },
            },
            required: ['path', 'line'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_findReferences',
          description: 'Find all references to the symbol at 1-indexed line and character via native LSP.',
          parameters: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description: 'Relative path to the source file.',
              },
              line: {
                type: 'number',
                description: '1-indexed line number.',
              },
              character: {
                type: 'number',
                description: '1-indexed column character offset. Default: 1.',
              },
              maxResults: {
                type: 'number',
                description: 'Maximum reference locations to return (1-200). Default: 50.',
              },
            },
            required: ['path', 'line'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_getHover',
          description: 'Get type signature and documentation hover at 1-indexed line and character via native LSP.',
          parameters: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description: 'Relative path to the source file.',
              },
              line: {
                type: 'number',
                description: '1-indexed line number.',
              },
              character: {
                type: 'number',
                description: '1-indexed column character offset. Default: 1.',
              },
            },
            required: ['path', 'line'],
          },
        },
      },

      // ─── Git Read-Only Tools ──────────────────────────────────────────────
      {
        type: 'function' as const,
        function: {
          name: 'ag_gitStatus',
          description: 'Show current Git branch and working tree status (read-only).',
          parameters: {
            type: 'object',
            properties: {
              workspaceFolder: {
                type: 'string',
                description: 'Optional workspace root folder name.',
              },
            },
            required: [],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_gitDiff',
          description: 'Show unified Git diff for working tree, staged changes, or against a base ref.',
          parameters: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description: 'Optional relative file path to filter diff.',
              },
              staged: {
                type: 'boolean',
                description: 'Inspect staged changes (--staged). Default: false.',
              },
              baseRef: {
                type: 'string',
                description: 'Optional commit/branch ref (e.g., "HEAD~1", "main").',
              },
              workspaceFolder: {
                type: 'string',
                description: 'Optional workspace root folder name.',
              },
            },
            required: [],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_gitLog',
          description: 'Show recent Git commit history summary (read-only).',
          parameters: {
            type: 'object',
            properties: {
              limit: {
                type: 'number',
                description: 'Number of commits to return (1-50). Default: 15.',
              },
              path: {
                type: 'string',
                description: 'Optional relative file path to scope history.',
              },
              workspaceFolder: {
                type: 'string',
                description: 'Optional workspace root folder name.',
              },
            },
            required: [],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_getSelection',
          description:
            'Get the currently selected text in the active editor. Returns the selection and file info.',
          parameters: {
            type: 'object',
            properties: {},
            required: [],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_getDiagnostics',
          description:
            'Get current diagnostics (errors, warnings) for a file or the entire workspace.',
          parameters: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description:
                  'Relative file path to get diagnostics for. Omit for all workspace diagnostics.',
              },
            },
            required: [],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_workspaceDigest',
          description:
            'Get a compact overview and categorized digest of all relevant files and folders in the workspace.',
          parameters: {
            type: 'object',
            properties: {
              maxFiles: {
                type: 'number',
                description: 'Maximum number of files to index (default: 60).',
              },
            },
            required: [],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_getWorkspaceRules',
          description:
            'Inspect active workspace rules, domain directives, and coding guidelines (.agents, .cursor, .windsurf, Copilot, Claude).',
          parameters: {
            type: 'object',
            properties: {
              activeFilePath: {
                type: 'string',
                description: 'Optional relative file path to filter pattern-matched rules (globs).',
              },
            },
            required: [],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_delegateTask',
          description:
            'Delegate an isolated mission to a specialized subagent (coder, security, reviewer, planner) with its own independent reasoning context.',
          parameters: {
            type: 'object',
            properties: {
              personaId: {
                type: 'string',
                enum: ['coder', 'security', 'reviewer', 'planner'],
                description: 'The specialized persona to execute this sub-task.',
              },
              taskDescription: {
                type: 'string',
                description: 'Detailed instructions and mission objective for the subagent.',
              },
              contextSummary: {
                type: 'string',
                description: 'Optional relevant file snippets, context, or requirements to pass to the subagent.',
              },
            },
            required: ['personaId', 'taskDescription'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_delegateParallelTasks',
          description:
            'Delegate multiple tasks simultaneously to specialized subagents in parallel (e.g. running a security audit and a test review concurrently).',
          parameters: {
            type: 'object',
            properties: {
              tasks: {
                type: 'array',
                description: 'List of tasks to execute concurrently.',
                items: {
                  type: 'object',
                  properties: {
                    personaId: {
                      type: 'string',
                      enum: ['coder', 'security', 'reviewer', 'planner'],
                      description: 'The persona for this sub-task.',
                    },
                    taskDescription: {
                      type: 'string',
                      description: 'Detailed mission instructions.',
                    },
                    contextSummary: {
                      type: 'string',
                      description: 'Optional context summary or file snippets.',
                    },
                  },
                  required: ['personaId', 'taskDescription'],
                },
              },
            },
            required: ['tasks'],
          },
        },
      },
      // ─── Checkpoint & Rollback Tools ─────────────────────────────────────
      {
        type: 'function' as const,
        function: {
          name: 'ag_createCheckpoint',
          description:
            'Create a rollback checkpoint of the workspace before performing risky, multi-file or complex mutations.',
          parameters: {
            type: 'object',
            properties: {
              label: {
                type: 'string',
                description: 'Description or reason for the checkpoint (e.g. "Before refactoring auth module").',
              },
            },
            required: ['label'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_rollbackToCheckpoint',
          description:
            'Rollback workspace changes to a previous checkpoint. Reverts all modified files to original content and removes newly created files.',
          parameters: {
            type: 'object',
            properties: {
              checkpointId: {
                type: 'string',
                description: 'Optional checkpoint ID to revert to. If omitted, reverts the most recent active/completed checkpoint.',
              },
            },
            required: [],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_listCheckpoints',
          description:
            'List all available workspace checkpoints, their status (active, completed, reverted) and affected files.',
          parameters: {
            type: 'object',
            properties: {},
            required: [],
          },
        },
      },
      // ─── Custom Tool Forge Meta-Tools ─────────────────────────────────────
      {
        type: 'function' as const,
        function: {
          name: 'ag_createCustomTool',
          description:
            'Create or update a reusable workspace custom tool in .ag/tools/<name>.tool.json (supports shell, http, or node-script runtimes).',
          parameters: {
            type: 'object',
            properties: {
              name: {
                type: 'string',
                description: 'Custom tool identifier (auto-prefixed with custom_, e.g. "custom_run_smoke").',
              },
              description: {
                type: 'string',
                description: 'Clear description of what the custom tool does.',
              },
              runtime: {
                type: 'string',
                enum: ['shell', 'http', 'node-script'],
                description: 'Execution runtime for the custom tool.',
              },
              riskLevel: {
                type: 'string',
                enum: ['read', 'write', 'destructive', 'exec', 'network'],
                description: 'Security risk classification for approval gating.',
              },
              parameters: {
                type: 'object',
                description: 'Map of parameter definitions { paramName: { type, description, required } }.',
              },
              commandTemplate: {
                type: 'string',
                description: 'Shell command template with {{param}} placeholders (for shell runtime).',
              },
              urlTemplate: {
                type: 'string',
                description: 'HTTP/HTTPS URL template (for http runtime).',
              },
              method: {
                type: 'string',
                enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
                description: 'HTTP method (for http runtime).',
              },
              scriptPath: {
                type: 'string',
                description: 'Workspace-relative Node script path (for node-script runtime).',
              },
              scriptContent: {
                type: 'string',
                description: 'Optional JS script body to write at scriptPath for node-script runtime.',
              },
              cwd: {
                type: 'string',
                description: 'Optional workspace-relative working directory.',
              },
              timeoutMs: {
                type: 'number',
                description: 'Optional execution timeout in ms.',
              },
            },
            required: ['name', 'description', 'runtime'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_listCustomTools',
          description: 'List all workspace custom tools loaded from .ag/tools/*.tool.json.',
          parameters: {
            type: 'object',
            properties: {},
            required: [],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_testCustomTool',
          description: 'Execute a forged custom tool with sample arguments and measure timed output.',
          parameters: {
            type: 'object',
            properties: {
              name: {
                type: 'string',
                description: 'Custom tool name (e.g. "custom_run_smoke").',
              },
              args: {
                type: 'object',
                description: 'Arguments object to pass to the custom tool.',
              },
            },
            required: ['name'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_deleteCustomTool',
          description: 'Delete a custom tool manifest from .ag/tools/ and unregister it.',
          parameters: {
            type: 'object',
            properties: {
              name: {
                type: 'string',
                description: 'Custom tool name to remove.',
              },
              workspaceFolder: {
                type: 'string',
                description: 'Optional workspace root folder name.',
              },
            },
            required: ['name'],
          },
        },
      },
      // ─── Web Fetch (SSRF Guarded Read-Only) ───────────────────────────────
      {
        type: 'function' as const,
        function: {
          name: 'ag_webFetch',
          description:
            'Fetch a public HTTP/HTTPS web page or JSON documentation endpoint with strict SSRF protection (blocks loopback, private networks, and cloud metadata IPs).',
          parameters: {
            type: 'object',
            properties: {
              url: {
                type: 'string',
                description: 'Public http:// or https:// URL to fetch.',
              },
              maxChars: {
                type: 'number',
                description: 'Maximum characters to return (default: 16000, max: 40000).',
              },
              extractText: {
                type: 'boolean',
                description: 'Strip HTML tags and extract readable text when true (default: true).',
              },
              timeoutMs: {
                type: 'number',
                description: 'Request timeout in milliseconds (default: 15000, max: 30000).',
              },
            },
            required: ['url'],
          },
        },
      },
      // ─── Persistent Project Memory (.ag/memory/) ──────────────────────────
      {
        type: 'function' as const,
        function: {
          name: 'ag_saveMemory',
          description:
            'Save or update a persistent project memory entry in .ag/memory/ (decisions, conventions, architecture, troubleshooting) shared across sessions.',
          parameters: {
            type: 'object',
            properties: {
              key: {
                type: 'string',
                description: 'Unique identifier key (e.g. "auth_jwt_convention").',
              },
              title: {
                type: 'string',
                description: 'Short human-readable title.',
              },
              category: {
                type: 'string',
                enum: ['architecture', 'convention', 'decision', 'troubleshooting', 'context'],
                description: 'Memory category.',
              },
              content: {
                type: 'string',
                description: 'Detailed rule, decision, or architectural note.',
              },
              tags: {
                type: 'array',
                items: { type: 'string' },
                description: 'Optional tags for filtering.',
              },
              workspaceFolder: {
                type: 'string',
                description: 'Optional workspace root folder name.',
              },
            },
            required: ['key', 'title', 'content'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_readMemory',
          description: 'Read a specific persisted project memory entry by key from .ag/memory/.',
          parameters: {
            type: 'object',
            properties: {
              key: {
                type: 'string',
                description: 'Memory key to read.',
              },
            },
            required: ['key'],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_listMemory',
          description: 'List all persisted project memories in .ag/memory/, optionally filtered by category or search query.',
          parameters: {
            type: 'object',
            properties: {
              category: {
                type: 'string',
                enum: ['architecture', 'convention', 'decision', 'troubleshooting', 'context'],
                description: 'Optional category filter.',
              },
              query: {
                type: 'string',
                description: 'Optional keyword filter.',
              },
            },
            required: [],
          },
        },
      },
      {
        type: 'function' as const,
        function: {
          name: 'ag_deleteMemory',
          description: 'Delete a persisted project memory entry from .ag/memory/ by key.',
          parameters: {
            type: 'object',
            properties: {
              key: {
                type: 'string',
                description: 'Memory key to delete.',
              },
              workspaceFolder: {
                type: 'string',
                description: 'Optional workspace root folder name.',
              },
            },
            required: ['key'],
          },
        },
      },
    ];

    const dynamic = [...this.dynamicTools.values()].map((d) => d.definition);
    return [...baseTools, ...dynamic];
  }

  /**
   * Execute a tool by name with the given arguments.
   */
  public async executeTool(
    name: string,
    args: Record<string, unknown>,
    stream?: vscode.ChatResponseStream | ((text: string) => void),
    options?: AgentRunOptions
  ): Promise<string> {
    this.log(`Executing tool: ${name} with args: ${JSON.stringify(args)}`);

    // Check dynamic MCP tools first
    if (this.dynamicTools.has(name)) {
      const dynamic = this.dynamicTools.get(name)!;
      try {
        return await dynamic.handler(args);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.log(`Dynamic MCP tool error: ${name} — ${msg}`);
        return `Error executing dynamic MCP tool ${name}: ${msg}`;
      }
    }

    try {
      switch (name) {
        case 'ag_readFile':
          return await this.fileTools.readFile(
            args.path as string,
            args.startLine as number | undefined,
            args.endLine as number | undefined,
            args.workspaceFolder as string | undefined
          );

        case 'ag_writeFile':
          return await this.fileTools.writeFile(
            args.path as string,
            args.content as string,
            args.workspaceFolder as string | undefined
          );

        case 'ag_createDirectory':
          return await this.fileTools.createDirectory(
            args.path as string,
            args.workspaceFolder as string | undefined
          );

        case 'ag_deleteFile':
          return await this.fileTools.deleteFile(
            args.path as string,
            Boolean(args.recursive),
            args.workspaceFolder as string | undefined
          );

        case 'ag_moveFile':
          return await this.fileTools.moveFile(
            args.sourcePath as string,
            args.destinationPath as string,
            Boolean(args.overwrite),
            args.workspaceFolder as string | undefined
          );

        case 'ag_copyFile':
          return await this.fileTools.copyFile(
            args.sourcePath as string,
            args.destinationPath as string,
            Boolean(args.overwrite),
            args.workspaceFolder as string | undefined
          );

        case 'ag_fileInfo':
          return await this.fileTools.getFileInfo(
            args.path as string,
            args.workspaceFolder as string | undefined
          );

        case 'ag_replaceInFile':
          return await this.editTools.replaceInFile(
            args.path as string,
            args.targetContent as string,
            args.replacementContent as string
          );

        case 'ag_multiReplaceInFile':
          return await this.editTools.multiReplaceInFile(
            args.path as string,
            args.replacements as ReplacementChunk[]
          );

        case 'ag_listFiles':
          return await this.fileTools.listFiles(
            args.path as string,
            (args.recursive as boolean) || false,
            (args.maxDepth as number | undefined) ?? 3,
            args.workspaceFolder as string | undefined
          );

        case 'ag_runCommand':
          return await this.terminalTools.runCommand(
            args.command as string,
            args.cwd as string | undefined,
            args.timeoutMs as number | undefined
          );

        case 'ag_startBackgroundCommand':
          return await this.terminalTools.startBackgroundCommand(
            args.command as string,
            args.cwd as string | undefined
          );

        case 'ag_getCommandOutput':
          return this.terminalTools.getCommandOutput(
            args.processId as string,
            (args.tailLines as number | undefined) ?? 100,
            Boolean(args.sinceLastRead)
          );

        case 'ag_stopBackgroundCommand':
          return await this.terminalTools.stopBackgroundCommand(
            args.processId as string
          );

        case 'ag_listBackgroundCommands':
          return this.terminalTools.listBackgroundCommands();

        case 'ag_searchWorkspace':
          return await this.workspaceTools.searchWorkspace(
            args.query as string,
            args.includes as string | undefined,
            (args.maxResults as number) || 50,
            {
              isRegex: Boolean(args.isRegex),
              caseSensitive: Boolean(args.caseSensitive),
              excludes: args.excludes as string | undefined,
              contextLines: args.contextLines as number | undefined,
            }
          );

        case 'ag_findFiles':
          return await this.workspaceTools.findFiles(
            args.pattern as string,
            args.excludes as string | undefined,
            (args.maxResults as number | undefined) ?? 100
          );

        case 'ag_listWorkspaces':
          return this.workspaceTools.listWorkspaces();

        case 'ag_findSymbols':
          return await this.lspTools.findSymbols(
            (args.query as string) ?? '',
            args.path as string | undefined,
            (args.maxResults as number | undefined) ?? 50
          );

        case 'ag_getDefinition':
          return await this.lspTools.getDefinition(
            args.path as string,
            Number(args.line || 1),
            Number(args.character || 1)
          );

        case 'ag_findReferences':
          return await this.lspTools.findReferences(
            args.path as string,
            Number(args.line || 1),
            Number(args.character || 1),
            (args.maxResults as number | undefined) ?? 50
          );

        case 'ag_getHover':
          return await this.lspTools.getHover(
            args.path as string,
            Number(args.line || 1),
            Number(args.character || 1)
          );

        case 'ag_gitStatus':
          return await this.gitTools.gitStatus(args.workspaceFolder as string | undefined);

        case 'ag_gitDiff':
          return await this.gitTools.gitDiff(
            args.path as string | undefined,
            Boolean(args.staged),
            args.baseRef as string | undefined,
            args.workspaceFolder as string | undefined
          );

        case 'ag_gitLog':
          return await this.gitTools.gitLog(
            (args.limit as number | undefined) ?? 15,
            args.path as string | undefined,
            args.workspaceFolder as string | undefined
          );

        case 'ag_getSelection':
          return this.workspaceTools.getSelection();

        case 'ag_getDiagnostics':
          return this.workspaceTools.getDiagnostics(args.path as string | undefined);

        case 'ag_workspaceDigest': {
          const digest = await WorkspaceIndexer.getWorkspaceDigest(
            (args.maxFiles as number) || 60
          );
          return digest.summaryText;
        }

        case 'ag_getWorkspaceRules': {
          if (!this.domainRulesManager) {
            return JSON.stringify({
              totalRulesInWorkspace: 0,
              activeRulesCount: 0,
              error: 'No DomainRulesManager instance is configured.',
              rules: [],
            });
          }
          const activeFilePath = args.activeFilePath as string | undefined;
          const activeRules = this.domainRulesManager.getActiveRules(activeFilePath);
          const summary = this.domainRulesManager.getSummary();
          const prompt = this.domainRulesManager.getAggregatedRulesPrompt(activeFilePath);

          return JSON.stringify(
            {
              totalRulesInWorkspace: summary.totalRules,
              activeRulesCount: activeRules.length,
              filteredForFile: activeFilePath || 'all',
              sourcesFound: summary.sources,
              rules: activeRules.map((r) => ({
                id: r.id,
                source: r.source,
                name: r.name,
                title: r.title || r.name,
                filePath: r.filePath,
                path: r.filePath,
                alwaysApply: r.alwaysApply,
                globs: r.globs,
                description: r.description,
                content: r.content,
              })),
              prompt,
            },
            null,
            2
          );
        }

        case 'ag_delegateTask': {
          if (!this.subagentManager) {
            return 'Error: SubagentManager is not configured on ToolRegistry.';
          }
          const taskResult = await this.subagentManager.runSubagent(
            {
              personaId: (args.personaId as any) || 'coder',
              taskDescription: args.taskDescription as string,
              contextSummary: args.contextSummary as string | undefined,
            },
            stream,
            options,
            options?.currentDepth || 0
          );

          return JSON.stringify(
            {
              status: taskResult.status,
              persona: taskResult.personaName,
              summary: taskResult.summary,
              toolCallsExecuted: taskResult.toolCallsCount,
              durationMs: taskResult.durationMs,
              error: taskResult.error,
            },
            null,
            2
          );
        }

        case 'ag_delegateParallelTasks': {
          if (!this.subagentManager) {
            return 'Error: SubagentManager is not configured on ToolRegistry.';
          }
          const rawTasks = (args.tasks as any[]) || [];
          const configs = rawTasks.map((t, i) => ({
            taskId: t.taskId || `parallel_${i + 1}`,
            personaId: t.personaId || 'coder',
            taskDescription: t.taskDescription || '',
            contextSummary: t.contextSummary,
          }));

          const report = await this.subagentManager.runParallelSubagents(
            configs,
            stream,
            options,
            options?.currentDepth || 0
          );

          return JSON.stringify(
            {
              totalTasks: report.totalTasks,
              successfulTasks: report.successfulTasks,
              failedTasks: report.failedTasks,
              totalDurationMs: report.totalDurationMs,
              results: report.results.map((r) => ({
                taskId: r.taskId,
                persona: r.personaName,
                status: r.status,
                summary: r.summary,
                toolsUsed: r.toolCallsCount,
                durationMs: r.durationMs,
                error: r.error,
              })),
            },
            null,
            2
          );
        }

        case 'ag_createCheckpoint': {
          if (!this.checkpointManager) {
            return 'Error: CheckpointManager is not configured on ToolRegistry.';
          }
          const label = (args.label as string) || 'Manual Checkpoint';
          const ckpt = this.checkpointManager.createCheckpoint(label, 'agent');
          return `Successfully created checkpoint "${ckpt.id}" (${ckpt.label}). Workspace modifications will now be tracked with Copy-on-Write rollback capability.`;
        }

        case 'ag_rollbackToCheckpoint': {
          if (!this.checkpointManager) {
            return 'Error: CheckpointManager is not configured on ToolRegistry.';
          }
          const res = await this.checkpointManager.rollbackCheckpoint(args.checkpointId as string | undefined);
          return JSON.stringify(
            {
              status: res.success ? 'success' : 'partial_error',
              checkpointId: res.checkpointId,
              restoredFiles: res.restoredFiles,
              deletedFiles: res.deletedFiles,
              errors: res.errors,
            },
            null,
            2
          );
        }

        case 'ag_listCheckpoints': {
          if (!this.checkpointManager) {
            return 'Error: CheckpointManager is not configured on ToolRegistry.';
          }
          const list = this.checkpointManager.listCheckpoints();
          return JSON.stringify(list, null, 2);
        }

        case 'ag_createCustomTool': {
          if (!this.customToolForge) {
            return 'Error: CustomToolForge is not configured on ToolRegistry.';
          }
          return await this.customToolForge.createCustomTool(args);
        }

        case 'ag_listCustomTools': {
          if (!this.customToolForge) {
            return 'Error: CustomToolForge is not configured on ToolRegistry.';
          }
          return this.customToolForge.listCustomTools();
        }

        case 'ag_testCustomTool': {
          if (!this.customToolForge) {
            return 'Error: CustomToolForge is not configured on ToolRegistry.';
          }
          return await this.customToolForge.testCustomTool(
            args.name as string,
            (args.args as Record<string, unknown>) || {}
          );
        }

        case 'ag_deleteCustomTool': {
          if (!this.customToolForge) {
            return 'Error: CustomToolForge is not configured on ToolRegistry.';
          }
          return await this.customToolForge.deleteCustomTool(
            args.name as string,
            args.workspaceFolder as string | undefined
          );
        }

        case 'ag_webFetch': {
          return await this.webTools.fetchUrl(args.url as string, {
            maxChars: args.maxChars as number | undefined,
            extractText: args.extractText as boolean | undefined,
            timeoutMs: args.timeoutMs as number | undefined,
            signal: options?.signal,
          });
        }

        case 'ag_saveMemory': {
          if (!this.memoryManager) {
            return 'Error: ProjectMemoryManager is not configured on ToolRegistry.';
          }
          const saved = await this.memoryManager.saveMemory({
            key: args.key as string,
            title: args.title as string,
            category: args.category as ProjectMemoryCategory | undefined,
            content: args.content as string,
            tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
            workspaceFolder: args.workspaceFolder as string | undefined,
          });
          return JSON.stringify({ status: 'saved', entry: saved }, null, 2);
        }

        case 'ag_readMemory': {
          if (!this.memoryManager) {
            return 'Error: ProjectMemoryManager is not configured on ToolRegistry.';
          }
          const entry = this.memoryManager.readMemory(args.key as string);
          if (!entry) {
            return `Error: Memory "${String(args.key || '')}" not found.`;
          }
          return JSON.stringify(entry, null, 2);
        }

        case 'ag_listMemory': {
          if (!this.memoryManager) {
            return 'Error: ProjectMemoryManager is not configured on ToolRegistry.';
          }
          const entries = this.memoryManager.listMemories(
            args.category as string | undefined,
            args.query as string | undefined
          );
          return JSON.stringify({ count: entries.length, entries }, null, 2);
        }

        case 'ag_deleteMemory': {
          if (!this.memoryManager) {
            return 'Error: ProjectMemoryManager is not configured on ToolRegistry.';
          }
          const removed = await this.memoryManager.deleteMemory(
            args.key as string,
            args.workspaceFolder as string | undefined
          );
          return JSON.stringify({ deleted: removed, key: args.key }, null, 2);
        }

        default:
          return `Unknown tool: ${name}`;
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.log(`Tool error: ${name} — ${msg}`);
      return `Error executing ${name}: ${msg}`;
    }
  }


  // ─── Private ──────────────────────────────────────────────────────────────

  private registerToolCommands(context: vscode.ExtensionContext): void {
    // Register as VS Code commands so they can be invoked programmatically
    context.subscriptions.push(
      vscode.commands.registerCommand('ag-universal-ai.tool.readFile', (path: string) =>
        this.fileTools.readFile(path)
      ),
      vscode.commands.registerCommand(
        'ag-universal-ai.tool.writeFile',
        (path: string, content: string) => this.fileTools.writeFile(path, content)
      ),
      vscode.commands.registerCommand('ag-universal-ai.tool.runCommand', (cmd: string) =>
        this.terminalTools.runCommand(cmd)
      ),
      vscode.commands.registerCommand('ag-universal-ai.tool.search', (query: string) =>
        this.workspaceTools.searchWorkspace(query)
      )
    );
  }

  private log(message: string): void {
    const timestamp = new Date().toISOString();
    this.outputChannel.appendLine(`[${timestamp}] [ToolRegistry] ${message}`);
  }

  public dispose(): void {
    this.terminalTools.dispose();
    for (const d of this.disposables) {
      d.dispose();
    }
  }
}
