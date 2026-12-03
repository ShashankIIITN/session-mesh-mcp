/**
 * Builds a minimal, allowlisted child-process environment so spawned shells,
 * CLI providers, and MCP gateways do not inherit orchestrator secrets such as
 * API keys, dashboard tokens, or cloud credentials.
 */

const SAFE_BASE_ENV_KEYS = [
  'PATH',
  'Path',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'LOCALAPPDATA',
  'APPDATA',
  'XDG_CONFIG_HOME',
  'XDG_CACHE_HOME',
  'XDG_DATA_HOME',
  'XDG_RUNTIME_DIR',
  'TEMP',
  'TMP',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'COLORTERM',
  'SHELL',
  'ComSpec',
  'SystemRoot',
  'WINDIR',
  'PATHEXT',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'CommonProgramFiles',
  'ProgramData',
  'OS',
  'PROCESSOR_ARCHITECTURE',
  'NODE_ENV',
  'NO_COLOR',
  'FORCE_COLOR',
] as const;

const SECRET_KEY_PATTERN = /(?:_KEY|_TOKEN|_SECRET|_PASSWORD|_CREDENTIAL|APIKEY|AUTH|COOKIE|PRIVATE_KEY)$/i;

export function buildSafeChildEnv(
  extraEnv?: Record<string, string | undefined>,
  options?: { includeAgyVars?: boolean },
): Record<string, string> {
  const safeEnv: Record<string, string> = {};

  for (const key of SAFE_BASE_ENV_KEYS) {
    const val = process.env[key];
    if (typeof val === 'string') {
      safeEnv[key] = val;
    }
  }

  if (options?.includeAgyVars) {
    for (const [key, val] of Object.entries(process.env)) {
      if (key.startsWith('AGY_') && typeof val === 'string' && !SECRET_KEY_PATTERN.test(key)) {
        safeEnv[key] = val;
      }
    }
  }

  if (extraEnv) {
    for (const [key, val] of Object.entries(extraEnv)) {
      if (typeof val === 'string') {
        safeEnv[key] = val;
      }
    }
  }

  return safeEnv;
}
