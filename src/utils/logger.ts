import pino from 'pino';

const VALID_LOG_LEVELS = new Set(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent']);
const envLevel = (process.env.LOG_LEVEL || 'info').toLowerCase();
const level = VALID_LOG_LEVELS.has(envLevel) ? envLevel : 'info';

// One shared logger writing synchronously to stderr (fd 2).
// - stderr keeps stdout clean for the MCP stdio transport (in every NODE_ENV)
// - a single destination avoids spawning a transport worker (and an `exit`
//   listener) per module, which triggered MaxListenersExceededWarning.
const base = pino(
  {
    level,
    redact: {
      paths: [
        'authorization',
        'Authorization',
        'apiKey',
        'api_key',
        'token',
        'secret',
        'password',
        'cookie',
        '*.authorization',
        '*.Authorization',
        '*.apiKey',
        '*.api_key',
        '*.token',
        '*.secret',
        '*.password',
        '*.cookie',
        '*.*.authorization',
        '*.*.Authorization',
        '*.*.apiKey',
        '*.*.api_key',
        '*.*.token',
        '*.*.secret',
        '*.*.password',
        '*.*.cookie',
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-dashboard-token"]',
      ],
      censor: '[REDACTED]',
    },
  },
  pino.destination({ dest: 2, sync: true }),
);

export function createLogger(name: string) {
  return base.child({ name });
}
