import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const MAX_SYMLINK_HOPS = 40;
const WINDOWS_RESERVED_DEVICE_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * Expand leading `~` or `~/...` to the user's home directory across Linux, macOS, and Windows.
 */
export function expandHome(filepath: string): string {
  if (filepath === '~') {
    return homedir();
  }
  if (filepath.startsWith('~/') || filepath.startsWith('~\\')) {
    return path.join(homedir(), filepath.slice(2));
  }
  return filepath;
}

function assertSafePathSyntax(targetPath: string): void {
  if (typeof targetPath !== 'string') {
    throw new Error('Path must be a string');
  }
  if (targetPath.includes('\0')) {
    throw new Error('Path contains null byte');
  }
  const trimmed = targetPath.trim();
  // Block Windows UNC paths (\\host\share, //host/share) and Win32 device namespaces (\\.\, \\?\)
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) {
    throw new Error(`Blocked UNC or device path: ${targetPath}`);
  }

  if (process.platform === 'win32') {
    // Reject NTFS Alternate Data Streams (`:` outside leading drive letter like `C:`)
    const withoutDrive = /^[a-zA-Z]:/.test(trimmed) ? trimmed.slice(2) : trimmed;
    if (withoutDrive.includes(':')) {
      throw new Error(`Blocked NTFS alternate data stream syntax in path: ${targetPath}`);
    }
    const segments = trimmed.split(/[\\/]+/).filter(Boolean);
    for (const seg of segments) {
      if (WINDOWS_RESERVED_DEVICE_RE.test(seg)) {
        throw new Error(`Blocked reserved Windows device name in path: ${targetPath}`);
      }
    }
  }
}

function isLexicalPathInside(resolvedTarget: string, resolvedRoot: string): boolean {
  let targetNorm = path.normalize(resolvedTarget);
  let rootNorm = path.normalize(resolvedRoot);

  if (process.platform === 'win32' || process.platform === 'darwin') {
    targetNorm = targetNorm.toLowerCase();
    rootNorm = rootNorm.toLowerCase();
  }

  const rel = path.relative(rootNorm, targetNorm);
  if (rel === '') return true;
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

/**
 * Resolve symlinks component-by-component (including dangling symlinks whose
 * targets do not yet exist) so a symlink pointing outside the workspace cannot
 * disguise an external write as a local path.
 */
function resolveSymlinksSafely(absPath: string): string {
  const parsed = path.parse(absPath);
  let current = parsed.root;
  const pending = absPath.slice(parsed.root.length).split(/[\\/]+/).filter(Boolean);
  let hops = 0;

  while (pending.length > 0) {
    const seg = pending.shift()!;
    if (seg === '.') continue;
    if (seg === '..') {
      current = path.dirname(current);
      continue;
    }

    const candidate = path.join(current, seg);
    let st;
    try {
      st = lstatSync(candidate);
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return path.resolve(current, seg, ...pending);
      }
      throw err;
    }

    if (st.isSymbolicLink()) {
      hops++;
      if (hops > MAX_SYMLINK_HOPS) {
        throw new Error(`Too many levels of symbolic links (ELOOP) resolving ${absPath}`);
      }
      const linkTarget = readlinkSync(candidate);
      const resolvedLink = path.isAbsolute(linkTarget)
        ? path.normalize(linkTarget)
        : path.resolve(current, linkTarget);
      const linkParsed = path.parse(resolvedLink);
      current = linkParsed.root;
      const linkSegs = resolvedLink.slice(linkParsed.root.length).split(/[\\/]+/).filter(Boolean);
      pending.unshift(...linkSegs);
      continue;
    }

    current = candidate;
  }

  try {
    return realpathSync(current);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return current;
    }
    throw err;
  }
}

/**
 * Resolve a target path against an optional base path, expanding `~` and resolving symlinks
 * (including dangling symlinks) when present on disk.
 */
export function resolveCrossPlatformPath(targetPath: string, basePath?: string): string {
  const expandedTarget = expandHome(targetPath);
  const resolved = basePath
    ? path.resolve(expandHome(basePath), expandedTarget)
    : path.resolve(expandedTarget);

  return resolveSymlinksSafely(resolved);
}

/**
 * Safely check whether `targetPath` is inside `rootPath` across Linux, macOS, and Windows.
 * Prevents sibling prefix bypasses (e.g. `/work-secret` matching `/work`) and handles
 * case-insensitive filesystems on Windows and macOS.
 */
export function isPathInside(targetPath: string, rootPath: string): boolean {
  // Ignore Windows drive-letter roots (like "C:/" or "D:/") when running on Linux/macOS
  if (process.platform !== 'win32' && /^[a-zA-Z]:[/\\]?$/.test(rootPath.trim())) {
    return false;
  }

  assertSafePathSyntax(targetPath);

  let resolvedTarget = resolveCrossPlatformPath(targetPath);
  let resolvedRoot = resolveCrossPlatformPath(rootPath);

  if (process.platform === 'win32' || process.platform === 'darwin') {
    resolvedTarget = resolvedTarget.toLowerCase();
    resolvedRoot = resolvedRoot.toLowerCase();
  }

  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel === '') return true;

  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

/**
 * Validate that `targetPath` (resolved relative to `workspacePath`) stays within `workspacePath`.
 * Returns the resolved absolute path or throws an Error.
 */
export function validateWorkspacePath(targetPath: string, workspacePath: string): string {
  assertSafePathSyntax(targetPath);

  const expandedWorkspace = expandHome(workspacePath);
  const expandedTarget = expandHome(targetPath);

  // Lexical pre-check BEFORE touching the filesystem prevents UNC/external path probing
  const lexicalWorkspace = path.resolve(expandedWorkspace);
  const lexicalTarget = path.resolve(lexicalWorkspace, expandedTarget);
  if (!isLexicalPathInside(lexicalTarget, lexicalWorkspace)) {
    throw new Error(`Path ${targetPath} is outside of workspace ${workspacePath}`);
  }

  const resolvedWorkspace = resolveCrossPlatformPath(workspacePath);
  const resolvedTarget = resolveCrossPlatformPath(targetPath, resolvedWorkspace);

  if (!isPathInside(resolvedTarget, resolvedWorkspace)) {
    throw new Error(`Path ${targetPath} is outside of workspace ${workspacePath}`);
  }
  return resolvedTarget;
}
