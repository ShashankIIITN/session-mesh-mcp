/**
 * Best-effort guard against obviously destructive shell commands.
 *
 * IMPORTANT: this is a safety net for non-autonomous modes, NOT a sandbox.
 * A determined model can bypass pattern matching. For real isolation run the
 * orchestrator in a container/VM, or use `safe` mode (which blocks shell_exec).
 */

const DANGEROUS_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /\brm\s+(-[a-z]*[rf][a-z]*\s+|--(?:recursive|force)\s+)+(\/\*?|~\/?\*?|\*|\$HOME\/?\*?|\/(?:etc|usr|bin|sbin|lib|var|boot|dev|proc|sys)\b|\.\.\/\*)/i,
    reason: 'recursive delete of root/home/system path',
  },
  { pattern: /\brm\s+.*--no-preserve-root/i, reason: 'rm --no-preserve-root' },
  { pattern: /\b(del|erase)\s+(?:\/[a-z]\s*)*[a-z]:\\?\*?(\s|$)/i, reason: 'drive-wide delete' },
  { pattern: /\b(rd|rmdir)\s+(?:\/[sq]\s*)*[a-z]:\\(\s|$)/i, reason: 'recursive directory removal at drive root' },
  { pattern: /\bRemove-Item\b(?=.*-Recurse)(?=.*(?:-Force|\*|[a-z]:\\|~))/i, reason: 'PowerShell recursive forced deletion' },
  { pattern: /\b(format|Clear-Disk|Format-Volume)\b[^|;&\n]*([a-z]:|-Number|\bDisk)/i, reason: 'disk format/wipe' },
  { pattern: /\b(diskpart|bcdedit)\b/i, reason: 'disk/boot configuration modification' },
  { pattern: /\breg\s+delete\b/i, reason: 'Windows registry deletion' },
  { pattern: /\bmkfs(\.\w+)?\b/i, reason: 'filesystem creation' },
  { pattern: /\bdd\s+[^|;&\n]*\bof=\/dev\//i, reason: 'raw device write' },
  { pattern: />\s*\/dev\/(sd|nvme|disk|hd)\w*/i, reason: 'raw device write' },
  { pattern: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, reason: 'fork bomb' },
  {
    pattern: /\b(curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^|;&\n]*\|\s*(sudo\s+)?(sh|bash|zsh|pwsh|powershell|iex|Invoke-Expression)\b/i,
    reason: 'piping downloaded content into a shell',
  },
  {
    pattern: /\b(iex|Invoke-Expression)\s*\([^)]*\b(irm|iwr|Invoke-RestMethod|Invoke-WebRequest)\b/i,
    reason: 'executing downloaded PowerShell script',
  },
  {
    pattern: /\b(bash|sh|zsh)\s+<\s*\(\s*(curl|wget)\b/i,
    reason: 'process substitution executing remote script',
  },
  {
    pattern: /\b(powershell|pwsh)\b[^|;&\n]*\s-(?:e|enc|encodedcommand)\b/i,
    reason: 'encoded PowerShell command',
  },
  { pattern: /\b(shutdown|reboot|halt|poweroff|Stop-Computer|Restart-Computer)\b/i, reason: 'system shutdown/reboot' },
  { pattern: /\bchmod\s+(-R\s+)?[0-7]*(?:777|000)\s+\//i, reason: 'recursive unsafe permissions on root' },
  { pattern: /\bchown\s+-R\s+[^|;&\n]+\s+\/(\s|$)/i, reason: 'recursive ownership change on root' },
  { pattern: /\bgit\s+push\b[^|;&\n]*(?:\s--force\b|\s-f\b)/i, reason: 'git force push' },
  { pattern: /\bgit\s+reset\s+--hard\b/i, reason: 'git hard reset' },
  { pattern: /\bgit\s+clean\b[^|;&\n]*-[a-z]*f[a-z]*d/i, reason: 'git force clean directories' },
];

function normalizeForInspection(command: string): string {
  // Collapse caret escapes (cmd.exe) and paired empty/simple quotes used to split keywords (e.g. r^m or r""m)
  return command
    .replace(/\^([a-zA-Z0-9_-])/g, '$1')
    .replace(/\\([a-zA-Z0-9_-])/g, '$1')
    .replace(/""|''/g, '');
}

/**
 * Returns a human-readable reason if the command matches a dangerous pattern,
 * otherwise null.
 */
export function findDangerousCommand(command: string): string | null {
  const candidates = [command, normalizeForInspection(command)];
  for (const candidate of candidates) {
    for (const { pattern, reason } of DANGEROUS_PATTERNS) {
      if (pattern.test(candidate)) return reason;
    }
  }
  return null;
}
