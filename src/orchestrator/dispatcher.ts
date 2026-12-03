import { createLogger } from '../utils/logger.js';
import type { StorageAdapter } from '../storage/types.js';
import type { OrchestratorConfig, SafetyMode } from '../config/schema.js';
import { Supervisor, type SwarmConfig } from './supervisor.js';
import { PipelineRunner, type PipelineConfig } from './pipeline-runner.js';
import { PolicyEngine } from './policy-engine.js';
import type { ProviderRegistry } from '../inference/provider-registry.js';
import type { BuiltinToolRegistry } from '../builtin-tools/tool-registry.js';
import { AgentPool } from '../agents/agent-pool.js';
import type { ToolContext } from '../builtin-tools/types.js';

const logger = createLogger('dispatcher');

export class Dispatcher {
  private supervisor = new Supervisor();
  private pipelineRunner = new PipelineRunner();
  private agentPool = new AgentPool();
  private policyEngine: PolicyEngine;
  private activeJobAborts = new Map<string, AbortController>();

  constructor(
    private config: OrchestratorConfig,
    private storage: StorageAdapter,
    private providerRegistry: ProviderRegistry,
    private toolRegistry: BuiltinToolRegistry,
    policyEngine?: PolicyEngine,
  ) {
    this.policyEngine = policyEngine ?? new PolicyEngine(config.server.security);
  }

  /**
   * Start a swarm task. Creates a job, then runs the swarm in the background.
   * Returns the job ID immediately.
   */
  async startSwarm(params: {
    goal: string;
    context?: string;
    workspace_path?: string;
    safety_mode?: SafetyMode;
  }): Promise<string> {
    const providerNames = this.providerRegistry.list();
    if (providerNames.length === 0) {
      throw new Error('No inference providers configured');
    }

    const safetyMode = this.policyEngine.getEffectiveSafetyMode(params.safety_mode);
    const workspacePath = params.workspace_path ?? './';
    this.policyEngine.validateWorkspace(workspacePath);

    const jobId = await this.storage.createJob({
      goal: params.goal,
      mode: 'swarm',
      workspace_path: workspacePath,
      safety_mode: safetyMode,
    });

    const abortController = new AbortController();
    this.activeJobAborts.set(jobId, abortController);

    const toolContext: ToolContext = {
      workspace_path: workspacePath,
      safety_mode: safetyMode,
      job_id: jobId,
      agent_id: 'supervisor',
      signal: abortController.signal,
    };

    const supervisorProvider = this.providerRegistry.getOrThrow(providerNames[0]);
    const workerProviders = new Map<string, typeof supervisorProvider>();
    for (const name of providerNames) {
      workerProviders.set(name, this.providerRegistry.getOrThrow(name));
    }
    for (const [agentName, def] of Object.entries(this.config.agents)) {
      if (!def.provider) continue;
      const provider = this.providerRegistry.get(def.provider);
      if (provider) workerProviders.set(agentName, provider);
    }

    const swarmConfig: SwarmConfig = {
      jobId,
      goal: params.goal,
      context: params.context,
      supervisorProvider,
      workerProviders,
      agentDefs: this.config.agents,
      tools: this.toolRegistry.list(),
      toolContext,
      storage: this.storage,
      maxIterations: 15,
      signal: abortController.signal,
    };

    this.supervisor
      .runSwarm(swarmConfig)
      .catch((err) => {
        logger.error({ error: err, jobId }, 'Background swarm failed');
      })
      .finally(() => {
        this.activeJobAborts.delete(jobId);
      });

    logger.info({ jobId, goal: params.goal }, 'Swarm dispatched');
    return jobId;
  }

  /**
   * Run a pipeline by name. Creates a job, then runs the pipeline in the background.
   */
  async runPipeline(params: {
    pipeline_name: string;
    inputs?: Record<string, string>;
    workspace_path?: string;
    safety_mode?: SafetyMode;
  }): Promise<string> {
    const pipeline = this.config.pipelines[params.pipeline_name];
    if (!pipeline) {
      throw new Error(`Pipeline not found: ${params.pipeline_name}`);
    }

    const safetyMode = this.policyEngine.getEffectiveSafetyMode(params.safety_mode);
    const workspacePath = params.workspace_path ?? './';
    this.policyEngine.validateWorkspace(workspacePath);

    const jobId = await this.storage.createJob({
      goal: `Pipeline: ${params.pipeline_name}`,
      mode: 'pipeline',
      pipeline_name: params.pipeline_name,
      workspace_path: workspacePath,
      safety_mode: safetyMode,
    });

    const abortController = new AbortController();
    this.activeJobAborts.set(jobId, abortController);

    const toolContext: ToolContext = {
      workspace_path: workspacePath,
      safety_mode: safetyMode,
      job_id: jobId,
      agent_id: 'pipeline-runner',
      signal: abortController.signal,
    };

    const providerNames = this.providerRegistry.list();
    const fallbackProviderName = providerNames[0];

    const pipelineConfig: PipelineConfig = {
      jobId,
      pipeline,
      agentDefs: this.config.agents,
      providerResolver: (name) => {
        if (name === 'default' && fallbackProviderName) {
          return this.providerRegistry.getOrThrow(fallbackProviderName);
        }
        return this.providerRegistry.getOrThrow(name);
      },
      defaultProviderName: fallbackProviderName,
      tools: this.toolRegistry.list(),
      toolContext,
      storage: this.storage,
      inputs: params.inputs ?? {},
      signal: abortController.signal,
    };

    this.pipelineRunner
      .run(pipelineConfig)
      .catch((err) => {
        logger.error({ error: err, jobId }, 'Background pipeline failed');
      })
      .finally(() => {
        this.activeJobAborts.delete(jobId);
      });

    logger.info({ jobId, pipeline: params.pipeline_name }, 'Pipeline dispatched');
    return jobId;
  }

  async shutdown(): Promise<void> {
    for (const controller of this.activeJobAborts.values()) {
      controller.abort();
    }
    this.activeJobAborts.clear();
    this.agentPool.terminateAll();
  }

  getAgentPool(): AgentPool {
    return this.agentPool;
  }

  getPolicyEngine(): PolicyEngine {
    return this.policyEngine;
  }

  getProviderRegistry(): ProviderRegistry {
    return this.providerRegistry;
  }

  getToolRegistry(): BuiltinToolRegistry {
    return this.toolRegistry;
  }
}
