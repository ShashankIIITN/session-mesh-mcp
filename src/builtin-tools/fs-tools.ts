import fs from 'node:fs/promises';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { SubagentTool, ToolContext, ToolResult } from './types.js';
import { createLogger } from '../utils/logger.js';
import { resolveCrossPlatformPath, validateWorkspacePath } from '../utils/path-utils.js';

const logger = createLogger('fs-tools');

const validatePath = validateWorkspacePath;

// Cap file reads/writes/listings so huge files or node_modules cannot blow up memory or SQLite
const MAX_READ_BYTES = 512 * 1024;
const MAX_WRITE_BYTES = 5 * 1024 * 1024;
const MAX_LIST_ENTRIES = 1000;

function isSamePath(a: string, b: string): boolean {
  const normA = path.normalize(a);
  const normB = path.normalize(b);
  if (process.platform === 'win32' || process.platform === 'darwin') {
    return normA.toLowerCase() === normB.toLowerCase();
  }
  return normA === normB;
}

export const fsTools: SubagentTool[] = [
  {
    name: 'fs_read',
    description: "Read a file's contents",
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
      },
      required: ['path'],
    },
    async execute(args: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
      try {
        if (typeof args.path !== 'string' || args.path.trim() === '') {
          return { success: false, output: '', error: 'path must be a non-empty string' };
        }
        const resolvedPath = validatePath(args.path, context.workspace_path);
        const stat = await fs.stat(resolvedPath);
        if (!stat.isFile()) {
          return { success: false, output: '', error: `Not a regular file: ${args.path}` };
        }
        if (stat.size > MAX_READ_BYTES) {
          const handle = await fs.open(resolvedPath, 'r');
          try {
            const buf = Buffer.alloc(MAX_READ_BYTES);
            const { bytesRead } = await handle.read(buf, 0, MAX_READ_BYTES, 0);
            const decoder = new StringDecoder('utf8');
            const cleanText = decoder.write(buf.subarray(0, bytesRead));
            return {
              success: true,
              output:
                cleanText +
                `\n\n[truncated: file is ${stat.size} bytes, showing first ${bytesRead} bytes]`,
            };
          } finally {
            await handle.close();
          }
        }
        const content = await fs.readFile(resolvedPath, 'utf8');
        return { success: true, output: content };
      } catch (error: unknown) {
        return { success: false, output: '', error: error instanceof Error ? error.message : String(error) };
      }
    },
  },
  {
    name: 'fs_write',
    description: 'Write content to a file',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        content: { type: 'string' },
      },
      required: ['path', 'content'],
    },
    async execute(args: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
      try {
        if (context.safety_mode === 'safe') {
          return { success: false, output: '', error: 'Blocked: fs_write is not allowed in safe mode.' };
        }
        if (typeof args.path !== 'string' || args.path.trim() === '') {
          return { success: false, output: '', error: 'path must be a non-empty string' };
        }
        if (typeof args.content !== 'string') {
          return { success: false, output: '', error: 'content must be a string' };
        }
        if (Buffer.byteLength(args.content, 'utf8') > MAX_WRITE_BYTES) {
          return {
            success: false,
            output: '',
            error: `content exceeds maximum allowed write size of ${MAX_WRITE_BYTES} bytes`,
          };
        }
        if (context.safety_mode === 'semi-autonomous') {
          logger.warn(`Agent ${context.agent_id} in job ${context.job_id} is executing fs_write on ${args.path}`);
        }
        const resolvedPath = validatePath(args.path, context.workspace_path);

        await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
        await fs.writeFile(resolvedPath, args.content, 'utf8');
        return { success: true, output: 'File written successfully.' };
      } catch (error: unknown) {
        return { success: false, output: '', error: error instanceof Error ? error.message : String(error) };
      }
    },
  },
  {
    name: 'fs_list',
    description: 'List directory contents',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        recursive: { type: 'boolean' },
      },
      required: ['path'],
    },
    async execute(args: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
      try {
        if (typeof args.path !== 'string' || args.path.trim() === '') {
          return { success: false, output: '', error: 'path must be a non-empty string' };
        }
        if (args.recursive !== undefined && typeof args.recursive !== 'boolean') {
          return { success: false, output: '', error: 'recursive must be a boolean' };
        }
        const recursive = args.recursive === true;
        const resolvedPath = validatePath(args.path, context.workspace_path);

        const entries = await fs.readdir(resolvedPath, { recursive, withFileTypes: true });
        const lines: string[] = [];
        let truncated = false;

        for (const entry of entries) {
          const parent = entry.parentPath ?? (entry as unknown as { path?: string }).path ?? resolvedPath;
          const relPath = path.relative(resolvedPath, path.join(parent, entry.name));
          if (recursive && (relPath.startsWith('.git' + path.sep) || relPath === '.git' || relPath.startsWith('node_modules' + path.sep) || relPath === 'node_modules')) {
            continue;
          }
          const tag = entry.isSymbolicLink() ? '[LINK]' : entry.isDirectory() ? '[DIR]' : '[FILE]';
          lines.push(`${tag} ${relPath}`);
          if (lines.length >= MAX_LIST_ENTRIES) {
            truncated = true;
            break;
          }
        }

        const output =
          lines.length === 0
            ? 'Empty directory'
            : truncated
              ? `${lines.join('\n')}\n\n[truncated: showing first ${MAX_LIST_ENTRIES} entries]`
              : lines.join('\n');

        return { success: true, output };
      } catch (error: unknown) {
        return { success: false, output: '', error: error instanceof Error ? error.message : String(error) };
      }
    },
  },
  {
    name: 'fs_delete',
    description: 'Delete a file or directory',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
      },
      required: ['path'],
    },
    async execute(args: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
      try {
        if (context.safety_mode === 'safe') {
          return { success: false, output: '', error: 'Blocked: fs_delete is not allowed in safe mode.' };
        }
        if (typeof args.path !== 'string' || args.path.trim() === '') {
          return { success: false, output: '', error: 'path must be a non-empty string' };
        }
        if (context.safety_mode === 'semi-autonomous') {
          logger.warn(`Agent ${context.agent_id} in job ${context.job_id} is executing fs_delete on ${args.path}`);
        }
        const resolvedWorkspace = resolveCrossPlatformPath(context.workspace_path);
        const resolvedPath = validatePath(args.path, context.workspace_path);
        if (isSamePath(resolvedPath, resolvedWorkspace)) {
          return {
            success: false,
            output: '',
            error: 'Blocked: cannot delete the workspace root directory itself.',
          };
        }

        await fs.rm(resolvedPath, { recursive: true, force: true });
        return { success: true, output: 'Deleted successfully.' };
      } catch (error: unknown) {
        return { success: false, output: '', error: error instanceof Error ? error.message : String(error) };
      }
    },
  },
];
