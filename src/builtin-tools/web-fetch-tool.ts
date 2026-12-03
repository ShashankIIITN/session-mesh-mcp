import http from 'node:http';
import https from 'node:https';
import type { LookupOneOptions } from 'node:dns';
import type { SubagentTool, ToolContext, ToolResult } from './types.js';
import { resolveAndAssertSafeUrl, type SafeResolvedUrl } from '../utils/url-guard.js';

const MAX_REDIRECTS = 5;
const MAX_RESPONSE_BYTES = 1_000_000;
const TOTAL_FETCH_TIMEOUT_MS = 30_000;

const SENSITIVE_HEADERS = new Set(['authorization', 'cookie', 'proxy-authorization']);

function stripSensitiveHeaders(headers: Record<string, string>): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (!SENSITIVE_HEADERS.has(k.toLowerCase())) {
      cleaned[k] = v;
    }
  }
  return cleaned;
}

function pinnedRequest(
  resolved: SafeResolvedUrl,
  method: string,
  headers: Record<string, string>,
  body: string | undefined,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ status: number; statusText: string; headers: http.IncomingHttpHeaders; text: string }> {
  return new Promise((resolve, reject) => {
    const isHttps = resolved.url.protocol === 'https:';
    const transport = isHttps ? https : http;
    const host = resolved.url.hostname.replace(/^\[|\]$/g, '');

    // Pin the exact DNS-validated IP address to prevent DNS rebinding (TOCTOU)
    const pinnedLookup = (
      _hostname: string,
      opts: LookupOneOptions | ((err: NodeJS.ErrnoException | null, address: string, family: number) => void),
      cb?: (err: NodeJS.ErrnoException | null, address: string, family: number) => void,
    ) => {
      const callback = typeof opts === 'function' ? opts : cb!;
      if (typeof opts === 'object' && (opts as { all?: boolean }).all) {
        (callback as unknown as (err: null, addrs: Array<{ address: string; family: number }>) => void)(null, [
          { address: resolved.address, family: resolved.family },
        ]);
      } else {
        callback(null, resolved.address, resolved.family);
      }
    };

    const reqHeaders: Record<string, string> = {
      'Accept-Encoding': 'identity',
      ...headers,
    };

    if (body !== undefined && !Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-length')) {
      reqHeaders['Content-Length'] = String(Buffer.byteLength(body, 'utf8'));
    }

    let settled = false;
    const finishErr = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    };

    const req = transport.request(
      resolved.url,
      {
        method,
        headers: reqHeaders,
        lookup: pinnedLookup as unknown as typeof import('node:dns').lookup,
        ...(isHttps ? { servername: host } : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const statusText = res.statusMessage ?? '';

        // On redirects, drain/destroy body immediately without buffering
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          resolve({ status, statusText, headers: res.headers, text: '' });
          return;
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;
        let truncated = false;

        res.on('data', (chunk: Buffer) => {
          if (totalBytes + chunk.length > MAX_RESPONSE_BYTES) {
            const remaining = MAX_RESPONSE_BYTES - totalBytes;
            if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
            totalBytes = MAX_RESPONSE_BYTES;
            truncated = true;
            res.destroy();
            return;
          }
          chunks.push(chunk);
          totalBytes += chunk.length;
        });

        res.on('end', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          let text = Buffer.concat(chunks).toString('utf8');
          if (truncated) {
            text += `\n\n[truncated: response exceeded ${MAX_RESPONSE_BYTES} bytes]`;
          }
          resolve({ status, statusText, headers: res.headers, text });
        });

        res.on('close', () => {
          if (settled) return;
          if (truncated) {
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            const text =
              Buffer.concat(chunks).toString('utf8') +
              `\n\n[truncated: response exceeded ${MAX_RESPONSE_BYTES} bytes]`;
            resolve({ status, statusText, headers: res.headers, text });
          }
        });

        res.on('error', (err) => finishErr(err));
      },
    );

    const onAbort = () => {
      req.destroy(new Error('Fetch aborted'));
    };

    const timer = setTimeout(() => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    }, Math.max(1, timeoutMs));
    timer.unref?.();

    if (signal) {
      if (signal.aborted) {
        req.destroy(new Error('Fetch aborted'));
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    req.on('error', (err) => finishErr(err));
    if (body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

export const webFetchTool: SubagentTool = {
  name: 'web_fetch',
  description: 'Fetch content from a public http(s) URL (private/internal addresses are blocked)',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string' },
      method: { type: 'string' },
      headers: { type: 'object' },
      body: { type: 'string' },
    },
    required: ['url'],
  },
  async execute(args: Record<string, unknown>, context: ToolContext): Promise<ToolResult> {
    try {
      if (typeof args.url !== 'string' || args.url.trim() === '') {
        return { success: false, output: '', error: 'url must be a non-empty string' };
      }
      if (args.method !== undefined && typeof args.method !== 'string') {
        return { success: false, output: '', error: 'method must be a string' };
      }
      if (args.body !== undefined && typeof args.body !== 'string') {
        return { success: false, output: '', error: 'body must be a string' };
      }

      let currentUrl = args.url;
      let method = (args.method ?? 'GET').toUpperCase();
      let body = args.body;

      let headers: Record<string, string> = {};
      if (args.headers !== undefined) {
        if (typeof args.headers !== 'object' || args.headers === null || Array.isArray(args.headers)) {
          return { success: false, output: '', error: 'headers must be an object' };
        }
        for (const [k, v] of Object.entries(args.headers as Record<string, unknown>)) {
          if (typeof v === 'string') headers[k] = v;
        }
      }

      if (context.safety_mode === 'safe' && method !== 'GET' && method !== 'HEAD') {
        return { success: false, output: '', error: 'Blocked: only GET is allowed in safe mode.' };
      }

      const deadline = Date.now() + TOTAL_FETCH_TIMEOUT_MS;
      let response:
        | { status: number; statusText: string; headers: http.IncomingHttpHeaders; text: string }
        | undefined;

      // Follow redirects manually so every hop is re-validated against the SSRF guard
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) {
          throw new Error(`Fetch timed out after ${TOTAL_FETCH_TIMEOUT_MS}ms`);
        }

        const safeResolved = await resolveAndAssertSafeUrl(currentUrl);
        response = await pinnedRequest(safeResolved, method, headers, body, remainingMs, context.signal);

        const rawLocation = response.headers.location;
        const location = Array.isArray(rawLocation) ? rawLocation[0] : rawLocation;
        if (response.status >= 300 && response.status < 400 && location) {
          if (hop === MAX_REDIRECTS) throw new Error('Too many redirects');
          const nextUrl = new URL(location, safeResolved.url);
          if (
            nextUrl.origin !== safeResolved.url.origin ||
            (safeResolved.url.protocol === 'https:' && nextUrl.protocol === 'http:')
          ) {
            headers = stripSensitiveHeaders(headers);
          }
          currentUrl = nextUrl.toString();
          if (
            (response.status === 303 && method !== 'HEAD') ||
            ((response.status === 301 || response.status === 302) && method === 'POST')
          ) {
            method = 'GET';
            body = undefined;
          }
          continue;
        }
        break;
      }

      if (!response) throw new Error('No response received');

      const output = `Status: ${response.status} ${response.statusText}\n\n${response.text}`;
      if (response.status < 200 || response.status >= 300) {
        return { success: false, output, error: `HTTP Error ${response.status}` };
      }

      return { success: true, output };
    } catch (error: unknown) {
      return { success: false, output: '', error: error instanceof Error ? error.message : String(error) };
    }
  },
};
