import { createLogger } from '../utils/logger.js';

const logger = createLogger('inference:http');

const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504, 529]);

export interface FetchRetryOptions {
  timeoutMs?: number;
  maxRetries?: number;
  signal?: AbortSignal;
  label?: string;
}

export function normalizeBaseUrl(baseUrl: string, stripTrailingV1 = false): string {
  let cleaned = baseUrl.trim().replace(/\/+$/, '');
  if (stripTrailingV1) {
    cleaned = cleaned.replace(/\/v1$/i, '');
  }
  return cleaned;
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const seconds = Number(headerVal);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, 30_000);
  }
  const dateMs = Date.parse(headerVal);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, Math.min(dateMs - Date.now(), 30_000));
  }
  return null;
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Request aborted'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Request aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  opts: FetchRetryOptions = {},
): Promise<Response> {
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const maxRetries = opts.maxRetries ?? 2;
  const label = opts.label ?? 'HTTP request';

  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (opts.signal?.aborted) {
      throw new Error(`${label} aborted`);
    }

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combinedSignal = opts.signal
      ? AbortSignal.any([opts.signal, timeoutSignal])
      : timeoutSignal;

    try {
      const response = await fetch(url, {
        ...init,
        signal: combinedSignal,
      });

      if (RETRYABLE_STATUSES.has(response.status) && attempt < maxRetries) {
        const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
        const backoffMs = retryAfterMs ?? Math.min(500 * 2 ** attempt + Math.random() * 250, 15_000);
        await response.body?.cancel().catch(() => {});
        logger.warn(
          { label, status: response.status, attempt: attempt + 1, waitMs: Math.round(backoffMs) },
          'Transient provider HTTP error, retrying',
        );
        await sleepWithSignal(backoffMs, opts.signal);
        continue;
      }

      return response;
    } catch (err) {
      lastError = err;
      if (opts.signal?.aborted || attempt >= maxRetries) {
        throw err;
      }
      const backoffMs = Math.min(500 * 2 ** attempt + Math.random() * 250, 10_000);
      logger.warn(
        { label, attempt: attempt + 1, waitMs: Math.round(backoffMs), error: err instanceof Error ? err.message : String(err) },
        'Transient provider network error, retrying',
      );
      await sleepWithSignal(backoffMs, opts.signal);
    }
  }

  throw lastError instanceof Error ? lastError : new Error(`${label} failed`);
}
