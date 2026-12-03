import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createLogger } from '../utils/logger.js';
import type { StorageAdapter } from '../storage/types.js';
import type { OrchestratorConfig } from '../config/schema.js';
import { sanitizeConfigForExport } from '../config/loader.js';
import type { AgentPool } from '../agents/agent-pool.js';
import type { SessionManager } from '../sessions/session-manager.js';
import { renderDashboardHtml } from './ui.js';
import { eventBus, type DashboardEvent } from './events.js';

const logger = createLogger('dashboard-server');

const MAX_SSE_CLIENTS = 50;
const SSE_HEARTBEAT_MS = 25_000;
const MAX_SSE_BACKPRESSURE_BYTES = 1024 * 1024;
const MAX_JSON_BODY_BYTES = 1024 * 1024;

class HttpBodyError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

function constantTimeEquals(a: string, b: string): boolean {
  const hashA = createHash('sha256').update(a).digest();
  const hashB = createHash('sha256').update(b).digest();
  return timingSafeEqual(hashA, hashB);
}

function decodeRouteParam(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export class DashboardServer {
  private server: Server | null = null;
  private sseClients = new Set<ServerResponse>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private listeningPort: number;
  private eventListenerAttached = false;

  private readonly onEvent = (ev: DashboardEvent): void => {
    this.broadcastSse(ev);
  };

  constructor(
    private port: number,
    private storage: StorageAdapter,
    private config: OrchestratorConfig,
    private agentPool: AgentPool,
    private sessionManager?: SessionManager,
  ) {
    this.listeningPort = port;
  }

  getPort(): number {
    return this.listeningPort;
  }

  async start(options?: { throwOnError?: boolean }): Promise<boolean> {
    if (this.server) return true;

    if (!this.eventListenerAttached) {
      eventBus.on('event', this.onEvent);
      this.eventListenerAttached = true;
    }

    return new Promise((resolve, reject) => {
      const server = createServer((req, res) => {
        this.handleRequest(req, res).catch((err) => {
          logger.error({ error: err }, 'Unhandled error in dashboard server');
          if (!res.headersSent) {
            this.sendJson(res, 500, { error: 'Internal server error' });
          }
        });
      });

      server.requestTimeout = 30_000;
      server.headersTimeout = 10_000;
      this.server = server;

      let settled = false;
      server.on('error', (err: NodeJS.ErrnoException) => {
        if (this.server === server) {
          this.server = null;
        }
        if (this.eventListenerAttached) {
          eventBus.off('event', this.onEvent);
          this.eventListenerAttached = false;
        }
        if (err.code === 'EADDRINUSE') {
          logger.warn(
            { port: this.port },
            `Dashboard port ${this.port} is already in use. Proceeding without new dashboard instance.`,
          );
        } else {
          logger.error({ error: err }, 'Dashboard server error');
        }
        if (!settled) {
          settled = true;
          if (options?.throwOnError) {
            reject(err);
          } else {
            resolve(false);
          }
        }
      });

      server.listen(this.port, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo | null;
        if (addr && typeof addr.port === 'number') {
          this.listeningPort = addr.port;
        }
        this.startHeartbeat();
        logger.info(
          { port: this.listeningPort },
          `Web Dashboard running at http://localhost:${this.listeningPort}`,
        );
        if (!settled) {
          settled = true;
          resolve(true);
        }
      });
    });
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      for (const client of this.sseClients) {
        if (client.destroyed || client.writableEnded) {
          this.sseClients.delete(client);
          continue;
        }
        try {
          client.write(': ping\n\n');
        } catch {
          this.sseClients.delete(client);
        }
      }
    }, SSE_HEARTBEAT_MS);
    this.heartbeatTimer.unref?.();
  }

  async stop(): Promise<void> {
    if (this.eventListenerAttached) {
      eventBus.off('event', this.onEvent);
      this.eventListenerAttached = false;
    }

    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    for (const client of this.sseClients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    this.sseClients.clear();

    const server = this.server;
    this.server = null;
    if (server) {
      server.closeAllConnections?.();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err && (err as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') {
            reject(err);
          } else {
            resolve();
          }
        });
      });
    }
  }

  private setCommonSecurityHeaders(res: ServerResponse): void {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    this.setCommonSecurityHeaders(res);

    const url = new URL(req.url ?? '/', `http://localhost:${this.listeningPort}`);
    const pathname = url.pathname;
    const method = req.method ?? 'GET';

    // 1. Host check defends against DNS-rebinding attacks from web pages.
    if (!this.isAllowedHost(req.headers.host)) {
      this.sendJson(res, 403, { error: 'Forbidden: invalid Host header' });
      return;
    }

    // 2. Origin check blocks cross-site requests.
    const origin = req.headers.origin;
    if (origin && !this.isAllowedOrigin(origin)) {
      this.sendJson(res, 403, { error: 'Forbidden: cross-origin request blocked' });
      return;
    }

    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // 3. Optional shared-secret token (set DASHBOARD_TOKEN).
    const requiredToken = process.env.DASHBOARD_TOKEN;
    if (requiredToken && pathname.startsWith('/api/')) {
      const headerToken = req.headers['x-dashboard-token'];
      const provided =
        (typeof headerToken === 'string' ? headerToken : undefined) ?? url.searchParams.get('token');
      if (!provided || !constantTimeEquals(provided, requiredToken)) {
        this.sendJson(res, 401, { error: 'Unauthorized: missing or invalid dashboard token' });
        return;
      }
    }

    // Enforce Content-Type: application/json on state-changing API POST requests with a body
    if (method === 'POST' && pathname.startsWith('/api/')) {
      const contentLength = Number(req.headers['content-length'] ?? '0');
      const hasBody = contentLength > 0 || req.headers['transfer-encoding'] !== undefined;
      const contentType = (req.headers['content-type'] ?? '').toLowerCase();
      if (hasBody && !contentType.includes('application/json')) {
        this.sendJson(res, 415, { error: 'Unsupported Media Type: expected application/json' });
        return;
      }
    }

    // ── Static Dashboard UI ──────────────────────────────────────────
    if (pathname === '/' || pathname.startsWith('/jobs/')) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none';",
      });
      res.end(renderDashboardHtml());
      return;
    }

    // ── SSE Stream ───────────────────────────────────────────────────
    if (pathname === '/api/events') {
      if (this.sseClients.size >= MAX_SSE_CLIENTS) {
        this.sendJson(res, 503, { error: 'Too many active SSE subscribers' });
        return;
      }
      req.setTimeout(0);
      res.setTimeout(0);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write('data: {"type":"connected"}\n\n');

      this.sseClients.add(res);
      const cleanupClient = () => {
        this.sseClients.delete(res);
      };
      req.on('close', cleanupClient);
      res.on('close', cleanupClient);
      res.on('error', cleanupClient);
      return;
    }

    // ── REST API ─────────────────────────────────────────────────────

    // GET /api/overview
    if (pathname === '/api/overview' && method === 'GET') {
      const [jobs, sessions, mesh_stats] = await Promise.all([
        this.storage.listJobs(100),
        this.sessionManager ? this.sessionManager.listSessions() : this.storage.listSessions(),
        this.sessionManager ? this.sessionManager.getMeshStats() : Promise.resolve(undefined),
      ]);

      const job_stats = {
        total: jobs.length,
        running: jobs.filter((j) => j.status === 'running').length,
        completed: jobs.filter((j) => j.status === 'completed').length,
        failed: jobs.filter((j) => j.status === 'failed').length,
        waiting_approval: jobs.filter((j) => j.status === 'waiting_approval').length,
        swarm_count: jobs.filter((j) => j.mode === 'swarm').length,
        pipeline_count: jobs.filter((j) => j.mode === 'pipeline').length,
        interactive_count: jobs.filter((j) => j.mode === 'interactive').length,
      };

      const mem = process.memoryUsage();
      const system = {
        uptime_seconds: Math.round(process.uptime()),
        memory_rss_mb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
        heap_used_mb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
        platform: process.platform,
        node_version: process.version,
        safety_mode: this.config.server.security.default_safety_mode,
        providers: Object.keys(this.config.inference.providers),
        tiers: this.config.inference.tiers ?? {},
        agents_count: Object.keys(this.config.agents).length,
        pipelines_count: Object.keys(this.config.pipelines).length,
      };

      this.sendJson(res, 200, { mesh_stats, job_stats, system, session_count: sessions.length });
      return;
    }

    // GET /api/jobs
    if (pathname === '/api/jobs' && method === 'GET') {
      const rawLimit = Number(url.searchParams.get('limit') ?? '50');
      const limit = Number.isFinite(rawLimit)
        ? Math.max(1, Math.min(200, Math.floor(rawLimit)))
        : 50;
      const jobs = await this.storage.listJobs(limit);
      this.sendJson(res, 200, { jobs });
      return;
    }

    // GET /api/jobs/:id
    const jobMatch = pathname.match(/^\/api\/jobs\/([^/]+)$/);
    if (jobMatch && method === 'GET') {
      const jobId = decodeRouteParam(jobMatch[1]);
      if (!jobId) {
        this.sendJson(res, 400, { error: 'Invalid job ID encoding' });
        return;
      }
      const job = await this.storage.getJob(jobId);
      if (!job) {
        this.sendJson(res, 404, { error: 'Job not found' });
        return;
      }
      this.sendJson(res, 200, { job });
      return;
    }

    // GET /api/jobs/:id/messages
    const messagesMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/messages$/);
    if (messagesMatch && method === 'GET') {
      const jobId = decodeRouteParam(messagesMatch[1]);
      if (!jobId) {
        this.sendJson(res, 400, { error: 'Invalid job ID encoding' });
        return;
      }
      const messages = await this.storage.getAgentTranscript(jobId);
      this.sendJson(res, 200, { messages });
      return;
    }

    // GET /api/jobs/:id/artifacts
    const artifactsMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/artifacts$/);
    if (artifactsMatch && method === 'GET') {
      const jobId = decodeRouteParam(artifactsMatch[1]);
      if (!jobId) {
        this.sendJson(res, 400, { error: 'Invalid job ID encoding' });
        return;
      }
      const artifacts = await this.storage.listArtifacts(jobId);
      this.sendJson(res, 200, { artifacts });
      return;
    }

    // GET /api/jobs/:id/artifacts/:name
    const artifactContentMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/artifacts\/([^/]+)$/);
    if (artifactContentMatch && method === 'GET') {
      const jobId = decodeRouteParam(artifactContentMatch[1]);
      const name = decodeRouteParam(artifactContentMatch[2]);
      if (!jobId || !name) {
        this.sendJson(res, 400, { error: 'Invalid URL encoding' });
        return;
      }
      const content = await this.storage.getArtifact(jobId, name);
      if (content === null) {
        this.sendJson(res, 404, { error: 'Artifact not found' });
        return;
      }
      this.sendJson(res, 200, { name, content });
      return;
    }

    // GET /api/jobs/:id/checkpoints
    const checkpointsMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/checkpoints$/);
    if (checkpointsMatch && method === 'GET') {
      const jobId = decodeRouteParam(checkpointsMatch[1]);
      if (!jobId) {
        this.sendJson(res, 400, { error: 'Invalid job ID encoding' });
        return;
      }
      const checkpoints = await this.storage.getPendingCheckpoints(jobId);
      this.sendJson(res, 200, { checkpoints });
      return;
    }

    // POST /api/checkpoints/:id/resolve
    const resolveMatch = pathname.match(/^\/api\/checkpoints\/([^/]+)\/resolve$/);
    if (resolveMatch && method === 'POST') {
      const checkpointId = decodeRouteParam(resolveMatch[1]);
      if (!checkpointId) {
        this.sendJson(res, 400, { error: 'Invalid checkpoint ID encoding' });
        return;
      }
      try {
        const body = await this.readJsonBody(req);
        if (body.decision !== 'approve' && body.decision !== 'reject') {
          this.sendJson(res, 400, { error: 'decision must be "approve" or "reject"' });
          return;
        }
        const existing = await this.storage.getCheckpoint(checkpointId);
        if (!existing) {
          this.sendJson(res, 404, { error: 'Checkpoint not found' });
          return;
        }
        if (existing.status !== 'pending') {
          this.sendJson(res, 409, { error: `Checkpoint already ${existing.status}` });
          return;
        }

        const feedback = typeof body.feedback === 'string' ? body.feedback : undefined;
        await this.storage.resolveCheckpoint(checkpointId, body.decision, feedback);
        this.sendJson(res, 200, { success: true, checkpointId, decision: body.decision });
      } catch (err) {
        if (err instanceof HttpBodyError) {
          this.sendJson(res, err.statusCode, { error: err.message });
        } else {
          this.sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
      }
      return;
    }

    // GET /api/agents
    if (pathname === '/api/agents' && method === 'GET') {
      const agents = this.agentPool.listAll();
      this.sendJson(res, 200, { agents });
      return;
    }

    // GET /api/sessions
    if (pathname === '/api/sessions' && method === 'GET') {
      const sessions = this.sessionManager
        ? await this.sessionManager.listSessions()
        : await this.storage.listSessions();
      const mesh_stats = this.sessionManager ? await this.sessionManager.getMeshStats() : undefined;
      this.sendJson(res, 200, { sessions, mesh_stats });
      return;
    }

    // POST /api/sessions (Spawn a new session from Dashboard UI)
    if (pathname === '/api/sessions' && method === 'POST') {
      if (!this.sessionManager) {
        this.sendJson(res, 400, { error: 'SessionManager not available' });
        return;
      }
      try {
        const body = await this.readJsonBody(req);
        const rawName = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : undefined;
        let initialMsg =
          typeof body.initial_message === 'string' && body.initial_message.trim()
            ? body.initial_message.trim()
            : undefined;
        if (!initialMsg && rawName && rawName.includes(' ')) {
          initialMsg = rawName;
        }
        const result = await this.sessionManager.invokeSession({
          name: rawName,
          role: typeof body.role === 'string' && body.role.trim() ? body.role.trim() : undefined,
          system_prompt:
            typeof body.system_prompt === 'string' && body.system_prompt.trim()
              ? body.system_prompt.trim()
              : undefined,
          agent_preset:
            typeof body.agent_preset === 'string' && body.agent_preset.trim()
              ? body.agent_preset.trim()
              : undefined,
          tier:
            body.tier === 'fast' || body.tier === 'balanced' || body.tier === 'heavy'
              ? body.tier
              : undefined,
          model: typeof body.model === 'string' && body.model.trim() ? body.model.trim() : undefined,
          provider:
            typeof body.provider === 'string' && body.provider.trim()
              ? body.provider.trim()
              : undefined,
          workspace_path:
            typeof body.workspace_path === 'string' && body.workspace_path.trim()
              ? body.workspace_path.trim()
              : './',
          initial_message: initialMsg,
          await_response: Boolean(body.await_response),
          parent_session_id:
            typeof body.parent_session_id === 'string' && body.parent_session_id.trim()
              ? body.parent_session_id.trim()
              : 'dashboard-coordinator',
        });
        this.sendJson(res, 200, result);
      } catch (err) {
        if (err instanceof HttpBodyError) {
          this.sendJson(res, err.statusCode, { error: err.message });
        } else {
          this.sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
      }
      return;
    }

    // POST /api/sessions/kill-all
    if (pathname === '/api/sessions/kill-all' && method === 'POST') {
      if (!this.sessionManager) {
        this.sendJson(res, 400, { error: 'SessionManager not available' });
        return;
      }
      const result = await this.sessionManager.killAllSessions();
      this.sendJson(res, 200, result);
      return;
    }

    // POST /api/sessions/:id/message
    const sessionMsgMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/message$/);
    if (sessionMsgMatch && method === 'POST') {
      if (!this.sessionManager) {
        this.sendJson(res, 400, { error: 'SessionManager not available' });
        return;
      }
      const sessionId = decodeRouteParam(sessionMsgMatch[1]);
      if (!sessionId) {
        this.sendJson(res, 400, { error: 'Invalid session ID encoding' });
        return;
      }
      try {
        const body = await this.readJsonBody(req);
        const content = typeof body.content === 'string' ? body.content.trim() : '';
        if (!content) {
          this.sendJson(res, 400, { error: 'Message content is required' });
          return;
        }
        const result = await this.sessionManager.sendSessionMessage({
          target_session_id: sessionId,
          content,
          sender_session_id: 'dashboard-coordinator',
          await_response: Boolean(body.await_response),
        });
        this.sendJson(res, 200, result);
      } catch (err) {
        if (err instanceof HttpBodyError) {
          this.sendJson(res, err.statusCode, { error: err.message });
        } else {
          this.sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
      }
      return;
    }

    // POST /api/sessions/:id/action (pause | resume | terminate)
    const sessionActionMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/action$/);
    if (sessionActionMatch && method === 'POST') {
      if (!this.sessionManager) {
        this.sendJson(res, 400, { error: 'SessionManager not available' });
        return;
      }
      const sessionId = decodeRouteParam(sessionActionMatch[1]);
      if (!sessionId) {
        this.sendJson(res, 400, { error: 'Invalid session ID encoding' });
        return;
      }
      try {
        const body = await this.readJsonBody(req);
        const action = String(body.action ?? '');
        if (action === 'pause') {
          await this.sessionManager.pauseSession(sessionId);
        } else if (action === 'resume') {
          await this.sessionManager.resumeSession(sessionId);
        } else if (action === 'terminate') {
          await this.sessionManager.terminateSession(sessionId);
        } else {
          this.sendJson(res, 400, { error: `Unknown action: ${action}` });
          return;
        }
        this.sendJson(res, 200, { success: true, sessionId, action });
      } catch (err) {
        if (err instanceof HttpBodyError) {
          this.sendJson(res, err.statusCode, { error: err.message });
        } else {
          this.sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
      }
      return;
    }

    // GET /api/sessions/:id
    const sessionMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (sessionMatch && method === 'GET') {
      const sessionId = decodeRouteParam(sessionMatch[1]);
      if (!sessionId) {
        this.sendJson(res, 400, { error: 'Invalid session ID encoding' });
        return;
      }
      const data = this.sessionManager
        ? await this.sessionManager.getSessionTranscript(sessionId)
        : { session: await this.storage.getSession(sessionId), messages: [], inbox: [] };
      if (!data.session) {
        this.sendJson(res, 404, { error: 'Session not found' });
        return;
      }
      this.sendJson(res, 200, data);
      return;
    }

    // GET /api/sessions/:id/inbox
    const sessionInboxMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/inbox$/);
    if (sessionInboxMatch && method === 'GET') {
      const sessionId = decodeRouteParam(sessionInboxMatch[1]);
      if (!sessionId) {
        this.sendJson(res, 400, { error: 'Invalid session ID encoding' });
        return;
      }
      const unreadOnly = url.searchParams.get('unread') === 'true';
      const messages = await this.storage.getInboxMessages(sessionId, unreadOnly);
      this.sendJson(res, 200, { sessionId, messages });
      return;
    }

    // GET /api/config
    if (pathname === '/api/config' && method === 'GET') {
      const sanitized = sanitizeConfigForExport(this.config);
      this.sendJson(res, 200, { config: sanitized });
      return;
    }

    this.sendJson(res, 404, { error: 'Not found' });
  }

  private isAllowedHost(hostHeader: string | undefined): boolean {
    if (!hostHeader) return false;
    const match = hostHeader.match(/^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/);
    if (!match) return false;
    const host = match[1].replace(/^\[|\]$/g, '').toLowerCase();
    const portStr = match[2];
    if (host !== 'localhost' && host !== '127.0.0.1' && host !== '::1') {
      return false;
    }
    if (portStr !== undefined && Number(portStr) !== this.listeningPort) {
      return false;
    }
    return true;
  }

  private isAllowedOrigin(origin: string): boolean {
    try {
      const u = new URL(origin);
      const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
      return (
        (u.protocol === 'http:' || u.protocol === 'https:') &&
        this.isAllowedHost(u.host) &&
        port === this.listeningPort
      );
    } catch {
      return false;
    }
  }

  private sendJson(res: ServerResponse, status: number, data: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  }

  private async readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let rejected = false;

      req.on('data', (chunk: Buffer) => {
        if (rejected) return;
        totalBytes += chunk.length;
        if (totalBytes > MAX_JSON_BODY_BYTES) {
          rejected = true;
          reject(new HttpBodyError(413, 'Request body too large'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });

      req.on('end', () => {
        if (rejected) return;
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        if (!raw) {
          resolve({});
          return;
        }
        try {
          const parsed: unknown = JSON.parse(raw);
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            reject(new HttpBodyError(400, 'Request body must be a JSON object'));
            return;
          }
          resolve(parsed as Record<string, unknown>);
        } catch {
          reject(new HttpBodyError(400, 'Invalid JSON request body'));
        }
      });

      req.on('error', (err) => {
        if (!rejected) reject(err);
      });
    });
  }

  private broadcastSse(event: DashboardEvent): void {
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of this.sseClients) {
      if (client.destroyed || client.writableEnded) {
        this.sseClients.delete(client);
        continue;
      }
      if (client.writableLength > MAX_SSE_BACKPRESSURE_BYTES) {
        try {
          client.end();
        } catch {
          // ignore
        }
        this.sseClients.delete(client);
        continue;
      }
      try {
        client.write(payload);
      } catch {
        this.sseClients.delete(client);
      }
    }
  }
}
