import { nanoid } from 'nanoid';
import { createLogger } from '../utils/logger.js';
import { AgentRuntime, type AgentConfig, type AgentState } from './agent-runtime.js';
import type { LLMProvider } from '../inference/types.js';
import type { SubagentTool } from '../builtin-tools/types.js';

const logger = createLogger('agent-pool');

export interface SpawnAgentOptions {
  name: string;
  role: string;
  systemPrompt: string;
  provider: LLMProvider;
  tools: SubagentTool[];
  maxIterations?: number;
  model?: string;
}

export class AgentPool {
  private static readonly MAX_AGENTS = 100;
  private agents = new Map<string, AgentRuntime>();

  /**
   * Spawn a new agent and return its ID.
   */
  spawn(options: SpawnAgentOptions): string {
    if (this.agents.size >= AgentPool.MAX_AGENTS) {
      // Evict oldest non-running agent if pool exceeds cap
      for (const [id, runtime] of this.agents.entries()) {
        if (runtime.getStatus() !== 'running') {
          this.terminate(id);
          break;
        }
      }
    }

    const id = nanoid();
    const config: AgentConfig = {
      id,
      name: options.name,
      role: options.role,
      systemPrompt: options.systemPrompt,
      provider: options.provider,
      tools: options.tools,
      maxIterations: options.maxIterations ?? 20,
      model: options.model,
    };

    const runtime = new AgentRuntime(config);
    this.agents.set(id, runtime);

    logger.info({ agentId: id, name: options.name, role: options.role }, 'Agent spawned');
    return id;
  }

  get(agentId: string): AgentRuntime | undefined {
    return this.agents.get(agentId);
  }

  getOrThrow(agentId: string): AgentRuntime {
    const agent = this.agents.get(agentId);
    if (!agent) throw new Error(`Agent not found: ${agentId}`);
    return agent;
  }

  terminate(agentId: string): boolean {
    const runtime = this.agents.get(agentId);
    if (!runtime) return false;
    runtime.setStatus('terminated');
    runtime.getProvider().clearSessionState?.(agentId);
    this.agents.delete(agentId);
    logger.info({ agentId }, 'Agent terminated');
    return true;
  }

  listAll(): AgentState[] {
    return Array.from(this.agents.values()).map((a) => a.getState());
  }

  size(): number {
    return this.agents.size;
  }

  terminateAll(): void {
    const count = this.agents.size;
    for (const [id, runtime] of this.agents.entries()) {
      runtime.setStatus('terminated');
      runtime.getProvider().clearSessionState?.(id);
    }
    this.agents.clear();
    logger.info({ count }, 'All agents terminated');
  }
}
