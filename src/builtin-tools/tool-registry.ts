import type { SubagentTool } from './types.js';
import { fsTools } from './fs-tools.js';
import { shellTool } from './shell-tool.js';
import { webFetchTool } from './web-fetch-tool.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('tool-registry');

export class BuiltinToolRegistry {
  private tools = new Map<string, SubagentTool>();
  private builtinNames = new Set<string>();

  constructor() {
    // Register all built-in tools
    for (const tool of [...fsTools, shellTool, webFetchTool]) {
      this.tools.set(tool.name, tool);
      this.builtinNames.add(tool.name);
    }
  }

  get(name: string): SubagentTool | undefined {
    return this.tools.get(name);
  }

  /**
   * Register an additional tool (e.g. a tool bridged from an external MCP server).
   * Built-in tools cannot be silently overwritten.
   */
  register(tool: SubagentTool): void {
    if (this.builtinNames.has(tool.name)) {
      throw new Error(`Cannot overwrite built-in tool "${tool.name}"`);
    }
    this.tools.set(tool.name, tool);
  }

  unregister(name: string): boolean {
    if (this.builtinNames.has(name)) {
      logger.warn({ tool: name }, 'Refused to unregister built-in tool');
      return false;
    }
    return this.tools.delete(name);
  }

  getOrThrow(name: string): SubagentTool {
    const tool = this.tools.get(name);
    if (!tool) {
      throw new Error(`Tool ${name} not found in registry`);
    }
    return tool;
  }

  list(): SubagentTool[] {
    return Array.from(this.tools.values());
  }

  getByNames(names: string[]): SubagentTool[] {
    const matched: SubagentTool[] = [];
    const missing: string[] = [];
    for (const name of names) {
      const tool = this.tools.get(name);
      if (tool) {
        matched.push(tool);
      } else {
        missing.push(name);
      }
    }
    if (missing.length > 0) {
      logger.warn({ missing }, 'Requested unknown tool name(s) ignored');
    }
    return matched;
  }
}
