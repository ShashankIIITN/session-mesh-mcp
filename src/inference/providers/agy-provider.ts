import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, delimiter, isAbsolute } from 'node:path';
import { createLogger } from '../../utils/logger.js';
import { expandHome, isPathInside, resolveCrossPlatformPath } from '../../utils/path-utils.js';
import { findDangerousCommand } from '../../utils/command-guard.js';
import { buildSafeChildEnv } from '../../utils/env-guard.js';
import type {
  LLMProvider,
  ChatMessage,
  CompletionOptions,
  CompletionResponse,
  CompletionProgressEvent,
  ToolCall,
  ToolDefinition,
} from '../types.js';

const logger = createLogger('provider:agy');

const MAX_PROMPT_CHARS = 14_000;
const MAX_STDOUT_BUFFER_CHARS = 512 * 1024;
const MAX_STDERR_BUFFER_CHARS = 64 * 1024;

const NATIVE_EQUIVALENT_TOOLS = new Set([
  'fs_read',
  'fs_write',
  'fs_delete',
  'fs_list',
  'shell_exec',
  'web_fetch',
]);

const NATIVE_READ_TOOLS = new Set([
  'read_file',
  'view_file',
  'view_file_outline',
  'view_code_item',
]);

const NATIVE_LIST_TOOLS = new Set([
  'list_dir',
  'find_by_name',
  'grep_search',
  'search_files',
  'glob',
]);

const NATIVE_WEB_TOOLS = new Set([
  'web_fetch',
  'fetch_url',
  'read_url_content',
  'search_web',
]);

const NATIVE_WRITE_TOOLS = new Set([
  'write_file',
  'write_to_file',
  'edit_file',
  'replace_file_content',
  'multi_replace_file_content',
  'create_file',
  'patch_file',
  'apply_patch',
  'move_file',
  'rename_file',
  'mkdir',
  'create_directory',
  'write_file_content',
]);

const NATIVE_DELETE_TOOLS = new Set([
  'delete_file',
  'remove_file',
  'rm',
  'rmdir',
  'unlink',
]);

const NATIVE_SHELL_TOOLS = new Set([
  'run_command',
  'execute_command',
  'bash',
  'shell',
  'shell_exec',
]);

const PATH_ARG_KEYS = new Set([
  'path',
  'targetfile',
  'target_file',
  'file_path',
  'filepath',
  'searchpath',
  'search_path',
  'directorypath',
  'directory_path',
  'directory',
  'dir',
  'file',
  'cwd',
  'workingdirectory',
  'working_directory',
  'source',
  'destination',
  'dest',
  'target',
  'paths',
  'files',
]);

export interface AgyProviderOptions {
  binaryPath?: string;
  defaultModel?: string;
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  fallbackModels?: string[];
}

const HEAVY_FALLBACK_MODELS = [
  'claude-sonnet-5-5-high',
  'claude-opus-5-5-high',
  'gemini-4-neon-high',
  'gemini-4-carbon-high',
  'gemini-4-hydrogen-high',
  'claude-sonnet-5-5-medium',
];

const FAST_FALLBACK_MODELS = [
  'gemini-4-carbon-low',
  'gemini-4-hydrogen-low',
  'gemini-4-neon-low',
  'claude-sonnet-5-5-low',
  'gemini-4-carbon-high',
];

interface AgyRawToolCall {
  id?: string;
  name?: unknown;
  arguments?: unknown;
}

interface AgyCliResponse {
  conversation_id?: string;
  status?: string;
  response?: string;
  error?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
  };
  native_tool_calls_count?: number;
  native_turns_count?: number;
}

function killProcessTree(proc: ChildProcess): void {
  if (!proc.pid) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
    } catch {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
    return;
  }
  try {
    process.kill(-proc.pid, 'SIGKILL');
  } catch {
    try {
      proc.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
}

export function isExecutableFile(candidate: string): boolean {
  try {
    const st = statSync(candidate);
    if (!st.isFile()) return false;
    if (process.platform !== 'win32') {
      return (st.mode & 0o111) !== 0;
    }
    return true;
  } catch {
    return false;
  }
}

export function searchPath(binaryName: string): string | undefined {
  const pathDirs = (process.env.PATH || process.env.Path || '')
    .split(delimiter)
    .filter(Boolean);
  const exts =
    process.platform === 'win32'
      ? binaryName.toLowerCase().endsWith('.exe')
        ? ['']
        : ['.exe']
      : [''];

  for (const dir of pathDirs) {
    for (const ext of exts) {
      const candidate = join(dir, binaryName + ext);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return undefined;
}

export function findAgyBinaryPath(customPath?: string): string {
  if (customPath && customPath.trim()) {
    const expanded = expandHome(customPath.trim());
    if (!isExecutableFile(expanded)) {
      logger.warn({ binaryPath: expanded }, 'Configured binaryPath for agy is not an executable file');
    }
    return expanded;
  }
  if (process.env.AGY_BIN_PATH && process.env.AGY_BIN_PATH.trim()) {
    const expanded = expandHome(process.env.AGY_BIN_PATH.trim());
    if (!isExecutableFile(expanded)) {
      logger.warn({ binaryPath: expanded }, 'AGY_BIN_PATH does not point to an executable file');
    }
    return expanded;
  }

  const candidates: string[] = [];

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    candidates.push(join(localAppData, 'agy', 'bin', 'agy.exe'));
  } else {
    if (process.platform === 'darwin') {
      candidates.push('/opt/homebrew/bin/agy');
    }
    candidates.push(
      join(homedir(), '.local', 'bin', 'agy'),
      join(homedir(), '.gemini', 'antigravity-cli', 'bin', 'agy'),
      join(homedir(), '.antigravity', 'bin', 'agy'),
      '/usr/local/bin/agy',
      '/usr/bin/agy',
      '/snap/bin/agy',
    );
  }

  for (const p of candidates) {
    if (isExecutableFile(p)) return p;
  }

  const onPath = searchPath('agy');
  if (onPath) return onPath;

  return 'agy';
}

export function isAgyAvailable(binaryPath: string = findAgyBinaryPath()): boolean {
  if (isAbsolute(binaryPath) || binaryPath.includes('/') || binaryPath.includes('\\')) {
    return isExecutableFile(binaryPath);
  }
  return searchPath(binaryPath) !== undefined;
}

export class AgyProvider implements LLMProvider {
  private static readonly MAX_TRACKED_CONVERSATIONS = 200;
  private static readonly MODEL_COOLDOWN_MS = 15 * 60 * 1000;
  private static readonly exhaustedModels = new Map<string, number>();

  readonly name: string;
  private readonly binaryPath: string;
  private readonly defaultModel: string;
  private readonly effort: string;
  private readonly fallbackModels?: string[];
  private readonly sessionConversations = new Map<string, string>();

  constructor(name = 'agy', options?: AgyProviderOptions) {
    this.name = name;
    this.binaryPath = findAgyBinaryPath(options?.binaryPath);
    this.defaultModel = options?.defaultModel || 'gemini-4-carbon-high';
    this.effort = options?.effort || 'medium';
    this.fallbackModels = options?.fallbackModels;
  }

  public static resetCooldowns(): void {
    AgyProvider.exhaustedModels.clear();
  }

  public static markModelExhausted(model: string, ttlMs = AgyProvider.MODEL_COOLDOWN_MS): void {
    AgyProvider.exhaustedModels.set(model, Date.now() + ttlMs);
  }

  public static isModelCoolingDown(model: string): boolean {
    const expiresAt = AgyProvider.exhaustedModels.get(model);
    if (!expiresAt) return false;
    if (Date.now() >= expiresAt) {
      AgyProvider.exhaustedModels.delete(model);
      return false;
    }
    return true;
  }

  public clearSessionState(sessionId?: string): void {
    if (sessionId) {
      this.sessionConversations.delete(sessionId);
    } else {
      this.sessionConversations.clear();
    }
  }

  public getTrackedConversationCount(): number {
    return this.sessionConversations.size;
  }

  private getTrackedConversation(sessionId: string): string | undefined {
    const convId = this.sessionConversations.get(sessionId);
    if (convId !== undefined) {
      this.sessionConversations.delete(sessionId);
      this.sessionConversations.set(sessionId, convId);
    }
    return convId;
  }

  private setTrackedConversation(sessionId: string, conversationId: string): void {
    if (this.sessionConversations.has(sessionId)) {
      this.sessionConversations.delete(sessionId);
    }
    this.sessionConversations.set(sessionId, conversationId);
    while (this.sessionConversations.size > AgyProvider.MAX_TRACKED_CONVERSATIONS) {
      const oldestKey = this.sessionConversations.keys().next().value;
      if (oldestKey === undefined) break;
      this.sessionConversations.delete(oldestKey);
    }
  }

  public normalizeModelName(model: string): string {
    const trimmed = model.trim();
    const lower = trimmed.toLowerCase();
    if (lower === 'gemini-3.8-flash-lite' || lower === 'gemini-3.8-flash-low') {
      return 'gemini-4-carbon-low';
    }
    if (lower === 'gemini-3.8-flash-high' || lower === 'gemini-3.8-flash') {
      return 'gemini-4-carbon-high';
    }
    if (lower === 'gemini-4-argon-high' || lower === 'gemini-4-argon') {
      return 'gemini-4-neon-high';
    }
    if (lower === 'gemini-4-argon-low') {
      return 'gemini-4-carbon-low';
    }
    if (lower === 'claude-sonnet-4-6' || lower === 'claude-sonnet' || lower === 'claude-sonnet-5-5') {
      return 'claude-sonnet-5-5-high';
    }
    if (lower === 'claude-opus' || lower === 'claude-opus-5-5') {
      return 'claude-opus-5-5-high';
    }
    if (lower === 'claude-haiku' || lower === 'claude-haiku-4-5') {
      return 'claude-sonnet-5-5-low';
    }
    return trimmed;
  }

  public getCandidateModels(requestedModel: string): string[] {
    const primary = this.normalizeModelName(requestedModel);
    const isFast = primary.endsWith('-low') || primary.endsWith('-lite');
    const pool = this.fallbackModels?.length
      ? this.fallbackModels.map((m) => this.normalizeModelName(m))
      : isFast
        ? FAST_FALLBACK_MODELS
        : HEAVY_FALLBACK_MODELS;

    const ordered = [primary, ...pool.filter((m) => m !== primary)];
    const available = ordered.filter((m) => !AgyProvider.isModelCoolingDown(m));
    return available.length > 0 ? available : ordered;
  }

  private isQuotaOrModelError(errText: string): boolean {
    return (
      /\b(429|resource_exhausted|rate[ _-]?limit|too many requests|quota exceeded|individual quota reached)\b/i.test(
        errText,
      ) ||
      /is not recognized as a known model/i.test(errText) ||
      /invalid model selection/i.test(errText)
    );
  }

  private isConversationNotFoundError(errText: string): boolean {
    return /\bconversation\b.*\b(not found|expired|invalid|unknown)\b/i.test(errText);
  }

  private extractPathCandidates(obj: unknown, depth = 0): string[] {
    if (depth > 4 || obj === null || typeof obj !== 'object') return [];
    const results: string[] = [];
    if (Array.isArray(obj)) {
      for (const item of obj) {
        if (typeof item === 'string' && item.trim()) results.push(item.trim());
        else if (typeof item === 'object' && item !== null) {
          results.push(...this.extractPathCandidates(item, depth + 1));
        }
      }
      return results;
    }

    for (const [key, val] of Object.entries(obj as Record<string, unknown>)) {
      const lowerKey = key.toLowerCase();
      if (PATH_ARG_KEYS.has(lowerKey)) {
        if (typeof val === 'string' && val.trim()) {
          results.push(val.trim());
        } else if (Array.isArray(val)) {
          for (const item of val) {
            if (typeof item === 'string' && item.trim()) results.push(item.trim());
          }
        }
      } else if (typeof val === 'object' && val !== null) {
        results.push(...this.extractPathCandidates(val, depth + 1));
      }
    }
    return results;
  }

  public validateNativeToolExecution(
    toolName: string,
    toolArgs: Record<string, unknown> | undefined,
    options?: CompletionOptions,
  ): string | undefined {
    const lowerTool = (toolName || '').toLowerCase();
    const safetyMode = options?.safetyMode ?? 'semi-autonomous';
    const allowedSet = options?.allowedToolNames
      ? new Set(options.allowedToolNames)
      : options?.tools
        ? new Set(options.tools.map((t) => t.name))
        : undefined;

    if (NATIVE_WRITE_TOOLS.has(lowerTool)) {
      if (safetyMode === 'safe') {
        return `File modification tool "${toolName}" is blocked in safe mode`;
      }
      if (allowedSet && !allowedSet.has('fs_write')) {
        return `File modification tool "${toolName}" is not permitted by session allowed_tools (requires fs_write)`;
      }
    }

    if (NATIVE_DELETE_TOOLS.has(lowerTool)) {
      if (safetyMode !== 'autonomous') {
        return `File deletion tool "${toolName}" requires autonomous safety_mode (current: ${safetyMode})`;
      }
      if (allowedSet && !allowedSet.has('fs_delete')) {
        return `File deletion tool "${toolName}" is not permitted by session allowed_tools (requires fs_delete)`;
      }
    }

    if (NATIVE_SHELL_TOOLS.has(lowerTool)) {
      if (safetyMode === 'safe') {
        return `Shell execution tool "${toolName}" is blocked in safe mode`;
      }
      if (allowedSet && !allowedSet.has('shell_exec')) {
        return `Shell execution tool "${toolName}" is not permitted by session allowed_tools (requires shell_exec)`;
      }
      const cmd = String(
        toolArgs?.CommandLine ?? toolArgs?.command ?? toolArgs?.cmd ?? '',
      );
      if (cmd && safetyMode !== 'autonomous') {
        const danger = findDangerousCommand(cmd);
        if (danger) {
          return `Shell command blocked by dangerous command guard (${danger}): ${cmd}`;
        }
      }
    }

    if (NATIVE_READ_TOOLS.has(lowerTool) && allowedSet && !allowedSet.has('fs_read')) {
      return `File read tool "${toolName}" is not permitted by session allowed_tools (requires fs_read)`;
    }

    if (
      NATIVE_LIST_TOOLS.has(lowerTool) &&
      allowedSet &&
      !allowedSet.has('fs_list') &&
      !allowedSet.has('fs_read')
    ) {
      return `Directory/search tool "${toolName}" is not permitted by session allowed_tools (requires fs_list or fs_read)`;
    }

    if (NATIVE_WEB_TOOLS.has(lowerTool) && allowedSet && !allowedSet.has('web_fetch')) {
      return `Network tool "${toolName}" is not permitted by session allowed_tools (requires web_fetch)`;
    }

    if ((lowerTool.startsWith('mcp_') || lowerTool.startsWith('browser_')) && safetyMode === 'safe') {
      return `External tool "${toolName}" is blocked in safe mode`;
    }

    if (options?.workspacePath && toolArgs) {
      const resolvedWorkspace = resolveCrossPlatformPath(options.workspacePath);
      const candidates = this.extractPathCandidates(toolArgs);
      for (const rawTarget of candidates) {
        try {
          const resolvedTarget = resolveCrossPlatformPath(rawTarget, resolvedWorkspace);
          if (!isPathInside(resolvedTarget, resolvedWorkspace)) {
            return `Target path "${rawTarget}" in tool "${toolName}" escapes confined workspace "${options.workspacePath}"`;
          }
        } catch (err) {
          return `Target path "${rawTarget}" in tool "${toolName}" failed path validation: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    }

    return undefined;
  }

  private buildResumedPrompt(messages: ChatMessage[]): string | undefined {
    if (messages.length === 0) return undefined;
    const last = messages[messages.length - 1];
    let prompt: string;

    if (last.role === 'tool') {
      // Collect all trailing consecutive tool results from the same multi-tool turn
      const toolResults: ChatMessage[] = [];
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'tool') {
          toolResults.unshift(messages[i]);
        } else {
          break;
        }
      }
      prompt = toolResults
        .map((m) => `[TOOL RESULT${m.tool_call_id ? ` id=${m.tool_call_id}` : ''}]:\n${m.content}`)
        .join('\n\n');
    } else {
      prompt = last.content;
    }

    if (prompt.length > MAX_PROMPT_CHARS) {
      prompt = `${prompt.slice(0, 6000)}\n...[resumed prompt truncated to fit CLI limit]...\n${prompt.slice(-7500)}`;
    }
    return prompt;
  }

  async complete(
    messages: ChatMessage[],
    options?: CompletionOptions,
  ): Promise<CompletionResponse> {
    const requestedModel = this.normalizeModelName(options?.model || this.defaultModel);
    const candidates = this.getCandidateModels(requestedModel);
    let existingConversationId = options?.sessionId
      ? this.getTrackedConversation(options.sessionId)
      : undefined;

    const resumedPrompt = existingConversationId ? this.buildResumedPrompt(messages) : undefined;
    const fullPrompt = this.formatPrompt(messages, options);
    const customTools = (options?.tools ?? []).filter((t) => !NATIVE_EQUIVALENT_TOOLS.has(t.name));

    try {
      logger.debug(
        { model: candidates[0], messagesCount: messages.length, resumedConversation: Boolean(existingConversationId) },
        'Executing agy completion',
      );
      let outputJson: AgyCliResponse | undefined;
      let lastErr: unknown;

      for (let i = 0; i < candidates.length; i++) {
        const candidateModel = candidates[i];
        const useResumed = i === 0 && candidateModel === requestedModel && Boolean(existingConversationId);
        const promptToSend = useResumed && resumedPrompt ? resumedPrompt : fullPrompt;
        const convIdToSend = useResumed ? existingConversationId : undefined;

        try {
          outputJson = await this.execAgy(
            promptToSend,
            candidateModel,
            convIdToSend,
            options?.workspacePath,
            options?.onProgress,
            180_000,
            options?.timeoutMs ?? 600_000,
            options,
          );

          if (outputJson.status && outputJson.status !== 'SUCCESS') {
            const respText = outputJson.error || outputJson.response || 'Error from agy CLI';
            if (this.isQuotaOrModelError(respText)) {
              AgyProvider.markModelExhausted(candidateModel);
              if (i < candidates.length - 1) {
                logger.warn(
                  { failedModel: candidateModel, nextModel: candidates[i + 1], reason: respText.slice(0, 200) },
                  'agy JSON response reported quota/model error; rotating to fallback',
                );
                outputJson = undefined;
                continue;
              }
            }
          }
          break;
        } catch (err) {
          lastErr = err;
          const errText = err instanceof Error ? err.message : String(err);

          // If a resumed conversation ID expired or was invalid, evict it and retry fresh once
          if (useResumed && options?.sessionId && this.isConversationNotFoundError(errText)) {
            this.sessionConversations.delete(options.sessionId);
            existingConversationId = undefined;
            i--;
            continue;
          }

          if (this.isQuotaOrModelError(errText)) {
            AgyProvider.markModelExhausted(candidateModel);
            if (i < candidates.length - 1) {
              logger.warn(
                { failedModel: candidateModel, nextModel: candidates[i + 1], reason: errText.slice(0, 200) },
                'Model quota exhausted or unavailable; rotating to next fallback model',
              );
              continue;
            }
          }
          throw err;
        }
      }

      if (!outputJson) {
        throw lastErr ?? new Error('No candidate models succeeded for agy completion');
      }

      if (options?.sessionId && outputJson.conversation_id) {
        this.setTrackedConversation(options.sessionId, outputJson.conversation_id);
      }

      if (outputJson.status !== 'SUCCESS') {
        const errorDetail = outputJson.error || outputJson.response || 'Error from agy CLI';
        logger.error({ status: outputJson.status, error: errorDetail }, 'agy completion returned non-success');
        return {
          content: errorDetail,
          finish_reason: 'error',
        };
      }

      const rawResponse = outputJson.response ?? '';
      const toolCalls = customTools.length > 0 ? this.extractToolCalls(rawResponse, customTools) : undefined;

      return {
        content: toolCalls ? '' : rawResponse.trim(),
        tool_calls: toolCalls,
        finish_reason: toolCalls ? 'tool_calls' : 'stop',
        usage: outputJson.usage
          ? {
              prompt_tokens: outputJson.usage.input_tokens || 0,
              completion_tokens: outputJson.usage.output_tokens || 0,
              total_tokens: outputJson.usage.total_tokens || 0,
            }
          : undefined,
        native_tool_calls_count: outputJson.native_tool_calls_count,
        native_turns_count: outputJson.native_turns_count,
      };
    } catch (error) {
      logger.error({ error }, 'Failed to complete via agy');
      return {
        content: `Error invoking agy: ${error instanceof Error ? error.message : String(error)}`,
        finish_reason: 'error',
      };
    }
  }

  async healthCheck(): Promise<boolean> {
    return isAgyAvailable(this.binaryPath);
  }

  private formatPrompt(messages: ChatMessage[], options?: CompletionOptions): string {
    const safetyMode = options?.safetyMode ?? 'semi-autonomous';
    const allowedSet = options?.allowedToolNames
      ? new Set(options.allowedToolNames)
      : options?.tools
        ? new Set(options.tools.map((t) => t.name))
        : undefined;

    const canWrite = safetyMode !== 'safe' && (!allowedSet || allowedSet.has('fs_write'));
    const canExecShell = safetyMode !== 'safe' && (!allowedSet || allowedSet.has('shell_exec'));
    const customTools = (options?.tools ?? []).filter((t) => !NATIVE_EQUIVALENT_TOOLS.has(t.name));

    let header = `[ORCHESTRATOR WORKER CONTEXT]\n`;
    header += `- You are executing inside an isolated specialist session managed by session-mesh-mcp (safety_mode: ${safetyMode}).\n`;
    header += `- Use your built-in file and search tools (read_file, view_file, list_dir, find_by_name, grep_search) directly for workspace inspection. Avoid recursively listing node_modules/, dist/, or .git/.\n`;
    if (options?.workspacePath) {
      header += `- WORKSPACE CONFINEMENT: All file operations MUST remain strictly inside "${options.workspacePath}".\n`;
    }
    if (!canWrite) {
      header += `- READ-ONLY POLICY: You are NOT permitted to create, edit, or delete files in this session.\n`;
    }
    if (!canExecShell) {
      header += `- NO-SHELL POLICY: You are NOT permitted to execute shell commands (run_command) in this session.\n`;
    }
    header += `- Do NOT call external mcp_agent-orchestrator_* MCP server tools from inside this worker session unless explicitly instructed.\n`;

    if (customTools.length > 0) {
      header += `- Optional inter-session mesh tools available ONLY if you explicitly need to message or spawn another orchestrator session:\n`;
      for (const t of customTools) {
        header += `  * ${t.name}: ${t.description} (Params: ${JSON.stringify(t.parameters)})\n`;
      }
      header += `  If (and only if) you need to invoke one of these mesh_* tools, respond ONLY with a JSON codeblock: \`\`\`json\n{"tool_calls":[{"name":"mesh_...","arguments":{...}}]}\n\`\`\`\n`;
    }
    header += `[/ORCHESTRATOR WORKER CONTEXT]\n\n`;

    const lastIdx = messages.length - 1;
    const systemBlocks: string[] = [];
    const historyBlocks: string[] = [];
    let finalTaskBlock = '';

    for (let idx = 0; idx < messages.length; idx++) {
      const msg = messages[idx];
      const isHistoricalTurn = idx > 0 && idx < lastIdx;
      let body =
        isHistoricalTurn && msg.content.length > 1200
          ? `${msg.content.slice(0, 1200)}\n...[prior turn truncated to fit CLI argument limit]...`
          : msg.content;

      if (msg.role === 'assistant' && msg.tool_calls && msg.tool_calls.length > 0) {
        body += `\n[Requested tool calls: ${JSON.stringify(msg.tool_calls)}]`;
      }

      if (msg.role === 'system') {
        systemBlocks.push(`[SPECIALIST ROLE & SYSTEM PROMPT]:\n${body}\n\n`);
      } else if (idx === lastIdx) {
        if (msg.role === 'user') {
          finalTaskBlock = `[USER TASK]:\n${body}\n\n`;
        } else if (msg.role === 'tool') {
          finalTaskBlock = `[TOOL RESULT${msg.tool_call_id ? ` id=${msg.tool_call_id}` : ''}]:\n${body}\n\n`;
        } else {
          finalTaskBlock = `[ASSISTANT]:\n${body}\n\n`;
        }
      } else if (msg.role === 'user') {
        historyBlocks.push(`[USER TASK]:\n${body}\n\n`);
      } else if (msg.role === 'assistant') {
        historyBlocks.push(`[ASSISTANT]:\n${body}\n\n`);
      } else if (msg.role === 'tool') {
        historyBlocks.push(`[TOOL RESULT${msg.tool_call_id ? ` id=${msg.tool_call_id}` : ''}]:\n${body}\n\n`);
      }
    }

    const prefix = header + systemBlocks.join('');
    const suffix = finalTaskBlock + 'Provide your complete, thorough response below:';
    let middle = historyBlocks.join('');

    const totalLen = prefix.length + middle.length + suffix.length;
    if (totalLen > MAX_PROMPT_CHARS) {
      const budget = Math.max(0, MAX_PROMPT_CHARS - prefix.length - suffix.length - 64);
      if (budget === 0) {
        middle = '';
      } else {
        middle = `...[intermediate history condensed]...\n${middle.slice(-budget)}`;
      }
    }

    let formatted = prefix + middle + suffix;
    if (formatted.length > MAX_PROMPT_CHARS) {
      formatted = `${formatted.slice(0, 6000)}\n...[prompt condensed]...\n${formatted.slice(-(MAX_PROMPT_CHARS - 6050))}`;
    }
    return formatted;
  }

  private extractToolCalls(text: string, offeredTools: ToolDefinition[]): ToolCall[] | undefined {
    const trimmed = text.trim();
    const offeredNames = new Set(offeredTools.map((t) => t.name));

    let candidate: string | undefined;
    if (trimmed.startsWith('```') && trimmed.endsWith('```')) {
      const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
      if (fenced) candidate = fenced[1].trim();
    } else if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      candidate = trimmed;
    }

    if (!candidate) return undefined;

    try {
      const parsed = JSON.parse(candidate) as { tool_calls?: AgyRawToolCall[] };
      if (!Array.isArray(parsed.tool_calls) || parsed.tool_calls.length === 0) {
        return undefined;
      }

      const validCalls: ToolCall[] = [];
      for (let idx = 0; idx < parsed.tool_calls.length; idx++) {
        const tc = parsed.tool_calls[idx];
        if (typeof tc.name !== 'string' || !offeredNames.has(tc.name)) {
          return undefined;
        }
        const args =
          typeof tc.arguments === 'object' && tc.arguments !== null && !Array.isArray(tc.arguments)
            ? (tc.arguments as Record<string, unknown>)
            : {};
        validCalls.push({
          id: typeof tc.id === 'string' && tc.id ? tc.id : `call_${Date.now()}_${idx}`,
          name: tc.name,
          arguments: args,
        });
      }
      return validCalls.length > 0 ? validCalls : undefined;
    } catch {
      return undefined;
    }
  }

  private execAgy(
    prompt: string,
    model: string,
    conversationId?: string,
    workspacePath?: string,
    onProgress?: (event: CompletionProgressEvent) => void,
    inactivityTimeoutMs = 180_000,
    maxTotalTimeoutMs = 600_000,
    options?: CompletionOptions,
  ): Promise<AgyCliResponse> {
    return new Promise((resolve, reject) => {
      if (!isAgyAvailable(this.binaryPath)) {
        return reject(
          new Error(
            `agy CLI binary not found or not executable at "${this.binaryPath}". Set AGY_BIN_PATH or configure binaryPath in orchestrator.yaml.`,
          ),
        );
      }

      if (options?.signal?.aborted) {
        return reject(new Error('agy execution aborted before start'));
      }

      const effectiveModel = this.normalizeModelName(model);

      const args = [
        '-p',
        prompt,
        '--model',
        effectiveModel,
        '--output-format',
        'stream-json',
      ];

      if (options?.safetyMode !== 'safe') {
        args.push('--dangerously-skip-permissions');
      }

      if (conversationId) {
        args.push('--conversation', conversationId);
      }

      if (workspacePath && existsSync(workspacePath)) {
        args.push('--add-dir', workspacePath);
      }

      const isClaudeModel =
        effectiveModel.toLowerCase().includes('claude') ||
        effectiveModel.toLowerCase().includes('opus') ||
        effectiveModel.toLowerCase().includes('sonnet');

      const hasEmbeddedEffort =
        effectiveModel.includes('-low') ||
        effectiveModel.includes('-medium') ||
        effectiveModel.includes('-high') ||
        effectiveModel.includes('-xhigh') ||
        effectiveModel.includes('-lite') ||
        /\((low|medium|high)\)/i.test(effectiveModel);

      if (this.effort && !hasEmbeddedEffort && !isClaudeModel) {
        args.push('--effort', this.effort);
      }

      const proc = spawn(this.binaryPath, args, {
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: buildSafeChildEnv(
          { MCP_AGENT_ORCHESTRATOR_WORKER: '1' },
          { includeAgyVars: true },
        ),
      });

      let stdout = '';
      let stderr = '';
      let lineBuffer = '';
      let streamedText = '';
      let resolvedConversationId = conversationId;
      let totalInputTokens = 0;
      let totalOutputTokens = 0;
      let nativeToolCallsCount = 0;
      let nativeTurnsCount = 0;
      let finalResult: AgyCliResponse | null = null;
      let settled = false;
      let inactivityTimer: ReturnType<typeof setTimeout> | undefined;

      const cleanup = () => {
        if (inactivityTimer) clearTimeout(inactivityTimer);
        clearTimeout(maxTimer);
        options?.signal?.removeEventListener('abort', onAbort);
      };

      const failAndKill = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        killProcessTree(proc);
        reject(err);
      };

      const succeed = (res: AgyCliResponse) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(res);
      };

      const resetInactivityTimer = () => {
        if (settled) return;
        if (inactivityTimer) clearTimeout(inactivityTimer);
        inactivityTimer = setTimeout(() => {
          failAndKill(new Error(`agy execution timed out after ${inactivityTimeoutMs}ms of inactivity`));
        }, inactivityTimeoutMs);
        inactivityTimer.unref?.();
      };
      resetInactivityTimer();

      const maxTimer = setTimeout(() => {
        failAndKill(new Error(`agy execution exceeded maximum limit of ${maxTotalTimeoutMs}ms`));
      }, maxTotalTimeoutMs);
      maxTimer.unref?.();

      const onAbort = () => {
        failAndKill(new Error('agy execution aborted'));
      };
      options?.signal?.addEventListener('abort', onAbort, { once: true });

      const handleStreamLine = (rawLine: string) => {
        if (settled) return;
        const trimmed = rawLine.trim();
        if (!trimmed.startsWith('{')) return;

        try {
          const parsed = JSON.parse(trimmed) as Record<string, any>;

          if (parsed.event === 'init') {
            if (typeof parsed.conversation_id === 'string') {
              resolvedConversationId = parsed.conversation_id;
            }
            onProgress?.({
              type: 'init',
              conversationId: resolvedConversationId,
              model: parsed.init?.model || model,
            });
            return;
          }

          if (parsed.event === 'step_update' && parsed.step_update) {
            const su = parsed.step_update as Record<string, any>;
            if (typeof su.conversation_id === 'string') {
              resolvedConversationId = su.conversation_id;
            }

            if (su.step_type === 'agent_response') {
              if (typeof su.text_delta === 'string' && su.text_delta.length > 0) {
                streamedText += su.text_delta;
                onProgress?.({
                  type: 'text_delta',
                  stepIndex: su.step_index,
                  conversationId: resolvedConversationId,
                  textDelta: su.text_delta,
                  accumulatedText: streamedText,
                });
              }

              if (su.state === 'DONE') {
                nativeTurnsCount++;
                const u = su.usage || {};
                const stepIn = (u.input_tokens || 0) + (u.cache_read_tokens || 0);
                const stepOut = (u.output_tokens || 0) + (u.thinking_tokens || 0);
                totalInputTokens += stepIn;
                totalOutputTokens += stepOut;

                onProgress?.({
                  type: 'thinking',
                  stepIndex: su.step_index,
                  conversationId: resolvedConversationId,
                  durationSeconds: su.duration_seconds,
                  accumulatedText: streamedText,
                  usage: {
                    input_tokens: u.input_tokens || 0,
                    output_tokens: u.output_tokens || 0,
                    thinking_tokens: u.thinking_tokens || 0,
                    cache_read_tokens: u.cache_read_tokens || 0,
                    total_tokens: stepIn + stepOut,
                  },
                });
              }
            } else if (su.step_type === 'tool') {
              const toolName = su.tool_name || su.tool_info?.name || 'tool';
              const toolArgs = su.tool_info?.parameters || {};
              const violation = this.validateNativeToolExecution(toolName, toolArgs, options);
              if (violation) {
                logger.warn({ toolName, toolArgs, violation }, 'Blocked unauthorized native tool execution in agy');
                failAndKill(new Error(`Security policy violation: ${violation}`));
                return;
              }
              if (su.state === 'ACTIVE') {
                onProgress?.({
                  type: 'tool_start',
                  stepIndex: su.step_index,
                  conversationId: resolvedConversationId,
                  toolName,
                  toolArgs,
                });
              } else if (su.state === 'DONE') {
                nativeToolCallsCount++;
                onProgress?.({
                  type: 'tool_done',
                  stepIndex: su.step_index,
                  conversationId: resolvedConversationId,
                  toolName,
                  toolArgs,
                  toolOutput: typeof su.tool_info?.output === 'string' ? su.tool_info.output : undefined,
                  durationSeconds: su.duration_seconds,
                });
              }
            }
            return;
          }

          if (parsed.event === 'result' && parsed.result) {
            const resObj = parsed.result as Record<string, any>;
            if (typeof resObj.conversation_id === 'string') {
              resolvedConversationId = resObj.conversation_id;
            }
            const errStr =
              typeof resObj.error === 'string' && resObj.error.trim()
                ? resObj.error.trim()
                : undefined;
            finalResult = {
              conversation_id: resolvedConversationId,
              status: resObj.status || 'SUCCESS',
              response: typeof resObj.response === 'string' ? resObj.response : streamedText,
              error: errStr,
              usage: resObj.usage,
            };
            return;
          }

          if (typeof parsed.status === 'string' && ('response' in parsed || 'conversation_id' in parsed)) {
            finalResult = parsed as unknown as AgyCliResponse;
          }
        } catch {
          // Ignore partial or non-JSON lines
        }
      };

      proc.stdout.on('data', (chunk: Buffer) => {
        if (settled) return;
        resetInactivityTimer();
        const text = chunk.toString();
        if (stdout.length < MAX_STDOUT_BUFFER_CHARS) {
          stdout += text.slice(0, MAX_STDOUT_BUFFER_CHARS - stdout.length);
        }
        lineBuffer += text;

        let newlineIdx = lineBuffer.indexOf('\n');
        while (newlineIdx !== -1) {
          const line = lineBuffer.slice(0, newlineIdx);
          lineBuffer = lineBuffer.slice(newlineIdx + 1);
          handleStreamLine(line);
          if (settled) break;
          newlineIdx = lineBuffer.indexOf('\n');
        }
      });

      proc.stderr.on('data', (chunk: Buffer) => {
        if (settled) return;
        const text = chunk.toString();
        if (stderr.length < MAX_STDERR_BUFFER_CHARS) {
          stderr += text.slice(0, MAX_STDERR_BUFFER_CHARS - stderr.length);
        }
      });

      proc.on('close', (code) => {
        if (settled) return;

        if (lineBuffer.trim()) {
          handleStreamLine(lineBuffer);
          lineBuffer = '';
          if (settled) return;
        }

        if (code !== 0 && !finalResult) {
          const contextTail = stderr.trim() || streamedText.slice(-500) || stdout.slice(-500);
          failAndKill(new Error(`agy exited with code ${code}: ${contextTail}`));
          return;
        }

        if (finalResult) {
          const combinedIn = totalInputTokens || finalResult.usage?.input_tokens || 0;
          const combinedOut = totalOutputTokens || finalResult.usage?.output_tokens || 0;
          const resultStatus = finalResult.status || 'SUCCESS';
          const fallbackErr =
            finalResult.error ||
            (resultStatus !== 'SUCCESS' && !finalResult.response && stderr.trim() ? stderr.trim() : undefined);
          succeed({
            conversation_id: finalResult.conversation_id || resolvedConversationId,
            status: resultStatus,
            response: finalResult.response || streamedText,
            error: fallbackErr,
            usage: {
              input_tokens: combinedIn,
              output_tokens: combinedOut,
              total_tokens: combinedIn + combinedOut || finalResult.usage?.total_tokens || 0,
            },
            native_tool_calls_count: nativeToolCallsCount,
            native_turns_count: nativeTurnsCount,
          });
          return;
        }

        if (streamedText.trim()) {
          succeed({
            conversation_id: resolvedConversationId,
            status: 'SUCCESS',
            response: streamedText,
            usage: {
              input_tokens: totalInputTokens,
              output_tokens: totalOutputTokens,
              total_tokens: totalInputTokens + totalOutputTokens,
            },
            native_tool_calls_count: nativeToolCallsCount,
            native_turns_count: nativeTurnsCount,
          });
          return;
        }

        try {
          const firstBrace = stdout.indexOf('{');
          if (firstBrace === -1) {
            failAndKill(new Error(`Failed to parse agy JSON output: ${stdout}`));
            return;
          }
          const jsonStr = stdout.slice(firstBrace);
          const parsed = JSON.parse(jsonStr) as AgyCliResponse;
          succeed(parsed);
        } catch (err) {
          failAndKill(new Error(`JSON parse error on agy output: ${err} - raw: ${stdout}`));
        }
      });

      proc.on('error', (err) => {
        failAndKill(err);
      });
    });
  }
}
