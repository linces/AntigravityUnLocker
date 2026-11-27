/**
 * AG Universal AI — Human-in-the-Loop Tool Approval & Risk Types
 *
 * Defines risk levels, execution modes (Ask / Plan / Agent), approval policies,
 * request payloads, and decision protocols for interactive agent actions.
 */

export type ApprovalPolicy = 'interactive' | 'auto-edit' | 'always';

export type ToolRiskLevel = 'read' | 'write' | 'destructive' | 'exec' | 'network';

export type AgentMode = 'ask' | 'plan' | 'agent';

export interface DiffPreviewData {
  filePath: string;
  originalContent: string;
  proposedContent: string;
}

export interface ToolApprovalRequest {
  id: string;
  toolName: string;
  riskLevel?: ToolRiskLevel;
  args: Record<string, unknown>;
  filePath?: string;
  diff?: DiffPreviewData;
  summary: string;
}

export type ToolApprovalDecision =
  | { action: 'allow' }
  | { action: 'skip'; reason?: string }
  | { action: 'abort'; reason?: string };

export interface AgentRunOptions {
  /**
   * Tool approval callback.
   * Invoked whenever a tool requires human confirmation before execution.
   */
  onToolApproval?: (request: ToolApprovalRequest) => Promise<ToolApprovalDecision>;

  /**
   * Override the workspace-level approval policy for this specific run.
   */
  approvalPolicy?: ApprovalPolicy;

  /**
   * Execution mode controlling read-only vs full mutating tool permissions.
   */
  mode?: AgentMode;

  /**
   * If true, tools that only perform read operations are executed automatically without confirmation.
   * Default is true.
   */
  alwaysApproveReadOnly?: boolean;

  /**
   * Current recursion depth in hierarchical subagent delegation (0 = top-level agent).
   */
  currentDepth?: number;

  /**
   * Maximum allowed recursion depth for subagent delegation.
   */
  maxDepth?: number;

  /**
   * Optional AbortSignal for real user Stop/Abort cancellation.
   */
  signal?: AbortSignal;

  /**
   * Enable streaming delta output during agent loop iterations (default: true).
   */
  streamTokens?: boolean;

  /**
   * Override maximum loop iterations for this run.
   */
  maxIterations?: number;

  /**
   * When true, AgentEngine will not create or close its own checkpoint
   * (used when PlanExecutor manages a single root checkpoint).
   */
  skipCheckpoint?: boolean;
}
