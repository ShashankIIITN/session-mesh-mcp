import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Dispatcher } from '../orchestrator/dispatcher.js';
import type { StorageAdapter } from '../storage/types.js';
import type { ToolContext } from '../builtin-tools/types.js';

function toolError(error: unknown) {
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ error: error instanceof Error ? error.message : String(error) }),
      },
    ],
  };
}

export function registerInteractiveTools(
  server: McpServer,
  dispatcher: Dispatcher,
  storage: StorageAdapter,
): void {
  const pool = dispatcher.getAgentPool();
  const providerReg = dispatcher.getProviderRegistry();
  const toolReg = dispatcher.getToolRegistry();
  const policyEngine = dispatcher.getPolicyEngine();

  // spawn_agent
  server.tool(
    'spawn_agent',
    'Spawn a new interactive agent with a specific role and system prompt.',
    {
      name: z.string().trim().min(1).describe('Human-readable name for the agent'),
      role: z.string().trim().min(1).describe('Role description (e.g. "Senior Engineer", "Researcher")'),
      system_prompt: z.string().describe('System prompt defining the agent behavior'),
      provider: z.string().optional().describe('Which inference provider to use (from config)'),
      allowed_tools: z.array(z.string()).optional().describe('Tool names the agent can use (default: all)'),
    },
    async ({ name, role, system_prompt, provider, allowed_tools }) => {
      try {
        const providerNames = providerReg.list();
        if (providerNames.length === 0) {
          return toolError(new Error('No providers configured'));
        }
        const llmProvider = providerReg.getOrThrow(provider ?? providerNames[0]);
        if (allowed_tools) {
          const unknown = allowed_tools.filter((t) => !toolReg.get(t));
          if (unknown.length > 0) {
            return toolError(new Error(`Unknown tool(s) in allowed_tools: ${unknown.join(', ')}`));
          }
        }
        const tools = allowed_tools ? toolReg.getByNames(allowed_tools) : toolReg.list();

        const agentId = pool.spawn({ name, role, systemPrompt: system_prompt, provider: llmProvider, tools });
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ agent_id: agentId, name, role, status: 'idle' }, null, 2) }],
        };
      } catch (error) {
        return toolError(error);
      }
    },
  );

  // send_agent_message
  server.tool(
    'send_agent_message',
    'Send a message to a spawned agent and get its response. The agent will use its tools autonomously to complete the task.',
    {
      agent_id: z.string().trim().min(1).describe('ID of the agent to message'),
      message: z.string().trim().min(1).describe('Message/task to send to the agent'),
      workspace_path: z.string().optional().describe('Workspace path for tool execution'),
      safety_mode: z.enum(['autonomous', 'semi-autonomous', 'safe']).optional().describe('Safety mode override'),
    },
    async ({ agent_id, message, workspace_path, safety_mode }) => {
      const jobId = `interactive-${agent_id}`;
      try {
        const agent = pool.getOrThrow(agent_id);
        const resolvedWorkspace = workspace_path ?? './';
        policyEngine.validateWorkspace(resolvedWorkspace);
        const effectiveSafetyMode = policyEngine.getEffectiveSafetyMode(safety_mode);

        const context: ToolContext = {
          workspace_path: resolvedWorkspace,
          safety_mode: effectiveSafetyMode,
          job_id: jobId,
          agent_id,
        };

        const response = await agent.run(message, context, storage, jobId);
        const state = agent.getState();

        // Update synthetic interactive job status so it never remains stuck in 'running'
        try {
          if (state.status === 'error') {
            await storage.updateJobStatus(jobId, 'failed', {
              progress: 100,
              current_step: 'Interactive turn failed',
              output: response,
            });
          } else {
            await storage.updateJobStatus(jobId, 'completed', {
              progress: 100,
              current_step: 'Interactive turn completed',
              output: response,
            });
          }
        } catch {
          // ignore if job row didn't exist (e.g. no DB writes occurred)
        }

        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify(
                { response, tool_calls_made: state.totalToolCalls, iterations: state.iterations },
                null,
                2,
              ),
            },
          ],
        };
      } catch (error) {
        try {
          await storage.updateJobStatus(jobId, 'failed', {
            progress: 100,
            current_step: 'Interactive turn failed',
            output: error instanceof Error ? error.message : String(error),
          });
        } catch {
          // ignore
        }
        return toolError(error);
      }
    },
  );

  // list_agents
  server.tool(
    'list_agents',
    'List all currently spawned interactive agents.',
    {},
    async () => {
      const agents = pool.listAll().map((a) => ({
        id: a.id,
        name: a.name,
        role: a.role,
        status: a.status,
        messageCount: a.messages.length,
        totalToolCalls: a.totalToolCalls,
      }));
      return { content: [{ type: 'text' as const, text: JSON.stringify({ agents }, null, 2) }] };
    },
  );

  // terminate_agent
  server.tool(
    'terminate_agent',
    'Terminate a spawned interactive agent.',
    { agent_id: z.string().trim().min(1).describe('ID of the agent to terminate') },
    async ({ agent_id }) => {
      const success = pool.terminate(agent_id);
      if (!success) {
        return toolError(new Error(`Agent not found: ${agent_id}`));
      }
      return { content: [{ type: 'text' as const, text: JSON.stringify({ success, agent_id }) }] };
    },
  );
}
