import { createLogger } from '../utils/logger.js';
import { AgentRuntime, type AgentConfig } from '../agents/agent-runtime.js';
import type {
  StorageAdapter,
  SessionRecord,
  SessionStatus,
  InboxMessageRecord,
  MessageRecord,
} from '../storage/types.js';
import type { ProviderRegistry } from '../inference/provider-registry.js';
import type { BuiltinToolRegistry } from '../builtin-tools/tool-registry.js';
import { PolicyEngine } from '../orchestrator/policy-engine.js';
import type { OrchestratorConfig, ModelTier, SafetyMode } from '../config/schema.js';
import type { ChatMessage } from '../inference/types.js';
import type { SubagentTool, ToolContext } from '../builtin-tools/types.js';
import { eventBus, type DashboardEvent } from '../dashboard/events.js';

const logger = createLogger('session-manager');

export const DEFAULT_PARENT_SESSION_ID = 'parent-session';
const MAX_SESSION_DEPTH = 3;
const MAX_WAIT_TIMEOUT_MS = 600_000;

export interface InvokeSessionParams {
  name?: string;
  role?: string;
  system_prompt?: string;
  agent_preset?: string;
  tier?: ModelTier;
  model?: string;
  provider?: string;
  allowed_tools?: string[];
  workspace_path?: string;
  safety_mode?: SafetyMode;
  parent_session_id?: string;
  initial_message?: string;
  await_response?: boolean;
  max_iterations?: number;
}

export interface SendSessionMessageParams {
  target_session_id: string;
  content: string;
  sender_session_id?: string;
  message_type?: 'text' | 'tool_result' | 'checkpoint_escalation' | 'completion' | 'broadcast';
  await_response?: boolean;
  workspace_path?: string;
  safety_mode?: SafetyMode;
}

export interface MeshStats {
  total_sessions: number;
  active_sessions: number;
  total_isolated_context_tokens: number;
  context_firewall_saved_tokens: number;
  effective_context_multiplier: number;
  tier_distribution: Record<string, number>;
  model_distribution: Record<string, number>;
}

interface QueuedTurn {
  content: string;
  senderSessionId: string;
  context: ToolContext;
  resolve?: (response: string) => void;
  reject?: (err: unknown) => void;
}

interface ActiveSessionContainer {
  record: SessionRecord;
  runtime: AgentRuntime;
  workspacePath: string;
  safetyMode: SafetyMode;
  tier: ModelTier;
  depth: number;
  allowedTools?: string[];
  maxIterations: number;
  queue: QueuedTurn[];
  isProcessingQueue: boolean;
  activeTurnAbort?: AbortController;
  lastAccessedAt: number;
}

export class SessionManager {
  private static readonly MAX_ACTIVE_IDLE_SESSIONS = 100;
  private static readonly IDLE_SESSION_TTL_MS = 30 * 60 * 1000;
  private activeSessions = new Map<string, ActiveSessionContainer>();
  private resurrectionPromises = new Map<string, Promise<ActiveSessionContainer>>();
  private activeWaiters = new Set<{ sessionId?: string; cancel: (reason?: Error) => void }>();
  private policyEngine: PolicyEngine;

  constructor(
    private storage: StorageAdapter,
    private providerRegistry: ProviderRegistry,
    private toolRegistry: BuiltinToolRegistry,
    private config: OrchestratorConfig,
    policyEngine?: PolicyEngine,
  ) {
    this.policyEngine = policyEngine ?? new PolicyEngine(config.server.security);
  }

  /**
   * Select a default model that is guaranteed to be compatible with `providerKey` and `tier`.
   */
  private getDefaultModelForProviderAndTier(providerKey: string, tier: ModelTier): string {
    const providerCfg = this.config.inference.providers[providerKey];
    const providerType = (providerCfg?.type ?? providerKey).toLowerCase();
    const keyLower = providerKey.toLowerCase();

    if (providerType === 'anthropic' || keyLower.includes('claude') || keyLower === 'anthropic') {
      if (keyLower.startsWith('agy')) {
        if (tier === 'fast') return 'claude-sonnet-5-5-low';
        if (tier === 'heavy') return 'claude-opus-5-5-high';
        return providerCfg?.model || 'claude-sonnet-5-5-high';
      }
      if (tier === 'fast') return 'claude-haiku-4-5';
      if (tier === 'heavy') return 'claude-opus-4-6';
      return providerCfg?.model || 'claude-sonnet-4-6';
    }

    if (providerType === 'openai' || keyLower === 'openai') {
      if (tier === 'fast') return 'gpt-4o-mini';
      return providerCfg?.model || 'gpt-4o';
    }

    if (providerType === 'ollama' || keyLower === 'ollama') {
      return providerCfg?.model || 'llama3.3';
    }

    if (providerType === 'gemini' || keyLower === 'gemini') {
      if (tier === 'heavy') return 'gemini-2.5-pro';
      return providerCfg?.model || 'gemini-2.5-flash';
    }

    if (providerType === 'agy' || keyLower.startsWith('agy')) {
      if (tier === 'fast') return 'gemini-4-carbon-low';
      if (tier === 'heavy') return 'claude-sonnet-5-5-high';
      return providerCfg?.model || 'gemini-4-carbon-high';
    }

    return providerCfg?.model || 'default';
  }

  public resolveProviderAndModel(params: {
    provider?: string;
    model?: string;
    tier?: ModelTier;
    presetProvider?: string;
    presetModel?: string;
  }): { providerKey: string; effectiveModel: string; effectiveTier: ModelTier } {
    const providerNames = this.providerRegistry.list();
    if (providerNames.length === 0) {
      throw new Error('No inference providers configured in orchestrator');
    }

    if (params.provider) {
      this.providerRegistry.getOrThrow(params.provider);
    }

    const findProvider = (...candidates: (string | undefined)[]): string | undefined => {
      for (const c of candidates) {
        if (c && this.providerRegistry.get(c)) return c;
      }
      return undefined;
    };

    const effectiveTier: ModelTier = params.tier ?? 'balanced';

    if (params.tier && !params.model) {
      const configuredTier = this.config.inference.tiers?.[params.tier];
      if (!params.provider && configuredTier) {
        const tierProvider = findProvider(configuredTier.provider);
        if (tierProvider) {
          return {
            providerKey: tierProvider,
            effectiveModel: configuredTier.model,
            effectiveTier,
          };
        }
      }

      if (params.tier === 'fast') {
        const fastProvider = findProvider(params.provider, 'ollama', 'gemini', 'agy', providerNames[0])!;
        const fastModel =
          params.provider && configuredTier?.provider === params.provider
            ? configuredTier.model
            : this.getDefaultModelForProviderAndTier(fastProvider, 'fast');
        return { providerKey: fastProvider, effectiveModel: fastModel, effectiveTier: 'fast' };
      }

      if (params.tier === 'heavy') {
        const heavyProvider = findProvider(
          params.provider,
          'agy_claude',
          'anthropic',
          'openai',
          'agy',
          providerNames[0],
        )!;
        const heavyModel =
          params.provider && configuredTier?.provider === params.provider
            ? configuredTier.model
            : this.getDefaultModelForProviderAndTier(heavyProvider, 'heavy');
        return { providerKey: heavyProvider, effectiveModel: heavyModel, effectiveTier: 'heavy' };
      }

      const balancedProvider = findProvider(params.provider, 'agy', 'gemini', 'openai', providerNames[0])!;
      const balancedModel =
        params.provider && configuredTier?.provider === params.provider
          ? configuredTier.model
          : this.getDefaultModelForProviderAndTier(balancedProvider, 'balanced');
      return { providerKey: balancedProvider, effectiveModel: balancedModel, effectiveTier: 'balanced' };
    }

    const requestedModel = params.model ?? params.presetModel;
    let providerKey = findProvider(params.provider, params.presetProvider);

    if (!params.provider && requestedModel) {
      const lowerModel = requestedModel.toLowerCase();
      if (lowerModel.includes('claude') || lowerModel.includes('sonnet') || lowerModel.includes('opus') || lowerModel.includes('haiku')) {
        providerKey = findProvider('agy_claude', 'anthropic', providerKey, providerNames[0]);
      } else if (lowerModel.includes('gemini') || lowerModel.includes('flash')) {
        providerKey = findProvider('agy', 'gemini', providerKey, providerNames[0]);
      } else if (lowerModel.includes('gpt') || lowerModel.startsWith('o1') || lowerModel.startsWith('o3')) {
        providerKey = findProvider('openai', 'agy', providerKey, providerNames[0]);
      }
    }

    if (!providerKey) {
      providerKey = providerNames[0];
    }

    const configuredModel = this.config.inference.providers[providerKey]?.model;
    const effectiveModel = requestedModel ?? configuredModel ?? 'default';

    const lower = effectiveModel.toLowerCase();
    const inferredTier: ModelTier = params.tier
      ? params.tier
      : lower.includes('lite') || lower.includes('-low') || lower.includes('(low)') || lower.includes('haiku') || lower.includes('mini')
        ? 'fast'
        : lower.includes('claude') || lower.includes('argon') || lower.includes('pro') || lower.includes('opus') || lower.includes('gpt-4')
          ? 'heavy'
          : 'balanced';

    return { providerKey, effectiveModel, effectiveTier: inferredTier };
  }

  private async resolveParentInfo(parentSessionId: string): Promise<{
    depth: number;
    workspacePath?: string;
    safetyMode?: SafetyMode;
    allowedTools?: string[];
  }> {
    const active = this.activeSessions.get(parentSessionId);
    if (active) {
      return {
        depth: active.depth + 1,
        workspacePath: active.workspacePath,
        safetyMode: active.safetyMode,
        allowedTools: active.allowedTools,
      };
    }

    if (parentSessionId === DEFAULT_PARENT_SESSION_ID || parentSessionId === 'root') {
      return { depth: 0 };
    }

    const record = await this.storage.getSession(parentSessionId);
    if (!record || record.provider === 'host') {
      return { depth: 0 };
    }

    const parentDepth =
      typeof record.depth === 'number' && record.depth >= 0
        ? record.depth
        : await this.computeDbDepth(parentSessionId);

    return {
      depth: parentDepth + 1,
      workspacePath: record.workspace_path,
      safetyMode: record.safety_mode,
      allowedTools: record.allowed_tools,
    };
  }

  private async computeDbDepth(sessionId: string): Promise<number> {
    const all = await this.storage.listSessions();
    const byId = new Map(all.map((s) => [s.id, s]));
    let curr = byId.get(sessionId);
    let d = 0;
    const seen = new Set<string>();
    while (curr?.parent_session_id && !seen.has(curr.id)) {
      seen.add(curr.id);
      const parent = byId.get(curr.parent_session_id);
      if (!parent || parent.provider === 'host') break;
      d++;
      curr = parent;
    }
    return d;
  }

  private buildToolsForSession(
    sessionId: string,
    depth: number,
    allowedTools?: string[],
  ): SubagentTool[] {
    const baseTools =
      allowedTools !== undefined
        ? this.toolRegistry.getByNames(allowedTools)
        : this.toolRegistry.list();

    const allowRecursiveSpawn =
      depth < MAX_SESSION_DEPTH &&
      (allowedTools === undefined || allowedTools.includes('mesh_invoke_session'));

    const meshTools = this.createMeshToolsForSession(sessionId, depth, allowRecursiveSpawn);
    return [...baseTools, ...meshTools];
  }

  async invokeSession(params: InvokeSessionParams): Promise<{
    session_id: string;
    name: string;
    role: string;
    status: SessionStatus;
    provider: string;
    model: string;
    tier: ModelTier;
    depth: number;
    parent_session_id?: string;
    response?: string;
    context_tokens_used?: number;
    context_firewall_saved_tokens?: number;
    message: string;
  }> {
    const parentSessionId = params.parent_session_id ?? DEFAULT_PARENT_SESSION_ID;
    const parentInfo = await this.resolveParentInfo(parentSessionId);
    const depth = parentInfo.depth;

    if (depth > MAX_SESSION_DEPTH) {
      throw new Error(
        `Maximum session nesting depth (${MAX_SESSION_DEPTH}) reached from parent ${parentSessionId}. Cannot spawn deeper sub-sessions.`,
      );
    }

    const preset = params.agent_preset ? this.config.agents[params.agent_preset] : undefined;
    if (params.agent_preset && !preset) {
      const available = Object.keys(this.config.agents).join(', ');
      throw new Error(`Agent preset "${params.agent_preset}" not found. Available presets: ${available}`);
    }

    const name = params.name ?? params.agent_preset ?? 'SpecialistSession';
    const role = params.role ?? preset?.role ?? 'Specialist Agent';
    const systemPrompt =
      params.system_prompt ??
      preset?.system_prompt ??
      `You are ${name} (${role}). Operate within your isolated context window and return a concise, high-signal result.`;

    const workspacePath = params.workspace_path ?? parentInfo.workspacePath ?? './';
    this.policyEngine.validateWorkspace(workspacePath);

    const safetyMode = this.policyEngine.getEffectiveSafetyMode(
      params.safety_mode ?? parentInfo.safetyMode,
    );

    const { providerKey, effectiveModel, effectiveTier } = this.resolveProviderAndModel({
      provider: params.provider,
      model: params.model,
      tier: params.tier,
      presetProvider: preset?.provider,
      presetModel: preset?.model,
    });

    const llmProvider = this.providerRegistry.getOrThrow(providerKey);

    // Intersect child allowed_tools with parent's restrictions so children never widen permissions
    const requestedFilter = params.allowed_tools ?? (preset?.tools?.length ? preset.tools : undefined);
    let effectiveAllowedTools: string[] | undefined;
    if (parentInfo.allowedTools !== undefined) {
      effectiveAllowedTools = requestedFilter
        ? requestedFilter.filter((t) => parentInfo.allowedTools!.includes(t))
        : [...parentInfo.allowedTools];
    } else if (requestedFilter !== undefined) {
      effectiveAllowedTools = [...requestedFilter];
    }

    const maxIterations = params.max_iterations ?? 20;

    const sessionId = await this.storage.createSession({
      parent_session_id: parentSessionId,
      name,
      role,
      provider: providerKey,
      model: effectiveModel,
      status: 'idle',
      system_prompt: systemPrompt,
      workspace_path: workspacePath,
      safety_mode: safetyMode,
      depth,
      tier: effectiveTier,
      allowed_tools: effectiveAllowedTools,
      max_iterations: maxIterations,
    });

    const allTools = this.buildToolsForSession(sessionId, depth, effectiveAllowedTools);

    const agentConfig: AgentConfig = {
      id: sessionId,
      name,
      role,
      systemPrompt,
      provider: llmProvider,
      tools: allTools,
      maxIterations,
      model: effectiveModel !== 'default' ? effectiveModel : undefined,
    };

    const runtime = new AgentRuntime(agentConfig);

    const record: SessionRecord = {
      id: sessionId,
      parent_session_id: parentSessionId,
      name,
      role,
      provider: providerKey,
      model: effectiveModel,
      status: 'idle',
      system_prompt: systemPrompt,
      workspace_path: workspacePath,
      safety_mode: safetyMode,
      depth,
      tier: effectiveTier,
      allowed_tools: effectiveAllowedTools,
      max_iterations: maxIterations,
      context_tokens_used: 0,
      context_firewall_saved_tokens: 0,
      total_tool_calls: 0,
      iterations: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const container: ActiveSessionContainer = {
      record,
      runtime,
      workspacePath,
      safetyMode,
      tier: effectiveTier,
      depth,
      allowedTools: effectiveAllowedTools,
      maxIterations,
      queue: [],
      isProcessingQueue: false,
      lastAccessedAt: Date.now(),
    };

    this.activeSessions.set(sessionId, container);
    this.pruneInactiveSessions();
    logger.info(
      { sessionId, name, role, provider: providerKey, model: effectiveModel, tier: effectiveTier, depth },
      'Session spawned into mesh with isolated context window',
    );

    if (params.initial_message) {
      await this.storage.sendInboxMessage({
        sender_session_id: parentSessionId,
        recipient_session_id: sessionId,
        content: params.initial_message,
        message_type: 'text',
      });

      if (params.await_response) {
        logger.debug({ sessionId }, 'Awaiting serialized response for initial message');
        const response = await this.enqueueAndAwaitTurn(sessionId, params.initial_message, parentSessionId);
        const state = runtime.getState();
        const resultStatus: SessionStatus = container.record.status === 'error' ? 'error' : 'completed';
        return {
          session_id: sessionId,
          name,
          role,
          status: resultStatus,
          provider: providerKey,
          model: effectiveModel,
          tier: effectiveTier,
          depth,
          parent_session_id: parentSessionId,
          response,
          context_tokens_used: state.contextTokensUsed,
          context_firewall_saved_tokens: state.contextFirewallSavedTokens,
          message:
            resultStatus === 'error'
              ? 'Session execution finished with an error.'
              : 'Session executed initial task in isolated context and returned response.',
        };
      } else {
        this.enqueueTurn(sessionId, params.initial_message, parentSessionId);
        return {
          session_id: sessionId,
          name,
          role,
          status: 'running',
          provider: providerKey,
          model: effectiveModel,
          tier: effectiveTier,
          depth,
          parent_session_id: parentSessionId,
          message:
            'Session invoked and executing initial task in background. Use wait_for_inbox or check_inbox to collect the result.',
        };
      }
    }

    return {
      session_id: sessionId,
      name,
      role,
      status: 'idle',
      provider: providerKey,
      model: effectiveModel,
      tier: effectiveTier,
      depth,
      parent_session_id: parentSessionId,
      message: 'Session initialized with isolated context window and standing by for instructions.',
    };
  }

  async invokeSessionsParallel(params: {
    sessions: InvokeSessionParams[];
    parent_session_id?: string;
    await_all?: boolean;
  }): Promise<{
    parent_session_id: string;
    spawned_count: number;
    succeeded_count: number;
    failed_count: number;
    total_context_tokens_used: number;
    total_context_firewall_saved_tokens: number;
    results: Array<{
      session_id: string;
      name: string;
      role: string;
      provider: string;
      model: string;
      tier: ModelTier;
      status: SessionStatus;
      response?: string;
      context_tokens_used?: number;
      context_firewall_saved_tokens?: number;
      error?: string;
    }>;
  }> {
    const parentId = params.parent_session_id ?? DEFAULT_PARENT_SESSION_ID;
    const awaitAll = params.await_all !== false;

    const settled = await Promise.all(
      params.sessions.map(async (item) => {
        try {
          const res = await this.invokeSession({
            ...item,
            parent_session_id: item.parent_session_id ?? parentId,
            await_response: item.initial_message ? awaitAll : false,
          });
          return {
            session_id: res.session_id,
            name: res.name,
            role: res.role,
            provider: res.provider,
            model: res.model,
            tier: res.tier,
            status: res.status,
            response: res.response,
            context_tokens_used: res.context_tokens_used ?? 0,
            context_firewall_saved_tokens: res.context_firewall_saved_tokens ?? 0,
          };
        } catch (err) {
          return {
            session_id: '',
            name: item.name ?? item.agent_preset ?? 'failed-session',
            role: item.role ?? 'unknown',
            provider: item.provider ?? 'unknown',
            model: item.model ?? 'unknown',
            tier: (item.tier ?? 'balanced') as ModelTier,
            status: 'error' as SessionStatus,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }),
    );

    const totalUsed = settled.reduce((sum, r) => sum + (r.context_tokens_used ?? 0), 0);
    const totalSaved = settled.reduce((sum, r) => sum + (r.context_firewall_saved_tokens ?? 0), 0);
    const failedCount = settled.filter((r) => r.status === 'error' || !r.session_id).length;

    return {
      parent_session_id: parentId,
      spawned_count: settled.length,
      succeeded_count: settled.length - failedCount,
      failed_count: failedCount,
      total_context_tokens_used: totalUsed,
      total_context_firewall_saved_tokens: totalSaved,
      results: settled,
    };
  }

  /**
   * Event-driven wait for unread inbox messages.
   */
  async waitForInbox(
    sessionId = DEFAULT_PARENT_SESSION_ID,
    timeoutMs = 60000,
    markAsRead = true,
  ): Promise<{ timed_out: boolean; messages: InboxMessageRecord[] }> {
    const safeTimeout = Number.isFinite(timeoutMs)
      ? Math.max(0, Math.min(MAX_WAIT_TIMEOUT_MS, Math.floor(timeoutMs)))
      : 60000;

    return new Promise((resolve, reject) => {
      let settled = false;
      let checking = false;

      const waiterEntry = {
        sessionId,
        cancel: (reason?: Error) => {
          if (settled) return;
          settled = true;
          cleanup();
          if (reason) reject(reason);
          else resolve({ timed_out: true, messages: [] });
        },
      };

      const cleanup = () => {
        eventBus.off('event', onEvent);
        clearTimeout(timer);
        this.activeWaiters.delete(waiterEntry);
      };

      const tryCheck = async (isTimeout: boolean) => {
        if (settled) return;
        if (checking && !isTimeout) return;
        checking = true;
        try {
          const msgs = await this.checkInbox(sessionId, true, markAsRead);
          if (settled) return;
          if (msgs.length > 0 || isTimeout) {
            settled = true;
            cleanup();
            resolve({ timed_out: isTimeout && msgs.length === 0, messages: msgs });
          }
        } catch (err) {
          if (!settled) {
            settled = true;
            cleanup();
            reject(err);
          }
        } finally {
          checking = false;
        }
      };

      const onEvent = (ev: DashboardEvent) => {
        if (ev.type === 'message_logged' && ev.jobId === sessionId && ev.data?.isInbox === true) {
          void tryCheck(false);
        }
      };

      // Subscribe BEFORE checking the inbox so no message arriving mid-check is missed
      this.activeWaiters.add(waiterEntry);
      eventBus.on('event', onEvent);
      const timer = setTimeout(() => {
        void tryCheck(true);
      }, safeTimeout);
      timer.unref?.();

      void tryCheck(false);
    });
  }

  private inferTierFromModel(model?: string): ModelTier {
    const lower = (model ?? '').toLowerCase();
    if (lower.includes('lite') || lower.includes('-low') || lower.includes('(low)') || lower.includes('haiku') || lower.includes('mini')) {
      return 'fast';
    }
    if (lower.includes('claude') || lower.includes('argon') || lower.includes('pro') || lower.includes('opus') || lower.includes('gpt-4')) {
      return 'heavy';
    }
    return 'balanced';
  }

  private async estimatePersistedTokens(sess: SessionRecord): Promise<{ used: number; saved: number }> {
    const active = this.activeSessions.get(sess.id);
    if (active) {
      const state = active.runtime.getState();
      if (state.contextTokensUsed > 0) {
        return { used: state.contextTokensUsed, saved: state.contextFirewallSavedTokens };
      }
    }
    if (sess.provider === 'host') {
      return { used: 0, saved: 0 };
    }
    if (typeof sess.context_tokens_used === 'number' && sess.context_tokens_used > 0) {
      return {
        used: sess.context_tokens_used,
        saved: sess.context_firewall_saved_tokens ?? 0,
      };
    }

    const messages = await this.storage.getAgentTranscript(sess.id);
    if (messages.length === 0) {
      return { used: 0, saved: 0 };
    }
    const sysChars = sess.system_prompt?.length ?? 0;
    const msgChars = messages.reduce((sum, m) => sum + (m.content?.length ?? 0), 0);
    const turns = Math.max(1, messages.filter((m) => m.role === 'assistant').length);
    const used = Math.ceil((sysChars * turns + msgChars * 1.4) / 4);
    const assistantChars = messages
      .filter((m) => m.role === 'assistant' && !m.tool_calls?.length)
      .reduce((sum, m) => sum + (m.content?.length ?? 0), 0);
    const returned = Math.ceil(assistantChars / 4);
    const saved = Math.max(0, used - returned);
    return { used, saved };
  }

  async getMeshStats(preloadedSessions?: SessionRecord[]): Promise<MeshStats> {
    const dbSessions = preloadedSessions ?? (await this.storage.listSessions());
    const specialistSessions = dbSessions.filter((s) => s.provider !== 'host');
    let totalContextTokens = 0;
    let savedTokens = 0;
    let activeCount = 0;
    const tierDist: Record<string, number> = { fast: 0, balanced: 0, heavy: 0 };
    const modelDist: Record<string, number> = {};

    for (const sess of specialistSessions) {
      const container = this.activeSessions.get(sess.id);
      const status = container ? container.record.status : sess.status;
      if (status === 'running' || status === 'idle' || status === 'waiting_input') {
        activeCount++;
      }

      const tier = container ? container.tier : sess.tier ?? this.inferTierFromModel(sess.model);
      tierDist[tier] = (tierDist[tier] ?? 0) + 1;

      const { used, saved } = await this.estimatePersistedTokens(sess);
      totalContextTokens += used;
      savedTokens += saved;

      if (sess.model) {
        modelDist[sess.model] = (modelDist[sess.model] ?? 0) + 1;
      }
    }

    const parentTokensReceived = Math.max(1, totalContextTokens - savedTokens);
    const multiplier =
      totalContextTokens > 0
        ? Number((totalContextTokens / parentTokensReceived).toFixed(2))
        : 1;

    return {
      total_sessions: specialistSessions.length,
      active_sessions: activeCount,
      total_isolated_context_tokens: totalContextTokens,
      context_firewall_saved_tokens: savedTokens,
      effective_context_multiplier: multiplier,
      tier_distribution: tierDist,
      model_distribution: modelDist,
    };
  }

  async sendSessionMessage(params: SendSessionMessageParams): Promise<{
    success: boolean;
    target_session_id: string;
    message_id: string;
    response?: string;
    context_tokens_used?: number;
    context_firewall_saved_tokens?: number;
    dispatched?: boolean;
    status: SessionStatus;
  }> {
    const senderId = params.sender_session_id ?? DEFAULT_PARENT_SESSION_ID;
    const targetSession = await this.ensureSessionActive(params.target_session_id);

    if (targetSession.record.status === 'terminated') {
      throw new Error(`Target session ${params.target_session_id} is terminated`);
    }

    if (targetSession.record.status === 'paused') {
      throw new Error(`Target session ${params.target_session_id} is currently paused. Resume it to send messages.`);
    }

    const messageId = await this.storage.sendInboxMessage({
      sender_session_id: senderId,
      recipient_session_id: params.target_session_id,
      content: params.content,
      message_type: params.message_type ?? 'text',
    });

    if (params.await_response) {
      const response = await this.enqueueAndAwaitTurn(params.target_session_id, params.content, senderId);
      const state = targetSession.runtime.getState();
      return {
        success: targetSession.record.status !== 'error',
        target_session_id: params.target_session_id,
        message_id: messageId,
        response,
        context_tokens_used: state.contextTokensUsed,
        context_firewall_saved_tokens: state.contextFirewallSavedTokens,
        status: targetSession.record.status,
      };
    } else {
      this.enqueueTurn(params.target_session_id, params.content, senderId);
      return {
        success: true,
        target_session_id: params.target_session_id,
        message_id: messageId,
        dispatched: true,
        status: 'running',
      };
    }
  }

  async checkInbox(
    sessionId = DEFAULT_PARENT_SESSION_ID,
    unreadOnly = true,
    markAsRead = true,
  ): Promise<InboxMessageRecord[]> {
    if (unreadOnly && markAsRead) {
      return this.storage.claimUnreadInboxMessages(sessionId);
    }
    const messages = await this.storage.getInboxMessages(sessionId, unreadOnly);
    if (markAsRead && messages.length > 0) {
      for (const msg of messages) {
        await this.storage.markInboxMessageRead(msg.id);
      }
    }
    return messages;
  }

  async listSessions(
    parentSessionId?: string,
    filter: 'all' | 'active' | 'my_children' = 'all',
  ): Promise<Array<SessionRecord & { tier?: ModelTier; depth?: number; context_tokens_used?: number; context_firewall_saved_tokens?: number }>> {
    const allDbSessions = await this.storage.listSessions();
    const byId = new Map(allDbSessions.map((s) => [s.id, s]));

    const computeDepth = (s: SessionRecord): number => {
      if (typeof s.depth === 'number' && s.depth > 0) return s.depth;
      if (s.provider === 'host' || !s.parent_session_id) return 0;
      let d = 0;
      let curr: SessionRecord | undefined = s;
      const seen = new Set<string>();
      while (curr?.parent_session_id && !seen.has(curr.id)) {
        seen.add(curr.id);
        const parent = byId.get(curr.parent_session_id);
        if (!parent || parent.provider === 'host') break;
        d++;
        curr = parent;
      }
      return d;
    };

    const parentFilter = filter === 'my_children' ? parentSessionId : undefined;
    const dbSessions = parentFilter
      ? allDbSessions.filter((s) => s.parent_session_id === parentFilter)
      : allDbSessions;

    const enriched = await Promise.all(
      dbSessions.map(async (sess) => {
        const active = this.activeSessions.get(sess.id);
        const { used, saved } = await this.estimatePersistedTokens(sess);
        const tier = active ? active.tier : sess.tier ?? this.inferTierFromModel(sess.model);
        const depth = active ? active.depth : computeDepth(sess);

        if (active) {
          const state = active.runtime.getState();
          return {
            ...sess,
            status: active.record.status,
            total_tool_calls: state.totalToolCalls || sess.total_tool_calls,
            iterations: state.iterations || sess.iterations,
            last_error: state.lastError ?? sess.last_error,
            tier,
            depth,
            context_tokens_used: used,
            context_firewall_saved_tokens: saved,
          };
        }
        return {
          ...sess,
          tier,
          depth,
          context_tokens_used: used,
          context_firewall_saved_tokens: saved,
        };
      }),
    );

    return enriched.filter((sess) => {
      if (filter === 'active') {
        return sess.status === 'running' || sess.status === 'idle' || sess.status === 'waiting_input';
      }
      return true;
    });
  }

  async getSessionTranscript(sessionId: string): Promise<{
    session: SessionRecord | null;
    messages: MessageRecord[];
    inbox: InboxMessageRecord[];
    context_stats?: {
      context_tokens_used: number;
      context_firewall_saved_tokens: number;
      tier: ModelTier;
    };
  }> {
    const session = await this.storage.getSession(sessionId);
    const messages = await this.storage.getAgentTranscript(sessionId);
    const inbox = await this.storage.getInboxMessages(sessionId, false);
    const active = this.activeSessions.get(sessionId);
    const { used, saved } = session ? await this.estimatePersistedTokens(session) : { used: 0, saved: 0 };
    const tier = active ? active.tier : session?.tier ?? this.inferTierFromModel(session?.model);
    return {
      session,
      messages,
      inbox,
      context_stats: session
        ? {
            context_tokens_used: used,
            context_firewall_saved_tokens: saved,
            tier,
          }
        : undefined,
    };
  }

  async pauseSession(sessionId: string): Promise<void> {
    const container = this.activeSessions.get(sessionId);
    const record = container?.record ?? (await this.storage.getSession(sessionId));
    if (!record) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    if (record.status === 'terminated') {
      throw new Error(`Cannot pause terminated session: ${sessionId}`);
    }

    if (container) {
      container.record.status = 'paused';
      container.runtime.setStatus('paused');
      container.activeTurnAbort?.abort();
    }
    await this.storage.updateSessionStatus(sessionId, 'paused');
    logger.info({ sessionId }, 'Session paused');
  }

  async resumeSession(sessionId: string): Promise<{ status: SessionStatus }> {
    const container = this.activeSessions.get(sessionId);
    const record = container?.record ?? (await this.storage.getSession(sessionId));
    if (!record) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    if (record.status === 'terminated') {
      throw new Error(`Cannot resume terminated session: ${sessionId}`);
    }
    if (record.status !== 'paused') {
      throw new Error(`Session ${sessionId} is not paused (current status: ${record.status})`);
    }

    await this.storage.updateSessionStatus(sessionId, 'idle');

    let resultingStatus: SessionStatus = 'idle';
    if (container) {
      container.record.status = 'idle';
      container.runtime.setStatus('idle');
      if (container.queue.length > 0) {
        resultingStatus = 'running';
      }
      this.drainQueue(sessionId).catch((err) => {
        logger.error({ error: err, sessionId }, 'Error draining queue on resume');
      });
    }
    logger.info({ sessionId }, 'Session resumed');
    return { status: resultingStatus };
  }

  public pruneInactiveSessions(
    maxIdleSessions = SessionManager.MAX_ACTIVE_IDLE_SESSIONS,
    idleTtlMs = SessionManager.IDLE_SESSION_TTL_MS,
  ): number {
    const now = Date.now();
    let evicted = 0;
    const evictable: Array<{ id: string; lastAccessedAt: number }> = [];

    for (const [id, container] of this.activeSessions.entries()) {
      const status = container.record.status;
      if (
        status === 'running' ||
        status === 'paused' ||
        container.isProcessingQueue ||
        container.queue.length > 0
      ) {
        continue;
      }
      if (now - container.lastAccessedAt > idleTtlMs) {
        this.activeSessions.delete(id);
        evicted++;
      } else {
        evictable.push({ id, lastAccessedAt: container.lastAccessedAt });
      }
    }

    if (evictable.length > maxIdleSessions) {
      evictable.sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
      const excess = evictable.length - maxIdleSessions;
      for (let i = 0; i < excess; i++) {
        this.activeSessions.delete(evictable[i].id);
        evicted++;
      }
    }

    return evicted;
  }

  async terminateSession(sessionId: string): Promise<void> {
    const container = this.activeSessions.get(sessionId);
    const dbRecord = container?.record ?? (await this.storage.getSession(sessionId));
    if (!dbRecord) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const providerName = dbRecord.provider;
    if (providerName && providerName !== 'host') {
      this.providerRegistry.get(providerName)?.clearSessionState?.(sessionId);
    }

    if (container) {
      container.record.status = 'terminated';
      container.runtime.setStatus('terminated');
      container.activeTurnAbort?.abort();
      const pending = container.queue.splice(0);
      for (const item of pending) {
        item.reject?.(new Error(`Session ${sessionId} was terminated`));
      }
      this.activeSessions.delete(sessionId);
    }

    for (const waiter of this.activeWaiters) {
      if (waiter.sessionId === sessionId) {
        waiter.cancel();
      }
    }

    await this.storage.terminateSession(sessionId);
    logger.info({ sessionId }, 'Session terminated');
  }

  async broadcastMessage(params: {
    content: string;
    sender_session_id?: string;
    parent_session_id?: string;
  }): Promise<{ broadcast_count: number; delivered_sessions: string[] }> {
    const senderId = params.sender_session_id ?? DEFAULT_PARENT_SESSION_ID;
    const sessions = await this.storage.listSessions(params.parent_session_id);
    const delivered: string[] = [];

    for (const sess of sessions) {
      if (
        sess.provider === 'host' ||
        sess.id === senderId ||
        sess.status === 'terminated' ||
        sess.status === 'paused'
      ) {
        continue;
      }

      try {
        await this.ensureSessionActive(sess.id);
      } catch (err) {
        logger.warn({ sessionId: sess.id, error: err }, 'Skipping broadcast to unrehydratable session');
        continue;
      }

      await this.storage.sendInboxMessage({
        sender_session_id: senderId,
        recipient_session_id: sess.id,
        content: params.content,
        message_type: 'broadcast',
      });

      this.enqueueTurn(sess.id, `[BROADCAST DIRECTIVE FROM ${senderId}]: ${params.content}`, senderId);
      delivered.push(sess.id);
    }

    return { broadcast_count: delivered.length, delivered_sessions: delivered };
  }

  async killAllSessions(parentSessionId?: string): Promise<{ terminated_count: number }> {
    const sessions = await this.storage.listSessions(parentSessionId);
    let count = 0;
    for (const sess of sessions) {
      if (sess.provider !== 'host' && sess.status !== 'terminated') {
        await this.terminateSession(sess.id);
        count++;
      }
    }
    return { terminated_count: count };
  }

  async shutdown(): Promise<void> {
    for (const waiter of Array.from(this.activeWaiters)) {
      waiter.cancel();
    }
    for (const container of this.activeSessions.values()) {
      container.activeTurnAbort?.abort();
      const pending = container.queue.splice(0);
      for (const item of pending) {
        item.reject?.(new Error('Server shutting down'));
      }
    }
    this.activeSessions.clear();
  }

  // ── Internal Queue & Execution ──────────────────────────────────

  private enqueueTurn(
    sessionId: string,
    content: string,
    senderSessionId: string,
    resolve?: (response: string) => void,
    reject?: (err: unknown) => void,
  ): void {
    const container = this.activeSessions.get(sessionId);
    if (!container) {
      reject?.(new Error(`Active session container not found: ${sessionId}`));
      return;
    }

    const context: ToolContext = {
      workspace_path: container.workspacePath,
      safety_mode: container.safetyMode,
      job_id: sessionId,
      agent_id: sessionId,
    };

    container.queue.push({ content, senderSessionId, context, resolve, reject });
    this.drainQueue(sessionId).catch((err) => {
      logger.error({ error: err, sessionId }, 'Error during background turn execution');
    });
  }

  private enqueueAndAwaitTurn(
    sessionId: string,
    content: string,
    senderSessionId: string,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      this.enqueueTurn(sessionId, content, senderSessionId, resolve, reject);
    });
  }

  private async drainQueue(sessionId: string): Promise<void> {
    const container = this.activeSessions.get(sessionId);
    if (!container) return;

    const isSessionBlocked = () =>
      (container.record.status as SessionStatus) === 'paused' ||
      (container.record.status as SessionStatus) === 'terminated';

    if (container.isProcessingQueue || isSessionBlocked()) {
      return;
    }

    container.isProcessingQueue = true;
    try {
      while (container.queue.length > 0 && !isSessionBlocked()) {
        const item = container.queue.shift()!;
        try {
          const result = await this.executeTurn(sessionId, item.content, item.senderSessionId);
          item.resolve?.(result);
        } catch (err) {
          if (item.reject) {
            item.reject(err);
          } else {
            logger.error({ error: err, sessionId }, 'Queued turn failed');
          }
        }
      }
    } finally {
      container.isProcessingQueue = false;
    }
  }

  public getActiveInMemorySessionCount(): number {
    return this.activeSessions.size;
  }

  private async executeTurn(
    sessionId: string,
    content: string,
    senderSessionId: string,
  ): Promise<string> {
    const container = this.activeSessions.get(sessionId);
    if (!container) throw new Error(`Active session container not found: ${sessionId}`);

    if (container.record.status === 'terminated') {
      throw new Error(`Session ${sessionId} is terminated`);
    }
    if (container.record.status === 'paused') {
      throw new Error(`Session ${sessionId} is paused`);
    }

    const abortController = new AbortController();
    container.activeTurnAbort = abortController;
    container.lastAccessedAt = Date.now();
    container.record.status = 'running';
    await this.storage.updateSessionStatus(sessionId, 'running');

    const context: ToolContext = {
      workspace_path: container.workspacePath,
      safety_mode: container.safetyMode,
      job_id: sessionId,
      agent_id: sessionId,
      signal: abortController.signal,
    };

    try {
      const response = await container.runtime.run(
        content,
        context,
        this.storage,
        sessionId,
        abortController.signal,
      );

      // If paused or terminated while turn was in flight, do not overwrite status or deliver reply
      const currentStatus = container.record.status as SessionStatus;
      if (currentStatus === 'terminated' || currentStatus === 'paused') {
        return response;
      }

      const state = container.runtime.getState();
      const finalStatus: SessionStatus = state.status === 'error' ? 'error' : 'idle';
      container.record.total_tool_calls = state.totalToolCalls;
      container.record.iterations = state.iterations;
      container.record.status = finalStatus;
      container.record.context_tokens_used = state.contextTokensUsed;
      container.record.context_firewall_saved_tokens = state.contextFirewallSavedTokens;
      container.lastAccessedAt = Date.now();
      container.record.last_error = state.lastError;
      container.runtime.setStatus(finalStatus);

      await this.storage.updateSessionStatus(sessionId, finalStatus, {
        total_tool_calls: state.totalToolCalls,
        iterations: state.iterations,
        last_error: state.lastError ?? null,
        context_tokens_used: state.contextTokensUsed,
        context_firewall_saved_tokens: state.contextFirewallSavedTokens,
      });

      await this.storage.sendInboxMessage({
        sender_session_id: sessionId,
        recipient_session_id: senderSessionId,
        content: response,
        message_type: 'text',
      });

      logger.info({ sessionId, senderSessionId }, 'Session turn finished, reply deposited in inbox');
      return response;
    } catch (err) {
      const currentStatus = container.record.status as SessionStatus;
      if (currentStatus !== 'terminated' && currentStatus !== 'paused') {
        const errorMsg = err instanceof Error ? err.message : String(err);
        container.record.status = 'error';
        container.record.last_error = errorMsg;
        container.lastAccessedAt = Date.now();
        container.runtime.setStatus('error');

        try {
          await this.storage.updateSessionStatus(sessionId, 'error', {
            last_error: errorMsg,
          });
          await this.storage.sendInboxMessage({
            sender_session_id: sessionId,
            recipient_session_id: senderSessionId,
            content: `Session ${sessionId} error: ${errorMsg}`,
            message_type: 'text',
          });
        } catch (storageErr) {
          logger.warn({ error: storageErr, sessionId }, 'Failed to persist turn error state');
        }
      }

      throw err;
    } finally {
      if (container.activeTurnAbort === abortController) {
        container.activeTurnAbort = undefined;
      }
      this.pruneInactiveSessions();
    }
  }

  private async ensureSessionActive(sessionId: string): Promise<ActiveSessionContainer> {
    const existing = this.activeSessions.get(sessionId);
    if (existing) {
      existing.lastAccessedAt = Date.now();
      return existing;
    }

    const inflight = this.resurrectionPromises.get(sessionId);
    if (inflight) {
      return inflight;
    }

    const promise = (async (): Promise<ActiveSessionContainer> => {
      const record = await this.storage.getSession(sessionId);
      if (!record) {
        throw new Error(`Session not found: ${sessionId}`);
      }
      if (record.provider === 'host') {
        throw new Error(`Cannot execute turns on synthetic host coordinator session: ${sessionId}`);
      }
      if (record.status === 'terminated') {
        throw new Error(`Target session ${sessionId} is terminated`);
      }

      const provider = this.providerRegistry.getOrThrow(record.provider);
      const depth =
        typeof record.depth === 'number' && record.depth >= 0
          ? record.depth
          : await this.computeDbDepth(sessionId);
      const tier = record.tier ?? this.inferTierFromModel(record.model);
      const maxIterations = record.max_iterations ?? 20;
      const allTools = this.buildToolsForSession(sessionId, depth, record.allowed_tools);

      const runtime = new AgentRuntime({
        id: sessionId,
        name: record.name,
        role: record.role,
        systemPrompt: record.system_prompt ?? '',
        provider,
        tools: allTools,
        maxIterations,
        model: record.model && record.model !== 'default' ? record.model : undefined,
      });

      const savedTranscript = await this.storage.getAgentTranscript(sessionId, sessionId);
      if (savedTranscript.length > 0) {
        const hydrated: ChatMessage[] = savedTranscript.map((m) => ({
          role: m.role,
          content: m.content,
          tool_calls: m.tool_calls as ChatMessage['tool_calls'],
          tool_call_id: m.tool_call_id,
        }));
        runtime.loadMessages(hydrated);
      }

      runtime.restoreMetrics({
        iterations: record.iterations,
        totalToolCalls: record.total_tool_calls,
        contextTokensUsed: record.context_tokens_used,
        contextFirewallSavedTokens: record.context_firewall_saved_tokens,
      });

      if (record.status === 'paused') {
        runtime.setStatus('paused');
      }

      const container: ActiveSessionContainer = {
        record,
        runtime,
        workspacePath: record.workspace_path ?? './',
        safetyMode: (record.safety_mode as SafetyMode) ?? 'semi-autonomous',
        tier,
        depth,
        allowedTools: record.allowed_tools,
        maxIterations,
        queue: [],
        isProcessingQueue: false,
        lastAccessedAt: Date.now(),
      };

      this.activeSessions.set(sessionId, container);
      this.pruneInactiveSessions();
      return container;
    })();

    this.resurrectionPromises.set(sessionId, promise);
    try {
      return await promise;
    } finally {
      this.resurrectionPromises.delete(sessionId);
    }
  }

  private createMeshToolsForSession(
    sessionId: string,
    currentDepth = 0,
    allowRecursiveSpawn = currentDepth < MAX_SESSION_DEPTH,
  ): SubagentTool[] {
    const tools: SubagentTool[] = [
      {
        name: 'mesh_send_message',
        description:
          'Send a message or task to another agent session (peer or child) or reply to your parent session in the mesh.',
        parameters: {
          type: 'object',
          properties: {
            target_session_id: {
              type: 'string',
              description: 'Target session ID to message (e.g. parent session ID, child session ID, or peer)',
            },
            message: {
              type: 'string',
              description: 'Message or task instruction to deliver to the target session',
            },
            await_response: {
              type: 'boolean',
              description: 'If true, waits for the target session to finish its turn and returns its response directly.',
            },
          },
          required: ['target_session_id', 'message'],
        },
        execute: async (args) => {
          if (typeof args.target_session_id !== 'string' || !args.target_session_id.trim()) {
            return { success: false, output: '', error: 'target_session_id must be a non-empty string' };
          }
          if (typeof args.message !== 'string' || !args.message.trim()) {
            return { success: false, output: '', error: 'message must be a non-empty string' };
          }
          const target = args.target_session_id.trim();
          const content = args.message;
          const awaitResponse = Boolean(args.await_response);
          try {
            const res = await this.sendSessionMessage({
              sender_session_id: sessionId,
              target_session_id: target,
              content,
              await_response: awaitResponse,
            });
            return {
              success: true,
              output: awaitResponse
                ? (res.response ?? '')
                : `Message successfully dispatched to session ${target}`,
            };
          } catch (err) {
            return {
              success: false,
              output: '',
              error: err instanceof Error ? err.message : String(err),
            };
          }
        },
      },
      {
        name: 'mesh_check_inbox',
        description: 'Check your session inbox for pending messages or deliverables from child/peer sessions.',
        parameters: {
          type: 'object',
          properties: {
            unread_only: {
              type: 'boolean',
              description: 'Only retrieve unread messages',
              default: true,
            },
          },
        },
        execute: async (args) => {
          try {
            const unreadOnly = args.unread_only !== false;
            const messages = await this.checkInbox(sessionId, unreadOnly, true);
            return {
              success: true,
              output: JSON.stringify(messages, null, 2),
            };
          } catch (err) {
            return {
              success: false,
              output: '',
              error: err instanceof Error ? err.message : String(err),
            };
          }
        },
      },
      {
        name: 'mesh_wait_for_inbox',
        description:
          'Wait reactively for a background child or peer session to deliver a message to your inbox (no polling needed).',
        parameters: {
          type: 'object',
          properties: {
            timeout_ms: {
              type: 'number',
              description: 'Maximum milliseconds to wait before returning (default: 60000)',
            },
          },
        },
        execute: async (args) => {
          try {
            const timeoutMs = typeof args.timeout_ms === 'number' ? args.timeout_ms : 60000;
            const res = await this.waitForInbox(sessionId, timeoutMs, true);
            return {
              success: true,
              output: JSON.stringify(res, null, 2),
            };
          } catch (err) {
            return {
              success: false,
              output: '',
              error: err instanceof Error ? err.message : String(err),
            };
          }
        },
      },
      {
        name: 'mesh_list_peers',
        description: 'Discover other active specialist sessions currently collaborating in the mesh.',
        parameters: {
          type: 'object',
          properties: {},
        },
        execute: async () => {
          try {
            const peers = await this.listSessions(undefined, 'active');
            const summaries = peers
              .filter((p) => p.id !== sessionId && p.provider !== 'host')
              .map((p) => ({
                id: p.id,
                name: p.name,
                role: p.role,
                model: p.model,
                tier: p.tier,
                status: p.status,
              }));
            return {
              success: true,
              output: JSON.stringify(summaries, null, 2),
            };
          } catch (err) {
            return {
              success: false,
              output: '',
              error: err instanceof Error ? err.message : String(err),
            };
          }
        },
      },
    ];

    if (allowRecursiveSpawn) {
      tools.push({
        name: 'mesh_invoke_session',
        description:
          'Spin up a new sub-session with its own isolated context window and custom model/tier (e.g. tier="fast" for cheap exploration or file reading so your own context stays clean).',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Name for the child sub-session' },
            role: { type: 'string', description: 'Role description for the child sub-session' },
            agent_preset: {
              type: 'string',
              description: 'Optional preset specialist name (e.g. "researcher", "coder", "reviewer")',
            },
            system_prompt: { type: 'string', description: 'System prompt for the sub-session' },
            tier: {
              type: 'string',
              enum: ['fast', 'balanced', 'heavy'],
              description: 'Model cost/capability tier ("fast" for cheap subtasks, "balanced", or "heavy")',
            },
            model: { type: 'string', description: 'Optional explicit model name override' },
            provider: { type: 'string', description: 'Optional provider override' },
            initial_message: { type: 'string', description: 'Task to execute in the sub-session' },
            await_response: {
              type: 'boolean',
              description:
                'If true (default), waits for the sub-session to finish and returns its distilled answer. If false, runs in background and delivers to your inbox.',
            },
          },
          required: ['initial_message'],
        },
        execute: async (args) => {
          if (typeof args.initial_message !== 'string' || !args.initial_message.trim()) {
            return { success: false, output: '', error: 'initial_message must be a non-empty string' };
          }
          try {
            const res = await this.invokeSession({
              name: typeof args.name === 'string' && args.name.trim() ? args.name.trim() : undefined,
              role: typeof args.role === 'string' && args.role.trim() ? args.role.trim() : undefined,
              agent_preset:
                typeof args.agent_preset === 'string' && args.agent_preset.trim()
                  ? args.agent_preset.trim()
                  : undefined,
              system_prompt:
                typeof args.system_prompt === 'string' && args.system_prompt.trim()
                  ? args.system_prompt
                  : undefined,
              tier: (args.tier as ModelTier | undefined) ?? 'fast',
              model: typeof args.model === 'string' && args.model.trim() ? args.model.trim() : undefined,
              provider:
                typeof args.provider === 'string' && args.provider.trim()
                  ? args.provider.trim()
                  : undefined,
              parent_session_id: sessionId,
              initial_message: args.initial_message,
              await_response: args.await_response !== false,
            });
            return {
              success: true,
              output: JSON.stringify(res, null, 2),
            };
          } catch (err) {
            return {
              success: false,
              output: '',
              error: err instanceof Error ? err.message : String(err),
            };
          }
        },
      });
    }

    return tools;
  }
}
