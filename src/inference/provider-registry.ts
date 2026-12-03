import { createLogger } from '../utils/logger.js';
import type { InferenceConfig } from '../config/schema.js';
import type { LLMProvider } from './types.js';
import { OpenAICompatibleProvider } from './providers/openai-compatible.js';
import { GeminiProvider } from './providers/gemini-provider.js';
import { AnthropicProvider } from './providers/anthropic-provider.js';
import { AgyProvider } from './providers/agy-provider.js';

export type { InferenceConfig, InferenceProvider as InferenceProviderConfig } from '../config/schema.js';

const logger = createLogger('provider-registry');

export class ProviderRegistry {
  private providers = new Map<string, LLMProvider>();

  initFromConfig(config: InferenceConfig): void {
    if (config.providers) {
      for (const [name, providerConfig] of Object.entries(config.providers)) {
        const apiKey = providerConfig.api_key_env ? (process.env[providerConfig.api_key_env] ?? '') : '';
        const model = providerConfig.model;
        const kind = (providerConfig.type || name).toLowerCase();

        // Skip cloud API providers whose configured api_key_env variable is unset
        if (
          providerConfig.api_key_env &&
          !apiKey &&
          (kind === 'gemini' || kind === 'anthropic' || kind === 'openai' || kind === 'openai-compatible')
        ) {
          logger.warn(
            { provider: name, apiKeyEnv: providerConfig.api_key_env },
            `Environment variable "${providerConfig.api_key_env}" is not set; skipping provider "${name}".`,
          );
          continue;
        }

        let provider: LLMProvider;

        switch (kind) {
          case 'agy':
          case 'antigravity':
            provider = new AgyProvider(name, {
              defaultModel: model || 'gemini-3.8-flash-high',
              binaryPath: providerConfig.binary_path,
              effort: providerConfig.effort,
              fallbackModels: providerConfig.fallback_models,
            });
            break;
          case 'gemini':
            provider = new GeminiProvider(name, apiKey, model, providerConfig.base_url);
            break;
          case 'anthropic':
            provider = new AnthropicProvider(name, apiKey, model, providerConfig.base_url);
            break;
          case 'openai':
            provider = new OpenAICompatibleProvider(
              name,
              providerConfig.base_url || 'https://api.openai.com',
              apiKey,
              model,
            );
            break;
          case 'ollama':
            provider = new OpenAICompatibleProvider(
              name,
              providerConfig.base_url || 'http://localhost:11434',
              apiKey,
              model,
            );
            break;
          case 'openai-compatible':
          default:
            if (!providerConfig.base_url) {
              logger.warn(`Provider ${name} missing base_url, skipping.`);
              continue;
            }
            provider = new OpenAICompatibleProvider(name, providerConfig.base_url, apiKey, model);
            break;
        }

        this.register(name, provider);
        logger.info(`Initialized provider: ${name} (type: ${kind})`);
      }
    }

    // Zero-config fallback: If no providers registered, auto-detect from environment or agy
    if (this.providers.size === 0) {
      if (process.env.GEMINI_API_KEY) {
        logger.info('Auto-detected GEMINI_API_KEY in environment. Initialized Gemini provider.');
        this.register('gemini', new GeminiProvider('gemini', process.env.GEMINI_API_KEY, 'gemini-2.5-flash'));
      }
      if (process.env.OPENAI_API_KEY) {
        logger.info('Auto-detected OPENAI_API_KEY in environment. Initialized OpenAI provider.');
        this.register('openai', new OpenAICompatibleProvider('openai', 'https://api.openai.com', process.env.OPENAI_API_KEY, 'gpt-4o'));
      }
      if (process.env.ANTHROPIC_API_KEY) {
        logger.info('Auto-detected ANTHROPIC_API_KEY in environment. Initialized Anthropic provider.');
        this.register('anthropic', new AnthropicProvider('anthropic', process.env.ANTHROPIC_API_KEY, 'claude-sonnet-4-6'));
      }

      logger.info('Registered local Antigravity (agy) CLI as default provider.');
      this.register('agy', new AgyProvider('agy'));
      this.register('agy_claude', new AgyProvider('agy_claude', { defaultModel: 'claude-sonnet-5-5-high' }));
    }
  }

  register(name: string, provider: LLMProvider): void {
    this.providers.set(name, provider);
  }

  get(name: string): LLMProvider | undefined {
    return this.providers.get(name);
  }

  getOrThrow(name: string): LLMProvider {
    const provider = this.get(name);
    if (!provider) {
      throw new Error(`Provider not found: ${name}`);
    }
    return provider;
  }

  list(): string[] {
    return Array.from(this.providers.keys());
  }

  async healthCheckAll(): Promise<Record<string, boolean>> {
    const entries = Array.from(this.providers.entries());
    const results: Record<string, boolean> = {};
    await Promise.all(
      entries.map(async ([name, provider]) => {
        try {
          results[name] = await provider.healthCheck();
        } catch (err) {
          logger.warn({ provider: name, error: err }, 'Health check threw error');
          results[name] = false;
        }
      }),
    );
    return results;
  }
}
