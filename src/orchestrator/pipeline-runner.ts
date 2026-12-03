import { createLogger } from '../utils/logger.js';
import type { StorageAdapter } from '../storage/types.js';
import type { PipelineDefinition, AgentDefinition } from '../config/schema.js';
import type { LLMProvider } from '../inference/types.js';
import type { SubagentTool, ToolContext } from '../builtin-tools/types.js';
import { AgentRuntime, type AgentConfig } from '../agents/agent-runtime.js';
import { eventBus, type DashboardEvent } from '../dashboard/events.js';

const logger = createLogger('pipeline-runner');

export interface PipelineConfig {
  jobId: string;
  pipeline: PipelineDefinition;
  agentDefs: Record<string, AgentDefinition>;
  providerResolver: (providerName: string) => LLMProvider;
  defaultProviderName?: string;
  tools: SubagentTool[];
  toolContext: ToolContext;
  storage: StorageAdapter;
  inputs: Record<string, string>;
  maxIterationsPerAgent?: number;
  signal?: AbortSignal;
  onProgress?: (progress: number, step: string) => void;
}

export interface PipelineResult {
  success: boolean;
  output: string;
  artifacts: Record<string, string>;
  stageResults: Record<string, string>;
}

export class PipelineRunner {
  async run(config: PipelineConfig): Promise<PipelineResult> {
    const { pipeline, storage, jobId } = config;
    const stages = pipeline.stages;
    const artifacts: Record<string, string> = { ...config.inputs };
    const stageResults: Record<string, string> = {};

    logger.info({ jobId, stageCount: stages.length }, 'Starting pipeline');

    await storage.updateJobStatus(jobId, 'running', {
      progress: 0,
      current_step: 'Starting pipeline',
    });

    try {
      for (let i = 0; i < stages.length; i++) {
        if (config.signal?.aborted) {
          await storage.updateJobStatus(jobId, 'cancelled', { output: 'Pipeline aborted' });
          return { success: false, output: 'Pipeline aborted', artifacts, stageResults };
        }

        const stage = stages[i];
        const progress = Math.round((i / Math.max(1, stages.length)) * 100);
        let checkpointFeedback: string | undefined;

        if (stage.checkpoint) {
          const checkpointId = await storage.createCheckpoint(jobId, {
            stage_name: stage.name,
            action_description: `Approve stage "${stage.name}" (agent: ${stage.agent}) before proceeding`,
          });

          await storage.updateJobStatus(jobId, 'waiting_approval', {
            progress,
            current_step: `Waiting for approval: ${stage.name}`,
          });
          config.onProgress?.(progress, `Waiting for approval: ${stage.name}`);

          const approved = await this.waitForCheckpoint(
            storage,
            checkpointId,
            3600000,
            10000,
            config.signal,
          );
          const resolvedCp = await storage.getCheckpoint(checkpointId);
          checkpointFeedback = resolvedCp?.feedback;

          if (!approved) {
            const reason = checkpointFeedback
              ? `Pipeline rejected at stage "${stage.name}": ${checkpointFeedback}`
              : `Pipeline rejected at checkpoint: ${stage.name}`;
            await storage.updateJobStatus(jobId, 'cancelled', { output: reason });
            return {
              success: false,
              output: reason,
              artifacts,
              stageResults,
            };
          }
        }

        await storage.updateJobStatus(jobId, 'running', {
          progress,
          current_step: `Running stage: ${stage.name}`,
        });
        config.onProgress?.(progress, `Running: ${stage.name}`);

        const agentDef = config.agentDefs[stage.agent];
        if (!agentDef) {
          throw new Error(`Agent definition not found: ${stage.agent}`);
        }

        const inputSections = stage.input_artifacts
          .map((name) => (artifacts[name] ? `--- ${name} ---\n${artifacts[name]}` : ''))
          .filter(Boolean);

        // If stage 1 has no explicit input_artifacts, pass initial pipeline inputs directly
        if (i === 0 && stage.input_artifacts.length === 0 && Object.keys(config.inputs).length > 0) {
          for (const [k, v] of Object.entries(config.inputs)) {
            inputSections.push(`--- ${k} ---\n${v}`);
          }
        }

        const inputContext = inputSections.join('\n\n');

        const providerName = agentDef.provider ?? config.defaultProviderName ?? 'default';
        let provider: LLMProvider;
        try {
          provider = config.providerResolver(providerName);
        } catch {
          throw new Error(`Provider "${providerName}" not found for agent "${stage.agent}"`);
        }

        const agentTools =
          agentDef.tools && agentDef.tools.length > 0
            ? config.tools.filter((t) => agentDef.tools.includes(t.name))
            : config.tools;

        const agentId = `pipeline-${jobId}-${stage.name}`;
        const agentConfig: AgentConfig = {
          id: agentId,
          name: `${stage.agent}-${stage.name}`,
          role: agentDef.role,
          systemPrompt: agentDef.system_prompt ?? `You are a ${agentDef.role}. Complete the assigned task.`,
          provider,
          tools: agentTools,
          maxIterations: config.maxIterationsPerAgent ?? 15,
          model: agentDef.model,
        };

        const stageToolContext: ToolContext = {
          ...config.toolContext,
          agent_id: agentId,
          signal: config.signal ?? config.toolContext.signal,
        };

        const agent = new AgentRuntime(agentConfig);
        let taskPrompt = inputContext
          ? `Task for stage "${stage.name}": Complete your role.\n\nInput artifacts:\n${inputContext}`
          : `Task for stage "${stage.name}": Complete your role.`;
        if (checkpointFeedback) {
          taskPrompt += `\n\nReviewer feedback:\n${checkpointFeedback}`;
        }

        const result = await agent.run(taskPrompt, stageToolContext, storage, jobId, config.signal);
        if (agent.getStatus() === 'error') {
          throw new Error(`Stage "${stage.name}" failed: ${result}`);
        }

        stageResults[stage.name] = result;

        if (stage.output_artifact) {
          artifacts[stage.output_artifact] = result;
          await storage.saveArtifact(jobId, stage.output_artifact, result);
        }

        logger.info({ stage: stage.name, agent: stage.agent }, 'Stage completed');
      }

      const finalOutput = Object.entries(stageResults)
        .map(([name, result]) => `## ${name}\n${result}`)
        .join('\n\n');

      await storage.updateJobStatus(jobId, 'completed', {
        progress: 100,
        current_step: 'Pipeline complete',
        output: finalOutput,
      });
      config.onProgress?.(100, 'Pipeline complete');

      return { success: true, output: finalOutput, artifacts, stageResults };
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      await storage.updateJobStatus(jobId, 'failed', { output: errMsg });
      logger.error({ error, jobId }, 'Pipeline failed');
      return { success: false, output: errMsg, artifacts, stageResults };
    }
  }

  /**
   * Wait for checkpoint resolution. Returns true if approved.
   */
  private waitForCheckpoint(
    storage: StorageAdapter,
    checkpointId: string,
    timeoutMs = 3600000,
    pollIntervalMs = 10000,
    signal?: AbortSignal,
  ): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false;

      const finish = (result: boolean) => {
        if (settled) return;
        settled = true;
        eventBus.off('event', onEvent);
        signal?.removeEventListener('abort', onAbort);
        clearInterval(pollTimer);
        clearTimeout(deadlineTimer);
        resolve(result);
      };

      const onAbort = () => finish(false);

      const check = async () => {
        try {
          const checkpoint = await storage.getCheckpoint(checkpointId);
          if (!checkpoint) return finish(false);
          if (checkpoint.status === 'approved') return finish(true);
          if (checkpoint.status === 'rejected') return finish(false);
        } catch (err) {
          logger.warn({ error: err, checkpointId }, 'Checkpoint status check failed');
        }
      };

      const onEvent = (ev: DashboardEvent) => {
        if (ev.type === 'checkpoint_resolved' && ev.data.checkpointId === checkpointId) {
          void check();
        }
      };

      if (signal?.aborted) {
        settled = true;
        resolve(false);
        return;
      }

      eventBus.on('event', onEvent);
      signal?.addEventListener('abort', onAbort, { once: true });
      const pollTimer = setInterval(() => void check(), pollIntervalMs);
      pollTimer.unref?.();
      const deadlineTimer = setTimeout(() => {
        logger.warn({ checkpointId }, 'Checkpoint timed out');
        finish(false);
      }, timeoutMs);
      deadlineTimer.unref?.();

      void check();
    });
  }
}
