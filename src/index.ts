#!/usr/bin/env node
import { existsSync, copyFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OrchestratorServer } from './server.js';
import { createLogger } from './utils/logger.js';
import { loadConfigWithMeta } from './config/loader.js';
import { ProviderRegistry } from './inference/provider-registry.js';
import { findAgyBinaryPath, isAgyAvailable } from './inference/providers/agy-provider.js';
import { VERSION } from './version.js';

const logger = createLogger('main');

function printHelp(): void {
  console.log(`
⚡ session-mesh-mcp (mcp-agent-orchestrator) v${VERSION}
Model Context Protocol multi-agent coordination kernel and context firewall.

USAGE:
  session-mesh-mcp [configPath]          Start MCP server over stdio (default)
  session-mesh-mcp dashboard [cfg]       Start standalone Web Dashboard server (http://localhost:4000)
  session-mesh-mcp init                  Create starter orchestrator.yaml in current directory
  session-mesh-mcp doctor [cfg]          Run system diagnostic & provider health checks
  session-mesh-mcp --version, -v         Print version
  session-mesh-mcp --help, -h            Print this help message

EXAMPLES:
  npx session-mesh-mcp                   Start server using defaults or orchestrator.yaml
  npx session-mesh-mcp ./my-cfg.yaml     Start server with custom configuration
  npx session-mesh-mcp init              Initialize new configuration file
`);
}

function isNodeVersionSupported(): boolean {
  const [major, minor] = process.versions.node.split('.').map(Number);
  return major > 22 || (major === 22 && minor >= 5);
}

async function main() {
  const arg = process.argv[2];

  // ── 1. Version Flag ─────────────────────────────────────────────
  if (arg === '--version' || arg === '-v') {
    console.log(`session-mesh-mcp v${VERSION}`);
    process.exit(0);
  }

  // ── 2. Help Flag ────────────────────────────────────────────────
  if (arg === '--help' || arg === '-h') {
    printHelp();
    process.exit(0);
  }

  // Reject unrecognized flags rather than treating them as a config file path
  if (arg && arg.startsWith('-')) {
    console.error(`Unknown option: ${arg}`);
    printHelp();
    process.exit(1);
  }

  // ── 3. Init Command ─────────────────────────────────────────────
  if (arg === 'init') {
    const targetPath = resolve('./orchestrator.yaml');
    if (existsSync(targetPath)) {
      console.log(`⚠️  orchestrator.yaml already exists at: ${targetPath}`);
      process.exit(0);
    }

    const __dirname = dirname(fileURLToPath(import.meta.url));
    const examplePath = resolve(__dirname, '../orchestrator.example.yaml');

    if (existsSync(examplePath)) {
      copyFileSync(examplePath, targetPath);
    } else {
      const starterTemplate = `version: "1.0"
server:
  port: 4000
  storage:
    type: "sqlite"
    connection_string: "./data/orchestrator.db"
  security:
    default_safety_mode: "semi-autonomous"
    allowed_workspaces: ["./"]

inference:
  default_provider: "direct"
  tiers:
    fast:
      provider: "agy"
      model: "gemini-3.8-flash-low"
    balanced:
      provider: "agy"
      model: "gemini-3.8-flash-high"
    heavy:
      provider: "agy_claude"
      model: "claude-sonnet-5-5-high"
  providers:
    agy:
      type: "agy"
      model: "gemini-3.8-flash-high"
    agy_claude:
      type: "agy"
      model: "claude-sonnet-5-5-high"

agents:
  researcher:
    role: "Research Specialist"
    provider: "agy"
    tools: ["web_fetch", "fs_read", "fs_list"]
  coder:
    role: "Senior Software Engineer"
    provider: "agy"
    tools: ["fs_read", "fs_write", "fs_list", "shell_exec"]
  reviewer:
    role: "Security & QA Auditor"
    provider: "agy_claude"
    tools: ["fs_read", "fs_list", "shell_exec"]

pipelines:
  feature_implementation:
    stages:
      - name: "research"
        agent: "researcher"
        output_artifact: "research_notes.md"
      - name: "code"
        agent: "coder"
        input_artifacts: ["research_notes.md"]
        output_artifact: "implementation.md"
        checkpoint: true
      - name: "review"
        agent: "reviewer"
        input_artifacts: ["implementation.md"]
`;
      writeFileSync(targetPath, starterTemplate, 'utf-8');
    }

    console.log(`✨ Created starter orchestrator.yaml at: ${targetPath}`);
    console.log('You can now run `npx session-mesh-mcp` to launch the server.');
    process.exit(0);
  }

  // ── 4. Doctor Command ───────────────────────────────────────────
  if (arg === 'doctor' || arg === 'check') {
    const configArg = process.argv[3] || undefined;
    console.log(`\n🏥 Session Mesh MCP Diagnostics (v${VERSION})\n`);
    const nodeOk = isNodeVersionSupported();
    console.log(`   Node Version     : ${process.version} ${nodeOk ? '(OK, >=22.5.0)' : '(UNSUPPORTED: requires >=22.5.0)'}`);
    console.log(`   Platform         : ${process.platform} (${process.arch})`);

    const agyBin = findAgyBinaryPath();
    const agyAvailable = isAgyAvailable(agyBin);
    console.log(`   Local agy binary : ${agyAvailable ? `Available (${agyBin})` : 'Not found (optional)'}`);

    const hasGeminiKey = Boolean(process.env.GEMINI_API_KEY);
    const hasOpenAiKey = Boolean(process.env.OPENAI_API_KEY);
    const hasAnthropicKey = Boolean(process.env.ANTHROPIC_API_KEY);
    console.log(
      `   API Keys in Env  : Gemini: ${hasGeminiKey ? 'YES' : 'No'} | OpenAI: ${hasOpenAiKey ? 'YES' : 'No'} | Anthropic: ${hasAnthropicKey ? 'YES' : 'No'}`,
    );

    try {
      const { config, configPath, loadedFromFile } = loadConfigWithMeta(configArg);
      console.log(
        `   Config File      : ${loadedFromFile ? `Loaded from ${configPath}` : 'Default configuration (no orchestrator.yaml found)'}`,
      );
      console.log(`   Active Providers : ${Object.keys(config.inference.providers).join(', ') || 'Auto-detected defaults'}`);

      const agentKeys = Object.keys(config.agents);
      const preview = agentKeys.slice(0, 5).join(', ') + (agentKeys.length > 5 ? '...' : '');
      console.log(`   Registered Agents: ${agentKeys.length} total (${preview})`);
      console.log(`   Preset Pipelines : ${Object.keys(config.pipelines).join(', ') || 'none'}`);

      const reg = new ProviderRegistry();
      reg.initFromConfig(config.inference);
      const health = await reg.healthCheckAll();
      const healthSummary = Object.entries(health)
        .map(([k, ok]) => `${k}:${ok ? 'OK' : 'UNAVAILABLE'}`)
        .join(', ');
      console.log(`   Provider Health  : ${healthSummary || 'none'}`);

      if (!nodeOk) {
        console.error('\n❌ Node.js >=22.5.0 is required for built-in node:sqlite.\n');
        process.exit(1);
      }

      console.log('\n✅ System is healthy and ready for multi-agent orchestration!\n');
    } catch (err) {
      console.error('\n❌ Configuration issue:', err instanceof Error ? err.message : err);
      process.exit(1);
    }
    process.exit(0);
  }

  // ── 4b. Standalone Dashboard Command ────────────────────────────
  if (arg === 'dashboard') {
    const configPath = process.argv[3] || undefined;
    let server: OrchestratorServer | undefined;
    let shuttingDown = false;

    const cleanup = async (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      logger.info(`Received ${signal}, shutting down standalone dashboard...`);
      if (server) {
        await server.shutdown();
      }
      process.exit(0);
    };

    process.on('SIGINT', () => void cleanup('SIGINT'));
    process.on('SIGTERM', () => void cleanup('SIGTERM'));

    try {
      server = new OrchestratorServer(configPath);
      await server.getStorage().init();
      await server.getDashboardServer().start({ throwOnError: true });
      logger.info(
        `Standalone Web Dashboard running at http://localhost:${server.getDashboardServer().getPort()}`,
      );
    } catch (error) {
      logger.error({ error }, 'Failed to start standalone dashboard');
      if (server) {
        await server.shutdown().catch(() => {});
      }
      process.exit(1);
    }
    return;
  }

  // ── 5. Default: Start MCP Server ────────────────────────────────
  const configPath = arg || undefined;
  let server: OrchestratorServer | undefined;
  let shuttingDown = false;

  const handleSignal = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`Received ${signal}, shutting down...`);
    if (server) {
      await server.shutdown();
    }
    process.exit(0);
  };

  process.on('SIGINT', () => void handleSignal('SIGINT'));
  process.on('SIGTERM', () => void handleSignal('SIGTERM'));

  try {
    server = new OrchestratorServer(configPath);
    await server.start();
  } catch (error) {
    logger.error({ error }, 'Failed to start server');
    if (server) {
      await server.shutdown().catch(() => {});
    }
    process.exit(1);
  }
}

main().catch((error) => {
  logger.error({ error }, 'Fatal unhandled error in main');
  process.exit(1);
});
