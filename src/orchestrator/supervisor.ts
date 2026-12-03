import { z } from 'zod';
import { createLogger } from '../utils/logger.js';
import type { StorageAdapter } from '../storage/types.js';
import type { LLMProvider } from '../inference/types.js';
import type { AgentDefinition } from '../config/schema.js';
import { AgentRuntime, type AgentConfig } from '../agents/agent-runtime.js';
import type { SubagentTool, ToolContext } from '../builtin-tools/types.js';

const logger = createLogger('supervisor');

const SubtasksSchema = z
  .array(
    z.object({
      role: z.string().trim().min(1),
      task: z.string().trim().min(1),
    }),
  )
  .min(1);

export interface SwarmConfig {
  jobId: string;
  goal: string;
  context?: string;
  supervisorProvider: LLMProvider;
  workerProviders: Map<string, LLMProvider>;
  agentDefs?: Record<string, AgentDefinition>;
  tools: SubagentTool[];
  toolContext: ToolContext;
  storage: StorageAdapter;
  maxIterations: number;
  signal?: AbortSignal;
  onProgress?: (progress: number, step: string) => void;
}

export interface SwarmResult {
  success: boolean;
  output: string;
  agentOutputs: Record<string, string>;
  totalIterations: number;
}

export class Supervisor {
  async runSwarm(config: SwarmConfig): Promise<SwarmResult> {
    logger.info({ jobId: config.jobId, goal: config.goal }, 'Starting swarm');

    const agentOutputs: Record<string, string> = {};
    let totalIterations = 0;

    try {
      await config.storage.updateJobStatus(config.jobId, 'running', {
        progress: 5,
        current_step: 'Decomposing goal into subtasks',
      });
      config.onProgress?.(5, 'Decomposing goal');

      const decompositionPrompt = this.buildDecompositionPrompt(config.goal, config.context);
      const decomposition = await config.supervisorProvider.complete(
        [
          {
            role: 'system',
            content:
              'You are a task decomposition expert. Break down goals into clear, actionable subtasks. Respond with a JSON array of objects, each with "role" (researcher/coder/reviewer) and "task" (description). Keep it to 2-5 subtasks.',
          },
          { role: 'user', content: decompositionPrompt },
        ],
        {
          safetyMode: 'safe',
          allowedToolNames: [],
          signal: config.signal,
        },
      );

      if (decomposition.finish_reason === 'error') {
        throw new Error(decomposition.content || 'Supervisor decomposition failed');
      }

      await config.storage.saveAgentMessage(config.jobId, 'supervisor', {
        role: 'assistant',
        content: decomposition.content,
      });

      const subtasks = this.parseSubtasks(decomposition.content);
      logger.info({ count: subtasks.length }, 'Decomposed into subtasks');

      const progressPerTask = 70 / Math.max(subtasks.length, 1);
      let failedSubtasks = 0;

      for (let i = 0; i < subtasks.length; i++) {
        if (config.signal?.aborted) {
          throw new Error('Swarm aborted');
        }

        const subtask = subtasks[i];
        const stepName = `Running ${subtask.role}: ${subtask.task.substring(0, 50)}...`;
        const pct = Math.round(10 + i * progressPerTask);

        await config.storage.updateJobStatus(config.jobId, 'running', {
          progress: pct,
          current_step: stepName,
        });
        config.onProgress?.(pct, stepName);

        const def = config.agentDefs?.[subtask.role];
        const provider =
          (def?.provider ? config.workerProviders.get(def.provider) : undefined) ??
          config.workerProviders.get(subtask.role) ??
          config.supervisorProvider;

        const workerTools =
          def?.tools && def.tools.length > 0
            ? config.tools.filter((t) => def.tools.includes(t.name))
            : config.tools;

        const agentId = `swarm-${config.jobId}-${i}`;
        const agentConfig: AgentConfig = {
          id: agentId,
          name: `${subtask.role}-${i}`,
          role: def?.role ?? subtask.role,
          systemPrompt:
            def?.system_prompt ??
            `You are a ${subtask.role}. Complete the following task thoroughly and return your findings/output.`,
          provider,
          tools: workerTools,
          maxIterations: config.maxIterations,
          model: def?.model,
        };

        const workerContext: ToolContext = {
          ...config.toolContext,
          agent_id: agentId,
          signal: config.signal ?? config.toolContext.signal,
        };

        const agent = new AgentRuntime(agentConfig);
        try {
          const output = await agent.run(
            subtask.task,
            workerContext,
            config.storage,
            config.jobId,
            config.signal,
          );
          if (agent.getStatus() === 'error') {
            failedSubtasks++;
            agentOutputs[`${subtask.role}-${i}`] = `Error: ${output}`;
          } else {
            agentOutputs[`${subtask.role}-${i}`] = output;
          }
          totalIterations += agent.getState().iterations;
        } catch (error) {
          failedSubtasks++;
          const errMsg = error instanceof Error ? error.message : String(error);
          agentOutputs[`${subtask.role}-${i}`] = `Error: ${errMsg}`;
          logger.error({ error, subtask }, 'Subtask agent failed');
        }
      }

      if (failedSubtasks === subtasks.length) {
        throw new Error(
          `All ${subtasks.length} subtask(s) failed:\n${Object.entries(agentOutputs)
            .map(([k, v]) => `- ${k}: ${v}`)
            .join('\n')}`,
        );
      }

      await config.storage.updateJobStatus(config.jobId, 'running', {
        progress: 85,
        current_step: 'Synthesizing results',
      });
      config.onProgress?.(85, 'Synthesizing results');

      const synthesisPrompt = this.buildSynthesisPrompt(config.goal, agentOutputs);
      const synthesis = await config.supervisorProvider.complete(
        [
          {
            role: 'system',
            content:
              'You are a synthesis expert. Combine the outputs from multiple agents into a coherent, comprehensive response to the original goal.',
          },
          { role: 'user', content: synthesisPrompt },
        ],
        {
          safetyMode: 'safe',
          allowedToolNames: [],
          signal: config.signal,
        },
      );

      if (synthesis.finish_reason === 'error') {
        throw new Error(synthesis.content || 'Supervisor synthesis failed');
      }

      await config.storage.saveAgentMessage(config.jobId, 'supervisor', {
        role: 'assistant',
        content: synthesis.content,
      });

      await config.storage.updateJobStatus(config.jobId, 'completed', {
        progress: 100,
        current_step: 'Done',
        output: synthesis.content,
      });
      config.onProgress?.(100, 'Done');

      return {
        success: true,
        output: synthesis.content,
        agentOutputs,
        totalIterations,
      };
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      await config.storage.updateJobStatus(config.jobId, 'failed', { output: errMsg });
      logger.error({ error, jobId: config.jobId }, 'Swarm failed');
      return { success: false, output: errMsg, agentOutputs, totalIterations };
    }
  }

  private buildDecompositionPrompt(goal: string, context?: string): string {
    let prompt = `Goal: ${goal}`;
    if (context) prompt += `\n\nAdditional context: ${context}`;
    prompt +=
      '\n\nDecompose this into subtasks. Respond ONLY with a JSON array like: [{"role": "researcher", "task": "..."}, {"role": "coder", "task": "..."}]';
    return prompt;
  }

  private buildSynthesisPrompt(goal: string, outputs: Record<string, string>): string {
    let prompt = `Original goal: ${goal}\n\nAgent outputs:\n`;
    for (const [agent, output] of Object.entries(outputs)) {
      prompt += `\n--- ${agent} ---\n${output}\n`;
    }
    prompt += '\nSynthesize these into a comprehensive response.';
    return prompt;
  }

  private parseSubtasks(content: string): Array<{ role: string; task: string }> {
    const fencedMatch = content.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidates: string[] = [];
    if (fencedMatch) candidates.push(fencedMatch[1].trim());
    const bracketMatch = content.match(/\[[\s\S]*\]/);
    if (bracketMatch) candidates.push(bracketMatch[0]);

    for (const candidate of candidates) {
      try {
        const raw: unknown = JSON.parse(candidate);
        const parsed = SubtasksSchema.safeParse(raw);
        if (parsed.success) {
          return parsed.data;
        }
      } catch {
        // try next candidate
      }
    }

    logger.warn('Failed to parse valid subtasks JSON array, treating as single coder task');
    return [{ role: 'coder', task: content }];
  }
}
