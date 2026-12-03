import { createLogger } from '../../utils/logger.js';
import { fetchWithRetry, normalizeBaseUrl } from '../http-utils.js';
import type {
  LLMProvider,
  ChatMessage,
  CompletionOptions,
  CompletionResponse,
  ToolCall,
} from '../types.js';

const logger = createLogger('provider:openai-compatible');

function parseToolArguments(raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null || raw === '') return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
      return { _value: parsed };
    } catch (err) {
      logger.warn({ error: err }, 'Malformed JSON in OpenAI tool_call arguments');
      return { _raw: raw };
    }
  }
  return {};
}

export class OpenAICompatibleProvider implements LLMProvider {
  private readonly baseUrl: string;

  constructor(
    public readonly name: string,
    baseUrl: string,
    private apiKey: string,
    private defaultModel: string,
  ) {
    this.baseUrl = normalizeBaseUrl(baseUrl, true);
  }

  private buildHeaders(includeContentType: boolean): Record<string, string> {
    const headers: Record<string, string> = {};
    if (includeContentType) {
      headers['Content-Type'] = 'application/json';
    }
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }
    return headers;
  }

  async complete(
    messages: ChatMessage[],
    options?: CompletionOptions,
  ): Promise<CompletionResponse> {
    const url = `${this.baseUrl}/v1/chat/completions`;
    const model = options?.model && options.model !== 'default' ? options.model : this.defaultModel;

    const payload: Record<string, unknown> = {
      model,
      messages: messages.map((m) => {
        if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length > 0) {
          return {
            role: 'assistant',
            content: m.content,
            tool_calls: m.tool_calls.map((tc) => ({
              id: tc.id,
              type: 'function',
              function: { name: tc.name, arguments: JSON.stringify(tc.arguments ?? {}) },
            })),
          };
        }
        return {
          role: m.role,
          content: m.content,
          ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
        };
      }),
      temperature: options?.temperature,
      max_tokens: options?.max_tokens,
      stop: options?.stop,
    };

    if (options?.tools && options.tools.length > 0) {
      payload.tools = options.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }));
    }

    try {
      const response = await fetchWithRetry(
        url,
        {
          method: 'POST',
          headers: this.buildHeaders(true),
          body: JSON.stringify(payload),
        },
        {
          timeoutMs: options?.timeoutMs ?? 120_000,
          signal: options?.signal,
          label: `OpenAI(${this.name})`,
        },
      );

      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        const msg = `OpenAI-compatible HTTP ${response.status} ${response.statusText}${detail ? `: ${detail.slice(0, 300)}` : ''}`;
        logger.error(msg);
        return { content: msg, finish_reason: 'error' };
      }

      const data = (await response.json()) as {
        choices?: Array<{
          finish_reason?: string | null;
          message?: {
            content?: string | null;
            tool_calls?: Array<{
              id?: string;
              function?: { name?: string; arguments?: unknown };
            }>;
          };
        }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          total_tokens?: number;
        };
      };

      const choice = data.choices?.[0];
      if (!choice) {
        const msg = 'OpenAI-compatible API returned no choices';
        logger.warn(msg);
        return { content: msg, finish_reason: 'error' };
      }

      const rawCalls = choice.message?.tool_calls ?? [];
      const tool_calls: ToolCall[] = rawCalls
        .filter((tc) => Boolean(tc.function?.name))
        .map((tc, idx) => ({
          id: tc.id || `call_${Date.now()}_${idx}`,
          name: tc.function!.name!,
          arguments: parseToolArguments(tc.function?.arguments),
        }));

      let finish_reason: CompletionResponse['finish_reason'] = 'stop';
      if (tool_calls.length > 0) {
        finish_reason = 'tool_calls';
      } else if (choice.finish_reason === 'length') {
        finish_reason = 'length';
      } else if (choice.finish_reason === 'content_filter') {
        finish_reason = 'error';
      }

      const promptTokens = data.usage?.prompt_tokens ?? 0;
      const completionTokens = data.usage?.completion_tokens ?? 0;

      return {
        content: choice.message?.content || '',
        tool_calls: tool_calls.length > 0 ? tool_calls : undefined,
        finish_reason,
        usage: data.usage
          ? {
              prompt_tokens: promptTokens,
              completion_tokens: completionTokens,
              total_tokens: data.usage.total_tokens ?? promptTokens + completionTokens,
            }
          : undefined,
      };
    } catch (error) {
      const msg = `OpenAI-compatible completion error: ${error instanceof Error ? error.message : String(error)}`;
      logger.error({ error }, msg);
      return { content: msg, finish_reason: 'error' };
    }
  }

  async healthCheck(): Promise<boolean> {
    try {
      const url = `${this.baseUrl}/v1/models`;
      const response = await fetchWithRetry(
        url,
        { headers: this.buildHeaders(false) },
        { timeoutMs: 10_000, maxRetries: 1, label: `OpenAIHealth(${this.name})` },
      );
      return response.ok;
    } catch (error) {
      logger.error({ error }, 'Health check failed');
      return false;
    }
  }
}
