import path from 'node:path';
import { createLogger } from '../utils/logger.js';
import { expandHome, isPathInside } from '../utils/path-utils.js';
import type { SecurityConfig, SafetyMode } from '../config/schema.js';

const logger = createLogger('policy-engine');

const SAFETY_RANK: Record<SafetyMode, number> = {
  safe: 0,
  'semi-autonomous': 1,
  autonomous: 2,
};

export class PolicyEngine {
  private readonly resolvedAllowedWorkspaces: string[];

  constructor(
    private securityConfig: SecurityConfig,
    private basePath?: string,
  ) {
    this.resolvedAllowedWorkspaces = securityConfig.allowed_workspaces.map((ws) => {
      // Preserve Windows drive-letter roots (e.g. "C:/", "D:/") verbatim so
      // isPathInside's Unix guard continues to ignore them on POSIX.
      if (process.platform !== 'win32' && /^[a-zA-Z]:[/\\]?$/.test(ws.trim())) {
        return ws;
      }
      const expanded = expandHome(ws);
      if (path.isAbsolute(expanded) || !basePath) {
        return expanded;
      }
      return path.resolve(basePath, expanded);
    });
  }

  /**
   * Check if a given path is within the allowed workspaces.
   * Works on Linux, macOS and Windows (supports `~`, symlinks, and ignores
   * Windows drive-letter entries like "D:/" when running on Unix).
   */
  isPathAllowed(targetPath: string): boolean {
    const expandedTarget = expandHome(targetPath);
    const resolvedTarget =
      path.isAbsolute(expandedTarget) || !this.basePath
        ? expandedTarget
        : path.resolve(this.basePath, expandedTarget);

    return this.resolvedAllowedWorkspaces.some((ws) => isPathInside(resolvedTarget, ws));
  }

  /**
   * Get the effective safety mode.
   * Unless `allow_safety_escalation` is explicitly enabled in config, callers
   * may only restrict safety mode (e.g. semi-autonomous -> safe) and cannot
   * escalate above `default_safety_mode`.
   */
  getEffectiveSafetyMode(override?: SafetyMode): SafetyMode {
    const base = this.securityConfig.default_safety_mode;
    if (!override) return base;
    if (
      !this.securityConfig.allow_safety_escalation &&
      SAFETY_RANK[override] > SAFETY_RANK[base]
    ) {
      throw new Error(
        `Safety escalation blocked: requested "${override}" exceeds configured default_safety_mode "${base}".`,
      );
    }
    return override;
  }

  /**
   * Validate a workspace path. Throws if not allowed.
   */
  validateWorkspace(workspacePath: string): void {
    if (!this.isPathAllowed(workspacePath)) {
      throw new Error(
        `Workspace path "${workspacePath}" is not in allowed workspaces: ${this.securityConfig.allowed_workspaces.join(', ')}`,
      );
    }
    logger.debug({ path: workspacePath }, 'Workspace path validated');
  }
}
