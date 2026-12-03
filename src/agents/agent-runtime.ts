import { createLogger } from '../utils/logger.js';
import { eventBus } from '../dashboard/events.js';
import type {
  LLMProvider,
  ChatMessage,
  CompletionOptions,
  CompletionProgressEvent,
  ToolDefinition,
} from '../inference/types.js';
import type { SubagentTool, ToolContext } from '../builtin-tools/types.js';
import type { StorageAdapter } from '../storage/types.js';

const logger = createLogger('agent-runtime');
const MAX_TOOL_RESULT_CHARS = 256 * 1024;

export interface AgentConfig {
  id: string;
  name: string;
  role: string;
  systemPrompt: string;
  provider: LLMProvider;
  tools: SubagentTool[];
  maxIterations: number;
  model?: string;
}

export interface AgentState {
  id: string;
  name: string;
  role: string;
  status: 'idle' | 'running' | 'completed' | 'error' | 'paused' | 'terminated';
  messages: ChatMessage[];
  totalToolCalls: number;
  iterations: number;
  lastError?: string;
  model?: string;
  /** Total tokens processed across all turns in this isolated context window */
  contextTokensUsed: number;
  /** Tokens absorbed inside this isolated context window that did NOT bloat the parent session */
  contextFirewallSavedTokens: number;
}

export class AgentRuntime {
  private config: AgentConfig;
  private messages: ChatMessage[] = [];
  private status: AgentState['status'] = 'idle';
  private totalToolCalls = 0;
  private iterations = 0;
  private lastError?: string;
  private contextTokensUsed = 0;
  private finalOutputTokens = 0;

  constructor(config: AgentConfig) {
    this.config = config;
    this.messages.push({ role: 'system', content: config.systemPrompt });
  }

  /**
   * Run the agent with a user message and return the final assistant response.
   */
  async run(
    userMessage: string,
    context: ToolContext,
    storage?: StorageAdapter,
    jobId?: string,
    signal?: AbortSignal,
  ): Promise<string> {
    if (this.status === 'running') {
      throw new Error(`Agent ${this.config.id} is already running a turn`);
    }
    if (this.status === 'terminated') {
      throw new Error(`Agent ${this.config.id} is terminated`);
    }
    if (this.status === 'paused') {
      throw new Error(`Agent ${this.config.id} is paused`);
    }

    this.status = 'running';
    this.lastError = undefined;
    this.messages.push({ role: 'user', content: userMessage });
    const streamTargetId = jobId ?? this.config.id;
    const isSessionJob = Boolean(storage && jobId && jobId === this.config.id);
    const effectiveContext: ToolContext = {
      ...context,
      signal: signal ?? context.signal,
    };

    if (storage && jobId) {
      await storage.saveAgentMessage(jobId, this.config.id, {
        role: 'user',
        content: userMessage,
      });
    }

    eventBus.emitJobEvent('session_stream', streamTargetId, {
      sessionId: this.config.id,
      agentName: this.config.name,
      stepType: 'turn_start',
      statusText: `🚀 Starting turn for ${this.config.name} (${this.config.model || 'default'})...`,
      iterations: this.iterations,
      totalToolCalls: this.totalToolCalls,
      contextTokensUsed: this.contextTokensUsed,
    });

    const isCancelledOrPaused = (): boolean => {
      const cur = this.getStatus();
      return cur === 'paused' || cur === 'terminated' || Boolean(effectiveContext.signal?.aborted);
    };

    try {
      const toolDefs: ToolDefinition[] = this.config.tools.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      }));

      for (let i = 0; i < this.config.maxIterations; i++) {
        const currentStatus = this.getStatus();
        if (currentStatus === 'paused' || currentStatus === 'terminated') {
          return `Execution interrupted (${currentStatus})`;
        }
        if (effectiveContext.signal?.aborted) {
          throw new Error('Agent execution aborted');
        }

        this.iterations++;
        logger.debug({ agent: this.config.name, iteration: i + 1 }, 'Agent iteration');

        let streamedStepTokens = 0;
        let streamedNativeTurns = 0;

        const summarizeArgs = (args?: Record<string, unknown>): string => {
          if (!args) return '';
          const candidate =
            args.Path ??
            args.path ??
            args.CommandLine ??
            args.command ??
            args.SearchPath ??
            args.Query ??
            args.url ??
            args.target_session_id;
          if (typeof candidate === 'string' && candidate.trim()) {
            return candidate.trim().slice(0, 90);
          }
          const raw = JSON.stringify(args);
          return raw === '{}' ? '' : raw.slice(0, 90);
        };

        const options: CompletionOptions = {
          tools: toolDefs.length > 0 ? toolDefs : undefined,
          model: this.config.model,
          signal: effectiveContext.signal,
          sessionId: this.config.id,
          workspacePath: effectiveContext.workspace_path,
          safetyMode: effectiveContext.safety_mode,
          allowedToolNames: this.config.tools.map((t) => t.name),
          onProgress: (ev: CompletionProgressEvent) => {
            if (ev.type === 'init') {
              eventBus.emitJobEvent('session_stream', streamTargetId, {
                sessionId: this.config.id,
                agentName: this.config.name,
                stepType: 'init',
                model: ev.model,
                conversationId: ev.conversationId,
                statusText: `⚡ Connected to ${ev.model || this.config.model || 'provider'} (conversation ${ev.conversationId ? ev.conversationId.slice(0, 8) : 'ready'})`,
                iterations: this.iterations,
                totalToolCalls: this.totalToolCalls,
                contextTokensUsed: this.contextTokensUsed,
              });
              return;
            }

            if (ev.type === 'tool_start') {
              const summary = summarizeArgs(ev.toolArgs);
              eventBus.emitJobEvent('session_stream', streamTargetId, {
                sessionId: this.config.id,
                agentName: this.config.name,
                stepType: 'tool_start',
                stepIndex: ev.stepIndex,
                toolName: ev.toolName,
                toolSummary: summary,
                statusText: `🔧 Executing ${ev.toolName}${summary ? `: ${summary}` : ''}...`,
                iterations: this.iterations,
                totalToolCalls: this.totalToolCalls,
                contextTokensUsed: this.contextTokensUsed,
              });
              return;
            }

            if (ev.type === 'tool_done') {
              this.totalToolCalls++;
              const summary = summarizeArgs(ev.toolArgs);
              const dur = typeof ev.durationSeconds === 'number' ? ` (${ev.durationSeconds.toFixed(2)}s)` : '';
              const outPreview = ev.toolOutput ? ev.toolOutput.slice(0, 400) : 'Completed';
              const toolMsgContent = `[Native Tool: ${ev.toolName}${summary ? ` → ${summary}` : ''}${dur}]\n${outPreview}`;

              if (storage && jobId) {
                storage
                  .saveAgentMessage(jobId, this.config.id, {
                    role: 'tool',
                    content: toolMsgContent,
                    tool_calls: [
                      {
                        id: `native_${Date.now()}_${this.totalToolCalls}`,
                        name: ev.toolName || 'tool',
                        arguments: ev.toolArgs || {},
                      },
                    ],
                  })
                  .catch((err) => logger.warn({ error: err }, 'Failed to persist streamed tool message'));

                if (isSessionJob) {
                  storage
                    .updateSessionStatus(this.config.id, 'running', {
                      total_tool_calls: this.totalToolCalls,
                      iterations: this.iterations,
                    })
                    .catch((err) => logger.warn({ error: err }, 'Failed to update streamed tool metrics'));
                }
              }

              eventBus.emitJobEvent('session_stream', streamTargetId, {
                sessionId: this.config.id,
                agentName: this.config.name,
                stepType: 'tool_done',
                stepIndex: ev.stepIndex,
                toolName: ev.toolName,
                toolSummary: summary,
                durationSeconds: ev.durationSeconds,
                statusText: `✓ Finished ${ev.toolName}${summary ? ` (${summary})` : ''}${dur}`,
                iterations: this.iterations,
                totalToolCalls: this.totalToolCalls,
                contextTokensUsed: this.contextTokensUsed,
              });
              return;
            }

            if (ev.type === 'thinking') {
              streamedNativeTurns++;
              if (streamedNativeTurns > 1) {
                this.iterations++;
              }
              const stepTok = ev.usage?.total_tokens || 0;
              if (stepTok > 0) {
                streamedStepTokens += stepTok;
                this.contextTokensUsed += stepTok;
              }
              if (isSessionJob && storage) {
                storage
                  .updateSessionStatus(this.config.id, 'running', {
                    total_tool_calls: this.totalToolCalls,
                    iterations: this.iterations,
                  })
                  .catch((err) => logger.warn({ error: err }, 'Failed to update streamed thinking metrics'));
              }
              eventBus.emitJobEvent('session_stream', streamTargetId, {
                sessionId: this.config.id,
                agentName: this.config.name,
                stepType: 'thinking',
                stepIndex: ev.stepIndex,
                durationSeconds: ev.durationSeconds,
                usage: ev.usage,
                accumulatedText: ev.accumulatedText,
                statusText: `🧠 Completed reasoning step #${ev.stepIndex ?? this.iterations} (${stepTok.toLocaleString()} tok)`,
                iterations: this.iterations,
                totalToolCalls: this.totalToolCalls,
                contextTokensUsed: this.contextTokensUsed,
              });
              return;
            }

            if (ev.type === 'text_delta') {
              eventBus.emitJobEvent('session_stream', streamTargetId, {
                sessionId: this.config.id,
                agentName: this.config.name,
                stepType: 'text_delta',
                stepIndex: ev.stepIndex,
                textDelta: ev.textDelta,
                accumulatedText: ev.accumulatedText,
                statusText: `✍️ Streaming response (${(ev.accumulatedText || '').length} chars)...`,
                iterations: this.iterations,
                totalToolCalls: this.totalToolCalls,
                contextTokensUsed: this.contextTokensUsed,
              });
            }
          },
        };

        const response = await this.config.provider.complete(this.messages, options);

        // If the session was paused or terminated while provider.complete was in flight, do not overwrite status
        const postCompleteStatus = this.getStatus();
        if (postCompleteStatus === 'paused' || postCompleteStatus === 'terminated') {
          return `Execution interrupted (${postCompleteStatus})`;
        }

        // Track token usage across this isolated context window (avoid double-counting streamed tokens)
        if (streamedStepTokens === 0) {
          if (response.usage?.total_tokens) {
            this.contextTokensUsed += response.usage.total_tokens;
          } else {
            const promptChars = this.messages.reduce((sum, m) => sum + (m.content?.length ?? 0), 0);
            const completionChars = response.content?.length ?? 0;
            this.contextTokensUsed += Math.ceil((promptChars + completionChars) / 4);
          }
        } else if (response.usage?.total_tokens && response.usage.total_tokens > streamedStepTokens) {
          this.contextTokensUsed += response.usage.total_tokens - streamedStepTokens;
        }

        // If provider returned an error finish_reason, record it as error state
        if (response.finish_reason === 'error') {
          const errorContent = response.content || 'Provider returned an error without details.';
          this.messages.push({ role: 'assistant', content: errorContent });
          this.finalOutputTokens += Math.ceil(errorContent.length / 4);
          this.lastError = errorContent;
          if (storage && jobId) {
            await storage.saveAgentMessage(jobId, this.config.id, {
              role: 'assistant',
              content: errorContent,
            });
          }
          this.status = 'error';
          eventBus.emitJobEvent('session_stream', streamTargetId, {
            sessionId: this.config.id,
            agentName: this.config.name,
            stepType: 'error',
            statusText: `❌ ${errorContent}`,
            iterations: this.iterations,
            totalToolCalls: this.totalToolCalls,
            contextTokensUsed: this.contextTokensUsed,
          });
          return errorContent;
        }

        // If no tool calls, we have our final answer
        if (!response.tool_calls || response.tool_calls.length === 0) {
          this.messages.push({ role: 'assistant', content: response.content });
          this.finalOutputTokens += Math.ceil((response.content?.length ?? 0) / 4);

          if (storage && jobId) {
            await storage.saveAgentMessage(jobId, this.config.id, {
              role: 'assistant',
              content: response.content,
            });
          }

          this.status = 'completed';
          eventBus.emitJobEvent('session_stream', streamTargetId, {
            sessionId: this.config.id,
            agentName: this.config.name,
            stepType: 'turn_complete',
            accumulatedText: response.content,
            statusText: `✓ Turn completed (${this.contextTokensUsed.toLocaleString()} context tokens, ${this.totalToolCalls} tools)`,
            iterations: this.iterations,
            totalToolCalls: this.totalToolCalls,
            contextTokensUsed: this.contextTokensUsed,
          });
          return response.content;
        }

        // Process built-in / mesh tool calls returned as JSON tool_calls
        const assistantContent = response.content || `Calling ${response.tool_calls.length} tool(s)...`;
        this.messages.push({
          role: 'assistant',
          content: assistantContent,
          tool_calls: response.tool_calls,
        });

        if (storage && jobId) {
          await storage.saveAgentMessage(jobId, this.config.id, {
            role: 'assistant',
            content: assistantContent,
            tool_calls: response.tool_calls,
          });
        }

        for (const toolCall of response.tool_calls) {
          if (isCancelledOrPaused()) {
            const cur = this.getStatus();
            if (cur === 'paused' || cur === 'terminated') {
              return `Execution interrupted (${cur})`;
            }
            throw new Error('Agent execution aborted');
          }

          this.totalToolCalls++;
          const tool = this.config.tools.find((t) => t.name === toolCall.name);
          const argSummary = summarizeArgs(toolCall.arguments);

          eventBus.emitJobEvent('session_stream', streamTargetId, {
            sessionId: this.config.id,
            agentName: this.config.name,
            stepType: 'tool_start',
            toolName: toolCall.name,
            toolSummary: argSummary,
            statusText: `🔧 Executing ${toolCall.name}${argSummary ? `: ${argSummary}` : ''}...`,
            iterations: this.iterations,
            totalToolCalls: this.totalToolCalls,
            contextTokensUsed: this.contextTokensUsed,
          });

          let result: string;
          if (!tool) {
            result = `Error: Tool "${toolCall.name}" not found`;
            logger.warn({ tool: toolCall.name, agent: this.config.name }, 'Tool not found');
          } else {
            try {
              const toolResult = await tool.execute(toolCall.arguments, effectiveContext);
              result = toolResult.success
                ? toolResult.output
                : `Error: ${toolResult.error ?? toolResult.output}`;
            } catch (err) {
              result = `Error executing tool: ${err instanceof Error ? err.message : String(err)}`;
              logger.error({ error: err, tool: toolCall.name }, 'Tool execution failed');
            }
          }

          if (result.length > MAX_TOOL_RESULT_CHARS) {
            result =
              result.slice(0, MAX_TOOL_RESULT_CHARS) +
              `\n\n[truncated tool result at ${MAX_TOOL_RESULT_CHARS} chars]`;
          }

          this.messages.push({
            role: 'tool',
            content: result,
            tool_call_id: toolCall.id,
          });

          if (storage && jobId) {
            await storage.saveAgentMessage(jobId, this.config.id, {
              role: 'tool',
              content: result,
              tool_calls: [toolCall],
              tool_call_id: toolCall.id,
            });
          }

          eventBus.emitJobEvent('session_stream', streamTargetId, {
            sessionId: this.config.id,
            agentName: this.config.name,
            stepType: 'tool_done',
            toolName: toolCall.name,
            toolSummary: argSummary,
            statusText: `✓ Finished ${toolCall.name}${argSummary ? ` (${argSummary})` : ''}`,
            iterations: this.iterations,
            totalToolCalls: this.totalToolCalls,
            contextTokensUsed: this.contextTokensUsed,
          });
        }
      }

      const endLoopStatus = this.getStatus();
      if (endLoopStatus === 'paused' || endLoopStatus === 'terminated') {
        return `Execution interrupted (${endLoopStatus})`;
      }

      // Max iterations reached: produce a clean non-placeholder final response
      const lastNonPlaceholder = [...this.messages]
        .reverse()
        .find((m) => m.role === 'assistant' && !m.tool_calls?.length)?.content;
      const maxIterMessage =
        lastNonPlaceholder ??
        `Max iterations (${this.config.maxIterations}) reached after ${this.totalToolCalls} tool call(s) without a final response.`;

      this.finalOutputTokens += Math.ceil(maxIterMessage.length / 4);
      if (storage && jobId) {
        await storage.saveAgentMessage(jobId, this.config.id, {
          role: 'assistant',
          content: maxIterMessage,
        });
      }

      this.status = 'completed';
      eventBus.emitJobEvent('session_stream', streamTargetId, {
        sessionId: this.config.id,
        agentName: this.config.name,
        stepType: 'turn_complete',
        accumulatedText: maxIterMessage,
        statusText: `✓ Turn reached max iterations (${this.config.maxIterations})`,
        iterations: this.iterations,
        totalToolCalls: this.totalToolCalls,
        contextTokensUsed: this.contextTokensUsed,
      });
      return maxIterMessage;
    } catch (error) {
      const catchStatus = this.getStatus();
      if (catchStatus !== 'terminated' && catchStatus !== 'paused') {
        this.status = 'error';
      }
      const errMsg = error instanceof Error ? error.message : String(error);
      this.lastError = errMsg;
      logger.error({ error, agent: this.config.name }, 'Agent runtime error');
      eventBus.emitJobEvent('session_stream', streamTargetId, {
        sessionId: this.config.id,
        agentName: this.config.name,
        stepType: 'error',
        statusText: `❌ ${errMsg}`,
        iterations: this.iterations,
        totalToolCalls: this.totalToolCalls,
        contextTokensUsed: this.contextTokensUsed,
      });
      throw error;
    }
  }

  getState(): AgentState {
    const saved = Math.max(0, this.contextTokensUsed - this.finalOutputTokens);
    return {
      id: this.config.id,
      name: this.config.name,
      role: this.config.role,
      status: this.status,
      messages: [...this.messages],
      totalToolCalls: this.totalToolCalls,
      iterations: this.iterations,
      lastError: this.lastError,
      model: this.config.model,
      contextTokensUsed: this.contextTokensUsed,
      contextFirewallSavedTokens: saved,
    };
  }

  getProvider(): LLMProvider {
    return this.config.provider;
  }

  setStatus(status: AgentState['status']): void {
    this.status = status;
  }

  getStatus(): AgentState['status'] {
    return this.status;
  }

  getMessages(): ChatMessage[] {
    return [...this.messages];
  }

  getMessageCount(): number {
    return this.messages.length;
  }

  /**
   * Restore prior conversation history (e.g. when resurrecting a persisted session from SQLite).
   */
  loadMessages(history: ChatMessage[]): void {
    this.messages = [
      { role: 'system', content: this.config.systemPrompt },
      ...history.filter((m) => m.role !== 'system'),
    ];
  }

  /**
   * Seed token counters from persisted storage upon session resurrection.
   */
  restoreMetrics(metrics: {
    iterations?: number;
    totalToolCalls?: number;
    contextTokensUsed?: number;
    contextFirewallSavedTokens?: number;
  }): void {
    if (typeof metrics.iterations === 'number') this.iterations = metrics.iterations;
    if (typeof metrics.totalToolCalls === 'number') this.totalToolCalls = metrics.totalToolCalls;
    if (typeof metrics.contextTokensUsed === 'number') {
      this.contextTokensUsed = metrics.contextTokensUsed;
      if (typeof metrics.contextFirewallSavedTokens === 'number') {
        this.finalOutputTokens = Math.max(0, metrics.contextTokensUsed - metrics.contextFirewallSavedTokens);
      }
    }
  }

  reset(): void {
    this.messages = [{ role: 'system', content: this.config.systemPrompt }];
    this.status = 'idle';
    this.totalToolCalls = 0;
    this.iterations = 0;
    this.lastError = undefined;
    this.contextTokensUsed = 0;
    this.finalOutputTokens = 0;
  }
}
