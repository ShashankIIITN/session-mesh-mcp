import { createHash } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { dirname, resolve, isAbsolute } from 'node:path';
import { loadConfig } from './config/loader.js';
import { SqliteStorageAdapter } from './storage/sqlite-adapter.js';
import { createLogger } from './utils/logger.js';
import { ProviderRegistry } from './inference/provider-registry.js';
import { BuiltinToolRegistry } from './builtin-tools/tool-registry.js';
import { McpClientManager } from './mcp-bridge/mcp-client-manager.js';
import { Dispatcher } from './orchestrator/dispatcher.js';
import { PolicyEngine } from './orchestrator/policy-engine.js';
import { registerStatusTools } from './tools/status-tools.js';
import { registerSwarmTools } from './tools/swarm-tools.js';
import { registerPipelineTools } from './tools/pipeline-tools.js';
import { registerInteractiveTools } from './tools/interactive-tools.js';
import { registerSessionMeshTools } from './tools/session-mesh-tools.js';
import { SessionManager } from './sessions/session-manager.js';
import { DashboardServer } from './dashboard/server.js';
import { expandHome } from './utils/path-utils.js';
import { VERSION } from './version.js';
import type { OrchestratorConfig } from './config/schema.js';

const logger = createLogger('orchestrator-server');

export class OrchestratorServer {
  private mcpServer: McpServer;
  private storage: SqliteStorageAdapter;
  private config: OrchestratorConfig;
  private providerRegistry: ProviderRegistry;
  private toolRegistry: BuiltinToolRegistry;
  private mcpClientManager: McpClientManager;
  private policyEngine: PolicyEngine;
  private dispatcher: Dispatcher;
  private sessionManager: SessionManager;
  private dashboardServer: DashboardServer;
  private shutdownPromise: Promise<void> | null = null;
  private stdinEndListener: (() => void) | null = null;

  constructor(configPath?: string) {
    this.config = loadConfig(configPath);
    const storageType = this.config.server.storage.type;
    if (storageType !== 'sqlite') {
      throw new Error(
        `Unsupported storage type "${storageType}". Only "sqlite" is currently implemented.`,
      );
    }

    const basePath = configPath ? dirname(resolve(configPath)) : process.cwd();
    const connectionString = expandHome(this.config.server.storage.connection_string);
    const dbPath = isAbsolute(connectionString)
      ? connectionString
      : resolve(basePath, connectionString);
    this.storage = new SqliteStorageAdapter(dbPath);

    this.providerRegistry = new ProviderRegistry();
    this.providerRegistry.initFromConfig(this.config.inference);

    this.toolRegistry = new BuiltinToolRegistry();
    this.mcpClientManager = new McpClientManager();
    this.policyEngine = new PolicyEngine(this.config.server.security, basePath);

    this.dispatcher = new Dispatcher(
      this.config,
      this.storage,
      this.providerRegistry,
      this.toolRegistry,
      this.policyEngine,
    );

    this.sessionManager = new SessionManager(
      this.storage,
      this.providerRegistry,
      this.toolRegistry,
      this.config,
      this.policyEngine,
    );

    this.dashboardServer = new DashboardServer(
      this.config.server.port,
      this.storage,
      this.config,
      this.dispatcher.getAgentPool(),
      this.sessionManager,
    );

    this.mcpServer = new McpServer({
      name: 'session-mesh-mcp',
      version: VERSION,
    });

    this.registerTools();
  }

  private registerTools(): void {
    registerStatusTools(this.mcpServer, this.storage, this.config);
    registerSwarmTools(this.mcpServer, this.dispatcher, this.config.server.port);
    registerPipelineTools(this.mcpServer, this.dispatcher);
    registerInteractiveTools(this.mcpServer, this.dispatcher, this.storage);
    registerSessionMeshTools(this.mcpServer, this.sessionManager);

    logger.info(
      'Registered all MCP tools (Status, Swarm/Pipeline/Interactive, Session Mesh)',
    );
  }

  /**
   * Expose tools discovered on external MCP gateways to subagents.
   * Names are sanitized to `mcp__<server>__<tool>` because LLM function-calling
   * APIs only accept [a-zA-Z0-9_-] in tool names.
   */
  private registerGatewayTools(): void {
    const sanitize = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, '_');
    let count = 0;

    for (const remote of this.mcpClientManager.getAllTools()) {
      let name = `mcp__${sanitize(remote.serverName)}__${sanitize(remote.originalName)}`.slice(0, 64);
      if (this.toolRegistry.get(name)) {
        const hash = createHash('sha256')
          .update(remote.qualifiedName)
          .digest('hex')
          .slice(0, 6);
        name = `${name.slice(0, 57)}_${hash}`;
        logger.warn({ qualifiedName: remote.qualifiedName, disambiguatedName: name }, 'Gateway tool name collision resolved');
      }

      this.toolRegistry.register({
        name,
        description: `[${remote.serverName}] ${remote.description}`,
        parameters: remote.inputSchema,
        execute: async (args, context) => {
          if (context.safety_mode === 'safe') {
            return {
              success: false,
              output: '',
              error: 'Blocked: external MCP tools are not allowed in safe mode.',
            };
          }
          const result = await this.mcpClientManager.callTool(remote.qualifiedName, args);
          return {
            success: result.success && !result.isError,
            output: result.content,
            error: result.success && !result.isError ? undefined : result.content,
          };
        },
      });
      count++;
    }

    if (count > 0) logger.info({ count }, 'Registered external MCP gateway tools for subagents');
  }

  async start(): Promise<void> {
    await this.storage.init();
    logger.info('Storage initialized');

    const transport = new StdioServerTransport();
    transport.onclose = () => {
      logger.info('MCP stdio transport closed, initiating shutdown...');
      void this.shutdown().finally(() => process.exit(0));
    };

    this.stdinEndListener = () => {
      logger.info('stdin ended, initiating shutdown...');
      void this.shutdown().finally(() => process.exit(0));
    };
    process.stdin.once('end', this.stdinEndListener);

    await this.mcpServer.connect(transport);
    logger.info('MCP Agent Orchestrator server started on stdio transport');

    // Start dashboard without blocking MCP handshake
    this.dashboardServer.start().catch((err) => {
      logger.warn({ error: err }, 'Dashboard server failed to start, continuing MCP stdio server');
    });

    // Connect external MCP gateways asynchronously so slow `npx` downloads don't time out initialize
    if (Object.keys(this.config.mcp_gateways).length > 0) {
      logger.info('Connecting to configured external MCP gateways in background...');
      this.mcpClientManager
        .connectAll(this.config.mcp_gateways)
        .then(() => this.registerGatewayTools())
        .catch((err) => {
          logger.error({ error: err }, 'External MCP gateway initialization failed');
        });
    }
  }

  async shutdown(): Promise<void> {
    if (this.shutdownPromise) {
      return this.shutdownPromise;
    }

    this.shutdownPromise = (async () => {
      if (this.stdinEndListener) {
        process.stdin.off('end', this.stdinEndListener);
        this.stdinEndListener = null;
      }

      const steps: Array<{ name: string; fn: () => Promise<void> }> = [
        { name: 'sessionManager', fn: () => this.sessionManager.shutdown() },
        { name: 'dispatcher', fn: () => this.dispatcher.shutdown() },
        { name: 'mcpServer', fn: () => this.mcpServer.close() },
        { name: 'dashboardServer', fn: () => this.dashboardServer.stop() },
        { name: 'mcpClientManager', fn: () => this.mcpClientManager.disconnectAll() },
        { name: 'storage', fn: () => this.storage.close() },
      ];

      for (const step of steps) {
        try {
          await step.fn();
        } catch (err) {
          logger.warn({ step: step.name, error: err }, 'Error during server shutdown step');
        }
      }

      logger.info('Server shut down');
    })();

    return this.shutdownPromise;
  }

  getConfig(): OrchestratorConfig {
    return this.config;
  }

  getStorage(): SqliteStorageAdapter {
    return this.storage;
  }

  getDispatcher(): Dispatcher {
    return this.dispatcher;
  }

  getProviderRegistry(): ProviderRegistry {
    return this.providerRegistry;
  }

  getToolRegistry(): BuiltinToolRegistry {
    return this.toolRegistry;
  }

  getMcpClientManager(): McpClientManager {
    return this.mcpClientManager;
  }

  getDashboardServer(): DashboardServer {
    return this.dashboardServer;
  }

  getSessionManager(): SessionManager {
    return this.sessionManager;
  }
}
