import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { parse as parseYaml } from 'yaml';
import {
  OrchestratorConfigSchema,
  type OrchestratorConfig,
  type AgentDefinition,
} from './schema.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('config-loader');

export interface LoadedConfigResult {
  config: OrchestratorConfig;
  configPath?: string;
  loadedFromFile: boolean;
}

/**
 * Resolve `${ENV_VAR}` placeholders in a string from `process.env`.
 */
export function resolveEnvString(value: string): string {
  return value.replace(/\$\{([^}]+)\}/g, (_match, varName: string) => {
    const envValue = process.env[varName];
    if (envValue === undefined) {
      logger.warn(`Environment variable "${varName}" is not set, substituting empty string`);
      return '';
    }
    return envValue;
  });
}

function resolveEnvInTargetedFields(raw: unknown): unknown {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return raw;
  }
  const cloned = structuredClone(raw) as Record<string, unknown>;

  const server = cloned.server as Record<string, unknown> | undefined;
  const storage = server?.storage as Record<string, unknown> | undefined;
  if (storage && typeof storage.connection_string === 'string') {
    storage.connection_string = resolveEnvString(storage.connection_string);
  }

  const inference = cloned.inference as Record<string, unknown> | undefined;
  const providers = inference?.providers as Record<string, Record<string, unknown>> | undefined;
  if (providers && typeof providers === 'object') {
    for (const p of Object.values(providers)) {
      if (!p || typeof p !== 'object') continue;
      if (typeof p.base_url === 'string') p.base_url = resolveEnvString(p.base_url);
      if (typeof p.binary_path === 'string') p.binary_path = resolveEnvString(p.binary_path);
    }
  }

  return cloned;
}

function pickProviderForDiscoveredModel(
  model: string,
  configuredProviders: Record<string, { type?: string }>,
): string {
  const keys = Object.keys(configuredProviders);
  if (keys.length === 0) {
    return model.toLowerCase().includes('claude') ? 'agy_claude' : 'agy';
  }
  const lower = model.toLowerCase();
  if (lower.includes('claude')) {
    if (configuredProviders.agy_claude) return 'agy_claude';
    if (configuredProviders.anthropic) return 'anthropic';
    const match = keys.find((k) => configuredProviders[k]?.type === 'anthropic' || k.includes('claude'));
    if (match) return match;
  }
  if (configuredProviders.agy) return 'agy';
  return keys[0];
}

/**
 * Automatically discover custom specialist agents configured on the system
 * in ~/.gemini/config/agents, $XDG_CONFIG_HOME/gemini/agents (Linux/macOS),
 * and <basePath>/.agents/agents.
 */
function discoverSystemAgents(
  basePath: string,
  configuredProviders: Record<string, { type?: string }>,
): Record<string, AgentDefinition> {
  const discovered: Record<string, AgentDefinition> = {};
  const searchRoots = [
    join(homedir(), '.gemini', 'config', 'agents'),
    resolve(basePath, '.agents', 'agents'),
  ];
  if (process.env.XDG_CONFIG_HOME) {
    searchRoots.splice(1, 0, join(process.env.XDG_CONFIG_HOME, 'gemini', 'agents'));
  }

  for (const root of searchRoots) {
    if (!existsSync(root)) continue;
    try {
      const entries = readdirSync(root, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const agentFile = join(root, entry.name, 'agent.md');
        if (!existsSync(agentFile)) continue;

        try {
          const raw = readFileSync(agentFile, 'utf-8').replace(/^\uFEFF/, '');
          const frontmatterMatch = raw.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n([\s\S]*))?$/);

          let name = entry.name;
          let role = `Specialist for ${entry.name}`;
          let model = 'gemini-3.8-flash-high';
          let systemPrompt = raw;

          if (frontmatterMatch) {
            const frontmatterRaw = frontmatterMatch[1];
            systemPrompt = (frontmatterMatch[2] ?? '').trim();
            const parsed = parseYaml(frontmatterRaw) as Record<string, unknown> | null;
            if (parsed) {
              if (parsed.name) name = String(parsed.name);
              if (parsed.description) role = String(parsed.description);
              if (parsed.model) model = String(parsed.model);
            }
          }

          const provider = pickProviderForDiscoveredModel(model, configuredProviders);

          // Assign default tools based on specialist archetype
          const lowerName = name.toLowerCase();
          const lowerRole = role.toLowerCase();
          let tools: string[];
          if (lowerName.includes('reviewer') || lowerRole.includes('reviewer') || lowerRole.includes('auditor')) {
            tools = ['fs_read', 'fs_list', 'shell_exec'];
          } else if (lowerName.includes('designer') || lowerRole.includes('designer')) {
            tools = ['fs_read', 'fs_write', 'fs_list'];
          } else if (lowerName.includes('tester') || lowerRole.includes('qa')) {
            tools = ['fs_read', 'fs_write', 'fs_list', 'shell_exec'];
          } else {
            tools = ['fs_read', 'fs_write', 'fs_list', 'shell_exec', 'web_fetch'];
          }

          discovered[name] = {
            role,
            provider,
            model,
            system_prompt: systemPrompt,
            tools,
          };
        } catch (fileErr) {
          logger.warn({ error: fileErr, agentFile }, 'Failed to parse agent file');
        }
      }
    } catch (err) {
      logger.warn({ error: err, root }, 'Failed to read agent search root');
    }
  }

  return discovered;
}

/**
 * Redact sensitive values before exposing configuration via MCP or HTTP endpoints.
 */
export function sanitizeConfigForExport(config: OrchestratorConfig): OrchestratorConfig {
  const sanitized = structuredClone(config);
  const maskUrlCredentials = (raw: string): string =>
    raw.replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/@\s]+)@/g, '$1***@');

  sanitized.server.storage.connection_string = maskUrlCredentials(
    sanitized.server.storage.connection_string,
  );

  for (const provider of Object.values(sanitized.inference.providers)) {
    if (provider.api_key_env) {
      provider.api_key_env = '***';
    }
    if (provider.base_url) {
      provider.base_url = maskUrlCredentials(provider.base_url);
    }
  }

  for (const gateway of Object.values(sanitized.mcp_gateways)) {
    if (gateway.env) {
      for (const k of Object.keys(gateway.env)) {
        gateway.env[k] = '***';
      }
    }
  }

  return sanitized;
}

export function loadConfigWithMeta(filePath?: string): LoadedConfigResult {
  const explicit = filePath !== undefined && filePath.trim() !== '';
  const configPath = resolve(explicit ? filePath : 'orchestrator.yaml');
  let raw: unknown = {};
  let loadedFromFile = false;

  if (existsSync(configPath)) {
    logger.info(`Loading configuration from ${configPath}`);
    const content = readFileSync(configPath, 'utf-8');
    try {
      raw = parseYaml(content) ?? {};
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to parse YAML config at ${configPath}: ${msg}`);
    }
    loadedFromFile = true;
  } else if (explicit) {
    throw new Error(`Configuration file not found: ${configPath}`);
  } else {
    logger.info(`No config file found at ${configPath}, using defaults`);
  }

  const resolved = resolveEnvInTargetedFields(raw);
  const config = OrchestratorConfigSchema.parse(resolved);
  const basePath = loadedFromFile ? dirname(configPath) : process.cwd();

  const systemAgents = discoverSystemAgents(basePath, config.inference.providers);
  let discoveredCount = 0;
  for (const [name, def] of Object.entries(systemAgents)) {
    if (!config.agents[name]) {
      config.agents[name] = def;
      discoveredCount++;
    }
  }

  if (discoveredCount > 0) {
    logger.info({ count: discoveredCount }, 'Auto-discovered system specialist agents');
  }

  // Ensure every agent referenced by a pipeline stage exists in config.agents
  const defaultProviderKey = Object.keys(config.inference.providers)[0] || 'agy';
  for (const [pipelineName, pipeline] of Object.entries(config.pipelines)) {
    for (const stage of pipeline.stages) {
      if (!config.agents[stage.agent]) {
        const lower = stage.agent.toLowerCase();
        const isReviewer = lower.includes('reviewer') || lower.includes('auditor');
        config.agents[stage.agent] = {
          role: `Specialist (${stage.agent})`,
          provider: defaultProviderKey,
          system_prompt: `You are ${stage.agent}, a specialist agent. Complete assigned tasks thoroughly and accurately.`,
          tools: isReviewer
            ? ['fs_read', 'fs_list', 'shell_exec']
            : ['fs_read', 'fs_write', 'fs_list', 'shell_exec', 'web_fetch'],
        };
        logger.debug({ agent: stage.agent, pipeline: pipelineName }, 'Auto-provisioned fallback pipeline agent');
      }
    }
  }

  logger.info(
    {
      storage: config.server.storage.type,
      safety: config.server.security.default_safety_mode,
      providers: Object.keys(config.inference.providers),
      agents: Object.keys(config.agents),
      pipelines: Object.keys(config.pipelines),
    },
    'Configuration loaded successfully',
  );

  return { config, configPath: loadedFromFile ? configPath : undefined, loadedFromFile };
}

/**
 * Load and validate the orchestrator configuration.
 *
 * @param filePath - Optional explicit path to a YAML config file. Defaults to `orchestrator.yaml` in CWD.
 * @returns Validated configuration object.
 */
export function loadConfig(filePath?: string): OrchestratorConfig {
  return loadConfigWithMeta(filePath).config;
}
