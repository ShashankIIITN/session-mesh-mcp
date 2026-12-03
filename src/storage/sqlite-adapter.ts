import { DatabaseSync } from 'node:sqlite';
import { nanoid } from 'nanoid';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createLogger } from '../utils/logger.js';
import { eventBus } from '../dashboard/events.js';
import type { ModelTier, SafetyMode } from '../config/schema.js';
import type {
  StorageAdapter,
  JobDefinition,
  JobRecord,
  JobStatus,
  MessageRecord,
  CheckpointRecord,
  SessionRecord,
  SessionStatus,
  InboxMessageRecord,
} from './types.js';

const logger = createLogger('sqlite-adapter');

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

export class SqliteStorageAdapter implements StorageAdapter {
  private db: DatabaseSync | null = null;
  private readonly dbPath: string;
  private initialized = false;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
  }

  private getDb(): DatabaseSync {
    if (!this.db) {
      throw new Error('SQLite storage is not initialized');
    }
    return this.db;
  }

  private runInTransaction<T>(fn: () => T): T {
    const db = this.getDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback error if connection already aborted
      }
      throw err;
    }
  }

  async init(): Promise<void> {
    if (this.initialized && this.db) return;

    mkdirSync(dirname(this.dbPath), { recursive: true });

    const db = new DatabaseSync(this.dbPath);
    this.db = db;

    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      PRAGMA synchronous = NORMAL;
    `);

    this.createTables();
    this.runMigrations();
    this.reconcileStaleRecords();
    this.initialized = true;

    logger.info({ path: this.dbPath }, 'SQLite storage initialized');
  }

  private runMigrations(): void {
    const db = this.getDb();
    const versionRow = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
    const currentVersion = versionRow?.user_version ?? 0;

    if (currentVersion < 1) {
      const ensureColumn = (table: string, column: string, ddlType: string) => {
        const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
        if (!cols.some((c) => c.name === column)) {
          db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddlType}`);
        }
      };

      ensureColumn('agent_messages', 'tool_call_id', 'TEXT');
      ensureColumn('agent_sessions', 'depth', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn('agent_sessions', 'tier', 'TEXT');
      ensureColumn('agent_sessions', 'allowed_tools', 'TEXT');
      ensureColumn('agent_sessions', 'max_iterations', 'INTEGER');
      ensureColumn('agent_sessions', 'context_tokens_used', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn('agent_sessions', 'context_firewall_saved_tokens', 'INTEGER NOT NULL DEFAULT 0');
      ensureColumn('agent_sessions', 'owner_pid', 'INTEGER');

      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_jobs_created_at ON jobs(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_agent_messages_job_ts ON agent_messages(job_id, timestamp);
        CREATE INDEX IF NOT EXISTS idx_checkpoints_job_status ON checkpoints(job_id, status);
        CREATE INDEX IF NOT EXISTS idx_agent_sessions_parent ON agent_sessions(parent_session_id);
        CREATE INDEX IF NOT EXISTS idx_agent_sessions_status ON agent_sessions(status);
        CREATE INDEX IF NOT EXISTS idx_session_inbox_recipient_read_created
          ON session_inbox(recipient_session_id, read, created_at);
        PRAGMA user_version = 1;
      `);
    }
  }

  /**
   * Reconcile stale 'running' sessions and synthetic interactive job rows owned by dead processes
   * without disrupting live sibling processes sharing the same SQLite database.
   */
  private reconcileStaleRecords(): void {
    try {
      const db = this.getDb();
      const now = new Date().toISOString();
      const runningRows = db
        .prepare("SELECT id, owner_pid FROM agent_sessions WHERE status = 'running'")
        .all() as Array<{ id: string; owner_pid: number | null }>;

      const staleIds: string[] = [];
      for (const row of runningRows) {
        if (row.owner_pid === null || row.owner_pid === process.pid || !isPidAlive(row.owner_pid)) {
          staleIds.push(row.id);
        }
      }

      if (staleIds.length === 0) return;

      this.runInTransaction(() => {
        const updateSess = db.prepare(
          "UPDATE agent_sessions SET status = 'idle', owner_pid = NULL, updated_at = ? WHERE id = ? AND status = 'running'",
        );
        for (const id of staleIds) {
          updateSess.run(now, id);
        }

        db.prepare(`
          UPDATE jobs
          SET status = CASE
                WHEN (SELECT status FROM agent_sessions WHERE agent_sessions.id = jobs.id) = 'error' THEN 'failed'
                ELSE 'completed'
              END,
              progress = 100,
              current_step = 'Session turn completed',
              updated_at = ?,
              output = COALESCE(
                output,
                (SELECT content FROM agent_messages WHERE agent_messages.job_id = jobs.id AND role = 'assistant' ORDER BY timestamp DESC, rowid DESC LIMIT 1)
              )
          WHERE mode = 'interactive'
            AND status = 'running'
            AND EXISTS (SELECT 1 FROM agent_sessions WHERE agent_sessions.id = jobs.id AND agent_sessions.status != 'running');
        `).run(now);
      });
    } catch (err) {
      logger.warn({ error: err }, 'Failed to reconcile stale records on init');
    }
  }

  async close(): Promise<void> {
    if (!this.db) return;
    try {
      this.db.close();
      logger.info('SQLite storage closed');
    } finally {
      this.db = null;
      this.initialized = false;
    }
  }

  // ── Schema ─────────────────────────────────────────────────────

  private createTables(): void {
    this.getDb().exec(`
      CREATE TABLE IF NOT EXISTS jobs (
        id              TEXT PRIMARY KEY,
        goal            TEXT NOT NULL,
        mode            TEXT NOT NULL CHECK(mode IN ('swarm','interactive','pipeline')),
        pipeline_name   TEXT,
        workspace_path  TEXT,
        safety_mode     TEXT NOT NULL,
        status          TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','completed','failed','waiting_approval','cancelled')),
        progress        REAL NOT NULL DEFAULT 0,
        current_step    TEXT,
        output          TEXT,
        config          TEXT,
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_messages (
        id           TEXT PRIMARY KEY,
        job_id       TEXT NOT NULL,
        agent_id     TEXT NOT NULL,
        role         TEXT NOT NULL CHECK(role IN ('system','user','assistant','tool')),
        content      TEXT NOT NULL,
        tool_calls   TEXT,
        tool_call_id TEXT,
        timestamp    TEXT NOT NULL,
        FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_agent_messages_job_agent
        ON agent_messages(job_id, agent_id);

      CREATE TABLE IF NOT EXISTS artifacts (
        id          TEXT PRIMARY KEY,
        job_id      TEXT NOT NULL,
        name        TEXT NOT NULL,
        content     TEXT NOT NULL,
        created_at  TEXT NOT NULL,
        FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE,
        UNIQUE(job_id, name)
      );

      CREATE TABLE IF NOT EXISTS checkpoints (
        id                  TEXT PRIMARY KEY,
        job_id              TEXT NOT NULL,
        stage_name          TEXT NOT NULL,
        action_description  TEXT NOT NULL,
        status              TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
        feedback            TEXT,
        created_at          TEXT NOT NULL,
        resolved_at         TEXT,
        FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS agent_sessions (
        id                            TEXT PRIMARY KEY,
        parent_session_id             TEXT,
        name                          TEXT NOT NULL,
        role                          TEXT NOT NULL,
        provider                      TEXT NOT NULL,
        model                         TEXT NOT NULL,
        status                        TEXT NOT NULL DEFAULT 'idle' CHECK(status IN ('idle','running','waiting_input','paused','completed','error','terminated')),
        system_prompt                 TEXT,
        workspace_path                TEXT,
        safety_mode                   TEXT,
        depth                         INTEGER NOT NULL DEFAULT 0,
        tier                          TEXT,
        allowed_tools                 TEXT,
        max_iterations                INTEGER,
        context_tokens_used           INTEGER NOT NULL DEFAULT 0,
        context_firewall_saved_tokens INTEGER NOT NULL DEFAULT 0,
        owner_pid                     INTEGER,
        total_tool_calls              INTEGER NOT NULL DEFAULT 0,
        iterations                    INTEGER NOT NULL DEFAULT 0,
        last_error                    TEXT,
        created_at                    TEXT NOT NULL,
        updated_at                    TEXT NOT NULL,
        FOREIGN KEY (parent_session_id) REFERENCES agent_sessions(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS session_inbox (
        id                    TEXT PRIMARY KEY,
        sender_session_id     TEXT NOT NULL,
        recipient_session_id  TEXT NOT NULL,
        content               TEXT NOT NULL,
        message_type          TEXT NOT NULL CHECK(message_type IN ('text','tool_result','checkpoint_escalation','completion','broadcast')),
        read                  INTEGER NOT NULL DEFAULT 0,
        created_at            TEXT NOT NULL,
        FOREIGN KEY (sender_session_id) REFERENCES agent_sessions(id) ON DELETE CASCADE,
        FOREIGN KEY (recipient_session_id) REFERENCES agent_sessions(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_session_inbox_recipient
        ON session_inbox(recipient_session_id, read);
    `);
  }

  // ── Jobs ───────────────────────────────────────────────────────

  async createJob(job: JobDefinition): Promise<string> {
    const id = nanoid();
    const now = new Date().toISOString();

    this.getDb()
      .prepare(`
        INSERT INTO jobs (id, goal, mode, pipeline_name, workspace_path, safety_mode, status, progress, config, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'queued', 0, ?, ?, ?)
      `)
      .run(
        id,
        job.goal,
        job.mode,
        job.pipeline_name ?? null,
        job.workspace_path ?? null,
        job.safety_mode,
        job.config ? JSON.stringify(job.config) : null,
        now,
        now,
      );

    logger.info({ jobId: id, mode: job.mode }, 'Job created');
    eventBus.emitJobEvent('job_created', id, { goal: job.goal, mode: job.mode, status: 'queued' });
    return id;
  }

  async getJob(jobId: string): Promise<JobRecord | null> {
    const row = this.getDb()
      .prepare('SELECT * FROM jobs WHERE id = ?')
      .get(jobId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.rowToJob(row);
  }

  async listJobs(limit = 20): Promise<JobRecord[]> {
    const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(500, Math.floor(limit))) : 20;
    const rows = this.getDb()
      .prepare('SELECT * FROM jobs ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(safeLimit) as Record<string, unknown>[];
    return rows.map((r) => this.rowToJob(r));
  }

  async updateJobStatus(
    jobId: string,
    status: JobStatus,
    updates?: Partial<Pick<JobRecord, 'progress' | 'current_step' | 'output'>>,
  ): Promise<void> {
    const now = new Date().toISOString();

    this.getDb()
      .prepare(`
        UPDATE jobs
        SET status = ?, progress = COALESCE(?, progress), current_step = COALESCE(?, current_step), output = COALESCE(?, output), updated_at = ?
        WHERE id = ?
      `)
      .run(
        status,
        updates?.progress ?? null,
        updates?.current_step ?? null,
        updates?.output ?? null,
        now,
        jobId,
      );

    logger.debug({ jobId, status }, 'Job status updated');
    eventBus.emitJobEvent('job_updated', jobId, { status, ...updates });
  }

  // ── Agent Messages ─────────────────────────────────────────────

  async saveAgentMessage(
    jobId: string,
    agentId: string,
    message: Omit<MessageRecord, 'id' | 'timestamp'>,
  ): Promise<string> {
    const id = nanoid();
    const timestamp = new Date().toISOString();
    const db = this.getDb();

    this.runInTransaction(() => {
      const sess = db
        .prepare('SELECT name, role, workspace_path, safety_mode FROM agent_sessions WHERE id = ?')
        .get(jobId) as { name: string; role: string; workspace_path?: string; safety_mode?: string } | undefined;
      const goalText = sess
        ? `[Session] ${sess.name} — ${sess.role}`
        : `Interactive session: ${agentId}`;
      const wsPath = sess?.workspace_path ?? null;
      const safety = sess?.safety_mode ?? 'semi-autonomous';

      db.prepare(`
        INSERT OR IGNORE INTO jobs (id, goal, mode, workspace_path, safety_mode, status, progress, current_step, created_at, updated_at)
        VALUES (?, ?, 'interactive', ?, ?, 'running', 50, 'Executing turn', ?, ?)
      `).run(jobId, goalText, wsPath, safety, timestamp, timestamp);

      db.prepare(`
        INSERT INTO agent_messages (id, job_id, agent_id, role, content, tool_calls, tool_call_id, timestamp)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        jobId,
        agentId,
        message.role,
        message.content,
        message.tool_calls ? JSON.stringify(message.tool_calls) : null,
        message.tool_call_id ?? null,
        timestamp,
      );

      if (message.role === 'assistant') {
        db.prepare(`
          UPDATE jobs
          SET output = ?, updated_at = ?
          WHERE id = ? AND mode = 'interactive'
        `).run(message.content, timestamp, jobId);
      }
    });

    eventBus.emitJobEvent('message_logged', jobId, {
      agentId,
      role: message.role,
      isInbox: false,
    });

    return id;
  }

  async getAgentTranscript(jobId: string, agentId?: string): Promise<MessageRecord[]> {
    const db = this.getDb();
    let rows: Record<string, unknown>[];

    if (agentId) {
      rows = db
        .prepare(
          'SELECT * FROM agent_messages WHERE job_id = ? AND agent_id = ? ORDER BY timestamp ASC, rowid ASC',
        )
        .all(jobId, agentId) as Record<string, unknown>[];
    } else {
      rows = db
        .prepare('SELECT * FROM agent_messages WHERE job_id = ? ORDER BY timestamp ASC, rowid ASC')
        .all(jobId) as Record<string, unknown>[];
    }

    return rows.map((r) => ({
      id: r.id as string,
      role: r.role as MessageRecord['role'],
      content: r.content as string,
      tool_calls: r.tool_calls ? safeJsonParse<unknown[] | undefined>(r.tool_calls, undefined) : undefined,
      tool_call_id: (r.tool_call_id as string) ?? undefined,
      timestamp: r.timestamp as string,
    }));
  }

  // ── Artifacts ──────────────────────────────────────────────────

  async saveArtifact(jobId: string, name: string, content: string): Promise<string> {
    const id = nanoid();
    const now = new Date().toISOString();

    const row = this.getDb()
      .prepare(`
        INSERT INTO artifacts (id, job_id, name, content, created_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(job_id, name) DO UPDATE SET content = excluded.content, created_at = excluded.created_at
        RETURNING id
      `)
      .get(id, jobId, name, content, now) as { id: string } | undefined;

    return row?.id ?? id;
  }

  async getArtifact(jobId: string, name: string): Promise<string | null> {
    const row = this.getDb()
      .prepare('SELECT content FROM artifacts WHERE job_id = ? AND name = ?')
      .get(jobId, name) as { content: string } | undefined;
    return row?.content ?? null;
  }

  async listArtifacts(jobId: string): Promise<Array<{ name: string; created_at: string }>> {
    return this.getDb()
      .prepare('SELECT name, created_at FROM artifacts WHERE job_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(jobId) as Array<{ name: string; created_at: string }>;
  }

  // ── Checkpoints ────────────────────────────────────────────────

  async createCheckpoint(
    jobId: string,
    checkpoint: Omit<CheckpointRecord, 'id' | 'job_id' | 'status' | 'created_at'>,
  ): Promise<string> {
    const id = nanoid();
    const now = new Date().toISOString();

    this.getDb()
      .prepare(`
        INSERT INTO checkpoints (id, job_id, stage_name, action_description, status, created_at)
        VALUES (?, ?, ?, ?, 'pending', ?)
      `)
      .run(id, jobId, checkpoint.stage_name, checkpoint.action_description, now);

    logger.info({ checkpointId: id, jobId, stage: checkpoint.stage_name }, 'Checkpoint created');
    eventBus.emitJobEvent('checkpoint_created', jobId, { checkpointId: id, ...checkpoint });
    return id;
  }

  async getCheckpoint(checkpointId: string): Promise<CheckpointRecord | null> {
    const row = this.getDb()
      .prepare('SELECT * FROM checkpoints WHERE id = ?')
      .get(checkpointId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.rowToCheckpoint(row);
  }

  async getPendingCheckpoints(jobId: string): Promise<CheckpointRecord[]> {
    const rows = this.getDb()
      .prepare(
        "SELECT * FROM checkpoints WHERE job_id = ? AND status = 'pending' ORDER BY created_at ASC, rowid ASC",
      )
      .all(jobId) as Record<string, unknown>[];
    return rows.map((r) => this.rowToCheckpoint(r));
  }

  async resolveCheckpoint(
    checkpointId: string,
    decision: 'approve' | 'reject',
    feedback?: string,
  ): Promise<void> {
    const now = new Date().toISOString();
    const status = decision === 'approve' ? 'approved' : 'rejected';

    const row = this.getDb()
      .prepare(`
        UPDATE checkpoints
        SET status = ?, feedback = ?, resolved_at = ?
        WHERE id = ? AND status = 'pending'
        RETURNING job_id
      `)
      .get(status, feedback ?? null, now, checkpointId) as { job_id: string } | undefined;

    if (!row) {
      throw new Error(`Checkpoint not found or already resolved: ${checkpointId}`);
    }

    logger.info({ checkpointId, jobId: row.job_id, decision }, 'Checkpoint resolved');
    eventBus.emitJobEvent('checkpoint_resolved', row.job_id, { checkpointId, decision, feedback });
  }

  private ensureSessionExistsSync(sessionId: string): void {
    const now = new Date().toISOString();
    this.getDb()
      .prepare(`
        INSERT OR IGNORE INTO agent_sessions (
          id, parent_session_id, name, role, provider, model, status,
          system_prompt, workspace_path, safety_mode, depth, tier,
          allowed_tools, max_iterations, context_tokens_used,
          context_firewall_saved_tokens, owner_pid, total_tool_calls,
          iterations, last_error, created_at, updated_at
        )
        VALUES (?, null, ?, 'Host Coordinator', 'host', 'default', 'idle', null, null, null, 0, null, null, null, 0, 0, null, 0, 0, null, ?, ?)
      `)
      .run(sessionId, sessionId, now, now);
  }

  // ── Session Mesh ───────────────────────────────────────────────

  async createSession(
    session: Omit<
      SessionRecord,
      'id' | 'created_at' | 'updated_at' | 'total_tool_calls' | 'iterations'
    >,
  ): Promise<string> {
    const id = nanoid();
    const now = new Date().toISOString();
    const db = this.getDb();

    this.runInTransaction(() => {
      if (session.parent_session_id) {
        this.ensureSessionExistsSync(session.parent_session_id);
      }

      db.prepare(`
        INSERT INTO agent_sessions (
          id, parent_session_id, name, role, provider, model, status,
          system_prompt, workspace_path, safety_mode, depth, tier,
          allowed_tools, max_iterations, context_tokens_used,
          context_firewall_saved_tokens, owner_pid, total_tool_calls,
          iterations, last_error, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, null, ?, ?)
      `).run(
        id,
        session.parent_session_id ?? null,
        session.name,
        session.role,
        session.provider,
        session.model,
        session.status ?? 'idle',
        session.system_prompt ?? null,
        session.workspace_path ?? null,
        session.safety_mode ?? null,
        session.depth ?? 0,
        session.tier ?? null,
        session.allowed_tools ? JSON.stringify(session.allowed_tools) : null,
        session.max_iterations ?? null,
        session.context_tokens_used ?? 0,
        session.context_firewall_saved_tokens ?? 0,
        process.pid,
        now,
        now,
      );
    });

    logger.info({ sessionId: id, name: session.name, role: session.role }, 'Session created');
    eventBus.emitJobEvent('job_created', id, { type: 'session', name: session.name });
    return id;
  }

  async getSession(sessionId: string): Promise<SessionRecord | null> {
    const row = this.getDb()
      .prepare('SELECT * FROM agent_sessions WHERE id = ?')
      .get(sessionId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.rowToSession(row);
  }

  async listSessions(parentSessionId?: string): Promise<SessionRecord[]> {
    const db = this.getDb();
    if (parentSessionId) {
      const rows = db
        .prepare('SELECT * FROM agent_sessions WHERE parent_session_id = ? ORDER BY created_at DESC, rowid DESC')
        .all(parentSessionId) as Record<string, unknown>[];
      return rows.map((r) => this.rowToSession(r));
    }
    const rows = db
      .prepare('SELECT * FROM agent_sessions ORDER BY created_at DESC, rowid DESC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.rowToSession(r));
  }

  async updateSessionStatus(
    sessionId: string,
    status: SessionStatus,
    updates?: Partial<
      Pick<
        SessionRecord,
        | 'total_tool_calls'
        | 'iterations'
        | 'safety_mode'
        | 'context_tokens_used'
        | 'context_firewall_saved_tokens'
      >
    > & { last_error?: string | null },
  ): Promise<void> {
    const now = new Date().toISOString();
    const db = this.getDb();
    const hasExplicitError = updates !== undefined && 'last_error' in updates;
    const ownerPid = status === 'running' ? process.pid : null;

    this.runInTransaction(() => {
      if (hasExplicitError) {
        db.prepare(`
          UPDATE agent_sessions
          SET status = ?,
              total_tool_calls = COALESCE(?, total_tool_calls),
              iterations = COALESCE(?, iterations),
              last_error = ?,
              safety_mode = COALESCE(?, safety_mode),
              context_tokens_used = COALESCE(?, context_tokens_used),
              context_firewall_saved_tokens = COALESCE(?, context_firewall_saved_tokens),
              owner_pid = ?,
              updated_at = ?
          WHERE id = ?
        `).run(
          status,
          updates?.total_tool_calls ?? null,
          updates?.iterations ?? null,
          updates?.last_error ?? null,
          updates?.safety_mode ?? null,
          updates?.context_tokens_used ?? null,
          updates?.context_firewall_saved_tokens ?? null,
          ownerPid,
          now,
          sessionId,
        );
      } else {
        db.prepare(`
          UPDATE agent_sessions
          SET status = ?,
              total_tool_calls = COALESCE(?, total_tool_calls),
              iterations = COALESCE(?, iterations),
              safety_mode = COALESCE(?, safety_mode),
              context_tokens_used = COALESCE(?, context_tokens_used),
              context_firewall_saved_tokens = COALESCE(?, context_firewall_saved_tokens),
              owner_pid = ?,
              updated_at = ?
          WHERE id = ?
        `).run(
          status,
          updates?.total_tool_calls ?? null,
          updates?.iterations ?? null,
          updates?.safety_mode ?? null,
          updates?.context_tokens_used ?? null,
          updates?.context_firewall_saved_tokens ?? null,
          ownerPid,
          now,
          sessionId,
        );
      }

      const mappedJobStatus: JobStatus =
        status === 'running'
          ? 'running'
          : status === 'error'
            ? 'failed'
            : status === 'terminated'
              ? 'cancelled'
              : status === 'paused' || status === 'waiting_input'
                ? 'waiting_approval'
                : 'completed';
      const mappedProgress =
        status === 'running' || status === 'paused' || status === 'waiting_input' ? 50 : 100;
      const stepDesc =
        status === 'running'
          ? 'Executing in isolated context window'
          : status === 'error'
            ? `Error: ${updates?.last_error ?? 'Execution failed'}`
            : status === 'terminated'
              ? 'Session terminated'
              : status === 'paused'
                ? 'Session paused'
                : status === 'waiting_input'
                  ? 'Waiting for input'
                  : 'Idle (ready for messages)';

      db.prepare(`
        UPDATE jobs
        SET status = ?,
            progress = ?,
            current_step = ?,
            updated_at = ?
        WHERE id = ? AND mode = 'interactive'
      `).run(mappedJobStatus, mappedProgress, stepDesc, now, sessionId);
    });

    logger.debug({ sessionId, status }, 'Session status updated');
    eventBus.emitJobEvent('job_updated', sessionId, { type: 'session', status, ...updates });
  }

  async terminateSession(sessionId: string): Promise<void> {
    await this.updateSessionStatus(sessionId, 'terminated');
    logger.info({ sessionId }, 'Session terminated');
  }

  // ── Session Inbox ──────────────────────────────────────────────

  async sendInboxMessage(
    msg: Omit<InboxMessageRecord, 'id' | 'read' | 'created_at'>,
  ): Promise<string> {
    const id = nanoid();
    const now = new Date().toISOString();
    const db = this.getDb();

    this.runInTransaction(() => {
      this.ensureSessionExistsSync(msg.sender_session_id);
      this.ensureSessionExistsSync(msg.recipient_session_id);

      db.prepare(`
        INSERT INTO session_inbox (id, sender_session_id, recipient_session_id, content, message_type, read, created_at)
        VALUES (?, ?, ?, ?, ?, 0, ?)
      `).run(id, msg.sender_session_id, msg.recipient_session_id, msg.content, msg.message_type, now);
    });

    logger.info(
      { messageId: id, sender: msg.sender_session_id, recipient: msg.recipient_session_id },
      'Inbox message sent',
    );
    eventBus.emitJobEvent('message_logged', msg.recipient_session_id, {
      messageId: id,
      sender: msg.sender_session_id,
      type: msg.message_type,
      isInbox: true,
    });
    return id;
  }

  async getInboxMessages(
    recipientSessionId: string,
    unreadOnly = true,
  ): Promise<InboxMessageRecord[]> {
    const sql = unreadOnly
      ? 'SELECT * FROM session_inbox WHERE recipient_session_id = ? AND read = 0 ORDER BY created_at ASC, rowid ASC'
      : 'SELECT * FROM session_inbox WHERE recipient_session_id = ? ORDER BY created_at ASC, rowid ASC';
    const rows = this.getDb().prepare(sql).all(recipientSessionId) as Record<string, unknown>[];
    return rows.map((r) => this.rowToInboxMessage(r));
  }

  async claimUnreadInboxMessages(recipientSessionId: string): Promise<InboxMessageRecord[]> {
    const db = this.getDb();
    return this.runInTransaction(() => {
      const rows = db
        .prepare(
          'SELECT * FROM session_inbox WHERE recipient_session_id = ? AND read = 0 ORDER BY created_at ASC, rowid ASC',
        )
        .all(recipientSessionId) as Record<string, unknown>[];

      if (rows.length > 0) {
        db.prepare(
          'UPDATE session_inbox SET read = 1 WHERE recipient_session_id = ? AND read = 0',
        ).run(recipientSessionId);
      }

      return rows.map((r) => ({
        ...this.rowToInboxMessage(r),
        read: true,
      }));
    });
  }

  async markInboxMessageRead(messageId: string): Promise<void> {
    this.getDb().prepare('UPDATE session_inbox SET read = 1 WHERE id = ?').run(messageId);
  }

  // ── Row Mappers ────────────────────────────────────────────────

  private rowToJob(row: Record<string, unknown>): JobRecord {
    return {
      id: row.id as string,
      goal: row.goal as string,
      mode: row.mode as JobRecord['mode'],
      pipeline_name: (row.pipeline_name as string) ?? undefined,
      workspace_path: (row.workspace_path as string) ?? undefined,
      safety_mode: row.safety_mode as SafetyMode,
      status: row.status as JobStatus,
      progress: row.progress as number,
      current_step: (row.current_step as string) ?? undefined,
      output: (row.output as string) ?? undefined,
      config: row.config ? safeJsonParse<Record<string, unknown> | undefined>(row.config, undefined) : undefined,
      created_at: row.created_at as string,
      updated_at: row.updated_at as string,
    };
  }

  private rowToCheckpoint(row: Record<string, unknown>): CheckpointRecord {
    return {
      id: row.id as string,
      job_id: row.job_id as string,
      stage_name: row.stage_name as string,
      action_description: row.action_description as string,
      status: row.status as CheckpointRecord['status'],
      feedback: (row.feedback as string) ?? undefined,
      created_at: row.created_at as string,
      resolved_at: (row.resolved_at as string) ?? undefined,
    };
  }

  private rowToSession(row: Record<string, unknown>): SessionRecord {
    return {
      id: row.id as string,
      parent_session_id: (row.parent_session_id as string) ?? undefined,
      name: row.name as string,
      role: row.role as string,
      provider: row.provider as string,
      model: row.model as string,
      status: row.status as SessionStatus,
      system_prompt: (row.system_prompt as string) ?? undefined,
      workspace_path: (row.workspace_path as string) ?? undefined,
      safety_mode: (row.safety_mode as SafetyMode) ?? undefined,
      depth: typeof row.depth === 'number' ? row.depth : 0,
      tier: (row.tier as ModelTier) ?? undefined,
      allowed_tools: row.allowed_tools
        ? safeJsonParse<string[] | undefined>(row.allowed_tools, undefined)
        : undefined,
      max_iterations: typeof row.max_iterations === 'number' ? row.max_iterations : undefined,
      context_tokens_used: typeof row.context_tokens_used === 'number' ? row.context_tokens_used : 0,
      context_firewall_saved_tokens:
        typeof row.context_firewall_saved_tokens === 'number' ? row.context_firewall_saved_tokens : 0,
      total_tool_calls: (row.total_tool_calls as number) ?? 0,
      iterations: (row.iterations as number) ?? 0,
      last_error: (row.last_error as string) ?? undefined,
      created_at: row.created_at as string,
      updated_at: row.updated_at as string,
    };
  }

  private rowToInboxMessage(row: Record<string, unknown>): InboxMessageRecord {
    return {
      id: row.id as string,
      sender_session_id: row.sender_session_id as string,
      recipient_session_id: row.recipient_session_id as string,
      content: row.content as string,
      message_type: row.message_type as InboxMessageRecord['message_type'],
      read: Boolean(row.read),
      created_at: row.created_at as string,
    };
  }
}
