import { createLogger } from '../../utils/logger.js';
import { fetchWithRetry, normalizeBaseUrl } from '../http-utils.js';
import type {
  LLMProvider,
  ChatMessage,
  CompletionOptions,
  CompletionResponse,
  ToolCall,
} from '../types.js';

const logger = createLogger('provider:anthropic');

type AnthropicContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string };

/**
 * Native Anthropic Messages API provider (`/v1/messages`).
 * Anthropic is NOT OpenAI-compatible: different endpoint, `x-api-key` auth,
 * a top-level `system` field, and `tool_use` / `tool_result` content blocks.
 */
export class AnthropicProvider implements LLMProvider {
  private static readonly API_VERSION = '2023-06-01';
  private readonly baseUrl: string;

  constructor(
    public readonly name: string,
    private apiKey: string,
    private defaultModel: string,
    baseUrl = 'https://api.anthropic.com',
  ) {
    this.baseUrl = normalizeBaseUrl(baseUrl, true);
  }

  async complete(
    messages: ChatMessage[],
    options?: CompletionOptions,
  ): Promise<CompletionResponse> {
    if (!this.apiKey) {
      return {
        content: `Anthropic provider "${this.name}" is missing an API key.`,
        finish_reason: 'error',
      };
    }

    const model = options?.model && options.model !== 'default' ? options.model : this.defaultModel;

    const systemParts: string[] = [];
    const converted: Array<{ role: 'user' | 'assistant'; content: AnthropicContentBlock[] }> = [];

    const pushTurn = (role: 'user' | 'assistant', blocks: AnthropicContentBlock[]) => {
      if (blocks.length === 0) return;
      const last = converted[converted.length - 1];
      if (last && last.role === role) {
        last.content.push(...blocks);
      } else {
        converted.push({ role, content: blocks });
      }
    };

    for (const msg of messages) {
      if (msg.role === 'system') {
        if (msg.content) systemParts.push(msg.content);
      } else if (msg.role === 'assistant') {
        const blocks: AnthropicContentBlock[] = [];
        const hasCalls = Boolean(msg.tool_calls && msg.tool_calls.length > 0);
        if (msg.content && !(hasCalls && msg.content.startsWith('Calling '))) {
          blocks.push({ type: 'text', text: msg.content });
        }
        for (const tc of msg.tool_calls ?? []) {
          blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments ?? {} });
        }
        if (blocks.length === 0) blocks.push({ type: 'text', text: '...' });
        pushTurn('assistant', blocks);
      } else if (msg.role === 'tool') {
        pushTurn('user', [
          {
            type: 'tool_result',
            tool_use_id: msg.tool_call_id || 'unknown_tool_call',
            content: msg.content || '',
          },
        ]);
      } else {
        pushTurn('user', [{ type: 'text', text: msg.content || '...' }]);
      }
    }

    if (converted.length === 0 || converted[0].role !== 'user') {
      converted.unshift({ role: 'user', content: [{ type: 'text', text: '...' }] });
    }

    const payload: Record<string, unknown> = {
      model,
      max_tokens: options?.max_tokens ?? 4096,
      messages: converted,
    };
    if (systemParts.length > 0) payload.system = systemParts.join('\n\n');
    if (options?.temperature !== undefined) payload.temperature = options.temperature;
    if (options?.stop) payload.stop_sequences = options.stop;
    if (options?.tools && options.tools.length > 0) {
      payload.tools = options.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
      }));
    }

    try {
      const response = await fetchWithRetry(
        `${this.baseUrl}/v1/messages`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': this.apiKey,
            'anthropic-version': AnthropicProvider.API_VERSION,
          },
          body: JSON.stringify(payload),
        },
        {
          timeoutMs: options?.timeoutMs ?? 120_000,
          signal: options?.signal,
          label: `Anthropic(${this.name})`,
        },
      );

      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        const msg = `Anthropic HTTP ${response.status} ${response.statusText}${detail ? `: ${detail.slice(0, 300)}` : ''}`;
        logger.error(msg);
        return { content: msg, finish_reason: 'error' };
      }

      const data = (await response.json()) as {
        content?: Array<{ type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }>;
        stop_reason?: string;
        usage?: {
          input_tokens?: number;
          output_tokens?: number;
          cache_read_input_tokens?: number;
          cache_creation_input_tokens?: number;
        };
      };

      let content = '';
      const toolCalls: ToolCall[] = [];

      for (const block of data.content ?? []) {
        if (block.type === 'text' && block.text) content += block.text;
        if (block.type === 'tool_use' && block.id && block.name) {
          toolCalls.push({ id: block.id, name: block.name, arguments: block.input ?? {} });
        }
      }

      let finish_reason: CompletionResponse['finish_reason'] = 'stop';
      if (toolCalls.length > 0) finish_reason = 'tool_calls';
      else if (data.stop_reason === 'max_tokens') finish_reason = 'length';
      else if (data.stop_reason === 'refusal') {
        finish_reason = 'error';
        if (!content) content = 'Anthropic refused to fulfill the request.';
      }

      const promptTokens =
        (data.usage?.input_tokens ?? 0) +
        (data.usage?.cache_read_input_tokens ?? 0) +
        (data.usage?.cache_creation_input_tokens ?? 0);
      const completionTokens = data.usage?.output_tokens ?? 0;

      return {
        content,
        tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
        finish_reason,
        usage: data.usage
          ? {
              prompt_tokens: promptTokens,
              completion_tokens: completionTokens,
              total_tokens: promptTokens + completionTokens,
            }
          : undefined,
      };
    } catch (error) {
      const msg = `Anthropic completion error: ${error instanceof Error ? error.message : String(error)}`;
      logger.error({ error }, msg);
      return { content: msg, finish_reason: 'error' };
    }
  }

  async healthCheck(): Promise<boolean> {
    if (!this.apiKey) return false;
    try {
      const response = await fetchWithRetry(
        `${this.baseUrl}/v1/models`,
        {
          headers: {
            'x-api-key': this.apiKey,
            'anthropic-version': AnthropicProvider.API_VERSION,
          },
        },
        { timeoutMs: 10_000, maxRetries: 1, label: `AnthropicHealth(${this.name})` },
      );
      return response.ok;
    } catch (error) {
      logger.error({ error }, 'Anthropic health check failed');
      return false;
    }
  }
}
