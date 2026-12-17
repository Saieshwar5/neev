import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import {
  redactSecrets,
  type ContextSlice,
  type DailySpendSummary,
  type EventOrigin,
  type EventRole,
  type RunnerId,
  type TimelineEvent,
  type TopicChapter,
} from "@neev/core";

export interface AppendEventInput {
  origin: EventOrigin;
  role: EventRole;
  content: string;
  topicId?: string | null;
  runnerId?: RunnerId | null;
  model?: string | null;
  offRecord?: boolean;
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  durationMs?: number;
  rawCli?: string | null;
  contextSlices?: ContextSlice[] | null;
  meta?: Record<string, unknown> | null;
}

const STOP_WORDS = new Set([
  "a", "an", "the", "and", "or", "but", "to", "of", "for", "in", "on", "at", "by", "with",
  "from", "me", "my", "our", "your", "you", "i", "we", "it", "this", "that", "please",
  "can", "could", "would", "will", "do", "does", "did", "is", "are", "was", "were", "be",
  "get", "give", "show", "make", "tell", "let", "now", "today", "about", "what", "how",
  "reply", "only", "just", "some", "any", "into", "help", "need", "want",
]);

function deriveTopicTitle(text: string): string {
  const firstLine = text.split("\n")[0]?.trim() ?? "";
  const cleaned = firstLine.replace(/https?:\/\/\S+/g, "").replace(/[^\p{L}\p{N}\s-]/gu, " ").trim();
  const words = cleaned
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w.toLowerCase()));
  if (words.length >= 2) {
    return words.slice(0, 4).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");
  }
  const fallback = cleaned.slice(0, 36).trim();
  return fallback ? fallback[0]!.toUpperCase() + fallback.slice(1) : "General Work";
}

function tokenizeTopic(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOP_WORDS.has(w)),
  );
}

export class NeevStore {
  private db: DatabaseSync;

  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS topics (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        last_event_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        origin TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        topic_id TEXT,
        runner_id TEXT,
        model TEXT,
        off_record INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        raw_cli TEXT,
        context_slices TEXT,
        meta TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_events_origin_seq ON events(origin, seq);
      CREATE INDEX IF NOT EXISTS idx_events_topic ON events(topic_id, seq);
      CREATE INDEX IF NOT EXISTS idx_events_created ON events(created_at);

      CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(
        content,
        content='events',
        content_rowid='seq'
      );

      CREATE TRIGGER IF NOT EXISTS events_ai AFTER INSERT ON events BEGIN
        INSERT INTO events_fts(rowid, content) VALUES (new.seq, new.content);
      END;

      CREATE TRIGGER IF NOT EXISTS events_ad AFTER DELETE ON events BEGIN
        INSERT INTO events_fts(events_fts, rowid, content) VALUES('delete', old.seq, old.content);
      END;

      CREATE TABLE IF NOT EXISTS kv_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS outbound_audit (
        id TEXT PRIMARY KEY,
        channel TEXT NOT NULL,
        target TEXT NOT NULL,
        summary TEXT NOT NULL,
        origin TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  getLatestSeq(): number {
    const row = this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS s FROM events").get() as { s: number };
    return Number(row?.s ?? 0);
  }

  /** Auto-assign a read-only Topic Chapter for non-off-record interactive user messages. */
  assignTopicForMessage(content: string): string {
    const now = Date.now();
    const recent = this.db
      .prepare("SELECT id, title, last_event_at FROM topics ORDER BY last_event_at DESC LIMIT 8")
      .all() as { id: string; title: string; last_event_at: number }[];

    const msgTokens = tokenizeTopic(content);
    // Reuse latest topic if within 45 min and no strong divergence, OR if token overlap >= 2.
    for (const t of recent) {
      const topicTokens = tokenizeTopic(t.title);
      let overlap = 0;
      for (const tok of topicTokens) {
        if (msgTokens.has(tok)) overlap++;
      }
      if (overlap >= 1 && overlap >= Math.ceil(Math.min(topicTokens.size, msgTokens.size) / 2)) {
        this.db.prepare("UPDATE topics SET last_event_at = ? WHERE id = ?").run(now, t.id);
        return t.id;
      }
    }

    const latest = recent[0];
    if (latest && now - latest.last_event_at < 20 * 60_000 && msgTokens.size <= 3) {
      this.db.prepare("UPDATE topics SET last_event_at = ? WHERE id = ?").run(now, latest.id);
      return latest.id;
    }

    const id = `top_${randomBytes(4).toString("hex")}`;
    const title = deriveTopicTitle(content);
    this.db
      .prepare("INSERT INTO topics (id, title, summary, created_at, last_event_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, title, content.slice(0, 140), now, now);
    return id;
  }

  appendEvent(input: AppendEventInput): TimelineEvent {
    const id = `ev_${randomBytes(6).toString("hex")}`;
    const now = Date.now();
    const offRecord = input.offRecord ? 1 : 0;
    const safeContent = redactSecrets(input.content);
    const safeRaw = input.rawCli ? redactSecrets(input.rawCli) : null;

    let topicId = input.topicId ?? null;
    if (!topicId && !offRecord && input.origin === "interactive" && input.role === "user") {
      topicId = this.assignTopicForMessage(safeContent);
    }

    const stmt = this.db.prepare(`
      INSERT INTO events (
        id, origin, role, content, topic_id, runner_id, model, off_record,
        cost_usd, input_tokens, output_tokens, duration_ms, raw_cli, context_slices, meta, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const info = stmt.run(
      id,
      input.origin,
      input.role,
      safeContent,
      topicId,
      input.runnerId ?? null,
      input.model ?? null,
      offRecord,
      input.costUsd ?? 0,
      input.inputTokens ?? 0,
      input.outputTokens ?? 0,
      input.durationMs ?? 0,
      safeRaw,
      input.contextSlices ? JSON.stringify(input.contextSlices) : null,
      input.meta ? JSON.stringify(input.meta) : null,
      now,
    );

    if (topicId) {
      this.db.prepare("UPDATE topics SET last_event_at = ? WHERE id = ?").run(now, topicId);
    }

    return {
      id,
      seq: Number(info.lastInsertRowid),
      origin: input.origin,
      role: input.role,
      content: safeContent,
      topicId,
      runnerId: input.runnerId ?? null,
      model: input.model ?? null,
      offRecord: Boolean(offRecord),
      costUsd: input.costUsd ?? 0,
      inputTokens: input.inputTokens ?? 0,
      outputTokens: input.outputTokens ?? 0,
      durationMs: input.durationMs ?? 0,
      rawCli: safeRaw,
      contextSlices: input.contextSlices ?? null,
      meta: input.meta ?? null,
      createdAt: now,
    };
  }

  private hydrateEvent(row: Record<string, unknown>): TimelineEvent {
    return {
      id: String(row.id),
      seq: Number(row.seq),
      origin: row.origin as EventOrigin,
      role: row.role as EventRole,
      content: String(row.content),
      topicId: row.topic_id ? String(row.topic_id) : null,
      runnerId: row.runner_id ? (String(row.runner_id) as RunnerId) : null,
      model: row.model ? String(row.model) : null,
      offRecord: Number(row.off_record) === 1,
      costUsd: Number(row.cost_usd ?? 0),
      inputTokens: Number(row.input_tokens ?? 0),
      outputTokens: Number(row.output_tokens ?? 0),
      durationMs: Number(row.duration_ms ?? 0),
      rawCli: row.raw_cli ? String(row.raw_cli) : null,
      contextSlices: row.context_slices ? (JSON.parse(String(row.context_slices)) as ContextSlice[]) : null,
      meta: row.meta ? (JSON.parse(String(row.meta)) as Record<string, unknown>) : null,
      createdAt: Number(row.created_at),
    };
  }

  listEvents(opts: { origin?: EventOrigin; topicId?: string; limit?: number } = {}): TimelineEvent[] {
    const limit = Math.min(Math.max(opts.limit ?? 120, 1), 500);
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (opts.origin) {
      clauses.push("origin = ?");
      params.push(opts.origin);
    }
    if (opts.topicId) {
      clauses.push("topic_id = ?");
      params.push(opts.topicId);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM (SELECT * FROM events ${where} ORDER BY seq DESC LIMIT ?) ORDER BY seq ASC`)
      .all(...params, limit) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateEvent(r));
  }

  searchEvents(query: string, limit = 30): TimelineEvent[] {
    const clean = query.trim().replace(/['"]/g, " ");
    if (!clean) return [];
    const ftsQuery = clean
      .split(/\s+/)
      .filter(Boolean)
      .map((term) => `"${term}"*`)
      .join(" AND ");
    try {
      const rows = this.db
        .prepare(
          `SELECT e.* FROM events_fts f JOIN events e ON e.seq = f.rowid
           WHERE events_fts MATCH ? AND e.off_record = 0
           ORDER BY e.seq DESC LIMIT ?`,
        )
        .all(ftsQuery, limit) as Record<string, unknown>[];
      return rows.map((r) => this.hydrateEvent(r));
    } catch {
      const like = `%${clean}%`;
      const rows = this.db
        .prepare("SELECT * FROM events WHERE content LIKE ? AND off_record = 0 ORDER BY seq DESC LIMIT ?")
        .all(like, limit) as Record<string, unknown>[];
      return rows.map((r) => this.hydrateEvent(r));
    }
  }

  listTopics(limit = 40): TopicChapter[] {
    const rows = this.db
      .prepare(
        `SELECT t.id, t.title, t.summary, t.created_at, t.last_event_at,
                COUNT(e.seq) AS event_count
         FROM topics t
         LEFT JOIN events e ON e.topic_id = t.id AND e.off_record = 0
         GROUP BY t.id
         ORDER BY t.last_event_at DESC
         LIMIT ?`,
      )
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      summary: String(r.summary ?? ""),
      eventCount: Number(r.event_count ?? 0),
      createdAt: Number(r.created_at),
      lastEventAt: Number(r.last_event_at),
    }));
  }

  clearOffRecordEvents(): number {
    const info = this.db.prepare("DELETE FROM events WHERE off_record = 1").run();
    return Number(info.changes ?? 0);
  }

  getDailySpend(dailyCapUsd: number): DailySpendSummary {
    const now = new Date();
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const row = this.db
      .prepare(
        `SELECT
          SUM(CASE WHEN runner_id IN ('agy', 'codex', 'claude') THEN 1 ELSE 0 END) AS cli_turns,
          SUM(CASE WHEN runner_id = 'pi' THEN 1 ELSE 0 END) AS api_turns,
          COALESCE(SUM(cost_usd), 0) AS api_spend,
          COALESCE(SUM(input_tokens), 0) AS in_toks,
          COALESCE(SUM(output_tokens), 0) AS out_toks
         FROM events
         WHERE role = 'assistant' AND created_at >= ?`,
      )
      .get(startOfDay) as Record<string, unknown>;

    return {
      date: now.toISOString().slice(0, 10),
      cliTurns: Number(row?.cli_turns ?? 0),
      apiTurns: Number(row?.api_turns ?? 0),
      apiSpendUsd: Number(row?.api_spend ?? 0),
      dailyCapUsd,
      totalInputTokens: Number(row?.in_toks ?? 0),
      totalOutputTokens: Number(row?.out_toks ?? 0),
    };
  }

  getKv(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM kv_state WHERE key = ?").get(key) as { value?: string } | undefined;
    return row?.value ?? null;
  }

  setKv(key: string, value: string): void {
    this.db
      .prepare(
        "INSERT INTO kv_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      )
      .run(key, value, Date.now());
  }

  setRunnerCooldown(runnerId: RunnerId, untilMs: number): void {
    this.setKv(`cooldown:${runnerId}`, String(untilMs));
  }

  getRunnerCooldown(runnerId: RunnerId): number | null {
    const raw = this.getKv(`cooldown:${runnerId}`);
    if (!raw) return null;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= Date.now()) return null;
    return n;
  }

  recordOutbound(channel: string, target: string, summary: string, origin: EventOrigin): void {
    const id = `aud_${randomBytes(5).toString("hex")}`;
    this.db
      .prepare("INSERT INTO outbound_audit (id, channel, target, summary, origin, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, channel, target, redactSecrets(summary), origin, Date.now());
  }

  listOutboundAudit(limit = 50): { id: string; channel: string; target: string; summary: string; origin: string; createdAt: number }[] {
    const rows = this.db
      .prepare("SELECT * FROM outbound_audit ORDER BY created_at DESC LIMIT ?")
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      channel: String(r.channel),
      target: String(r.target),
      summary: String(r.summary),
      origin: String(r.origin),
      createdAt: Number(r.created_at),
    }));
  }
}
