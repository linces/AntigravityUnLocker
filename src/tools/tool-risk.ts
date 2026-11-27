/**
 * AG Universal AI — Universal Tool Risk & Mode Policy Evaluator
 *
 * Classifies every built-in and forged tool into a standardized ToolRiskLevel
 * and enforces execution rules across Ask, Plan (read-only), and Agent modes.
 */

import type { AgentMode, ApprovalPolicy, ToolRiskLevel } from '../agent/approval';

export const BUILTIN_TOOL_RISK_MAP: Record<string, ToolRiskLevel> = {
  // Read-only inspection & intelligence tools
  ag_readFile: 'read',
  ag_listFiles: 'read',
  ag_fileInfo: 'read',
  ag_searchWorkspace: 'read',
  ag_findFiles: 'read',
  ag_listWorkspaces: 'read',
  ag_getSelection: 'read',
  ag_getDiagnostics: 'read',
  ag_workspaceDigest: 'read',
  ag_getWorkspaceRules: 'read',
  ag_findSymbols: 'read',
  ag_getDefinition: 'read',
  ag_findReferences: 'read',
  ag_getHover: 'read',
  ag_gitStatus: 'read',
  ag_gitDiff: 'read',
  ag_gitLog: 'read',
  ag_getCommandOutput: 'read',
  ag_listBackgroundCommands: 'read',
  ag_listCheckpoints: 'read',
  ag_createCheckpoint: 'read',
  ag_listCustomTools: 'read',
  ag_delegateTask: 'read',
  ag_delegateParallelTasks: 'read',
  ag_webFetch: 'read',
  ag_listMemory: 'read',
  ag_readMemory: 'read',

  // Workspace write / edit / creation tools
  ag_writeFile: 'write',
  ag_replaceInFile: 'write',
  ag_multiReplaceInFile: 'write',
  ag_createDirectory: 'write',
  ag_moveFile: 'write',
  ag_copyFile: 'write',
  ag_createCustomTool: 'write',
  ag_saveMemory: 'write',

  // Destructive or rollback tools
  ag_deleteFile: 'destructive',
  ag_rollbackToCheckpoint: 'destructive',
  ag_deleteCustomTool: 'destructive',
  ag_deleteMemory: 'destructive',

  // Shell execution & process control tools
  ag_runCommand: 'exec',
  ag_startBackgroundCommand: 'exec',
  ag_stopBackgroundCommand: 'exec',
  ag_testCustomTool: 'exec',
};

export interface ToolPolicyDecision {
  allowed: boolean;
  requiresApproval: boolean;
  blockReason?: string;
}

/**
 * Look up the risk level of a built-in tool (defaults to 'exec' for unknown names).
 */
export function getBuiltInToolRiskLevel(toolName: string): ToolRiskLevel {
  return BUILTIN_TOOL_RISK_MAP[toolName] ?? 'exec';
}

/**
 * Evaluate whether a tool call is permitted in the active AgentMode and whether
 * it requires interactive Human-in-the-Loop approval under ApprovalPolicy.
 */
export function evaluateToolPolicy(
  toolName: string,
  riskLevel: ToolRiskLevel,
  policy: ApprovalPolicy,
  alwaysApproveReadOnly: boolean,
  mode: AgentMode = 'agent'
): ToolPolicyDecision {
  if (mode === 'plan' || mode === 'ask') {
    if (riskLevel !== 'read') {
      return {
        allowed: false,
        requiresApproval: false,
        blockReason: `Tool "${toolName}" (risk: ${riskLevel}) is blocked in ${mode} mode (read-only). Switch to Agent mode to execute mutating actions.`,
      };
    }

    return {
      allowed: true,
      requiresApproval: policy === 'always' ? false : !alwaysApproveReadOnly,
    };
  }

  // 'agent' mode
  if (policy === 'always') {
    return { allowed: true, requiresApproval: false };
  }

  if (policy === 'auto-edit') {
    if (riskLevel === 'read') {
      return { allowed: true, requiresApproval: !alwaysApproveReadOnly };
    }
    if (riskLevel === 'write') {
      return { allowed: true, requiresApproval: false };
    }
    return { allowed: true, requiresApproval: true };
  }

  // 'interactive' policy
  if (riskLevel === 'read') {
    return { allowed: true, requiresApproval: !alwaysApproveReadOnly };
  }

  return { allowed: true, requiresApproval: true };
}
