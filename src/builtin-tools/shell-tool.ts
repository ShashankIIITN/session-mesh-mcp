import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import type { SubagentTool, ToolContext, ToolResult } from './types.js';
import { createLogger } from '../utils/logger.js';
import { validateWorkspacePath, resolveCrossPlatformPath } from '../utils/path-utils.js';
import { findDangerousCommand } from '../utils/command-guard.js';
import { buildSafeChildEnv } from '../utils/env-guard.js';

const logger = createLogger('shell-tool');

const validatePath = validateWorkspacePath;
const MAX_OUTPUT_BYTES = 512 * 1024;

function killProcessTree(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
}

export const shellTool: SubagentTool = {
  name: 'shell_exec',
  description: 'Execute a shell command',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string' },
      cwd: { type: 'string' },
      timeout: { type: 'number' },
    },
    required: ['command'],
  },
  async execute(args: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    try {
      if (context.safety_mode === 'safe') {
        return { success: false, output: '', error: 'Blocked: shell_exec is completely blocked in safe mode.' };
      }

      if (typeof args.command !== 'string' || args.command.trim() === '') {
        return { success: false, output: '', error: 'command must be a non-empty string' };
      }
      const command = args.command;

      if (args.cwd !== undefined && typeof args.cwd !== 'string') {
        return { success: false, output: '', error: 'cwd must be a string' };
      }

      if (context.safety_mode !== 'autonomous') {
        const danger = findDangerousCommand(command);
        if (danger) {
          logger.warn(`Blocked dangerous command from agent ${context.agent_id} (${danger}): ${command}`);
          return {
            success: false,
            output: '',
            error: `Blocked: command matches a dangerous pattern (${danger}). Use autonomous mode if this is intended.`,
          };
        }
      }

      if (context.safety_mode === 'semi-autonomous') {
        logger.warn(`Agent ${context.agent_id} in job ${context.job_id} is executing shell command: ${command}`);
      }

      let cwd = resolveCrossPlatformPath(context.workspace_path);
      if (typeof args.cwd === 'string' && args.cwd.trim() !== '') {
        cwd = validatePath(args.cwd, context.workspace_path);
      }

      const rawTimeout = Number(args.timeout);
      const timeoutMs =
        Number.isFinite(rawTimeout) && rawTimeout > 0
          ? Math.min(rawTimeout, 300_000)
          : 30_000;

      if (context.signal?.aborted) {
        return { success: false, output: '', error: 'Aborted before command execution' };
      }

      return await new Promise<ToolResult>((resolve) => {
        const child = spawn(command, {
          cwd,
          shell: true,
          env: buildSafeChildEnv(),
          windowsHide: true,
          detached: process.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
        });

        let stdoutChunks: Buffer[] = [];
        let stderrChunks: Buffer[] = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let stdoutTruncated = false;
        let stderrTruncated = false;
        let settled = false;
        let timedOut = false;
        let aborted = false;

        const appendChunk = (
          chunks: Buffer[],
          currentBytes: number,
          chunk: Buffer,
        ): { bytes: number; truncated: boolean } => {
          if (currentBytes >= MAX_OUTPUT_BYTES) {
            return { bytes: currentBytes, truncated: true };
          }
          const remaining = MAX_OUTPUT_BYTES - currentBytes;
          if (chunk.length > remaining) {
            chunks.push(chunk.subarray(0, remaining));
            return { bytes: MAX_OUTPUT_BYTES, truncated: true };
          }
          chunks.push(chunk);
          return { bytes: currentBytes + chunk.length, truncated: false };
        };

        child.stdout?.on('data', (chunk: Buffer) => {
          const res = appendChunk(stdoutChunks, stdoutBytes, chunk);
          stdoutBytes = res.bytes;
          if (res.truncated) stdoutTruncated = true;
        });

        child.stderr?.on('data', (chunk: Buffer) => {
          const res = appendChunk(stderrChunks, stderrBytes, chunk);
          stderrBytes = res.bytes;
          if (res.truncated) stderrTruncated = true;
        });

        const cleanup = () => {
          clearTimeout(timer);
          if (context.signal) {
            context.signal.removeEventListener('abort', onAbort);
          }
        };

        const onAbort = () => {
          if (settled) return;
          aborted = true;
          killProcessTree(child);
        };

        const timer = setTimeout(() => {
          if (settled) return;
          timedOut = true;
          killProcessTree(child);
        }, timeoutMs);
        timer.unref?.();

        if (context.signal) {
          context.signal.addEventListener('abort', onAbort, { once: true });
        }

        child.on('error', (err) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve({ success: false, output: '', error: err.message });
        });

        child.on('close', (code) => {
          if (settled) return;
          settled = true;
          cleanup();

          let stdoutText = Buffer.concat(stdoutChunks).toString('utf8');
          let stderrText = Buffer.concat(stderrChunks).toString('utf8');
          stdoutChunks = [];
          stderrChunks = [];

          if (stdoutTruncated) stdoutText += `\n[stdout truncated at ${MAX_OUTPUT_BYTES} bytes]`;
          if (stderrTruncated) stderrText += `\n[stderr truncated at ${MAX_OUTPUT_BYTES} bytes]`;

          if (timedOut) {
            resolve({
              success: false,
              output: stdoutText,
              error: `Command timed out after ${timeoutMs}ms${stderrText ? `\n${stderrText}` : ''}`,
            });
            return;
          }
          if (aborted) {
            resolve({
              success: false,
              output: stdoutText,
              error: 'Command aborted',
            });
            return;
          }
          if (code !== 0) {
            resolve({
              success: false,
              output: stdoutText,
              error: stderrText.trim() || `Command exited with code ${code ?? 'unknown'}`,
            });
            return;
          }

          const combined =
            stdoutText.trim() && stderrText.trim()
              ? `${stdoutText.trimEnd()}\n\n[stderr]\n${stderrText}`
              : stdoutText.trim()
                ? stdoutText
                : stderrText.trim()
                  ? stderrText
                  : 'Command completed successfully';

          resolve({ success: true, output: combined });
        });
      });
    } catch (error: unknown) {
      return {
        success: false,
        output: '',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  },
};
