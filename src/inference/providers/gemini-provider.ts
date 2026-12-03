import { randomUUID } from 'node:crypto';
import { createLogger } from '../../utils/logger.js';
import { fetchWithRetry, normalizeBaseUrl } from '../http-utils.js';
import type {
  LLMProvider,
  ChatMessage,
  CompletionOptions,
  CompletionResponse,
  ToolCall,
} from '../types.js';

const logger = createLogger('provider:gemini');

export class GeminiProvider implements LLMProvider {
  private readonly baseUrl: string;

  constructor(
    public readonly name: string,
    private apiKey: string,
    private defaultModel: string,
    baseUrl = 'https://generativelanguage.googleapis.com/v1beta',
  ) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
  }

  async complete(
    messages: ChatMessage[],
    options?: CompletionOptions,
  ): Promise<CompletionResponse> {
    if (!this.apiKey) {
      return {
        content: `Gemini provider "${this.name}" is missing an API key.`,
        finish_reason: 'error',
      };
    }

    const rawModel = options?.model && options.model !== 'default' ? options.model : this.defaultModel;
    const model = encodeURIComponent(rawModel.replace(/^models\//, ''));
    const url = `${this.baseUrl}/models/${model}:generateContent`;

    const systemParts: Array<{ text: string }> = [];
    const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = [];
    const toolNamesById = new Map<string, string>();

    const pushTurn = (role: 'user' | 'model', parts: Array<Record<string, unknown>>) => {
      if (parts.length === 0) return;
      const last = contents[contents.length - 1];
      if (last && last.role === role) {
        last.parts.push(...parts);
      } else {
        contents.push({ role, parts });
      }
    };

    for (const msg of messages) {
      if (msg.role === 'system') {
        if (msg.content) systemParts.push({ text: msg.content });
      } else if (msg.role === 'assistant' && msg.tool_calls && msg.tool_calls.length > 0) {
        const parts: Array<Record<string, unknown>> = [];
        if (msg.content && !msg.content.startsWith('Calling ')) {
          parts.push({ text: msg.content });
        }
        for (const tc of msg.tool_calls) {
          toolNamesById.set(tc.id, tc.name);
          parts.push({ functionCall: { name: tc.name, args: tc.arguments ?? {} } });
        }
        pushTurn('model', parts);
      } else if (msg.role === 'tool') {
        const name = (msg.tool_call_id && toolNamesById.get(msg.tool_call_id)) || 'tool';
        pushTurn('user', [{ functionResponse: { name, response: { result: msg.content } } }]);
      } else {
        pushTurn(msg.role === 'assistant' ? 'model' : 'user', [{ text: msg.content || '...' }]);
      }
    }

    const payload: Record<string, unknown> = {
      contents,
      generationConfig: {
        temperature: options?.temperature,
        maxOutputTokens: options?.max_tokens,
        stopSequences: options?.stop,
      },
    };
    if (systemParts.length > 0) {
      payload.systemInstruction = { parts: systemParts };
    }

    if (options?.tools && options.tools.length > 0) {
      payload.tools = [
        {
          function_declarations: options.tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          })),
        },
      ];
    }

    try {
      const response = await fetchWithRetry(
        url,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': this.apiKey,
          },
          body: JSON.stringify(payload),
        },
        {
          timeoutMs: options?.timeoutMs ?? 120_000,
          signal: options?.signal,
          label: `Gemini(${this.name})`,
        },
      );

      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        const msg = `Gemini HTTP ${response.status} ${response.statusText}${detail ? `: ${detail.slice(0, 300)}` : ''}`;
        logger.error(msg);
        return { content: msg, finish_reason: 'error' };
      }

      const data = (await response.json()) as {
        promptFeedback?: { blockReason?: string };
        candidates?: Array<{
          finishReason?: string;
          content?: {
            parts?: Array<{
              text?: string;
              functionCall?: { name: string; args?: Record<string, unknown> };
            }>;
          };
        }>;
        usageMetadata?: {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          totalTokenCount?: number;
        };
      };

      const candidate = data.candidates?.[0];
      if (!candidate) {
        const blockReason = data.promptFeedback?.blockReason;
        const msg = blockReason
          ? `Gemini returned no candidate (blocked: ${blockReason})`
          : 'Gemini returned no completion candidates';
        logger.warn(msg);
        return { content: msg, finish_reason: 'error' };
      }

      let content = '';
      const tool_calls: ToolCall[] = [];
      let finish_reason: CompletionResponse['finish_reason'] = 'stop';

      for (const part of candidate.content?.parts || []) {
        if (part.text) content += part.text;
        if (part.functionCall) {
          tool_calls.push({
            id: `${part.functionCall.name}_${randomUUID().slice(0, 8)}`,
            name: part.functionCall.name,
            arguments: part.functionCall.args ?? {},
          });
          finish_reason = 'tool_calls';
        }
      }

      if (candidate.finishReason === 'MAX_TOKENS') {
        finish_reason = 'length';
      } else if (
        candidate.finishReason === 'SAFETY' ||
        candidate.finishReason === 'RECITATION' ||
        candidate.finishReason === 'MALFORMED_FUNCTION_CALL' ||
        candidate.finishReason === 'PROHIBITED_CONTENT'
      ) {
        finish_reason = 'error';
        if (!content) {
          content = `Gemini stopped with reason: ${candidate.finishReason}`;
        }
      }

      const promptTokens = data.usageMetadata?.promptTokenCount ?? 0;
      const completionTokens = data.usageMetadata?.candidatesTokenCount ?? 0;

      return {
        content,
        tool_calls: tool_calls.length > 0 ? tool_calls : undefined,
        finish_reason,
        usage: data.usageMetadata
          ? {
              prompt_tokens: promptTokens,
              completion_tokens: completionTokens,
              total_tokens: data.usageMetadata.totalTokenCount ?? promptTokens + completionTokens,
            }
          : undefined,
      };
    } catch (error) {
      const msg = `Gemini completion error: ${error instanceof Error ? error.message : String(error)}`;
      logger.error({ error }, msg);
      return { content: msg, finish_reason: 'error' };
    }
  }

  async healthCheck(): Promise<boolean> {
    if (!this.apiKey) return false;
    try {
      const model = encodeURIComponent(this.defaultModel.replace(/^models\//, ''));
      const url = `${this.baseUrl}/models/${model}`;
      const response = await fetchWithRetry(
        url,
        { headers: { 'x-goog-api-key': this.apiKey } },
        { timeoutMs: 10_000, maxRetries: 1, label: `GeminiHealth(${this.name})` },
      );
      return response.ok;
    } catch (error) {
      logger.error({ error }, 'Gemini health check failed');
      return false;
    }
  }
}
