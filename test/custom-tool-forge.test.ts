import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  clearMockFs,
  getMockFile,
  resetMockWorkspaceFolders,
  setMockFile,
  setMockWorkspaceFolders,
} from './vscode-mock';
import { ToolRegistry } from '../src/tools/tool-registry';
import { CheckpointManager } from '../src/agent/checkpoint-manager';
import { AgentEngine } from '../src/agent/engine';
import { MCPServer } from '../src/mcp/server';
import {
  CustomToolForge,
  normalizeCustomToolName,
  validateCustomToolSpec,
} from '../src/tools/custom-tool-forge';
import {
  evaluateToolPolicy,
  getBuiltInToolRiskLevel,
} from '../src/tools/tool-risk';
import type { ToolApprovalRequest } from '../src/agent/approval';

describe('v0.16.0 Custom Tool Forge, Risk Policy & Modes', () => {
  const outputChannel = {
    appendLine: () => {},
    dispose: () => {},
  } as any;

  let registry: ToolRegistry;
  let forge: CustomToolForge;
  let ckptMgr: CheckpointManager;

  beforeEach(() => {
    clearMockFs();
    resetMockWorkspaceFolders();
    registry = new ToolRegistry(outputChannel);
    ckptMgr = new CheckpointManager(outputChannel);
    registry.setCheckpointManager(ckptMgr);
    forge = new CustomToolForge(registry, outputChannel, ckptMgr);
    registry.setCustomToolForge(forge);
  });

  afterEach(() => {
    forge.dispose();
    ckptMgr.dispose();
    registry.dispose();
    clearMockFs();
    resetMockWorkspaceFolders();
  });

  describe('ToolRiskLevel & AgentMode Policy Evaluation', () => {
    it('should classify built-in tools and default unknown tools safely to exec', () => {
      assert.strictEqual(getBuiltInToolRiskLevel('ag_readFile'), 'read');
      assert.strictEqual(getBuiltInToolRiskLevel('ag_findSymbols'), 'read');
      assert.strictEqual(getBuiltInToolRiskLevel('ag_writeFile'), 'write');
      assert.strictEqual(getBuiltInToolRiskLevel('ag_createCustomTool'), 'write');
      assert.strictEqual(getBuiltInToolRiskLevel('ag_deleteFile'), 'destructive');
      assert.strictEqual(getBuiltInToolRiskLevel('ag_runCommand'), 'exec');
      assert.strictEqual(getBuiltInToolRiskLevel('unknown_future_tool'), 'exec');
    });

    it('should enforce Plan/Ask read-only blocks and Agent auto-edit/interactive policies', () => {
      // Plan mode allows read, blocks write/destructive/exec/network
      assert.deepStrictEqual(
        evaluateToolPolicy('ag_readFile', 'read', 'interactive', true, 'plan'),
        { allowed: true, requiresApproval: false }
      );
      const planWrite = evaluateToolPolicy('ag_writeFile', 'write', 'always', true, 'plan');
      assert.strictEqual(planWrite.allowed, false);
      assert.ok(planWrite.blockReason?.includes('blocked in plan mode'));

      const askExec = evaluateToolPolicy('ag_runCommand', 'exec', 'always', true, 'ask');
      assert.strictEqual(askExec.allowed, false);

      // Agent mode auto-edit skips prompt for write but prompts for destructive/exec/network
      assert.deepStrictEqual(
        evaluateToolPolicy('ag_writeFile', 'write', 'auto-edit', true, 'agent'),
        { allowed: true, requiresApproval: false }
      );
      assert.deepStrictEqual(
        evaluateToolPolicy('ag_deleteFile', 'destructive', 'auto-edit', true, 'agent'),
        { allowed: true, requiresApproval: true }
      );
      assert.deepStrictEqual(
        evaluateToolPolicy('custom_api', 'network', 'auto-edit', true, 'agent'),
        { allowed: true, requiresApproval: true }
      );
    });
  });

  describe('CustomToolForge Validation & Shell Security', () => {
    it('should normalize tool names and reject reserved ag_ prefix or dangerous shells', () => {
      const ok = normalizeCustomToolName('Smoke Check');
      assert.strictEqual(ok.ok, true);
      if (ok.ok) {
        assert.strictEqual(ok.name, 'custom_smoke_check');
      }

      const reserved = normalizeCustomToolName('ag_readFile');
      assert.strictEqual(reserved.ok, false);

      const dangerous = validateCustomToolSpec({
        name: 'wipe',
        description: 'bad',
        runtime: 'shell',
        commandTemplate: 'rm -rf /',
      });
      assert.strictEqual(dangerous.valid, false);

      const badUrl = validateCustomToolSpec({
        name: 'local_file',
        description: 'bad url',
        runtime: 'http',
        urlTemplate: 'file:///etc/passwd',
      });
      assert.strictEqual(badUrl.valid, false);
    });

    it('should block shell metacharacter injection inside interpolated template arguments', async () => {
      await registry.executeTool('ag_createCustomTool', {
        name: 'echo_safe',
        description: 'Echoes a safe token',
        runtime: 'shell',
        commandTemplate: 'echo {{token}}',
        parameters: {
          token: { type: 'string', description: 'Token', required: true },
        },
      });

      const injRes = await registry.executeTool('custom_echo_safe', {
        token: 'hello && whoami',
      });
      assert.ok(injRes.includes('disallowed control or shell metacharacters'));
    });
  });

  describe('Meta-Tools, Real Execution, Checkpoint Rollback & MCP Sync', () => {
    let tempDir: string;

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-forge-'));
      setMockWorkspaceFolders([{ name: 'forgews', path: tempDir, index: 0 }]);
    });

    afterEach(() => {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // Ignore Windows temp cleanup race
      }
    });

    it('should create, preview, list, test, expose via MCPServer, and delete/rollback custom tools', async () => {
      // Preview without mutating disk
      const preview = await forge.previewCreateCustomTool({
        name: 'echo_args',
        description: 'Echo AG_TOOL_ARGS via node script',
        runtime: 'node-script',
        riskLevel: 'exec',
        scriptPath: '.ag/tools/scripts/echo_args.js',
        parameters: {
          message: { type: 'string', description: 'Message to echo', required: true },
        },
      });
      assert.ok('filePath' in preview);
      assert.strictEqual(preview.isNew, true);
      assert.strictEqual(getMockFile(`${tempDir}/.ag/tools/custom_echo_args.tool.json`), undefined);

      // Write helper script on real OS disk so execFile runs it cleanly
      const scriptDir = path.join(tempDir, '.ag', 'tools', 'scripts');
      fs.mkdirSync(scriptDir, { recursive: true });
      const scriptBody = 'const a = JSON.parse(process.env.AG_TOOL_ARGS || "{}"); console.log("ECHO:" + (a.message || ""));';
      fs.writeFileSync(path.join(scriptDir, 'echo_args.js'), scriptBody, 'utf8');

      // Start checkpoint and forge the custom tool
      ckptMgr.createCheckpoint('Forge Custom Tool', 'agent');
      const createRes = await registry.executeTool('ag_createCustomTool', {
        name: 'echo_args',
        description: 'Echo AG_TOOL_ARGS via node script',
        runtime: 'node-script',
        riskLevel: 'exec',
        scriptPath: '.ag/tools/scripts/echo_args.js',
        scriptContent: scriptBody,
        parameters: {
          message: { type: 'string', description: 'Message to echo', required: true },
        },
      });
      const created = JSON.parse(createRes);
      assert.strictEqual(created.status, 'created');
      assert.strictEqual(created.name, 'custom_echo_args');
      assert.strictEqual(registry.getToolRiskLevel('custom_echo_args'), 'exec');

      // List custom tools
      const listRaw = await registry.executeTool('ag_listCustomTools', {});
      const list = JSON.parse(listRaw);
      assert.strictEqual(list.length, 1);
      assert.strictEqual(list[0].name, 'custom_echo_args');

      // Test custom tool via ag_testCustomTool
      const testRaw = await registry.executeTool('ag_testCustomTool', {
        name: 'custom_echo_args',
        args: { message: 'forge-ok' },
      });
      const testRes = JSON.parse(testRaw);
      assert.strictEqual(testRes.status, 'passed');
      assert.ok(testRes.output.includes('ECHO:forge-ok'));

      // Verify MCPServer tools/list and tools/call are dynamically synced with ToolRegistry
      const mcp = new MCPServer(registry, outputChannel);
      const mcpList = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      const mcpTools = (mcpList.result as any).tools as Array<{ name: string }>;
      assert.ok(mcpTools.some((t) => t.name === 'ag_findSymbols'));
      assert.ok(mcpTools.some((t) => t.name === 'ag_createCustomTool'));
      assert.ok(mcpTools.some((t) => t.name === 'custom_echo_args'));

      const mcpCall = await mcp.handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'custom_echo_args', arguments: { message: 'hello-mcp' } },
      });
      const mcpText = (mcpCall.result as any).content[0].text;
      assert.ok(mcpText.includes('ECHO:hello-mcp'));
      mcp.dispose();

      // Complete checkpoint and verify deletion + CoW rollback on new checkpoint
      ckptMgr.completeCheckpoint();
      ckptMgr.createCheckpoint('Delete Forged Tool', 'agent');
      const delRes = await registry.executeTool('ag_deleteCustomTool', { name: 'custom_echo_args' });
      assert.ok(delRes.includes('Successfully deleted custom tool'));
      assert.strictEqual(
        getMockFile(`${tempDir}/.ag/tools/custom_echo_args.tool.json`),
        undefined
      );

      const rollback = await ckptMgr.rollbackCheckpoint();
      assert.strictEqual(rollback.success, true);
      assert.ok(getMockFile(`${tempDir}/.ag/tools/custom_echo_args.tool.json`));
    });
  });

  describe('AgentEngine Mode Enforcement (Plan vs Agent)', () => {
    it('should block mutating tools in Plan mode and surface riskLevel in Agent interactive approval', async () => {
      setMockFile('/mock/workspace/src/info.txt', 'hello-plan');

      let callNum = 0;
      let observedToolOutputs: string[] = [];
      const mockProvider = {
        id: 'mock',
        name: 'Mock',
        config: { id: 'mock', name: 'Mock', baseUrl: '', model: 'mock-1', timeoutMs: 5000 },
        chat: async (req: any) => {
          callNum++;
          if (callNum === 1 || callNum === 3) {
            return {
              id: `r_${callNum}`,
              object: 'chat.completion',
              created: Date.now(),
              model: 'mock-1',
              choices: [
                {
                  index: 0,
                  message: {
                    role: 'assistant',
                    content: null,
                    tool_calls: [
                      {
                        id: 'tc_read',
                        type: 'function',
                        function: { name: 'ag_readFile', arguments: '{"path":"src/info.txt"}' },
                      },
                      {
                        id: 'tc_write',
                        type: 'function',
                        function: {
                          name: 'ag_writeFile',
                          arguments: '{"path":"src/blocked.txt","content":"mutated"}',
                        },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            };
          }
          observedToolOutputs = req.messages
            .filter((m: any) => m.role === 'tool')
            .map((m: any) => String(m.content));
          return {
            id: `r_${callNum}`,
            object: 'chat.completion',
            created: Date.now(),
            model: 'mock-1',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'Done inspecting.' },
                finish_reason: 'stop',
              },
            ],
          };
        },
        stream: async function* () {},
        health: async () => ({ isHealthy: true, lastChecked: new Date() }),
        capabilities: () => ({
          supportsStreaming: true,
          supportsTools: true,
          supportsVision: false,
          maxContextTokens: 128000,
        }),
      };

      const mockManager = { getActiveProvider: () => mockProvider } as any;
      const engine = new AgentEngine(mockManager, registry, outputChannel, ckptMgr);

      // 1. Run in Plan mode (read allowed, write hard-blocked, no checkpoint created)
      let planApprovalCalled = false;
      const planRes = await engine.run(
        'Inspect workspace',
        'System',
        undefined,
        undefined,
        undefined,
        {
          mode: 'plan',
          approvalPolicy: 'always',
          onToolApproval: async () => {
            planApprovalCalled = true;
            return { action: 'allow' };
          },
        }
      );

      assert.strictEqual(planApprovalCalled, false);
      assert.strictEqual(planRes.checkpointId, undefined);
      assert.strictEqual(getMockFile('/mock/workspace/src/blocked.txt'), undefined);
      assert.ok(observedToolOutputs.some((o) => o.includes('hello-plan')));
      assert.ok(observedToolOutputs.some((o) => o.includes('[Policy Blocked]')));

      // 2. Run in Agent interactive mode -> approval receives riskLevel: 'write'
      const capturedReqs: ToolApprovalRequest[] = [];
      await engine.run(
        'Write file',
        'System',
        undefined,
        undefined,
        undefined,
        {
          mode: 'agent',
          approvalPolicy: 'interactive',
          onToolApproval: async (req) => {
            capturedReqs.push(req);
            return { action: 'allow' };
          },
        }
      );

      assert.strictEqual(capturedReqs.length, 1);
      assert.strictEqual(capturedReqs[0].toolName, 'ag_writeFile');
      assert.strictEqual(capturedReqs[0].riskLevel, 'write');
      assert.strictEqual(getMockFile('/mock/workspace/src/blocked.txt'), 'mutated');

      engine.dispose();
    });
  });
});
