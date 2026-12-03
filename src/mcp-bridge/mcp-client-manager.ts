import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createLogger } from '../utils/logger.js';
import { buildSafeChildEnv } from '../utils/env-guard.js';
import { resolveEnvString } from '../config/loader.js';
import type { McpGatewayConfig } from '../config/schema.js';
import type { McpConnection, McpRemoteTool, McpToolCallResult } from './types.js';
import { VERSION } from '../version.js';

const logger = createLogger('mcp-client-manager');

const DEFAULT_CONNECT_TIMEOUT_MS = 15_000;
const DEFAULT_CALL_TIMEOUT_MS = 60_000;
const MAX_TOOL_OUTPUT_CHARS = 512 * 1024;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      timer.unref?.();
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export class McpClientManager {
  private connections = new Map<
    string,
    {
      client: Client | null;
      transport: StdioClientTransport | null;
      tools: McpRemoteTool[];
      status: 'connected' | 'disconnected' | 'error';
    }
  >();

  private toolIndex = new Map<string, { serverName: string; originalName: string }>();

  /**
   * Connect to all configured MCP gateway servers concurrently with bounded timeouts.
   */
  async connectAll(gateways: Record<string, McpGatewayConfig>): Promise<void> {
    const entries = Object.entries(gateways);
    if (entries.length === 0) return;

    await Promise.allSettled(
      entries.map(async ([name, config]) => {
        try {
          await this.connect(name, config);
        } catch (error) {
          logger.error({ name, error }, 'Failed to connect to MCP gateway');
        }
      }),
    );
  }

  /**
   * Connect to a single MCP server.
   */
  async connect(name: string, config: McpGatewayConfig): Promise<void> {
    logger.info({ name }, 'Connecting to MCP gateway');

    // Close any prior connection for this server name first
    if (this.connections.has(name)) {
      await this.disconnect(name);
    }

    let transport: StdioClientTransport | null = null;
    let client: Client | null = null;

    try {
      const resolvedGatewayEnv: Record<string, string> = {};
      for (const [k, v] of Object.entries(config.env ?? {})) {
        resolvedGatewayEnv[k] = resolveEnvString(v);
      }

      transport = new StdioClientTransport({
        command: config.command,
        args: config.args,
        env: buildSafeChildEnv(resolvedGatewayEnv),
      });

      client = new Client(
        { name: 'session-mesh-mcp', version: VERSION },
        { capabilities: {} },
      );

      transport.onclose = () => {
        const entry = this.connections.get(name);
        if (entry && entry.status === 'connected') {
          entry.status = 'disconnected';
          logger.warn({ name }, 'MCP gateway transport closed unexpectedly');
        }
      };

      transport.onerror = (err) => {
        const entry = this.connections.get(name);
        if (entry) entry.status = 'error';
        logger.error({ name, error: err }, 'MCP gateway transport error');
      };

      client.onclose = () => {
        const entry = this.connections.get(name);
        if (entry && entry.status === 'connected') {
          entry.status = 'disconnected';
        }
      };

      await withTimeout(client.connect(transport), DEFAULT_CONNECT_TIMEOUT_MS, `MCP connect (${name})`);
      const toolsResponse = await withTimeout(
        client.listTools(),
        DEFAULT_CONNECT_TIMEOUT_MS,
        `MCP listTools (${name})`,
      );

      const tools: McpRemoteTool[] = (toolsResponse.tools || []).map((tool) => {
        const qualifiedName = `mcp:${name}:${tool.name}`;
        this.toolIndex.set(qualifiedName, { serverName: name, originalName: tool.name });
        return {
          qualifiedName,
          originalName: tool.name,
          serverName: name,
          description: tool.description || '',
          inputSchema: tool.inputSchema as Record<string, unknown>,
        };
      });

      this.connections.set(name, {
        client,
        transport,
        tools,
        status: 'connected',
      });

      logger.info({ name, toolCount: tools.length }, 'Successfully connected to MCP gateway and discovered tools');
    } catch (error) {
      if (transport) {
        try {
          await transport.close();
        } catch {
          // ignore close errors during failed connect cleanup
        }
      }
      this.connections.set(name, {
        client: null,
        transport: null,
        tools: [],
        status: 'error',
      });
      logger.error({ name, error }, 'Error connecting to MCP gateway');
      throw error;
    }
  }

  /**
   * Call a tool on a remote MCP server.
   */
  async callTool(qualifiedName: string, args: Record<string, unknown>): Promise<McpToolCallResult> {
    logger.info({ qualifiedName }, 'Calling remote MCP tool');

    let target = this.toolIndex.get(qualifiedName);
    if (!target) {
      const parts = qualifiedName.split(':');
      if (parts.length < 3 || parts[0] !== 'mcp') {
        return { success: false, content: 'Invalid tool name format. Expected mcp:server:tool', isError: true };
      }
      target = {
        serverName: parts[1],
        originalName: parts.slice(2).join(':'),
      };
    }

    const connection = this.connections.get(target.serverName);
    if (!connection) {
      return { success: false, content: `MCP server ${target.serverName} not found`, isError: true };
    }

    if (connection.status !== 'connected' || !connection.client) {
      return { success: false, content: `MCP server ${target.serverName} is not connected`, isError: true };
    }

    try {
      const response = await withTimeout(
        connection.client.callTool({
          name: target.originalName,
          arguments: args,
        }),
        DEFAULT_CALL_TIMEOUT_MS,
        `MCP callTool (${qualifiedName})`,
      );

      const parts: string[] = [];
      if (response.content && Array.isArray(response.content)) {
        for (const item of response.content) {
          if (item.type === 'text' && item.text) {
            parts.push(item.text);
          } else {
            parts.push(JSON.stringify(item));
          }
        }
      }

      let content = parts.join('\n');
      if (content.length > MAX_TOOL_OUTPUT_CHARS) {
        content = content.slice(0, MAX_TOOL_OUTPUT_CHARS) + `\n\n[truncated at ${MAX_TOOL_OUTPUT_CHARS} chars]`;
      }

      const isError = Boolean(response.isError);
      return {
        success: !isError,
        content,
        isError,
      };
    } catch (error: unknown) {
      logger.error({ qualifiedName, error }, 'Error calling remote MCP tool');
      return {
        success: false,
        content: error instanceof Error ? error.message : 'Unknown error occurred while calling tool',
        isError: true,
      };
    }
  }

  /**
   * Get all available tools across all connected servers.
   */
  getAllTools(): McpRemoteTool[] {
    const allTools: McpRemoteTool[] = [];
    for (const conn of this.connections.values()) {
      if (conn.status === 'connected') {
        allTools.push(...conn.tools);
      }
    }
    return allTools;
  }

  /**
   * Get connection status for all servers.
   */
  getConnections(): McpConnection[] {
    const result: McpConnection[] = [];
    for (const [name, conn] of this.connections.entries()) {
      result.push({
        name,
        status: conn.status,
        availableTools: conn.tools,
      });
    }
    return result;
  }

  /**
   * Disconnect from a specific server.
   */
  async disconnect(name: string): Promise<void> {
    const connection = this.connections.get(name);
    if (!connection) return;

    for (const t of connection.tools) {
      this.toolIndex.delete(t.qualifiedName);
    }

    try {
      if (connection.client) {
        await connection.client.close();
      } else if (connection.transport) {
        await connection.transport.close();
      }
    } catch (error) {
      logger.error({ name, error }, 'Error disconnecting from MCP gateway');
    } finally {
      connection.client = null;
      connection.transport = null;
      connection.status = 'disconnected';
    }
  }

  /**
   * Disconnect from all servers. Call this on shutdown.
   */
  async disconnectAll(): Promise<void> {
    for (const name of Array.from(this.connections.keys())) {
      await this.disconnect(name);
    }
  }
}
