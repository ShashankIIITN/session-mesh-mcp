import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { StorageAdapter } from '../storage/types.js';
import type { OrchestratorConfig } from '../config/schema.js';
import { sanitizeConfigForExport } from '../config/loader.js';

function toolError(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify({ error: message }) }],
  };
}

export function registerStatusTools(
  mcpServer: McpServer,
  storage: StorageAdapter,
  config: OrchestratorConfig,
): void {
  mcpServer.tool(
    'get_task_status',
    'Get the current status of a running task/job including progress, current step, and output.',
    {
      job_id: z.string().trim().min(1).describe('The job ID to check status for'),
      include_logs: z.boolean().optional().describe('Whether to include agent conversation logs'),
    },
    async ({ job_id, include_logs }) => {
      try {
        const job = await storage.getJob(job_id);
        if (!job) {
          return {
            isError: true,
            content: [{ type: 'text' as const, text: JSON.stringify({ error: 'Job not found', job_id }) }],
          };
        }

        const result: Record<string, unknown> = {
          job_id: job.id,
          status: job.status,
          progress_percent: job.progress,
          current_step: job.current_step,
          output: job.output,
          mode: job.mode,
          created_at: job.created_at,
          updated_at: job.updated_at,
        };

        const pendingCheckpoints = await storage.getPendingCheckpoints(job_id);
        if (pendingCheckpoints.length > 0) {
          result.pending_approvals = pendingCheckpoints.map((cp) => ({
            checkpoint_id: cp.id,
            stage_name: cp.stage_name,
            action_description: cp.action_description,
          }));
        }

        if (include_logs) {
          result.logs = await storage.getAgentTranscript(job_id);
        }

        return {
          content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
        };
      } catch (err) {
        return toolError(err);
      }
    },
  );

  mcpServer.tool(
    'list_jobs',
    'List all orchestrator jobs with their current statuses.',
    {
      limit: z
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .default(20)
        .describe('Maximum number of jobs to return'),
    },
    async ({ limit }) => {
      try {
        const jobs = await storage.listJobs(limit);
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ jobs }, null, 2) }],
        };
      } catch (err) {
        return toolError(err);
      }
    },
  );

  mcpServer.tool(
    'approve_checkpoint',
    'Approve or reject a pending checkpoint in a pipeline execution.',
    {
      job_id: z.string().trim().min(1).describe('The job ID containing the checkpoint'),
      checkpoint_id: z.string().trim().min(1).describe('The checkpoint ID to approve or reject'),
      decision: z.enum(['approve', 'reject']).describe('Whether to approve or reject'),
      feedback: z.string().optional().describe('Optional feedback for the decision'),
    },
    async ({ job_id, checkpoint_id, decision, feedback }) => {
      try {
        const checkpoint = await storage.getCheckpoint(checkpoint_id);
        if (!checkpoint || checkpoint.job_id !== job_id) {
          return {
            isError: true,
            content: [{ type: 'text' as const, text: JSON.stringify({ error: 'Checkpoint not found' }) }],
          };
        }
        if (checkpoint.status !== 'pending') {
          return {
            isError: true,
            content: [
              {
                type: 'text' as const,
                text: JSON.stringify({ error: `Checkpoint already ${checkpoint.status}` }),
              },
            ],
          };
        }

        await storage.resolveCheckpoint(checkpoint_id, decision, feedback);
        const job = await storage.getJob(job_id);

        return {
          content: [
            {
              type: 'text' as const,
              text: JSON.stringify({
                success: true,
                checkpoint_id,
                decision,
                new_status: job?.status ?? 'unknown',
              }),
            },
          ],
        };
      } catch (err) {
        return toolError(err);
      }
    },
  );

  mcpServer.tool(
    'get_config',
    'Get the current orchestrator configuration (sanitized, no API keys or secrets).',
    {},
    async () => {
      try {
        const sanitized = sanitizeConfigForExport(config);
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(sanitized, null, 2) }],
        };
      } catch (err) {
        return toolError(err);
      }
    },
  );
}
