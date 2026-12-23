import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import {
  redactSecrets,
  type ActionKind,
  type AgentTask,
  type AgentTaskMessage,
  type AgentTaskOrigin,
  type AgentTaskStatus,
  type SessionTransport,
  type ApprovalCard,
  type AsyncJob,
  type CommitmentRecord,
  type CompactionStructuredData,
  type ContextCompaction,
  type ContextSlice,
  type DailySpendSummary,
  type DecisionRecord,
  type DeliverableItem,
  type EntityDossier,
  type EntityEdge,
  type EventOrigin,
  type EventRole,
  type EventTriggerRule,
  type HeartbeatConfig,
  type HomePanel,
  type HomePanelAccent,
  type HomePanelKind,
  type LiveConnectorEvent,
  type McpWatcherRule,
  type MemoryEpisode,
  type MemoryEpisodeKind,
  type MemoryFact,
  type MemoryPermanence,
  type MemoryQuizQuestionResult,
  type MemoryQuizRun,
  type MemoryReviewStatus,
  type MemoryTrust,
  type MemoryType,
  type NeedsMeCallbackSpec,
  type NeedsMeCategory,
  type NeedsMeDeliverySurface,
  type NeedsMeItem,
  type NeedsMeKind,
  type NeedsMePayload,
  type NeedsMeResponsePayload,
  type NeedsMeUrgency,
  type PersonCard,
  type ProspectiveMemory,
  type ProspectiveMemoryStatus,
  type QuietHandledReceipt,
  type RunnerId,
  type ScheduleDeliveryMode,
  type ScheduleEscalationPolicy,
  type ScheduleIntervalSpec,
  type ScheduleKind,
  type ScheduleRule,
  type ScheduleRunRecord,
  type ScheduleStatus,
  type SleepRunSummary,
  type TaskItem,
  type TimelineEvent,
  type TopicChapter,
  type TopicKind,
  type TriggerActionMode,
  type TriggerCondition,
  type TriggerRunRecord,
  type TriggerSource,
  type UndoSnapshot,
  type WebhookAuthMode,
  type WeeklyReflectionRun,
  type WebhookEndpointRule,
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

export const MEMORY_HALF_LIFE_DAYS: Record<MemoryPermanence, number> = {
  short: 10,
  medium: 45,
  long: 180,
  immutable: Number.POSITIVE_INFINITY,
};

export const MEMORY_TRUST_RANK: Record<MemoryTrust, number> = {
  external: 1,
  inferred: 2,
  stated: 3,
  pinned: 4,
};

const PRIVATE_PII_RE =
  /\b(phone\s+number|mobile\s+number|login\s+email|email\s+address|home\s+address|residential\s+address|gstin|pan\s+card|aadhaar|bank\s+account|ifsc|credit\s+card|passport\s+number|credentials\s+stored)\b|\b\+?\d{10,13}\b|\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/i;

const CURRENT_STATE_RE =
  /\b(actively\s+applying|job\s+hunting|preparing\s+for|currently\s+traveling|traveling\s+to|exploring\s+startup|interview\s+with|looking\s+for\s+a\s+job|currently\s+living|in\s+progress)\b/i;

export function detectPrivateMemory(content: string): boolean {
  return PRIVATE_PII_RE.test(content);
}

export function inferMemoryType(category: string, content: string): MemoryType {
  const c = (category || "").trim().toLowerCase();
  if (
    c === "identity" ||
    c === "preference" ||
    c === "rule" ||
    c === "current_state" ||
    c === "project" ||
    c === "commitment" ||
    c === "person" ||
    c === "decision" ||
    c === "episode" ||
    c === "playbook" ||
    c === "insight"
  ) {
    return c;
  }
  if (c === "constraint") return "rule";
  if (CURRENT_STATE_RE.test(content) && (c === "project" || c === "fact" || c === "")) {
    return "current_state";
  }
  if (c === "project") return "project";
  if (c === "person") return "person";
  if (c === "preference") return "preference";
  return "identity";
}

export function normalizeStructKey(val: string | null | undefined): string | null {
  if (!val) return null;
  const clean = val
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 64);
  return clean || null;
}

/**
 * Deterministically extract structured `(subject, key, value, scope)` for common factual statements
 * so both migrated legacy memories and simple statements support exact key replacement.
 */
export function extractStructuredTriple(content: string): {
  subject: string | null;
  key: string | null;
  value: string | null;
  scope: string | null;
} {
  const s = content.replace(/\s+/g, " ").trim();
  const shoeMatch = /\bshoe\s+size\s+(?:is\s+)?([A-Z]{0,3}\s*\d+(?:\.\d+)?)/i.exec(s);
  if (shoeMatch?.[1]) {
    return { subject: "user", key: "shoe_size", value: shoeMatch[1].trim(), scope: "shopping" };
  }
  const phoneMatch = /\bphone\s+number\s+(?:is\s+)?(\+?\d[\d\s-]{8,14}\d)/i.exec(s);
  if (phoneMatch?.[1]) {
    return { subject: "user", key: "phone_number", value: phoneMatch[1].trim(), scope: "contact" };
  }
  const ctcMatch = /\bexpected\s+ctc\s+(?:is|of)\s+([0-9.]+\s*(?:lpa|lakhs?|usd|inr)?)/i.exec(s);
  if (ctcMatch?.[1]) {
    return { subject: "user", key: "expected_ctc", value: ctcMatch[1].trim(), scope: "career" };
  }
  const noticeMatch = /\bnotice\s+period\s+(?:is\s+)?(\d+\s*(?:days?|weeks?|months?))/i.exec(s);
  if (noticeMatch?.[1]) {
    return { subject: "user", key: "notice_period", value: noticeMatch[1].trim(), scope: "career" };
  }
  const budgetMatch = /\b(?:typical\s+)?budget\s+(?:is\s+)?(under\s+[\d,]+\s*(?:inr|usd|rs|₹)?|[\d,]+\s*(?:inr|usd|rs|₹))/i.exec(s);
  if (budgetMatch?.[1]) {
    return { subject: "user", key: "shopping_budget", value: budgetMatch[1].trim(), scope: "shopping" };
  }
  const emailMatch = /\b(\w+)\s+login\s+email\s+(?:is\s+)?([^\s,()]+@[^\s,()]+)/i.exec(s);
  if (emailMatch?.[1] && emailMatch?.[2]) {
    return {
      subject: "user",
      key: `${emailMatch[1].toLowerCase()}_login_email`,
      value: emailMatch[2].trim(),
      scope: "accounts",
    };
  }
  const nameMatch = /\b(?:founder's|user's|my)\s+name\s+is\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/.exec(s);
  if (nameMatch?.[1]) {
    return { subject: "user", key: "full_name", value: nameMatch[1].trim(), scope: "identity" };
  }
  return { subject: null, key: null, value: null, scope: null };
}

/**
 * Ebbinghaus exponential half-life decay curve.
 * `immutable` memories never decay (always 1.0); active recalls boost base `strength`
 * and reset `lastUsedAt` so frequently used memories stay sharp indefinitely.
 */
export function computeEffectiveMemoryStrength(
  permanence: MemoryPermanence,
  baseStrength: number,
  lastUsedAt: number,
  now = Date.now(),
): number {
  if (permanence === "immutable") return 1.0;
  const halfLife = MEMORY_HALF_LIFE_DAYS[permanence] ?? 45;
  const ageDays = Math.max(0, (now - lastUsedAt) / (24 * 60 * 60_000));
  const clampedBase = Math.max(0.05, Math.min(1.0, Number.isFinite(baseStrength) ? baseStrength : 0.78));
  const eff = clampedBase * Math.pow(0.5, ageDays / halfLife);
  return Math.round(Math.max(0, Math.min(1, eff)) * 1000) / 1000;
}

export type EmbeddingItemType = "memory" | "episode" | "event" | "topic" | "round" | "prospective";

const QUICK_FILE_RE = /\b[\w.-]+\.(?:ts|tsx|js|json|md|stl|pdf|csv|xlsx|docx|pptx|html|py|sql|yaml|yml)\b/gi;
const QUICK_PROPER_RE = /\b([A-Z][a-zA-Z0-9_-]{2,}(?:\s+[A-Z][a-zA-Z0-9_-]{2,}){0,2})\b/g;
const QUICK_SKIP_ENTITIES = new Set([
  "The", "This", "That", "These", "Those", "What", "When", "Where", "Why", "How", "Who",
  "Please", "Thanks", "Thank", "Hello", "Hey", "Sure", "Yes", "Can", "Could", "Would",
  "Should", "Will", "Let", "Make", "Show", "Give", "Tell", "Check", "Open", "Run",
  "User", "Agent", "Assistant", "Founder", "Monday", "Tuesday", "Wednesday", "Thursday",
  "Friday", "Saturday", "Sunday", "Today", "Tomorrow", "Yesterday", "Now", "Here",
  "You", "Your", "Yours", "Task", "Tasks", "Got", "Done", "Great", "Good", "Note",
  "Summary", "Next", "First", "Second", "Third", "Also", "Just", "Still", "Before", "After",
]);

/** Fast (<0.2ms) entity & filename extractor used directly on event write and backfill. */
export function extractQuickEntities(text: string): string[] {
  if (!text || text.length < 4) return [];
  const found = new Map<string, string>();
  for (const m of text.matchAll(QUICK_FILE_RE)) {
    const val = m[0].trim();
    if (val.length >= 4 && val.length <= 64) found.set(val.toLowerCase(), val);
  }
  for (const m of text.matchAll(QUICK_PROPER_RE)) {
    const val = (m[1] ?? "").trim();
    const firstWord = val.split(/\s+/)[0] ?? "";
    if (val.length >= 3 && val.length <= 50 && !QUICK_SKIP_ENTITIES.has(val) && !QUICK_SKIP_ENTITIES.has(firstWord)) {
      found.set(val.toLowerCase(), val);
    }
    if (found.size >= 10) break;
  }
  return [...found.values()].slice(0, 10);
}

export class NeevStore {
  private db: DatabaseSync;

  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA busy_timeout = 5000;");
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
        kind TEXT NOT NULL DEFAULT 'topic',
        archived INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        last_event_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS event_topics (
        event_id TEXT NOT NULL,
        topic_id TEXT NOT NULL,
        PRIMARY KEY (event_id, topic_id)
      );

      CREATE INDEX IF NOT EXISTS idx_event_topics_topic ON event_topics(topic_id);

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

      CREATE TRIGGER IF NOT EXISTS events_au AFTER UPDATE OF content ON events BEGIN
        INSERT INTO events_fts(events_fts, rowid, content) VALUES('delete', old.seq, old.content);
        INSERT INTO events_fts(rowid, content) VALUES (new.seq, new.content);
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

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open',
        priority TEXT NOT NULL DEFAULT 'medium',
        due_date TEXT,
        source_event_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        origin TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        action_kind TEXT NOT NULL,
        summary TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'waiting',
        result_summary TEXT,
        turn_id TEXT,
        job_id TEXT,
        created_at INTEGER NOT NULL,
        decided_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS undo_snapshots (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        kind TEXT NOT NULL,
        target TEXT NOT NULL,
        before_json TEXT,
        undone INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS deliverables (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL,
        kind TEXT NOT NULL,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        summary TEXT NOT NULL DEFAULT '',
        source_turn_id TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        prompt TEXT NOT NULL,
        origin TEXT NOT NULL,
        runner_id TEXT NOT NULL,
        model TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        step_count INTEGER NOT NULL DEFAULT 0,
        max_steps INTEGER NOT NULL DEFAULT 30,
        max_duration_ms INTEGER NOT NULL DEFAULT 900000,
        max_spend_usd REAL NOT NULL DEFAULT 0.5,
        spend_usd REAL NOT NULL DEFAULT 0,
        progress_text TEXT NOT NULL DEFAULT 'Queued',
        result_text TEXT,
        logs_json TEXT NOT NULL DEFAULT '[]',
        parent_turn_id TEXT,
        lease_owner TEXT,
        lease_until INTEGER,
        created_at INTEGER NOT NULL,
        started_at INTEGER,
        finished_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'fact',
        permanence TEXT NOT NULL DEFAULT 'long',
        entities_json TEXT NOT NULL DEFAULT '[]',
        source_event_id TEXT,
        source_quote TEXT,
        valid_until INTEGER,
        archived INTEGER NOT NULL DEFAULT 0,
        sleep_run_id TEXT,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
        content,
        category,
        entities_json,
        content='memories',
        content_rowid='rowid'
      );

      CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
        INSERT INTO memories_fts(rowid, content, category, entities_json)
        VALUES (new.rowid, new.content, new.category, new.entities_json);
      END;

      CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
        INSERT INTO memories_fts(memories_fts, rowid, content, category, entities_json)
        VALUES ('delete', old.rowid, old.content, old.category, old.entities_json);
      END;

      CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE OF content, category, entities_json ON memories BEGIN
        INSERT INTO memories_fts(memories_fts, rowid, content, category, entities_json)
        VALUES ('delete', old.rowid, old.content, old.category, old.entities_json);
        INSERT INTO memories_fts(rowid, content, category, entities_json)
        VALUES (new.rowid, new.content, new.category, new.entities_json);
      END;

      CREATE TABLE IF NOT EXISTS episodes (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'task',
        entities_json TEXT NOT NULL DEFAULT '[]',
        source_id TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS episodes_fts USING fts5(
        title,
        summary,
        entities_json,
        content='episodes',
        content_rowid='rowid'
      );

      CREATE TRIGGER IF NOT EXISTS episodes_ai AFTER INSERT ON episodes BEGIN
        INSERT INTO episodes_fts(rowid, title, summary, entities_json)
        VALUES (new.rowid, new.title, new.summary, new.entities_json);
      END;

      CREATE TRIGGER IF NOT EXISTS episodes_ad AFTER DELETE ON episodes BEGIN
        INSERT INTO episodes_fts(episodes_fts, rowid, title, summary, entities_json)
        VALUES ('delete', old.rowid, old.title, old.summary, old.entities_json);
      END;

      CREATE TRIGGER IF NOT EXISTS episodes_au AFTER UPDATE OF title, summary, entities_json ON episodes BEGIN
        INSERT INTO episodes_fts(episodes_fts, rowid, title, summary, entities_json)
        VALUES ('delete', old.rowid, old.title, old.summary, old.entities_json);
        INSERT INTO episodes_fts(rowid, title, summary, entities_json)
        VALUES (new.rowid, new.title, new.summary, new.entities_json);
      END;

      CREATE TABLE IF NOT EXISTS sleep_runs (
        id TEXT PRIMARY KEY,
        ran_at INTEGER NOT NULL,
        turns_scanned INTEGER NOT NULL DEFAULT 0,
        facts_added INTEGER NOT NULL DEFAULT 0,
        facts_decayed INTEGER NOT NULL DEFAULT 0,
        profile_updated INTEGER NOT NULL DEFAULT 0,
        undone INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS compactions (
        id TEXT PRIMARY KEY,
        from_seq INTEGER NOT NULL,
        to_seq INTEGER NOT NULL,
        turns_compacted INTEGER NOT NULL DEFAULT 0,
        summary TEXT NOT NULL,
        structured_json TEXT NOT NULL DEFAULT '{}',
        token_estimate INTEGER NOT NULL DEFAULT 0,
        model_window INTEGER NOT NULL DEFAULT 128000,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS embeddings (
        item_type TEXT NOT NULL,
        item_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        dim INTEGER NOT NULL,
        vector_blob BLOB NOT NULL,
        text_hash TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (item_type, item_id)
      );

      CREATE TABLE IF NOT EXISTS file_index (
        id TEXT PRIMARY KEY,
        root_id TEXT NOT NULL,
        rel_path TEXT NOT NULL,
        name TEXT NOT NULL,
        ext TEXT NOT NULL,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        mtime_ms INTEGER NOT NULL DEFAULT 0,
        content TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_file_index_root ON file_index(root_id, rel_path);

      CREATE VIRTUAL TABLE IF NOT EXISTS file_index_fts USING fts5(
        name,
        rel_path,
        content,
        content='file_index',
        content_rowid='rowid'
      );

      CREATE TRIGGER IF NOT EXISTS file_index_ai AFTER INSERT ON file_index BEGIN
        INSERT INTO file_index_fts(rowid, name, rel_path, content)
        VALUES (new.rowid, new.name, new.rel_path, new.content);
      END;

      CREATE TRIGGER IF NOT EXISTS file_index_ad AFTER DELETE ON file_index BEGIN
        INSERT INTO file_index_fts(file_index_fts, rowid, name, rel_path, content)
        VALUES ('delete', old.rowid, old.name, old.rel_path, old.content);
      END;

      CREATE TRIGGER IF NOT EXISTS file_index_au AFTER UPDATE OF name, rel_path, content ON file_index BEGIN
        INSERT INTO file_index_fts(file_index_fts, rowid, name, rel_path, content)
        VALUES ('delete', old.rowid, old.name, old.rel_path, old.content);
        INSERT INTO file_index_fts(rowid, name, rel_path, content)
        VALUES (new.rowid, new.name, new.rel_path, new.content);
      END;

      CREATE TABLE IF NOT EXISTS connector_events (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        kind TEXT NOT NULL,
        resource_uri TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        payload_json TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_connector_events_created ON connector_events(created_at DESC);

      CREATE TABLE IF NOT EXISTS home_panels (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        subtitle TEXT NOT NULL DEFAULT '',
        size INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 0,
        pinned INTEGER NOT NULL DEFAULT 0,
        accent TEXT NOT NULL DEFAULT 'terracotta',
        updated_by TEXT NOT NULL DEFAULT 'system',
        data_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS needs_me_items (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL DEFAULT 'blocked_job',
        severity TEXT NOT NULL DEFAULT 'medium',
        title TEXT NOT NULL,
        impact TEXT NOT NULL DEFAULT '',
        recommendation TEXT NOT NULL DEFAULT '',
        primary_label TEXT NOT NULL DEFAULT 'Approve',
        secondary_label TEXT NOT NULL DEFAULT 'Decline',
        right_target_json TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        snoozed_until INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS schedules (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        cron_expr TEXT NOT NULL,
        prompt TEXT NOT NULL,
        builtin_action TEXT,
        runner_id TEXT,
        enabled INTEGER NOT NULL DEFAULT 0,
        respect_quiet_hours INTEGER NOT NULL DEFAULT 1,
        next_run_at INTEGER,
        last_run_at INTEGER,
        last_status TEXT NOT NULL DEFAULT 'idle',
        last_job_id TEXT,
        last_note TEXT NOT NULL DEFAULT '',
        run_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS event_triggers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'any',
        match_query TEXT NOT NULL DEFAULT '',
        prompt_template TEXT NOT NULL,
        cooldown_minutes INTEGER NOT NULL DEFAULT 15,
        enabled INTEGER NOT NULL DEFAULT 0,
        fire_count INTEGER NOT NULL DEFAULT 0,
        last_fired_at INTEGER,
        last_job_id TEXT,
        last_note TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    this.seedDefaultHomePanelsIfEmpty();
    this.seedDefaultAutonomyIfEmpty();
    this.migrateAgentTasks();
  }

  private hasColumn(table: string, column: string): boolean {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    return cols.some((c) => c.name === column);
  }

  /** Async Agent Engine: durable tasks + per-task transcript, schedule provenance. */
  private migrateAgentTasks(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agent_tasks (
        id TEXT PRIMARY KEY,
        number INTEGER NOT NULL,
        title TEXT NOT NULL,
        prompt TEXT NOT NULL,
        status TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        model TEXT NOT NULL DEFAULT '',
        provider_override INTEGER NOT NULL DEFAULT 0,
        session_id TEXT,
        transport TEXT,
        origin TEXT NOT NULL,
        schedule_id TEXT,
        topic_id TEXT,
        source_event_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        started_at INTEGER,
        finished_at INTEGER,
        last_progress TEXT NOT NULL DEFAULT '',
        progress_pct INTEGER,
        result_summary TEXT,
        error TEXT,
        question TEXT,
        attempts INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_agent_tasks_status ON agent_tasks(status, created_at);
      CREATE TABLE IF NOT EXISTS agent_task_messages (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        pending INTEGER NOT NULL DEFAULT 0,
        event_id TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_agent_task_messages_task ON agent_task_messages(task_id, created_at);
      CREATE TABLE IF NOT EXISTS articles (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        subtitle TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT 'Visual Guide',
        read_minutes INTEGER NOT NULL DEFAULT 1,
        summary TEXT NOT NULL DEFAULT '',
        highlights TEXT NOT NULL DEFAULT '',
        cover_svg TEXT,
        file_path TEXT NOT NULL,
        message_event_id TEXT,
        task_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_articles_created ON articles(created_at DESC);
    `);
    if (!this.hasColumn("schedules", "created_by")) {
      this.db.exec("ALTER TABLE schedules ADD COLUMN created_by TEXT NOT NULL DEFAULT 'user'");
      this.db.exec("UPDATE schedules SET created_by = 'system' WHERE id IN ('sched_morning_brief', 'sched_nightly_sleep')");
    }
    if (!this.hasColumn("schedules", "last_task_id")) {
      this.db.exec("ALTER TABLE schedules ADD COLUMN last_task_id TEXT");
    }
    if (!this.hasColumn("schedules", "kind")) {
      this.db.exec("ALTER TABLE schedules ADD COLUMN kind TEXT NOT NULL DEFAULT 'recurring'");
    }
    if (!this.hasColumn("schedules", "status")) {
      this.db.exec("ALTER TABLE schedules ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
    }
    if (!this.hasColumn("schedules", "interval_spec_json")) {
      this.db.exec("ALTER TABLE schedules ADD COLUMN interval_spec_json TEXT");
    }
    if (!this.hasColumn("schedules", "expires_at")) {
      this.db.exec("ALTER TABLE schedules ADD COLUMN expires_at INTEGER");
    }
    if (!this.hasColumn("schedules", "max_runs")) {
      this.db.exec("ALTER TABLE schedules ADD COLUMN max_runs INTEGER");
    }
    if (!this.hasColumn("schedules", "stop_condition")) {
      this.db.exec("ALTER TABLE schedules ADD COLUMN stop_condition TEXT");
    }
    if (!this.hasColumn("schedules", "delivery_mode")) {
      this.db.exec("ALTER TABLE schedules ADD COLUMN delivery_mode TEXT NOT NULL DEFAULT 'always_chat'");
    }
    if (!this.hasColumn("schedules", "escalation_policy")) {
      this.db.exec("ALTER TABLE schedules ADD COLUMN escalation_policy TEXT NOT NULL DEFAULT 'auto_expire_silent'");
    }
    if (!this.hasColumn("schedules", "state_json")) {
      this.db.exec("ALTER TABLE schedules ADD COLUMN state_json TEXT");
    }
    if (!this.hasColumn("schedules", "snoozed_until")) {
      this.db.exec("ALTER TABLE schedules ADD COLUMN snoozed_until INTEGER");
    }
    if (!this.hasColumn("schedules", "resolved_at")) {
      this.db.exec("ALTER TABLE schedules ADD COLUMN resolved_at INTEGER");
    }
    if (!this.hasColumn("schedules", "resolved_note")) {
      this.db.exec("ALTER TABLE schedules ADD COLUMN resolved_note TEXT");
    }
    if (!this.hasColumn("schedules", "auto_match_keywords_json")) {
      this.db.exec("ALTER TABLE schedules ADD COLUMN auto_match_keywords_json TEXT");
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schedule_runs (
        id TEXT PRIMARY KEY,
        schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
        ran_at INTEGER NOT NULL,
        outcome TEXT NOT NULL DEFAULT 'ok',
        summary TEXT NOT NULL DEFAULT '',
        diff_detected INTEGER NOT NULL DEFAULT 0,
        next_wake_reason TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_schedule_runs_sched ON schedule_runs(schedule_id, ran_at DESC);
    `);
    // v7 Universal Event Triggers, Inbound Webhooks, $0 MCP Watchers & Rich 8-Type Needs Me
    if (!this.hasColumn("event_triggers", "event_kind")) {
      this.db.exec("ALTER TABLE event_triggers ADD COLUMN event_kind TEXT");
    }
    if (!this.hasColumn("event_triggers", "conditions_json")) {
      this.db.exec("ALTER TABLE event_triggers ADD COLUMN conditions_json TEXT");
    }
    if (!this.hasColumn("event_triggers", "action_mode")) {
      this.db.exec("ALTER TABLE event_triggers ADD COLUMN action_mode TEXT NOT NULL DEFAULT 'draft_and_ask'");
    }
    if (!this.hasColumn("event_triggers", "last_task_id")) {
      this.db.exec("ALTER TABLE event_triggers ADD COLUMN last_task_id TEXT");
    }
    if (!this.hasColumn("needs_me_items", "kind")) {
      this.db.exec("ALTER TABLE needs_me_items ADD COLUMN kind TEXT");
    }
    if (!this.hasColumn("needs_me_items", "urgency")) {
      this.db.exec("ALTER TABLE needs_me_items ADD COLUMN urgency TEXT NOT NULL DEFAULT 'normal'");
    }
    if (!this.hasColumn("needs_me_items", "payload_json")) {
      this.db.exec("ALTER TABLE needs_me_items ADD COLUMN payload_json TEXT");
    }
    if (!this.hasColumn("needs_me_items", "on_approve_json")) {
      this.db.exec("ALTER TABLE needs_me_items ADD COLUMN on_approve_json TEXT");
    }
    if (!this.hasColumn("needs_me_items", "response_json")) {
      this.db.exec("ALTER TABLE needs_me_items ADD COLUMN response_json TEXT");
    }
    if (!this.hasColumn("needs_me_items", "task_id")) {
      this.db.exec("ALTER TABLE needs_me_items ADD COLUMN task_id TEXT");
    }
    if (!this.hasColumn("needs_me_items", "mission_id")) {
      this.db.exec("ALTER TABLE needs_me_items ADD COLUMN mission_id TEXT");
    }
    if (!this.hasColumn("needs_me_items", "trigger_id")) {
      this.db.exec("ALTER TABLE needs_me_items ADD COLUMN trigger_id TEXT");
    }
    if (!this.hasColumn("needs_me_items", "trigger_event_id")) {
      this.db.exec("ALTER TABLE needs_me_items ADD COLUMN trigger_event_id TEXT");
    }
    if (!this.hasColumn("needs_me_items", "dedupe_key")) {
      this.db.exec("ALTER TABLE needs_me_items ADD COLUMN dedupe_key TEXT");
    }
    if (!this.hasColumn("needs_me_items", "expires_at")) {
      this.db.exec("ALTER TABLE needs_me_items ADD COLUMN expires_at INTEGER");
    }
    if (!this.hasColumn("needs_me_items", "surface")) {
      this.db.exec("ALTER TABLE needs_me_items ADD COLUMN surface TEXT NOT NULL DEFAULT 'away_desk'");
    }
    if (!this.hasColumn("approvals", "reason")) {
      this.db.exec("ALTER TABLE approvals ADD COLUMN reason TEXT");
    }
    if (!this.hasColumn("approvals", "task_title")) {
      this.db.exec("ALTER TABLE approvals ADD COLUMN task_title TEXT");
    }
    if (!this.hasColumn("approvals", "surface")) {
      this.db.exec("ALTER TABLE approvals ADD COLUMN surface TEXT NOT NULL DEFAULT 'chat'");
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS trigger_runs (
        id TEXT PRIMARY KEY,
        trigger_id TEXT NOT NULL REFERENCES event_triggers(id) ON DELETE CASCADE,
        event_id TEXT,
        source TEXT NOT NULL DEFAULT '',
        event_title TEXT NOT NULL DEFAULT '',
        ran_at INTEGER NOT NULL,
        outcome TEXT NOT NULL DEFAULT 'fired',
        task_id TEXT,
        note TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_trigger_runs_trig ON trigger_runs(trigger_id, ran_at DESC);

      CREATE TABLE IF NOT EXISTS webhook_endpoints (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL,
        auth_mode TEXT NOT NULL DEFAULT 'bearer',
        secret TEXT NOT NULL,
        event_kind_path TEXT,
        title_path TEXT,
        summary_path TEXT,
        dedupe_key_path TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        hit_count INTEGER NOT NULL DEFAULT 0,
        last_hit_at INTEGER,
        last_event_title TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS mcp_watchers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        server_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        tool_args_json TEXT NOT NULL DEFAULT '{}',
        source TEXT NOT NULL,
        event_kind TEXT NOT NULL DEFAULT 'mcp.item.new',
        items_path TEXT,
        id_field TEXT NOT NULL DEFAULT 'id',
        title_field TEXT NOT NULL DEFAULT 'title',
        summary_field TEXT,
        interval_minutes INTEGER NOT NULL DEFAULT 5,
        enabled INTEGER NOT NULL DEFAULT 1,
        seen_ids_json TEXT NOT NULL DEFAULT '[]',
        last_polled_at INTEGER,
        last_emitted_count INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    if (!this.hasColumn("topics", "kind")) {
      this.db.exec("ALTER TABLE topics ADD COLUMN kind TEXT NOT NULL DEFAULT 'topic'");
    }
    if (!this.hasColumn("topics", "archived")) {
      this.db.exec("ALTER TABLE topics ADD COLUMN archived INTEGER NOT NULL DEFAULT 0");
    }
    if (!this.hasColumn("events", "topic_sorted")) {
      this.db.exec("ALTER TABLE events ADD COLUMN topic_sorted INTEGER NOT NULL DEFAULT 0");
    }
    if (!this.hasColumn("memories", "strength")) {
      this.db.exec("ALTER TABLE memories ADD COLUMN strength REAL NOT NULL DEFAULT 0.78");
    }
    if (!this.hasColumn("memories", "recall_count")) {
      this.db.exec("ALTER TABLE memories ADD COLUMN recall_count INTEGER NOT NULL DEFAULT 0");
    }
    if (!this.hasColumn("memories", "superseded_by")) {
      this.db.exec("ALTER TABLE memories ADD COLUMN superseded_by TEXT");
    }
    if (!this.hasColumn("memories", "valid_from")) {
      this.db.exec("ALTER TABLE memories ADD COLUMN valid_from INTEGER");
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS event_entities (
        event_id TEXT NOT NULL,
        entity TEXT NOT NULL,
        entity_norm TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (event_id, entity_norm)
      );
      CREATE INDEX IF NOT EXISTS idx_event_entities_norm ON event_entities(entity_norm, created_at DESC);

      CREATE TABLE IF NOT EXISTS prospective_memories (
        id TEXT PRIMARY KEY,
        trigger_text TEXT NOT NULL,
        action_note TEXT NOT NULL,
        source_event_id TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        expires_at INTEGER,
        created_at INTEGER NOT NULL,
        triggered_at INTEGER,
        last_matched_event_id TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_prospective_status ON prospective_memories(status, created_at DESC);

      CREATE TABLE IF NOT EXISTS entity_edges (
        id TEXT PRIMARY KEY,
        src_entity TEXT NOT NULL,
        src_norm TEXT NOT NULL,
        relation TEXT NOT NULL,
        dst_entity TEXT NOT NULL,
        dst_norm TEXT NOT NULL,
        confidence REAL NOT NULL DEFAULT 0.85,
        source_event_id TEXT,
        valid_from INTEGER,
        valid_until INTEGER,
        created_at INTEGER NOT NULL,
        UNIQUE(src_norm, relation, dst_norm)
      );
      CREATE INDEX IF NOT EXISTS idx_entity_edges_src ON entity_edges(src_norm);
      CREATE INDEX IF NOT EXISTS idx_entity_edges_dst ON entity_edges(dst_norm);
    `);
    const ftsRebuilt = this.db.prepare("SELECT value FROM kv_state WHERE key = 'fts_au_rebuilt_v1'").get() as
      | { value: string }
      | undefined;
    if (!ftsRebuilt) {
      this.db.exec("INSERT INTO events_fts(events_fts) VALUES('rebuild');");
      this.db.exec("INSERT INTO episodes_fts(episodes_fts) VALUES('rebuild');");
      this.db
        .prepare("INSERT OR REPLACE INTO kv_state (key, value, updated_at) VALUES ('fts_au_rebuilt_v1', '1', ?)")
        .run(Date.now());
    }
    this.migrateMemoryV6();
  }

  /**
   * Neev Memory v6: Structured records (11 types, subject/key/value/scope, trust levels,
   * private PII tier, review dates, Memory Inbox), People/Org cards, Decisions with rationale,
   * Commitments, Nightly Memory Quiz runs, and Weekly Reflections.
   */
  private migrateMemoryV6(): void {
    if (!this.hasColumn("memories", "memory_type")) {
      this.db.exec("ALTER TABLE memories ADD COLUMN memory_type TEXT NOT NULL DEFAULT 'identity'");
    }
    if (!this.hasColumn("memories", "subject")) {
      this.db.exec("ALTER TABLE memories ADD COLUMN subject TEXT");
    }
    if (!this.hasColumn("memories", "mem_key")) {
      this.db.exec("ALTER TABLE memories ADD COLUMN mem_key TEXT");
    }
    if (!this.hasColumn("memories", "mem_value")) {
      this.db.exec("ALTER TABLE memories ADD COLUMN mem_value TEXT");
    }
    if (!this.hasColumn("memories", "scope")) {
      this.db.exec("ALTER TABLE memories ADD COLUMN scope TEXT");
    }
    if (!this.hasColumn("memories", "trust")) {
      this.db.exec("ALTER TABLE memories ADD COLUMN trust TEXT NOT NULL DEFAULT 'stated'");
    }
    if (!this.hasColumn("memories", "is_private")) {
      this.db.exec("ALTER TABLE memories ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0");
    }
    if (!this.hasColumn("memories", "review_at")) {
      this.db.exec("ALTER TABLE memories ADD COLUMN review_at INTEGER");
    }
    if (!this.hasColumn("memories", "review_status")) {
      this.db.exec("ALTER TABLE memories ADD COLUMN review_status TEXT NOT NULL DEFAULT 'confirmed'");
    }

    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_memories_subject_key ON memories(subject, mem_key) WHERE archived = 0 AND valid_until IS NULL;
      CREATE INDEX IF NOT EXISTS idx_memories_type ON memories(memory_type, archived, valid_until);
      CREATE INDEX IF NOT EXISTS idx_memories_inbox ON memories(review_status, archived);

      CREATE TABLE IF NOT EXISTS people_cards (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        name_norm TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL DEFAULT 'person',
        role TEXT NOT NULL DEFAULT '',
        company TEXT NOT NULL DEFAULT '',
        relationship TEXT NOT NULL DEFAULT '',
        how_we_met TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        tone TEXT NOT NULL DEFAULT '',
        open_loop TEXT NOT NULL DEFAULT '',
        contact_info TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        is_private INTEGER NOT NULL DEFAULT 0,
        last_contact_at INTEGER NOT NULL,
        source_event_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS people_cards_fts USING fts5(
        name,
        role,
        company,
        relationship,
        open_loop,
        notes,
        content='people_cards',
        content_rowid='rowid'
      );

      CREATE TRIGGER IF NOT EXISTS people_cards_ai AFTER INSERT ON people_cards BEGIN
        INSERT INTO people_cards_fts(rowid, name, role, company, relationship, open_loop, notes)
        VALUES (new.rowid, new.name, new.role, new.company, new.relationship, new.open_loop, new.notes);
      END;

      CREATE TRIGGER IF NOT EXISTS people_cards_ad AFTER DELETE ON people_cards BEGIN
        INSERT INTO people_cards_fts(people_cards_fts, rowid, name, role, company, relationship, open_loop, notes)
        VALUES ('delete', old.rowid, old.name, old.role, old.company, old.relationship, old.open_loop, old.notes);
      END;

      CREATE TRIGGER IF NOT EXISTS people_cards_au AFTER UPDATE OF name, role, company, relationship, open_loop, notes ON people_cards BEGIN
        INSERT INTO people_cards_fts(people_cards_fts, rowid, name, role, company, relationship, open_loop, notes)
        VALUES ('delete', old.rowid, old.name, old.role, old.company, old.relationship, old.open_loop, old.notes);
        INSERT INTO people_cards_fts(rowid, name, role, company, relationship, open_loop, notes)
        VALUES (new.rowid, new.name, new.role, new.company, new.relationship, new.open_loop, new.notes);
      END;

      CREATE TABLE IF NOT EXISTS decisions_log (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        choice TEXT NOT NULL,
        rationale TEXT NOT NULL DEFAULT '',
        alternatives_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'active',
        revisit_at INTEGER,
        entities_json TEXT NOT NULL DEFAULT '[]',
        source_event_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_decisions_status ON decisions_log(status, updated_at DESC);

      CREATE VIRTUAL TABLE IF NOT EXISTS decisions_log_fts USING fts5(
        title,
        choice,
        rationale,
        entities_json,
        content='decisions_log',
        content_rowid='rowid'
      );

      CREATE TRIGGER IF NOT EXISTS decisions_log_ai AFTER INSERT ON decisions_log BEGIN
        INSERT INTO decisions_log_fts(rowid, title, choice, rationale, entities_json)
        VALUES (new.rowid, new.title, new.choice, new.rationale, new.entities_json);
      END;

      CREATE TRIGGER IF NOT EXISTS decisions_log_ad AFTER DELETE ON decisions_log BEGIN
        INSERT INTO decisions_log_fts(decisions_log_fts, rowid, title, choice, rationale, entities_json)
        VALUES ('delete', old.rowid, old.title, old.choice, old.rationale, old.entities_json);
      END;

      CREATE TRIGGER IF NOT EXISTS decisions_log_au AFTER UPDATE OF title, choice, rationale, entities_json ON decisions_log BEGIN
        INSERT INTO decisions_log_fts(decisions_log_fts, rowid, title, choice, rationale, entities_json)
        VALUES ('delete', old.rowid, old.title, old.choice, old.rationale, old.entities_json);
        INSERT INTO decisions_log_fts(rowid, title, choice, rationale, entities_json)
        VALUES (new.rowid, new.title, new.choice, new.rationale, new.entities_json);
      END;

      CREATE TABLE IF NOT EXISTS commitments (
        id TEXT PRIMARY KEY,
        owner TEXT NOT NULL DEFAULT 'user',
        title TEXT NOT NULL,
        counterparty TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open',
        due_at INTEGER,
        schedule_id TEXT,
        source_event_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_commitments_status ON commitments(status, due_at);

      CREATE TABLE IF NOT EXISTS memory_quiz_runs (
        id TEXT PRIMARY KEY,
        ran_at INTEGER NOT NULL,
        total_questions INTEGER NOT NULL DEFAULT 0,
        passed_count INTEGER NOT NULL DEFAULT 0,
        score_pct INTEGER NOT NULL DEFAULT 100,
        details_json TEXT NOT NULL DEFAULT '[]'
      );
      CREATE INDEX IF NOT EXISTS idx_quiz_runs_at ON memory_quiz_runs(ran_at DESC);

      CREATE TABLE IF NOT EXISTS weekly_reflections (
        id TEXT PRIMARY KEY,
        ran_at INTEGER NOT NULL,
        stale_states_flagged INTEGER NOT NULL DEFAULT 0,
        stale_states_closed INTEGER NOT NULL DEFAULT 0,
        insights_added INTEGER NOT NULL DEFAULT 0,
        duplicates_merged INTEGER NOT NULL DEFAULT 0,
        summary TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_weekly_reflections_at ON weekly_reflections(ran_at DESC);
    `);

    // One-time zero-loss upgrade of existing legacy memories to v6 typed/structured/private records
    const migrated = this.db.prepare("SELECT value FROM kv_state WHERE key = 'memory_v6_migrated'").get() as
      | { value: string }
      | undefined;
    if (!migrated) {
      const rows = this.db
        .prepare("SELECT id, content, category, permanence, created_at FROM memories")
        .all() as { id: string; content: string; category: string; permanence: string; created_at: number }[];
      const upd = this.db.prepare(
        `UPDATE memories
         SET memory_type = ?, subject = COALESCE(subject, ?), mem_key = COALESCE(mem_key, ?),
             mem_value = COALESCE(mem_value, ?), scope = COALESCE(scope, ?),
             is_private = ?, review_at = COALESCE(review_at, ?), trust = ?
         WHERE id = ?`,
      );
      const now = Date.now();
      for (const r of rows) {
        const mType = inferMemoryType(r.category, r.content);
        const isPriv = detectPrivateMemory(r.content) ? 1 : 0;
        const triple = extractStructuredTriple(r.content);
        const reviewAt = mType === "current_state" ? Math.max(now + 14 * 86_400_000, r.created_at + 30 * 86_400_000) : null;
        const trust: MemoryTrust = r.permanence === "immutable" ? "pinned" : "stated";
        upd.run(mType, triple.subject, triple.key, triple.value, triple.scope, isPriv, reviewAt, trust, r.id);
      }
      this.db
        .prepare("INSERT OR REPLACE INTO kv_state (key, value, updated_at) VALUES ('memory_v6_migrated', '1', ?)")
        .run(now);
    }
  }

  private seedDefaultAutonomyIfEmpty(): void {
    const sCount = Number((this.db.prepare("SELECT COUNT(*) AS c FROM schedules").get() as { c: number })?.c ?? 0);
    const now = Date.now();
    if (sCount === 0) {
      const starters = [
        {
          id: "sched_morning_brief",
          name: "Morning Founder Brief",
          description: "Weekdays 8:30 AM — summarize urgent Gmail, Calendar & open tasks onto a HOME Living Brief panel.",
          cronExpr: "30 8 * * 1-5",
          prompt:
            "Scan today's open tasks, recent live Gmail/GitHub/Calendar signals, and upcoming priorities. Update or create a HOME panel (id: 'morning-brief', kind: 'note_brief', title: 'Morning Founder Brief') with 4 crisp bullet points, and raise a Needs Me item ONLY if something urgent requires a founder decision.",
          builtinAction: null,
          enabled: 0,
          respectQuietHours: 1,
        },
        {
          id: "sched_nightly_sleep",
          name: "Nightly Sleep Consolidation",
          description: "Daily 11:30 PM — consolidate durable founder facts & decay stale notes ($0, local only).",
          cronExpr: "30 23 * * *",
          prompt: "Run local Nightly Sleep Consolidation on high-trust founder turns.",
          builtinAction: "sleep",
          enabled: 1,
          respectQuietHours: 0,
        },
      ];
      for (const s of starters) {
        this.db
          .prepare(
            "INSERT INTO schedules (id, name, description, cron_expr, prompt, builtin_action, runner_id, enabled, respect_quiet_hours, next_run_at, last_run_at, last_status, last_job_id, last_note, run_count, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL, 'idle', NULL, '', 0, ?, ?)",
          )
          .run(s.id, s.name, s.description, s.cronExpr, s.prompt, s.builtinAction, s.enabled, s.respectQuietHours, now, now);
      }
    }

    const tCount = Number((this.db.prepare("SELECT COUNT(*) AS c FROM event_triggers").get() as { c: number })?.c ?? 0);
    if (tCount === 0) {
      this.db
        .prepare(
          "INSERT INTO event_triggers (id, name, description, source, match_query, prompt_template, cooldown_minutes, enabled, fire_count, last_fired_at, last_job_id, last_note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, NULL, NULL, '', ?, ?)",
        )
        .run(
          "trig_supplier_quotes",
          "Supplier Quote & Invoice Watcher",
          "React whenever a Gmail message mentions quote, invoice, RFQ, or pricing.",
          "gmail",
          "quote|invoice|rfq|pricing",
          "A live {{source}} event arrived: \"{{title}}\" ({{summary}}). Extract vendor, unit price, and MOQ, update a HOME tracker table panel (id: 'supplier-quotes'), and raise a Needs Me item if founder sign-off is required.",
          15,
          now,
          now,
        );
    }
  }

  private seedDefaultHomePanelsIfEmpty(): void {
    const row = this.db.prepare("SELECT COUNT(*) AS c FROM home_panels").get() as { c: number };
    if (Number(row?.c ?? 0) > 0) return;
    this.seedStarterPanels();
  }

  private seedStarterPanels(): void {
    const now = Date.now();
    const starters: Omit<HomePanel, "createdAt" | "updatedAt">[] = [
      {
        id: "live-activity",
        kind: "live_feed",
        title: "Live Autonomous Activity",
        subtitle: "Background jobs, schedules, MCP triggers & 1-click Undo",
        size: 1,
        sortOrder: 0,
        pinned: true,
        accent: "terracotta",
        updatedBy: "system",
        data: { mode: "system_activity" },
      },
      {
        id: "founder-pulse",
        kind: "metric_strip",
        title: "Founder Pulse",
        subtitle: "Live hybrid spend, brain health & open work",
        size: 1,
        sortOrder: 1,
        pinned: true,
        accent: "emerald",
        updatedBy: "system",
        data: { mode: "system_pulse" },
      },
      {
        id: "tasks-ledger",
        kind: "checklist",
        title: "Company Tasks Ledger",
        subtitle: "Synced live with Kiran & SQLite tasks",
        size: 1,
        sortOrder: 2,
        pinned: false,
        accent: "terracotta",
        updatedBy: "system",
        data: { mode: "system_tasks" },
      },
      {
        id: "quick-launch",
        kind: "launcher",
        title: "Real Web Apps & Deliverables",
        subtitle: "1-click launch into WEB Shared Browser & STUDIO",
        size: 1,
        sortOrder: 3,
        pinned: false,
        accent: "ink",
        updatedBy: "system",
        data: { mode: "system_launcher" },
      },
    ];
    for (const s of starters) {
      this.db
        .prepare(
          "INSERT OR REPLACE INTO home_panels (id, kind, title, subtitle, size, sort_order, pinned, accent, updated_by, data_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          s.id,
          s.kind,
          s.title,
          s.subtitle,
          s.size,
          s.sortOrder,
          s.pinned ? 1 : 0,
          s.accent,
          s.updatedBy,
          JSON.stringify(s.data),
          now,
          now,
        );
    }
  }

  close(): void {
    this.db.close();
  }

  getLatestSeq(): number {
    const row = this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS s FROM events").get() as { s: number };
    return Number(row?.s ?? 0);
  }

  /** Auto-assign a read-only Topic Chapter for non-off-record interactive user messages. */
  assignTopicForMessage(content: string): string | null {
    const clean = content.trim();
    // Never create junk topics for short greetings or one-word reactions; daily LLM organizer files them cleanly.
    if (
      clean.length < 12 ||
      /^(hi+|hey+|hello+|yo|sup|ok|okay|thanks|thank you|yes|no|sure|cool|nice|got it|work on it|done)[\s!.,?]*$/i.test(clean)
    ) {
      return null;
    }
    const now = Date.now();
    const recent = this.db
      .prepare("SELECT id, title, last_event_at FROM topics WHERE archived = 0 ORDER BY last_event_at DESC LIMIT 8")
      .all() as { id: string; title: string; last_event_at: number }[];

    const msgTokens = tokenizeTopic(content);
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
      .prepare("INSERT INTO topics (id, title, summary, kind, archived, created_at, last_event_at) VALUES (?, ?, ?, 'topic', 0, ?, ?)")
      .run(id, title, content.slice(0, 140), now, now);
    return id;
  }

  appendEvent(input: AppendEventInput): TimelineEvent {
    const id = `ev_${randomBytes(6).toString("hex")}`;
    const now = Date.now();
    const offRecord = input.offRecord ? 1 : 0;
    const safeContent = redactSecrets(input.content);
    const safeRaw = input.rawCli ? redactSecrets(input.rawCli).slice(0, 32_768) : null;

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

    // Instant (<0.2ms) entity indexing on write so the 4-Axis Archive is always live immediately!
    if (!offRecord && (input.role === "user" || input.role === "assistant")) {
      const ents = extractQuickEntities(safeContent);
      if (ents.length > 0) {
        this.indexEventEntities(id, ents, now);
      }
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

  updateEvent(
    id: string,
    patch: { content?: string; meta?: Record<string, unknown> | null; durationMs?: number },
  ): TimelineEvent | null {
    const existing = this.getEvent(id);
    if (!existing) return null;
    const nextContent = patch.content !== undefined ? redactSecrets(patch.content) : existing.content;
    const nextMeta = patch.meta !== undefined ? patch.meta : existing.meta;
    const nextDuration = patch.durationMs !== undefined ? patch.durationMs : existing.durationMs;
    this.db
      .prepare("UPDATE events SET content = ?, meta = ?, duration_ms = ? WHERE id = ?")
      .run(nextContent, nextMeta ? JSON.stringify(nextMeta) : null, nextDuration, id);
    return {
      ...existing,
      content: nextContent,
      meta: nextMeta,
      durationMs: nextDuration,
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

  listEvents(opts: { origin?: EventOrigin; topicId?: string; limit?: number; omitRawCli?: boolean } = {}): TimelineEvent[] {
    const limit = Math.min(Math.max(opts.limit ?? 120, 1), 500);
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (opts.origin) {
      clauses.push("origin = ?");
      params.push(opts.origin);
    }
    if (opts.topicId) {
      clauses.push("(topic_id = ? OR EXISTS (SELECT 1 FROM event_topics et WHERE et.event_id = events.id AND et.topic_id = ?))");
      params.push(opts.topicId, opts.topicId);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const cols = opts.omitRawCli
      ? "seq, id, origin, role, content, topic_id, runner_id, model, off_record, cost_usd, input_tokens, output_tokens, duration_ms, NULL AS raw_cli, context_slices, meta, created_at"
      : "*";
    const rows = this.db
      .prepare(`SELECT ${cols} FROM (SELECT ${cols} FROM events ${where} ORDER BY seq DESC LIMIT ?) ORDER BY seq ASC`)
      .all(...params, limit) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateEvent(r));
  }

  /** Returns all raw verbatim events strictly after `afterSeq`, ordered chronologically (newest window). */
  getEventsSinceSeq(
    afterSeq: number,
    opts: { origin?: EventOrigin; includeOffRecord?: boolean; limit?: number } = {},
  ): TimelineEvent[] {
    const clauses: string[] = ["seq > ?"];
    const params: (string | number)[] = [afterSeq];
    if (opts.origin) {
      clauses.push("origin = ?");
      params.push(opts.origin);
    }
    if (!opts.includeOffRecord) {
      clauses.push("off_record = 0");
    }
    const limit = Math.min(Math.max(opts.limit ?? 600, 1), 2000);
    const rows = this.db
      .prepare(`SELECT * FROM (SELECT * FROM events WHERE ${clauses.join(" AND ")} ORDER BY seq DESC LIMIT ?) ORDER BY seq ASC`)
      .all(...params, limit) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateEvent(r));
  }

  /**
   * Returns raw verbatim events strictly after `afterSeq` in strict oldest-first chronological order,
   * optionally filtered by roles and timestamp (used by cursor-based incremental Sleep so busy days
   * never drop morning messages).
   */
  getEventsAfterSeqChronological(
    afterSeq: number,
    opts: {
      roles?: string[];
      includeOffRecord?: boolean;
      sinceMs?: number;
      maxSeq?: number;
      limit?: number;
    } = {},
  ): TimelineEvent[] {
    const clauses: string[] = ["seq > ?"];
    const params: (string | number)[] = [afterSeq];
    if (opts.maxSeq !== undefined) {
      clauses.push("seq <= ?");
      params.push(opts.maxSeq);
    }
    if (!opts.includeOffRecord) {
      clauses.push("off_record = 0");
    }
    if (opts.sinceMs !== undefined) {
      clauses.push("created_at >= ?");
      params.push(opts.sinceMs);
    }
    if (opts.roles && opts.roles.length > 0) {
      clauses.push(`role IN (${opts.roles.map(() => "?").join(", ")})`);
      params.push(...opts.roles);
    }
    const limit = Math.min(Math.max(opts.limit ?? 100, 1), 1000);
    const rows = this.db
      .prepare(`SELECT * FROM events WHERE ${clauses.join(" AND ")} ORDER BY seq ASC LIMIT ?`)
      .all(...params, limit) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateEvent(r));
  }

  /** Returns ±window raw events surrounding a specific event ID (for deep history inspection). */
  getEventsAround(eventId: string, window = 6, opts: { includeOffRecord?: boolean } = {}): TimelineEvent[] {
    const anchor = this.getEvent(eventId);
    if (!anchor) return [];
    if (anchor.offRecord && !opts.includeOffRecord) return [];
    const w = Math.min(Math.max(window, 1), 25);
    const offClause = opts.includeOffRecord ? "" : " AND off_record = 0";
    const before = this.db
      .prepare(`SELECT * FROM events WHERE origin = ? AND seq < ?${offClause} ORDER BY seq DESC LIMIT ?`)
      .all(anchor.origin, anchor.seq, w) as Record<string, unknown>[];
    const after = this.db
      .prepare(`SELECT * FROM events WHERE origin = ? AND seq > ?${offClause} ORDER BY seq ASC LIMIT ?`)
      .all(anchor.origin, anchor.seq, w) as Record<string, unknown>[];
    return [...before.reverse(), anchor, ...after.map((r) => this.hydrateEvent(r))].map((item) =>
      "seq" in item && typeof (item as TimelineEvent).createdAt === "number"
        ? (item as TimelineEvent)
        : this.hydrateEvent(item as Record<string, unknown>),
    );
  }

  /** Deep verbatim history search with optional topic & time bounds (never loses compacted turns). */
  searchHistory(
    query: string,
    opts: { topicId?: string; sinceMs?: number; untilMs?: number; limit?: number; includeOffRecord?: boolean } = {},
  ): TimelineEvent[] {
    const clean = query.trim().replace(/['"]/g, " ");
    const limit = Math.min(Math.max(opts.limit ?? 15, 1), 50);
    const clauses: string[] = ["e.role IN ('user', 'assistant', 'steer')"];
    const params: (string | number)[] = [];
    if (!opts.includeOffRecord) clauses.push("e.off_record = 0");
    if (opts.topicId) {
      clauses.push("(e.topic_id = ? OR EXISTS (SELECT 1 FROM event_topics et WHERE et.event_id = e.id AND et.topic_id = ?))");
      params.push(opts.topicId, opts.topicId);
    }
    if (opts.sinceMs !== undefined) {
      clauses.push("e.created_at >= ?");
      params.push(opts.sinceMs);
    }
    if (opts.untilMs !== undefined) {
      clauses.push("e.created_at <= ?");
      params.push(opts.untilMs);
    }

    if (!clean) {
      const rows = this.db
        .prepare(`SELECT e.* FROM events e WHERE ${clauses.join(" AND ")} ORDER BY e.created_at DESC LIMIT ?`)
        .all(...params, limit) as Record<string, unknown>[];
      return rows.map((r) => this.hydrateEvent(r));
    }

    const terms = clean.split(/\s+/).filter((t) => t.length >= 2);
    const ftsQuery = terms.map((t) => `"${t}"*`).join(" OR ");
    try {
      const rows = this.db
        .prepare(
          `SELECT e.* FROM events_fts f JOIN events e ON e.seq = f.rowid
           WHERE events_fts MATCH ? AND ${clauses.join(" AND ")}
           ORDER BY bm25(events_fts), e.created_at DESC LIMIT ?`,
        )
        .all(ftsQuery, ...params, limit) as Record<string, unknown>[];
      return rows.map((r) => this.hydrateEvent(r));
    } catch {
      const like = `%${clean}%`;
      const rows = this.db
        .prepare(`SELECT e.* FROM events e WHERE e.content LIKE ? AND ${clauses.join(" AND ")} ORDER BY e.created_at DESC LIMIT ?`)
        .all(like, ...params, limit) as Record<string, unknown>[];
      return rows.map((r) => this.hydrateEvent(r));
    }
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

  listTopics(
    limit = 500,
    opts: { includeArchived?: boolean; query?: string; sinceMs?: number } = {},
  ): TopicChapter[] {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (!opts.includeArchived) clauses.push("t.archived = 0");
    if (opts.sinceMs !== undefined) {
      clauses.push("t.last_event_at >= ?");
      params.push(opts.sinceMs);
    }
    if (opts.query?.trim()) {
      const like = `%${opts.query.trim()}%`;
      clauses.push("(t.title LIKE ? OR t.summary LIKE ?)");
      params.push(like, like);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT t.id, t.title, t.summary, t.kind, t.archived, t.created_at, t.last_event_at,
                (SELECT COUNT(DISTINCT e.seq) FROM events e
                 LEFT JOIN event_topics et ON et.event_id = e.id
                 WHERE e.off_record = 0 AND (e.topic_id = t.id OR et.topic_id = t.id)) AS event_count
         FROM topics t
         ${where}
         ORDER BY t.last_event_at DESC
         LIMIT ?`,
      )
      .all(...params, Math.min(Math.max(limit, 1), 600)) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      summary: String(r.summary ?? ""),
      kind: (r.kind ? String(r.kind) : "topic") as TopicKind,
      archived: Number(r.archived ?? 0) === 1,
      eventCount: Number(r.event_count ?? 0),
      createdAt: Number(r.created_at),
      lastEventAt: Number(r.last_event_at),
    }));
  }

  getTopic(id: string): TopicChapter | null {
    const r = this.db
      .prepare(
        `SELECT t.*,
          (SELECT COUNT(*) FROM events e WHERE e.topic_id = t.id AND e.off_record = 0)
          + (SELECT COUNT(*) FROM event_topics et JOIN events e2 ON e2.id = et.event_id WHERE et.topic_id = t.id AND e2.topic_id != t.id AND e2.off_record = 0)
          AS event_count
         FROM topics t WHERE t.id = ? LIMIT 1`,
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      title: String(r.title),
      summary: String(r.summary ?? ""),
      kind: (r.kind ? String(r.kind) : "topic") as TopicKind,
      archived: Number(r.archived ?? 0) === 1,
      eventCount: Number(r.event_count ?? 0),
      createdAt: Number(r.created_at),
      lastEventAt: Number(r.last_event_at),
    };
  }

  createTopic(input: { title: string; summary?: string; kind?: TopicKind }): TopicChapter {
    const id = `top_${randomBytes(4).toString("hex")}`;
    const now = Date.now();
    const title = redactSecrets(input.title.trim().slice(0, 80)) || "Untitled Topic";
    const summary = redactSecrets((input.summary ?? "").trim().slice(0, 280));
    const kind: TopicKind = input.kind ?? "topic";
    this.db
      .prepare("INSERT INTO topics (id, title, summary, kind, archived, created_at, last_event_at) VALUES (?, ?, ?, ?, 0, ?, ?)")
      .run(id, title, summary, kind, now, now);
    return { id, title, summary, kind, archived: false, eventCount: 0, createdAt: now, lastEventAt: now };
  }

  updateTopic(
    id: string,
    patch: { title?: string; summary?: string; kind?: TopicKind; archived?: boolean; lastEventAt?: number },
  ): TopicChapter | null {
    const cur = this.getTopic(id);
    if (!cur) return null;
    const title = patch.title !== undefined ? redactSecrets(patch.title.trim().slice(0, 80)) || cur.title : cur.title;
    const summary = patch.summary !== undefined ? redactSecrets(patch.summary.trim().slice(0, 280)) : cur.summary;
    const kind = patch.kind ?? cur.kind ?? "topic";
    const archived = patch.archived !== undefined ? (patch.archived ? 1 : 0) : cur.archived ? 1 : 0;
    const lastEventAt = patch.lastEventAt !== undefined ? Math.max(cur.lastEventAt, patch.lastEventAt) : cur.lastEventAt;
    this.db
      .prepare("UPDATE topics SET title = ?, summary = ?, kind = ?, archived = ?, last_event_at = ? WHERE id = ?")
      .run(title, summary, kind, archived, lastEventAt, id);
    if (archived === 1) {
      this.deleteEmbedding("topic", id);
    }
    return this.getTopic(id);
  }

  /** Returns chronological non-off-record interactive turns not yet sorted by the daily LLM organizer. */
  getUnsortedEvents(limit = 250): TimelineEvent[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM events
         WHERE origin = 'interactive' AND off_record = 0 AND role IN ('user', 'assistant', 'steer') AND topic_sorted = 0
         ORDER BY seq ASC LIMIT ?`,
      )
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateEvent(r));
  }

  /** Assigns a chronological range of events [fromSeq..toSeq] to a primary topic + optional secondary topic links. */
  assignEventsToTopic(
    fromSeq: number,
    toSeq: number,
    topicId: string | null,
    secondaryTopicIds: string[] = [],
  ): number {
    const info = this.db
      .prepare(
        `UPDATE events SET topic_id = ?, topic_sorted = 1
         WHERE origin = 'interactive' AND off_record = 0 AND seq >= ? AND seq <= ?`,
      )
      .run(topicId, fromSeq, toSeq);

    if (topicId) {
      const maxRow = this.db
        .prepare("SELECT MAX(created_at) AS ts FROM events WHERE seq >= ? AND seq <= ?")
        .get(fromSeq, toSeq) as { ts?: number } | undefined;
      this.db
        .prepare("UPDATE topics SET last_event_at = MAX(last_event_at, ?) WHERE id = ?")
        .run(Number(maxRow?.ts ?? Date.now()), topicId);
    }

    const sec = secondaryTopicIds.filter((sid) => sid && sid !== topicId);
    if (sec.length > 0) {
      const evIds = this.db
        .prepare("SELECT id FROM events WHERE origin = 'interactive' AND off_record = 0 AND seq >= ? AND seq <= ?")
        .all(fromSeq, toSeq) as { id: string }[];
      const ins = this.db.prepare("INSERT OR IGNORE INTO event_topics (event_id, topic_id) VALUES (?, ?)");
      for (const row of evIds) {
        for (const sid of sec) ins.run(row.id, sid);
      }
    }
    return Number(info.changes ?? 0);
  }

  /** Merge sourceTopic into targetTopic, preserving all primary and secondary event links. */
  mergeTopics(sourceId: string, targetId: string): boolean {
    if (!sourceId || !targetId || sourceId === targetId) return false;
    const src = this.getTopic(sourceId);
    const dst = this.getTopic(targetId);
    if (!src || !dst) return false;
    this.db.prepare("UPDATE events SET topic_id = ? WHERE topic_id = ?").run(targetId, sourceId);
    this.db.prepare("UPDATE OR IGNORE event_topics SET topic_id = ? WHERE topic_id = ?").run(targetId, sourceId);
    this.db.prepare("DELETE FROM event_topics WHERE topic_id = ?").run(sourceId);
    this.db
      .prepare("UPDATE topics SET last_event_at = MAX(last_event_at, ?) WHERE id = ?")
      .run(src.lastEventAt, targetId);
    this.db.prepare("DELETE FROM topics WHERE id = ?").run(sourceId);
    this.deleteEmbedding("topic", sourceId);
    return true;
  }

  /** Returns clean chronological messages belonging to a topic (primary or secondary linked). */
  getTopicEvents(
    topicId: string,
    opts: { sinceMs?: number; untilMs?: number; limit?: number } = {},
  ): TimelineEvent[] {
    const clauses = [
      "e.off_record = 0",
      "e.role IN ('user', 'assistant', 'steer')",
      "(e.topic_id = ? OR EXISTS (SELECT 1 FROM event_topics et WHERE et.event_id = e.id AND et.topic_id = ?))",
    ];
    const params: (string | number)[] = [topicId, topicId];
    if (opts.sinceMs !== undefined) {
      clauses.push("e.created_at >= ?");
      params.push(opts.sinceMs);
    }
    if (opts.untilMs !== undefined) {
      clauses.push("e.created_at <= ?");
      params.push(opts.untilMs);
    }
    const limit = Math.min(Math.max(opts.limit ?? 80, 1), 400);
    const rows = this.db
      .prepare(`SELECT * FROM (SELECT e.* FROM events e WHERE ${clauses.join(" AND ")} ORDER BY e.seq DESC LIMIT ?) ORDER BY seq ASC`)
      .all(...params, limit) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateEvent(r));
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

  // ─── Tasks Ledger ─────────────────────────────────────────────────────────
  createTask(input: {
    title: string;
    notes?: string;
    priority?: "low" | "medium" | "high";
    dueDate?: string | null;
    sourceEventId?: string | null;
  }): TaskItem {
    const id = `tsk_${randomBytes(4).toString("hex")}`;
    const now = Date.now();
    const title = redactSecrets(input.title.trim().slice(0, 200));
    const notes = redactSecrets((input.notes ?? "").trim().slice(0, 2000));
    const priority = input.priority ?? "medium";
    const dueDate = input.dueDate ?? null;
    this.db
      .prepare(
        "INSERT INTO tasks (id, title, notes, status, priority, due_date, source_event_id, created_at, updated_at) VALUES (?, ?, ?, 'open', ?, ?, ?, ?, ?)",
      )
      .run(id, title, notes, priority, dueDate, input.sourceEventId ?? null, now, now);
    return {
      id,
      title,
      notes,
      status: "open",
      priority,
      dueDate,
      sourceEventId: input.sourceEventId ?? null,
      createdAt: now,
      updatedAt: now,
    };
  }

  getTask(id: string): TaskItem | null {
    const r = this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? this.hydrateTask(r) : null;
  }

  private hydrateTask(r: Record<string, unknown>): TaskItem {
    return {
      id: String(r.id),
      title: String(r.title),
      notes: String(r.notes ?? ""),
      status: r.status as TaskItem["status"],
      priority: r.priority as TaskItem["priority"],
      dueDate: r.due_date ? String(r.due_date) : null,
      sourceEventId: r.source_event_id ? String(r.source_event_id) : null,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  listTasks(status?: TaskItem["status"]): TaskItem[] {
    const rows = status
      ? (this.db.prepare("SELECT * FROM tasks WHERE status = ? ORDER BY updated_at DESC LIMIT 100").all(status) as Record<string, unknown>[])
      : (this.db.prepare("SELECT * FROM tasks ORDER BY CASE status WHEN 'in_progress' THEN 0 WHEN 'open' THEN 1 ELSE 2 END, updated_at DESC LIMIT 100").all() as Record<string, unknown>[]);
    return rows.map((r) => this.hydrateTask(r));
  }

  updateTask(id: string, patch: Partial<Pick<TaskItem, "title" | "notes" | "status" | "priority" | "dueDate">>): TaskItem | null {
    const cur = this.getTask(id);
    if (!cur) return null;
    const next: TaskItem = {
      ...cur,
      title: patch.title !== undefined ? redactSecrets(patch.title.trim().slice(0, 200)) : cur.title,
      notes: patch.notes !== undefined ? redactSecrets(patch.notes.trim().slice(0, 2000)) : cur.notes,
      status: patch.status ?? cur.status,
      priority: patch.priority ?? cur.priority,
      dueDate: patch.dueDate !== undefined ? patch.dueDate : cur.dueDate,
      updatedAt: Date.now(),
    };
    this.db
      .prepare("UPDATE tasks SET title = ?, notes = ?, status = ?, priority = ?, due_date = ?, updated_at = ? WHERE id = ?")
      .run(next.title, next.notes, next.status, next.priority, next.dueDate, next.updatedAt, id);
    return next;
  }

  deleteTask(id: string): boolean {
    const info = this.db.prepare("DELETE FROM tasks WHERE id = ?").run(id);
    return Number(info.changes ?? 0) > 0;
  }

  // ─── Approvals (Action Gate Cards) ───────────────────────────────────────
  createApproval(input: {
    origin: EventOrigin;
    toolName: string;
    actionKind: ActionKind;
    summary: string;
    payloadJson: string;
    payloadHash: string;
    surface?: NeedsMeDeliverySurface;
    reason?: string | null;
    taskTitle?: string | null;
    turnId?: string | null;
    jobId?: string | null;
  }): ApprovalCard {
    const id = `apr_${randomBytes(5).toString("hex")}`;
    const now = Date.now();
    const surface: NeedsMeDeliverySurface = input.surface === "away_desk" ? "away_desk" : "chat";
    this.db
      .prepare(
        `INSERT INTO approvals (id, origin, tool_name, action_kind, summary, payload_json, payload_hash, status, surface, reason, task_title, turn_id, job_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.origin,
        input.toolName,
        input.actionKind,
        redactSecrets(input.summary),
        redactSecrets(input.payloadJson),
        input.payloadHash,
        surface,
        input.reason ? redactSecrets(input.reason) : null,
        input.taskTitle ? redactSecrets(input.taskTitle) : null,
        input.turnId ?? null,
        input.jobId ?? null,
        now,
      );
    return this.getApproval(id)!;
  }

  setApprovalSurface(id: string, surface: NeedsMeDeliverySurface): ApprovalCard | null {
    this.db
      .prepare("UPDATE approvals SET surface = ? WHERE id = ?")
      .run(surface === "away_desk" ? "away_desk" : "chat", id);
    return this.getApproval(id);
  }

  findWaitingApprovalByHash(toolName: string, payloadHash: string, maxAgeMs = 5 * 60_000): ApprovalCard | null {
    const cutoff = Date.now() - Math.max(0, maxAgeMs);
    const r = this.db
      .prepare(
        `SELECT * FROM approvals
         WHERE status = 'waiting' AND tool_name = ? AND payload_hash = ? AND created_at > ?
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(toolName, payloadHash, cutoff) as Record<string, unknown> | undefined;
    return r ? this.hydrateApproval(r) : null;
  }

  expireStaleApprovals(maxAgeMs = 5 * 60_000, reason = "Approval timed out"): number {
    const now = Date.now();
    if (maxAgeMs <= 0) {
      // Startup sweep: expire all orphaned waiting approvals regardless of surface.
      const info = this.db
        .prepare(
          `UPDATE approvals
           SET status = 'expired', result_summary = COALESCE(result_summary, ?), decided_at = ?
           WHERE status = 'waiting'`,
        )
        .run(reason, now);
      return Number(info.changes ?? 0);
    }
    const chatCutoff = now - maxAgeMs;
    const awayCutoff = now - Math.max(maxAgeMs, 12 * 60 * 60_000);
    const info = this.db
      .prepare(
        `UPDATE approvals
         SET status = 'expired', result_summary = COALESCE(result_summary, ?), decided_at = ?
         WHERE status = 'waiting'
           AND ((COALESCE(surface, 'chat') != 'away_desk' AND created_at < ?)
             OR (surface = 'away_desk' AND created_at < ?))`,
      )
      .run(reason, now, chatCutoff, awayCutoff);
    return Number(info.changes ?? 0);
  }

  private hydrateApproval(r: Record<string, unknown>): ApprovalCard {
    return {
      id: String(r.id),
      origin: r.origin as EventOrigin,
      toolName: String(r.tool_name),
      actionKind: r.action_kind as ActionKind,
      summary: String(r.summary),
      payloadJson: String(r.payload_json),
      payloadHash: String(r.payload_hash),
      status: r.status as ApprovalCard["status"],
      surface: r.surface === "away_desk" ? "away_desk" : "chat",
      resultSummary: r.result_summary ? String(r.result_summary) : null,
      reason: r.reason ? String(r.reason) : null,
      taskTitle: r.task_title ? String(r.task_title) : null,
      turnId: r.turn_id ? String(r.turn_id) : null,
      jobId: r.job_id ? String(r.job_id) : null,
      createdAt: Number(r.created_at),
      decidedAt: r.decided_at ? Number(r.decided_at) : null,
    };
  }

  getApproval(id: string): ApprovalCard | null {
    const r = this.db.prepare("SELECT * FROM approvals WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? this.hydrateApproval(r) : null;
  }

  listApprovals(opts: { origin?: EventOrigin; status?: ApprovalCard["status"]; limit?: number } = {}): ApprovalCard[] {
    if (!opts.status || opts.status === "waiting") {
      this.expireStaleApprovals(5 * 60_000, "Approval timed out");
    }
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (opts.origin) {
      clauses.push("origin = ?");
      params.push(opts.origin);
    }
    if (opts.status) {
      clauses.push("status = ?");
      params.push(opts.status);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM approvals ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, opts.limit ?? 50) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateApproval(r));
  }

  setApprovalStatus(id: string, status: ApprovalCard["status"], resultSummary?: string): ApprovalCard | null {
    this.db
      .prepare("UPDATE approvals SET status = ?, result_summary = COALESCE(?, result_summary), decided_at = ? WHERE id = ?")
      .run(status, resultSummary ?? null, Date.now(), id);
    return this.getApproval(id);
  }

  // ─── Undo Snapshots ──────────────────────────────────────────────────────
  createUndoSnapshot(input: {
    label: string;
    kind: UndoSnapshot["kind"];
    target: string;
    beforeJson: string | null;
  }): UndoSnapshot {
    const id = `und_${randomBytes(5).toString("hex")}`;
    const now = Date.now();
    this.db
      .prepare("INSERT INTO undo_snapshots (id, label, kind, target, before_json, undone, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)")
      .run(id, input.label, input.kind, input.target, input.beforeJson, now);
    return { id, label: input.label, kind: input.kind, target: input.target, beforeJson: input.beforeJson, undone: false, createdAt: now };
  }

  getUndoSnapshot(id: string): UndoSnapshot | null {
    const r = this.db.prepare("SELECT * FROM undo_snapshots WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      label: String(r.label),
      kind: r.kind as UndoSnapshot["kind"],
      target: String(r.target),
      beforeJson: r.before_json ? String(r.before_json) : null,
      undone: Number(r.undone) === 1,
      createdAt: Number(r.created_at),
    };
  }

  markUndoDone(id: string): void {
    this.db.prepare("UPDATE undo_snapshots SET undone = 1 WHERE id = ?").run(id);
  }

  getLatestUndoForTarget(kind: UndoSnapshot["kind"], target: string): UndoSnapshot | null {
    const r = this.db
      .prepare(
        "SELECT * FROM undo_snapshots WHERE kind = ? AND target = ? AND undone = 0 ORDER BY created_at DESC LIMIT 1",
      )
      .get(kind, target) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      label: String(r.label),
      kind: r.kind as UndoSnapshot["kind"],
      target: String(r.target),
      beforeJson: r.before_json ? String(r.before_json) : null,
      undone: Number(r.undone) === 1,
      createdAt: Number(r.created_at),
    };
  }

  // ─── Deliverables Index ──────────────────────────────────────────────────
  recordDeliverable(input: {
    name: string;
    path: string;
    kind: string;
    sizeBytes: number;
    summary: string;
    sourceTurnId?: string | null;
  }): DeliverableItem {
    const id = `del_${randomBytes(4).toString("hex")}`;
    const now = Date.now();
    // Deduplicate by path (update latest metadata if overwritten)
    this.db.prepare("DELETE FROM deliverables WHERE path = ?").run(input.path);
    this.db
      .prepare("INSERT INTO deliverables (id, name, path, kind, size_bytes, summary, source_turn_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, input.name, input.path, input.kind, input.sizeBytes, redactSecrets(input.summary), input.sourceTurnId ?? null, now);
    return { id, name: input.name, path: input.path, kind: input.kind, sizeBytes: input.sizeBytes, summary: input.summary, sourceTurnId: input.sourceTurnId ?? null, createdAt: now };
  }

  listDeliverables(query?: string, limit = 50): DeliverableItem[] {
    const rows = query?.trim()
      ? (this.db
          .prepare("SELECT * FROM deliverables WHERE name LIKE ? OR summary LIKE ? OR path LIKE ? ORDER BY created_at DESC LIMIT ?")
          .all(`%${query.trim()}%`, `%${query.trim()}%`, `%${query.trim()}%`, limit) as Record<string, unknown>[])
      : (this.db.prepare("SELECT * FROM deliverables ORDER BY created_at DESC LIMIT ?").all(limit) as Record<string, unknown>[]);
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      path: String(r.path),
      kind: String(r.kind),
      sizeBytes: Number(r.size_bytes ?? 0),
      summary: String(r.summary ?? ""),
      sourceTurnId: r.source_turn_id ? String(r.source_turn_id) : null,
      createdAt: Number(r.created_at),
    }));
  }

  deleteDeliverableByPath(filePath: string): void {
    this.db.prepare("DELETE FROM deliverables WHERE path = ?").run(filePath);
  }

  // ─── Durable Async Jobs & Leases ─────────────────────────────────────────
  createJob(input: {
    title: string;
    prompt: string;
    origin: EventOrigin;
    runnerId: RunnerId;
    model: string;
    maxSteps?: number;
    maxDurationMs?: number;
    maxSpendUsd?: number;
    parentTurnId?: string | null;
  }): AsyncJob {
    const id = `job_${randomBytes(4).toString("hex")}`;
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO jobs (id, title, prompt, origin, runner_id, model, status, step_count, max_steps, max_duration_ms, max_spend_usd, spend_usd, progress_text, logs_json, parent_turn_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'queued', 0, ?, ?, ?, 0, 'Queued', '[]', ?, ?)`,
      )
      .run(
        id,
        redactSecrets(input.title.slice(0, 120)),
        redactSecrets(input.prompt),
        input.origin,
        input.runnerId,
        input.model,
        input.maxSteps ?? 30,
        input.maxDurationMs ?? 15 * 60_000,
        input.maxSpendUsd ?? 0.5,
        input.parentTurnId ?? null,
        now,
      );
    return this.getJob(id)!;
  }

  private hydrateJob(r: Record<string, unknown>): AsyncJob {
    let logs: string[] = [];
    try {
      logs = JSON.parse(String(r.logs_json ?? "[]")) as string[];
    } catch {
      logs = [];
    }
    return {
      id: String(r.id),
      title: String(r.title),
      prompt: String(r.prompt),
      origin: r.origin as EventOrigin,
      runnerId: r.runner_id as RunnerId,
      model: String(r.model),
      status: r.status as AsyncJob["status"],
      stepCount: Number(r.step_count ?? 0),
      maxSteps: Number(r.max_steps ?? 30),
      maxDurationMs: Number(r.max_duration_ms ?? 900_000),
      maxSpendUsd: Number(r.max_spend_usd ?? 0.5),
      spendUsd: Number(r.spend_usd ?? 0),
      progressText: String(r.progress_text ?? ""),
      resultText: r.result_text ? String(r.result_text) : null,
      logs,
      parentTurnId: r.parent_turn_id ? String(r.parent_turn_id) : null,
      createdAt: Number(r.created_at),
      startedAt: r.started_at ? Number(r.started_at) : null,
      finishedAt: r.finished_at ? Number(r.finished_at) : null,
    };
  }

  getJob(id: string): AsyncJob | null {
    const r = this.db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? this.hydrateJob(r) : null;
  }

  listJobs(opts: { origin?: EventOrigin; limit?: number } = {}): AsyncJob[] {
    const rows = opts.origin
      ? (this.db.prepare("SELECT * FROM jobs WHERE origin = ? ORDER BY created_at DESC LIMIT ?").all(opts.origin, opts.limit ?? 40) as Record<string, unknown>[])
      : (this.db.prepare("SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?").all(opts.limit ?? 40) as Record<string, unknown>[]);
    return rows.map((r) => this.hydrateJob(r));
  }

  updateJob(
    id: string,
    patch: Partial<{
      status: AsyncJob["status"];
      stepCount: number;
      maxSteps: number;
      spendUsd: number;
      progressText: string;
      resultText: string | null;
      appendLog: string;
      startedAt: number | null;
      finishedAt: number | null;
      leaseOwner: string | null;
      leaseUntil: number | null;
    }>,
  ): AsyncJob | null {
    const cur = this.getJob(id);
    if (!cur) return null;
    const logs = patch.appendLog ? [...cur.logs.slice(-79), redactSecrets(patch.appendLog)] : cur.logs;
    this.db
      .prepare(
        `UPDATE jobs SET
          status = ?, step_count = ?, max_steps = ?, spend_usd = ?, progress_text = ?,
          result_text = ?, logs_json = ?, started_at = ?, finished_at = ?, lease_owner = ?, lease_until = ?
         WHERE id = ?`,
      )
      .run(
        patch.status ?? cur.status,
        patch.stepCount ?? cur.stepCount,
        patch.maxSteps ?? cur.maxSteps,
        patch.spendUsd ?? cur.spendUsd,
        patch.progressText ?? cur.progressText,
        patch.resultText !== undefined ? patch.resultText : cur.resultText,
        JSON.stringify(logs),
        patch.startedAt !== undefined ? patch.startedAt : cur.startedAt,
        patch.finishedAt !== undefined ? patch.finishedAt : cur.finishedAt,
        patch.leaseOwner !== undefined ? patch.leaseOwner : null,
        patch.leaseUntil !== undefined ? patch.leaseUntil : null,
        id,
      );
    return this.getJob(id);
  }

  /** Crash recovery on daemon boot: mark stale running jobs as `interrupted` so founder can Resume cleanly. */
  reconcileOrphanedJobs(): number {
    const info = this.db
      .prepare("UPDATE jobs SET status = 'interrupted', progress_text = 'Interrupted by daemon restart — click Resume' WHERE status IN ('running', 'queued')")
      .run();
    return Number(info.changes ?? 0);
  }

  // ─── Memories & Nightly Sleep Runs ───────────────────────────────────────
  addMemory(input: {
    content: string;
    category?: string;
    memoryType?: MemoryType;
    permanence?: MemoryPermanence;
    subject?: string | null;
    key?: string | null;
    value?: string | null;
    scope?: string | null;
    trust?: MemoryTrust;
    isPrivate?: boolean;
    reviewAt?: number | null;
    reviewStatus?: MemoryReviewStatus;
    entities?: string[];
    sourceEventId?: string | null;
    sourceQuote?: string | null;
    sleepRunId?: string | null;
    validFrom?: number | null;
  }): MemoryFact {
    const id = `mem_${randomBytes(5).toString("hex")}`;
    const now = Date.now();
    const content = redactSecrets(input.content.trim().slice(0, 600));
    const category = input.category ?? (input.memoryType === "rule" ? "constraint" : input.memoryType ?? "fact");
    const memoryType = input.memoryType ?? inferMemoryType(category, content);
    const permanence = input.permanence ?? (memoryType === "identity" ? "long" : memoryType === "current_state" ? "medium" : "long");
    const autoTriple = extractStructuredTriple(content);
    const subject = normalizeStructKey(input.subject) ?? autoTriple.subject;
    const key = normalizeStructKey(input.key) ?? autoTriple.key;
    const value = (input.value?.trim().slice(0, 240) || autoTriple.value) ?? null;
    const scope = normalizeStructKey(input.scope) ?? autoTriple.scope;
    const trust: MemoryTrust = input.trust ?? (permanence === "immutable" ? "pinned" : "stated");
    const isPrivate = input.isPrivate ?? detectPrivateMemory(content) ? 1 : 0;
    const reviewAt =
      typeof input.reviewAt === "number" && Number.isFinite(input.reviewAt)
        ? input.reviewAt
        : memoryType === "current_state"
          ? now + 30 * 24 * 60 * 60_000
          : null;
    const reviewStatus: MemoryReviewStatus = input.reviewStatus ?? "confirmed";
    const entities = input.entities ?? [];
    const quote = input.sourceQuote ? redactSecrets(input.sourceQuote.slice(0, 220)) : null;
    const validFrom = typeof input.validFrom === "number" && Number.isFinite(input.validFrom) ? input.validFrom : now;
    this.db
      .prepare(
        `INSERT INTO memories (
           id, content, category, memory_type, permanence, subject, mem_key, mem_value, scope,
           trust, is_private, review_at, review_status, entities_json, source_event_id, source_quote,
           archived, sleep_run_id, valid_from, created_at, last_used_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
      )
      .run(
        id,
        content,
        category,
        memoryType,
        permanence,
        subject,
        key,
        value,
        scope,
        trust,
        isPrivate,
        reviewAt,
        reviewStatus,
        JSON.stringify(entities),
        input.sourceEventId ?? null,
        quote,
        input.sleepRunId ?? null,
        validFrom,
        now,
        now,
      );
    return this.getMemory(id)!;
  }

  private hydrateMemory(r: Record<string, unknown>): MemoryFact {
    let entities: string[] = [];
    try {
      entities = JSON.parse(String(r.entities_json ?? "[]")) as string[];
    } catch {
      entities = [];
    }
    const permanence = r.permanence as MemoryPermanence;
    const baseStrength =
      r.strength !== undefined && r.strength !== null ? Number(r.strength) : permanence === "immutable" ? 1.0 : 0.78;
    const lastUsedAt = Number(r.last_used_at);
    const category = String(r.category);
    const content = String(r.content);
    const memoryType = (r.memory_type ? String(r.memory_type) : inferMemoryType(category, content)) as MemoryType;
    return {
      id: String(r.id),
      content,
      category,
      memoryType,
      permanence,
      subject: r.subject ? String(r.subject) : null,
      key: r.mem_key ? String(r.mem_key) : null,
      value: r.mem_value ? String(r.mem_value) : null,
      scope: r.scope ? String(r.scope) : null,
      trust: (r.trust ? String(r.trust) : permanence === "immutable" ? "pinned" : "stated") as MemoryTrust,
      isPrivate: Number(r.is_private ?? 0) === 1,
      reviewAt: r.review_at ? Number(r.review_at) : null,
      reviewStatus: (r.review_status ? String(r.review_status) : "confirmed") as MemoryReviewStatus,
      entities,
      sourceEventId: r.source_event_id ? String(r.source_event_id) : null,
      sourceQuote: r.source_quote ? String(r.source_quote) : null,
      validFrom: r.valid_from ? Number(r.valid_from) : Number(r.created_at),
      validUntil: r.valid_until ? Number(r.valid_until) : null,
      archived: Number(r.archived) === 1,
      sleepRunId: r.sleep_run_id ? String(r.sleep_run_id) : null,
      strength: baseStrength,
      effectiveStrength: computeEffectiveMemoryStrength(permanence, baseStrength, lastUsedAt),
      recallCount: r.recall_count !== undefined && r.recall_count !== null ? Number(r.recall_count) : 0,
      supersededBy: r.superseded_by ? String(r.superseded_by) : null,
      createdAt: Number(r.created_at),
      lastUsedAt,
    };
  }

  getMemory(id: string): MemoryFact | null {
    const r = this.db.prepare("SELECT * FROM memories WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? this.hydrateMemory(r) : null;
  }

  findMemoryBySubjectKey(subject: string, key: string): MemoryFact | null {
    const s = normalizeStructKey(subject);
    const k = normalizeStructKey(key);
    if (!s || !k) return null;
    const r = this.db
      .prepare(
        "SELECT * FROM memories WHERE subject = ? AND mem_key = ? AND archived = 0 AND valid_until IS NULL ORDER BY created_at DESC LIMIT 1",
      )
      .get(s, k) as Record<string, unknown> | undefined;
    return r ? this.hydrateMemory(r) : null;
  }

  listMemories(
    opts: {
      includeArchived?: boolean;
      limit?: number;
      memoryType?: MemoryType;
      includePrivate?: boolean;
      reviewStatus?: MemoryReviewStatus;
      trust?: MemoryTrust;
    } = {},
  ): MemoryFact[] {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (!opts.includeArchived) {
      clauses.push("archived = 0 AND valid_until IS NULL");
    }
    if (opts.memoryType) {
      clauses.push("memory_type = ?");
      params.push(opts.memoryType);
    }
    if (opts.includePrivate === false) {
      clauses.push("is_private = 0");
    }
    if (opts.reviewStatus) {
      clauses.push("review_status = ?");
      params.push(opts.reviewStatus);
    }
    if (opts.trust) {
      clauses.push("trust = ?");
      params.push(opts.trust);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM memories ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, opts.limit ?? 100) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateMemory(r));
  }

  listPendingInboxMemories(limit = 30): MemoryFact[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM memories WHERE archived = 0 AND valid_until IS NULL AND review_status = 'pending_inbox' ORDER BY created_at DESC LIMIT ?",
      )
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateMemory(r));
  }

  confirmInboxMemory(id: string): MemoryFact | null {
    const existing = this.getMemory(id);
    if (!existing) return null;
    const nextPerm: MemoryPermanence = existing.memoryType === "rule" ? "immutable" : existing.permanence;
    this.db
      .prepare(
        "UPDATE memories SET review_status = 'confirmed', trust = 'pinned', permanence = ?, strength = 1.0, last_used_at = ? WHERE id = ?",
      )
      .run(nextPerm, Date.now(), id);
    return this.getMemory(id);
  }

  rejectInboxMemory(id: string): MemoryFact | null {
    const existing = this.getMemory(id);
    if (!existing) return null;
    this.db
      .prepare("UPDATE memories SET review_status = 'rejected', archived = 1, valid_until = ?, last_used_at = ? WHERE id = ?")
      .run(Date.now(), Date.now(), id);
    this.deleteEmbedding("memory", id);
    return this.getMemory(id);
  }

  countPrivateMemories(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS c FROM memories WHERE archived = 0 AND valid_until IS NULL AND is_private = 1")
      .get() as { c: number } | undefined;
    return Number(row?.c ?? 0);
  }

  countMemoriesByType(): Record<string, number> {
    const rows = this.db
      .prepare("SELECT memory_type, COUNT(*) AS c FROM memories WHERE archived = 0 AND valid_until IS NULL GROUP BY memory_type")
      .all() as { memory_type: string; c: number }[];
    const out: Record<string, number> = {};
    for (const r of rows) out[r.memory_type] = Number(r.c);
    return out;
  }

  searchMemories(query: string, limit = 20, opts: { includePrivate?: boolean } = {}): MemoryFact[] {
    const clean = query.trim().replace(/['"]/g, " ");
    const privClause = opts.includePrivate === false ? " AND m.is_private = 0" : "";
    const privClauseBare = opts.includePrivate === false ? " AND is_private = 0" : "";
    if (!clean) return this.listMemories({ limit, includePrivate: opts.includePrivate });
    const ftsQuery = clean.split(/\s+/).filter(Boolean).map((w) => `"${w}"*`).join(" OR ");
    try {
      const rows = this.db
        .prepare(
          `SELECT m.* FROM memories_fts f JOIN memories m ON m.rowid = f.rowid
           WHERE memories_fts MATCH ? AND m.archived = 0 AND m.valid_until IS NULL${privClause}
           ORDER BY bm25(memories_fts), m.last_used_at DESC LIMIT ?`,
        )
        .all(ftsQuery, limit) as Record<string, unknown>[];
      return rows.map((r) => this.hydrateMemory(r));
    } catch {
      const like = `%${clean}%`;
      const rows = this.db
        .prepare(`SELECT * FROM memories WHERE content LIKE ? AND archived = 0 AND valid_until IS NULL${privClauseBare} ORDER BY last_used_at DESC LIMIT ?`)
        .all(like, limit) as Record<string, unknown>[];
      return rows.map((r) => this.hydrateMemory(r));
    }
  }

  supersedeMemory(id: string, supersededById?: string | null): void {
    this.db
      .prepare("UPDATE memories SET valid_until = ?, superseded_by = COALESCE(?, superseded_by) WHERE id = ?")
      .run(Date.now(), supersededById ?? null, id);
    this.deleteEmbedding("memory", id);
  }

  updateMemory(
    id: string,
    patch: {
      content?: string;
      category?: string;
      memoryType?: MemoryType;
      permanence?: MemoryPermanence;
      subject?: string | null;
      key?: string | null;
      value?: string | null;
      scope?: string | null;
      trust?: MemoryTrust;
      isPrivate?: boolean;
      reviewAt?: number | null;
      reviewStatus?: MemoryReviewStatus;
      entities?: string[];
      strength?: number;
    },
  ): MemoryFact | null {
    const existing = this.getMemory(id);
    if (!existing) return null;
    const nextContent =
      patch.content !== undefined ? redactSecrets(patch.content.trim().slice(0, 600)) : existing.content;
    const nextCategory = patch.category !== undefined ? patch.category.trim() || existing.category : existing.category;
    const nextType = patch.memoryType ?? existing.memoryType ?? inferMemoryType(nextCategory, nextContent);
    const nextPerm = patch.permanence !== undefined ? patch.permanence : existing.permanence;
    const nextSubject = patch.subject !== undefined ? normalizeStructKey(patch.subject) : existing.subject ?? null;
    const nextKey = patch.key !== undefined ? normalizeStructKey(patch.key) : existing.key ?? null;
    const nextValue = patch.value !== undefined ? (patch.value?.trim().slice(0, 240) ?? null) : existing.value ?? null;
    const nextScope = patch.scope !== undefined ? normalizeStructKey(patch.scope) : existing.scope ?? null;
    const nextTrust = patch.trust ?? existing.trust ?? "stated";
    const nextPriv = patch.isPrivate !== undefined ? (patch.isPrivate ? 1 : 0) : existing.isPrivate ? 1 : 0;
    const nextReviewAt = patch.reviewAt !== undefined ? patch.reviewAt : existing.reviewAt ?? null;
    const nextReviewStatus = patch.reviewStatus ?? existing.reviewStatus ?? "confirmed";
    const nextEntities = patch.entities !== undefined ? patch.entities : existing.entities;
    const nextStrength =
      patch.strength !== undefined
        ? Math.max(0.05, Math.min(1.0, patch.strength))
        : nextPerm === "immutable"
          ? 1.0
          : existing.strength ?? 0.78;
    this.db
      .prepare(
        `UPDATE memories
         SET content = ?, category = ?, memory_type = ?, permanence = ?, subject = ?, mem_key = ?,
             mem_value = ?, scope = ?, trust = ?, is_private = ?, review_at = ?, review_status = ?,
             entities_json = ?, strength = ?, last_used_at = ?
         WHERE id = ?`,
      )
      .run(
        nextContent,
        nextCategory,
        nextType,
        nextPerm,
        nextSubject,
        nextKey,
        nextValue,
        nextScope,
        nextTrust,
        nextPriv,
        nextReviewAt,
        nextReviewStatus,
        JSON.stringify(nextEntities),
        nextStrength,
        Date.now(),
        id,
      );
    return this.getMemory(id);
  }

  /**
   * Ebbinghaus Spacing Reinforcement: when a memory is recalled and useful,
   * bump its `recall_count`, reset `last_used_at`, and reinforce `strength` up toward 1.0.
   */
  touchMemories(ids: string[]): void {
    if (ids.length === 0) return;
    const now = Date.now();
    const stmt = this.db.prepare(
      "UPDATE memories SET last_used_at = ?, recall_count = recall_count + 1, strength = MIN(1.0, strength + 0.18) WHERE id = ?",
    );
    for (const id of ids) {
      stmt.run(now, id);
    }
  }

  restoreMemory(id: string): MemoryFact | null {
    const existing = this.getMemory(id);
    if (!existing) return null;
    const now = Date.now();
    const restoredStrength = Math.max(existing.strength ?? 0.75, 0.78);
    this.db
      .prepare("UPDATE memories SET archived = 0, valid_until = NULL, strength = ?, last_used_at = ? WHERE id = ?")
      .run(restoredStrength, now, id);
    return this.getMemory(id);
  }

  pinMemoryImmutable(id: string): MemoryFact | null {
    const existing = this.getMemory(id);
    if (!existing) return null;
    this.db
      .prepare(
        "UPDATE memories SET permanence = 'immutable', trust = 'pinned', review_status = 'confirmed', strength = 1.0, archived = 0, valid_until = NULL, last_used_at = ? WHERE id = ?",
      )
      .run(Date.now(), id);
    return this.getMemory(id);
  }

  // ─── Neev Memory v6: People/Org Cards, Decisions, Commitments, Quiz & Weekly Reflections ───

  private hydratePersonCard(r: Record<string, unknown>): PersonCard {
    return {
      id: String(r.id),
      name: String(r.name),
      kind: r.kind === "org" ? "org" : "person",
      role: String(r.role ?? ""),
      company: String(r.company ?? ""),
      relationship: String(r.relationship ?? ""),
      howWeMet: String(r.how_we_met ?? ""),
      status: String(r.status ?? "active"),
      tone: String(r.tone ?? ""),
      openLoop: String(r.open_loop ?? ""),
      contactInfo: String(r.contact_info ?? ""),
      notes: String(r.notes ?? ""),
      isPrivate: Number(r.is_private ?? 0) === 1,
      lastContactAt: Number(r.last_contact_at ?? r.updated_at),
      sourceEventId: r.source_event_id ? String(r.source_event_id) : null,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  upsertPersonCard(input: {
    name: string;
    kind?: "person" | "org";
    role?: string;
    company?: string;
    relationship?: string;
    howWeMet?: string;
    status?: string;
    tone?: string;
    openLoop?: string;
    contactInfo?: string;
    notes?: string;
    isPrivate?: boolean;
    lastContactAt?: number;
    sourceEventId?: string | null;
  }): PersonCard {
    const name = redactSecrets(input.name.trim().slice(0, 120));
    const nameNorm = name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const now = Date.now();
    const existing = this.db
      .prepare("SELECT * FROM people_cards WHERE name_norm = ? LIMIT 1")
      .get(nameNorm) as Record<string, unknown> | undefined;

    if (existing) {
      const cur = this.hydratePersonCard(existing);
      const nextRole = input.role?.trim() ? redactSecrets(input.role.trim().slice(0, 140)) : cur.role;
      const nextCompany = input.company?.trim() ? redactSecrets(input.company.trim().slice(0, 140)) : cur.company;
      const nextRel = input.relationship?.trim() ? redactSecrets(input.relationship.trim().slice(0, 160)) : cur.relationship;
      const nextMet = input.howWeMet?.trim() ? redactSecrets(input.howWeMet.trim().slice(0, 160)) : cur.howWeMet;
      const nextStatus = input.status?.trim() ? input.status.trim().slice(0, 60) : cur.status;
      const nextTone = input.tone?.trim() ? input.tone.trim().slice(0, 80) : cur.tone;
      const nextOpen = input.openLoop !== undefined ? redactSecrets(input.openLoop.trim().slice(0, 220)) : cur.openLoop;
      const nextContact = input.contactInfo?.trim() ? redactSecrets(input.contactInfo.trim().slice(0, 200)) : cur.contactInfo;
      const nextNotes = input.notes?.trim()
        ? cur.notes && !cur.notes.toLowerCase().includes(input.notes.trim().toLowerCase().slice(0, 40))
          ? `${cur.notes}; ${redactSecrets(input.notes.trim())}`.slice(0, 600)
          : redactSecrets(input.notes.trim().slice(0, 600))
        : cur.notes;
      const nextPriv = input.isPrivate !== undefined ? (input.isPrivate ? 1 : 0) : cur.isPrivate ? 1 : 0;
      const nextLast = input.lastContactAt ?? now;
      this.db
        .prepare(
          `UPDATE people_cards
           SET kind = ?, role = ?, company = ?, relationship = ?, how_we_met = ?, status = ?,
               tone = ?, open_loop = ?, contact_info = ?, notes = ?, is_private = ?,
               last_contact_at = ?, source_event_id = COALESCE(?, source_event_id), updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.kind ?? cur.kind,
          nextRole,
          nextCompany,
          nextRel,
          nextMet,
          nextStatus,
          nextTone,
          nextOpen,
          nextContact,
          nextNotes,
          nextPriv,
          nextLast,
          input.sourceEventId ?? null,
          now,
          cur.id,
        );
      return this.getPersonCard(cur.id)!;
    }

    const id = `ppl_${randomBytes(5).toString("hex")}`;
    this.db
      .prepare(
        `INSERT INTO people_cards (
           id, name, name_norm, kind, role, company, relationship, how_we_met, status, tone,
           open_loop, contact_info, notes, is_private, last_contact_at, source_event_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        name,
        nameNorm,
        input.kind ?? "person",
        redactSecrets((input.role ?? "").trim().slice(0, 140)),
        redactSecrets((input.company ?? "").trim().slice(0, 140)),
        redactSecrets((input.relationship ?? "").trim().slice(0, 160)),
        redactSecrets((input.howWeMet ?? "").trim().slice(0, 160)),
        (input.status ?? "active").trim().slice(0, 60),
        (input.tone ?? "").trim().slice(0, 80),
        redactSecrets((input.openLoop ?? "").trim().slice(0, 220)),
        redactSecrets((input.contactInfo ?? "").trim().slice(0, 200)),
        redactSecrets((input.notes ?? "").trim().slice(0, 600)),
        input.isPrivate ? 1 : 0,
        input.lastContactAt ?? now,
        input.sourceEventId ?? null,
        now,
        now,
      );
    return this.getPersonCard(id)!;
  }

  getPersonCard(id: string): PersonCard | null {
    const r = this.db.prepare("SELECT * FROM people_cards WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? this.hydratePersonCard(r) : null;
  }

  listPeopleCards(limit = 100): PersonCard[] {
    const rows = this.db
      .prepare("SELECT * FROM people_cards ORDER BY updated_at DESC LIMIT ?")
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.hydratePersonCard(r));
  }

  searchPeopleCards(query: string, limit = 6): PersonCard[] {
    const clean = query.trim().replace(/['"]/g, " ");
    if (!clean) return this.listPeopleCards(limit);
    const terms = clean.split(/\s+/).filter((w) => w.length >= 2);
    if (terms.length === 0) return [];
    const ftsQuery = terms.map((w) => `"${w}"*`).join(" OR ");
    try {
      const rows = this.db
        .prepare(
          `SELECT p.* FROM people_cards_fts f JOIN people_cards p ON p.rowid = f.rowid
           WHERE people_cards_fts MATCH ?
           ORDER BY bm25(people_cards_fts), p.updated_at DESC LIMIT ?`,
        )
        .all(ftsQuery, limit) as Record<string, unknown>[];
      return rows.map((r) => this.hydratePersonCard(r));
    } catch {
      const like = `%${clean}%`;
      const rows = this.db
        .prepare("SELECT * FROM people_cards WHERE name LIKE ? OR company LIKE ? OR notes LIKE ? ORDER BY updated_at DESC LIMIT ?")
        .all(like, like, like, limit) as Record<string, unknown>[];
      return rows.map((r) => this.hydratePersonCard(r));
    }
  }

  deletePersonCard(id: string): boolean {
    const res = this.db.prepare("DELETE FROM people_cards WHERE id = ?").run(id);
    return Number(res.changes ?? 0) > 0;
  }

  mergePersonCards(sourceId: string, targetId: string): boolean {
    if (sourceId === targetId) return false;
    const src = this.getPersonCard(sourceId);
    const dst = this.getPersonCard(targetId);
    if (!src || !dst) return false;
    this.upsertPersonCard({
      name: dst.name,
      kind: dst.kind,
      role: dst.role || src.role,
      company: dst.company || src.company,
      relationship: dst.relationship || src.relationship,
      howWeMet: dst.howWeMet || src.howWeMet,
      status: dst.status || src.status,
      tone: dst.tone || src.tone,
      openLoop: dst.openLoop || src.openLoop,
      contactInfo: dst.contactInfo || src.contactInfo,
      notes: src.notes || dst.notes,
      lastContactAt: Math.max(dst.lastContactAt, src.lastContactAt),
    });
    this.deletePersonCard(sourceId);
    return true;
  }

  private hydrateDecision(r: Record<string, unknown>): DecisionRecord {
    let alternatives: string[] = [];
    let entities: string[] = [];
    try {
      alternatives = JSON.parse(String(r.alternatives_json ?? "[]")) as string[];
    } catch {
      alternatives = [];
    }
    try {
      entities = JSON.parse(String(r.entities_json ?? "[]")) as string[];
    } catch {
      entities = [];
    }
    const status = r.status === "revisited" || r.status === "superseded" ? r.status : "active";
    return {
      id: String(r.id),
      title: String(r.title),
      choice: String(r.choice),
      rationale: String(r.rationale ?? ""),
      alternatives,
      status,
      revisitAt: r.revisit_at ? Number(r.revisit_at) : null,
      entities,
      sourceEventId: r.source_event_id ? String(r.source_event_id) : null,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  addDecisionRecord(input: {
    title: string;
    choice: string;
    rationale?: string;
    alternatives?: string[];
    revisitAt?: number | null;
    entities?: string[];
    sourceEventId?: string | null;
  }): DecisionRecord {
    const title = redactSecrets(input.title.trim().slice(0, 140));
    const choice = redactSecrets(input.choice.trim().slice(0, 260));
    const now = Date.now();
    // Deduplicate identical active decision by title OR exact choice (prevents Instant Capture + Sleep double-logging)
    const dup = this.db
      .prepare("SELECT * FROM decisions_log WHERE (lower(title) = lower(?) OR lower(choice) = lower(?)) AND status = 'active' LIMIT 1")
      .get(title, choice) as Record<string, unknown> | undefined;
    if (dup) {
      this.db
        .prepare(
          "UPDATE decisions_log SET choice = ?, rationale = ?, alternatives_json = ?, revisit_at = COALESCE(?, revisit_at), updated_at = ? WHERE id = ?",
        )
        .run(
          choice,
          redactSecrets((input.rationale ?? String(dup.rationale ?? "")).trim().slice(0, 360)),
          JSON.stringify(input.alternatives ?? []),
          input.revisitAt ?? null,
          now,
          String(dup.id),
        );
      return this.hydrateDecision(
        this.db.prepare("SELECT * FROM decisions_log WHERE id = ?").get(String(dup.id)) as Record<string, unknown>,
      );
    }
    const id = `dec_${randomBytes(5).toString("hex")}`;
    this.db
      .prepare(
        `INSERT INTO decisions_log (id, title, choice, rationale, alternatives_json, status, revisit_at, entities_json, source_event_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        title,
        choice,
        redactSecrets((input.rationale ?? "").trim().slice(0, 360)),
        JSON.stringify((input.alternatives ?? []).slice(0, 6)),
        input.revisitAt ?? null,
        JSON.stringify((input.entities ?? []).slice(0, 8)),
        input.sourceEventId ?? null,
        now,
        now,
      );
    return this.hydrateDecision(
      this.db.prepare("SELECT * FROM decisions_log WHERE id = ?").get(id) as Record<string, unknown>,
    );
  }

  listDecisions(opts: { status?: "active" | "revisited" | "superseded"; limit?: number } = {}): DecisionRecord[] {
    const where = opts.status ? "WHERE status = ?" : "";
    const params: (string | number)[] = opts.status ? [opts.status, opts.limit ?? 60] : [opts.limit ?? 60];
    const rows = this.db
      .prepare(`SELECT * FROM decisions_log ${where} ORDER BY updated_at DESC LIMIT ?`)
      .all(...params) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateDecision(r));
  }

  searchDecisions(query: string, limit = 5): DecisionRecord[] {
    const clean = query.trim().replace(/['"]/g, " ");
    if (!clean) return this.listDecisions({ status: "active", limit });
    const terms = clean.split(/\s+/).filter((w) => w.length >= 2);
    if (terms.length === 0) return [];
    const ftsQuery = terms.map((w) => `"${w}"*`).join(" OR ");
    try {
      const rows = this.db
        .prepare(
          `SELECT d.* FROM decisions_log_fts f JOIN decisions_log d ON d.rowid = f.rowid
           WHERE decisions_log_fts MATCH ? AND d.status = 'active'
           ORDER BY bm25(decisions_log_fts), d.updated_at DESC LIMIT ?`,
        )
        .all(ftsQuery, limit) as Record<string, unknown>[];
      return rows.map((r) => this.hydrateDecision(r));
    } catch {
      const like = `%${clean}%`;
      const rows = this.db
        .prepare("SELECT * FROM decisions_log WHERE (title LIKE ? OR choice LIKE ? OR rationale LIKE ?) AND status = 'active' ORDER BY updated_at DESC LIMIT ?")
        .all(like, like, like, limit) as Record<string, unknown>[];
      return rows.map((r) => this.hydrateDecision(r));
    }
  }

  updateDecisionRecord(
    id: string,
    patch: { status?: "active" | "revisited" | "superseded"; rationale?: string; revisitAt?: number | null },
  ): DecisionRecord | null {
    const curRow = this.db.prepare("SELECT * FROM decisions_log WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    if (!curRow) return null;
    const cur = this.hydrateDecision(curRow);
    this.db
      .prepare("UPDATE decisions_log SET status = ?, rationale = ?, revisit_at = ?, updated_at = ? WHERE id = ?")
      .run(
        patch.status ?? cur.status,
        patch.rationale !== undefined ? redactSecrets(patch.rationale.trim().slice(0, 360)) : cur.rationale,
        patch.revisitAt !== undefined ? patch.revisitAt : cur.revisitAt,
        Date.now(),
        id,
      );
    return this.hydrateDecision(this.db.prepare("SELECT * FROM decisions_log WHERE id = ?").get(id) as Record<string, unknown>);
  }

  private hydrateCommitment(r: Record<string, unknown>): CommitmentRecord {
    const owner = r.owner === "agent" || r.owner === "waiting_on" ? r.owner : "user";
    const status = r.status === "done" || r.status === "cancelled" || r.status === "snoozed" ? r.status : "open";
    return {
      id: String(r.id),
      owner,
      title: String(r.title),
      counterparty: String(r.counterparty ?? ""),
      status,
      dueAt: r.due_at ? Number(r.due_at) : null,
      scheduleId: r.schedule_id ? String(r.schedule_id) : null,
      sourceEventId: r.source_event_id ? String(r.source_event_id) : null,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  addCommitment(input: {
    owner?: "user" | "agent" | "waiting_on";
    title: string;
    counterparty?: string;
    dueAt?: number | null;
    scheduleId?: string | null;
    sourceEventId?: string | null;
  }): CommitmentRecord {
    const title = redactSecrets(input.title.trim().slice(0, 220));
    const owner = input.owner ?? "user";
    const now = Date.now();
    // Deduplicate identical open commitment
    const existing = this.db
      .prepare("SELECT * FROM commitments WHERE status = 'open' AND owner = ? AND lower(title) = lower(?) LIMIT 1")
      .get(owner, title) as Record<string, unknown> | undefined;
    if (existing) {
      return this.hydrateCommitment(existing);
    }
    const id = `cmt_${randomBytes(5).toString("hex")}`;
    this.db
      .prepare(
        `INSERT INTO commitments (id, owner, title, counterparty, status, due_at, schedule_id, source_event_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        owner,
        title,
        redactSecrets((input.counterparty ?? "").trim().slice(0, 120)),
        input.dueAt ?? null,
        input.scheduleId ?? null,
        input.sourceEventId ?? null,
        now,
        now,
      );
    return this.hydrateCommitment(
      this.db.prepare("SELECT * FROM commitments WHERE id = ?").get(id) as Record<string, unknown>,
    );
  }

  listCommitments(opts: { status?: "open" | "done" | "cancelled" | "snoozed" | "all"; limit?: number } = {}): CommitmentRecord[] {
    const st = opts.status ?? "open";
    const where = st === "all" ? "" : "WHERE status = ?";
    const params: (string | number)[] = st === "all" ? [opts.limit ?? 60] : [st, opts.limit ?? 60];
    const rows = this.db
      .prepare(`SELECT * FROM commitments ${where} ORDER BY CASE WHEN due_at IS NULL THEN 1 ELSE 0 END, due_at ASC, updated_at DESC LIMIT ?`)
      .all(...params) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateCommitment(r));
  }

  updateCommitment(
    id: string,
    patch: { status?: "open" | "done" | "cancelled" | "snoozed"; dueAt?: number | null; title?: string; scheduleId?: string | null },
  ): CommitmentRecord | null {
    const row = this.db.prepare("SELECT * FROM commitments WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const cur = this.hydrateCommitment(row);
    this.db
      .prepare("UPDATE commitments SET status = ?, due_at = ?, title = ?, schedule_id = ?, updated_at = ? WHERE id = ?")
      .run(
        patch.status ?? cur.status,
        patch.dueAt !== undefined ? patch.dueAt : cur.dueAt,
        patch.title !== undefined ? redactSecrets(patch.title.trim().slice(0, 220)) : cur.title,
        patch.scheduleId !== undefined ? patch.scheduleId : cur.scheduleId,
        Date.now(),
        id,
      );
    return this.hydrateCommitment(
      this.db.prepare("SELECT * FROM commitments WHERE id = ?").get(id) as Record<string, unknown>,
    );
  }

  recordMemoryQuizRun(input: {
    ranAt?: number;
    totalQuestions: number;
    passedCount: number;
    scorePct: number;
    details: MemoryQuizQuestionResult[];
  }): MemoryQuizRun {
    const id = `quiz_${randomBytes(4).toString("hex")}`;
    const ranAt = input.ranAt ?? Date.now();
    this.db
      .prepare(
        "INSERT INTO memory_quiz_runs (id, ran_at, total_questions, passed_count, score_pct, details_json) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(id, ranAt, input.totalQuestions, input.passedCount, input.scorePct, JSON.stringify(input.details));
    return {
      id,
      ranAt,
      totalQuestions: input.totalQuestions,
      passedCount: input.passedCount,
      scorePct: input.scorePct,
      details: input.details,
    };
  }

  listMemoryQuizRuns(limit = 14): MemoryQuizRun[] {
    const rows = this.db
      .prepare("SELECT * FROM memory_quiz_runs ORDER BY ran_at DESC LIMIT ?")
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => {
      let details: MemoryQuizQuestionResult[] = [];
      try {
        details = JSON.parse(String(r.details_json ?? "[]")) as MemoryQuizQuestionResult[];
      } catch {
        details = [];
      }
      return {
        id: String(r.id),
        ranAt: Number(r.ran_at),
        totalQuestions: Number(r.total_questions),
        passedCount: Number(r.passed_count),
        scorePct: Number(r.score_pct),
        details,
      };
    });
  }

  recordWeeklyReflection(input: {
    ranAt?: number;
    staleStatesFlagged: number;
    staleStatesClosed: number;
    insightsAdded: number;
    duplicatesMerged: number;
    summary: string;
  }): WeeklyReflectionRun {
    const id = `wref_${randomBytes(4).toString("hex")}`;
    const ranAt = input.ranAt ?? Date.now();
    this.db
      .prepare(
        "INSERT INTO weekly_reflections (id, ran_at, stale_states_flagged, stale_states_closed, insights_added, duplicates_merged, summary) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        ranAt,
        input.staleStatesFlagged,
        input.staleStatesClosed,
        input.insightsAdded,
        input.duplicatesMerged,
        input.summary.slice(0, 1200),
      );
    return { id, ranAt, ...input };
  }

  listWeeklyReflections(limit = 8): WeeklyReflectionRun[] {
    const rows = this.db
      .prepare("SELECT * FROM weekly_reflections ORDER BY ran_at DESC LIMIT ?")
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      ranAt: Number(r.ran_at),
      staleStatesFlagged: Number(r.stale_states_flagged),
      staleStatesClosed: Number(r.stale_states_closed),
      insightsAdded: Number(r.insights_added),
      duplicatesMerged: Number(r.duplicates_merged),
      summary: String(r.summary),
    }));
  }

  listArchivedMemories(limit = 80): MemoryFact[] {
    const rows = this.db
      .prepare("SELECT * FROM memories WHERE archived = 1 OR valid_until IS NOT NULL ORDER BY last_used_at DESC LIMIT ?")
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateMemory(r));
  }

  countArchivedMemories(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS c FROM memories WHERE archived = 1 OR valid_until IS NOT NULL")
      .get() as { c?: number } | undefined;
    return Number(row?.c ?? 0);
  }

  // ─── 4-Axis Invisible Conversation Archive (Entities, Time, Topics, FTS5) ─

  indexEventEntities(eventId: string, entities: string[], createdAt = Date.now()): void {
    if (!eventId || entities.length === 0) return;
    const stmt = this.db.prepare(
      "INSERT OR IGNORE INTO event_entities (event_id, entity, entity_norm, created_at) VALUES (?, ?, ?, ?)",
    );
    for (const raw of entities.slice(0, 12)) {
      const entity = raw.trim().slice(0, 80);
      const norm = entity.toLowerCase();
      if (norm.length < 2) continue;
      stmt.run(eventId, entity, norm, createdAt);
    }
  }

  countIndexedEntities(): number {
    const row = this.db
      .prepare("SELECT COUNT(DISTINCT entity_norm) AS c FROM event_entities")
      .get() as { c?: number } | undefined;
    return Number(row?.c ?? 0);
  }

  countUnsortedEvents(): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS c FROM events WHERE origin = 'interactive' AND off_record = 0 AND role IN ('user', 'assistant') AND topic_sorted = 0",
      )
      .get() as { c?: number } | undefined;
    return Number(row?.c ?? 0);
  }

  searchEventsFiltered(opts: {
    query?: string;
    topicId?: string;
    entity?: string;
    dateFrom?: number;
    dateTo?: number;
    limit?: number;
  }): TimelineEvent[] {
    const limit = Math.max(1, Math.min(opts.limit ?? 20, 100));
    const where: string[] = ["e.off_record = 0", "e.role IN ('user', 'assistant')"];
    const params: (string | number)[] = [];
    let joinSql = "";

    if (opts.topicId) {
      where.push("(e.topic_id = ? OR EXISTS (SELECT 1 FROM event_topics et WHERE et.event_id = e.id AND et.topic_id = ?))");
      params.push(opts.topicId, opts.topicId);
    }
    if (opts.entity && opts.entity.trim()) {
      const entLike = `%${opts.entity.trim().toLowerCase()}%`;
      where.push(
        "(EXISTS (SELECT 1 FROM event_entities ee WHERE ee.event_id = e.id AND ee.entity_norm LIKE ?) OR LOWER(e.content) LIKE ?)",
      );
      params.push(entLike, entLike);
    }
    if (typeof opts.dateFrom === "number" && Number.isFinite(opts.dateFrom)) {
      where.push("e.created_at >= ?");
      params.push(opts.dateFrom);
    }
    if (typeof opts.dateTo === "number" && Number.isFinite(opts.dateTo)) {
      where.push("e.created_at <= ?");
      params.push(opts.dateTo);
    }

    const cleanQuery = (opts.query ?? "").trim().replace(/['"]/g, " ");
    const queryTerms = cleanQuery
      ? cleanQuery
          .split(/\s+/)
          .filter((w) => w.length >= 2)
          .slice(0, 10)
      : [];

    if (queryTerms.length > 0) {
      const ftsOrQuery = queryTerms.map((w) => `"${w}"*`).join(" OR ");
      joinSql = "JOIN events_fts f ON e.rowid = f.rowid";
      where.push("events_fts MATCH ?");
      params.push(ftsOrQuery);
    }

    const fetchLimit = queryTerms.length > 0 ? Math.max(limit * 4, 48) : limit;
    const orderSql =
      queryTerms.length > 0
        ? "ORDER BY bm25(events_fts) ASC, e.created_at DESC"
        : "ORDER BY e.created_at DESC";
    const sql = `SELECT e.rowid AS seq, e.* FROM events e ${joinSql} WHERE ${where.join(" AND ")} ${orderSql} LIMIT ?`;
    params.push(fetchLimit);

    try {
      const rows = this.db.prepare(sql).all(...params) as Record<string, unknown>[];
      const events = rows.map((r) => this.hydrateEvent(r));
      if (queryTerms.length === 0) return events.slice(0, limit);

      // Reciprocal Rank Fusion (RRF): blend BM25 rank + multi-term match coverage + mild recency!
      const termsLower = queryTerms.map((t) => t.toLowerCase());
      const byRecency = [...events].sort((a, b) => b.createdAt - a.createdAt);
      const recencyRank = new Map(byRecency.map((e, i) => [e.id, i + 1]));

      return events
        .map((ev, bm25Idx) => {
          const low = ev.content.toLowerCase();
          let matchedTerms = 0;
          for (const t of termsLower) if (low.includes(t)) matchedTerms += 1;
          const coverage = matchedTerms / termsLower.length;
          const rrf = 1 / (60 + bm25Idx + 1) + 0.35 / (60 + (recencyRank.get(ev.id) ?? 60)) + coverage * 0.025;
          return { ev, rrf };
        })
        .sort((a, b) => b.rrf - a.rrf)
        .slice(0, limit)
        .map((x) => x.ev);
    } catch {
      // Safe LIKE fallback if FTS syntax is unusual
      const likeWhere: string[] = ["e.off_record = 0", "e.role IN ('user', 'assistant')"];
      const likeParams: (string | number)[] = [];
      if (cleanQuery) {
        likeWhere.push("e.content LIKE ?");
        likeParams.push(`%${cleanQuery}%`);
      }
      if (opts.topicId) {
        likeWhere.push("e.topic_id = ?");
        likeParams.push(opts.topicId);
      }
      if (typeof opts.dateFrom === "number") {
        likeWhere.push("e.created_at >= ?");
        likeParams.push(opts.dateFrom);
      }
      if (typeof opts.dateTo === "number") {
        likeWhere.push("e.created_at <= ?");
        likeParams.push(opts.dateTo);
      }
      likeParams.push(limit);
      const rows = this.db
        .prepare(`SELECT e.rowid AS seq, e.* FROM events e WHERE ${likeWhere.join(" AND ")} ORDER BY e.created_at DESC LIMIT ?`)
        .all(...likeParams) as Record<string, unknown>[];
      return rows.map((r) => this.hydrateEvent(r));
    }
  }

  // ─── Episodic Memory (Completed Tasks, Articles & Conversations) ─────────
  private hydrateEpisode(r: Record<string, unknown>): MemoryEpisode {
    let entities: string[] = [];
    try {
      entities = JSON.parse(String(r.entities_json ?? "[]")) as string[];
    } catch {
      entities = [];
    }
    return {
      id: String(r.id),
      title: String(r.title),
      summary: String(r.summary),
      kind: (r.kind === "article" || r.kind === "conversation" ? r.kind : "task") as MemoryEpisodeKind,
      entities,
      sourceId: r.source_id ? String(r.source_id) : null,
      createdAt: Number(r.created_at),
    };
  }

  addEpisode(input: {
    title: string;
    summary: string;
    kind?: MemoryEpisodeKind;
    entities?: string[];
    sourceId?: string | null;
  }): MemoryEpisode {
    const id = `ep_${randomBytes(5).toString("hex")}`;
    const now = Date.now();
    const title = redactSecrets(input.title.trim().slice(0, 140));
    const summary = redactSecrets(input.summary.trim().slice(0, 420));
    const kind: MemoryEpisodeKind = input.kind ?? "task";
    const entities = input.entities ?? [];
    // Deduplicate by sourceId if already recorded
    if (input.sourceId) {
      const existing = this.db
        .prepare("SELECT * FROM episodes WHERE source_id = ? LIMIT 1")
        .get(input.sourceId) as Record<string, unknown> | undefined;
      if (existing) return this.hydrateEpisode(existing);
    }
    this.db
      .prepare(
        "INSERT INTO episodes (id, title, summary, kind, entities_json, source_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(id, title, summary, kind, JSON.stringify(entities), input.sourceId ?? null, now);
    return this.hydrateEpisode(
      this.db.prepare("SELECT * FROM episodes WHERE id = ?").get(id) as Record<string, unknown>,
    );
  }

  listEpisodes(limit = 40): MemoryEpisode[] {
    const rows = this.db
      .prepare("SELECT * FROM episodes ORDER BY created_at DESC LIMIT ?")
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateEpisode(r));
  }

  searchEpisodes(query: string, limit = 8): MemoryEpisode[] {
    const clean = query.trim().replace(/['"]/g, " ");
    if (!clean) return this.listEpisodes(limit);
    const terms = clean.split(/\s+/).filter((w) => w.length >= 2);
    if (terms.length === 0) return [];
    const ftsQuery = terms.map((w) => `"${w}"*`).join(" OR ");
    try {
      const rows = this.db
        .prepare(
          `SELECT e.* FROM episodes_fts f JOIN episodes e ON e.rowid = f.rowid
           WHERE episodes_fts MATCH ?
           ORDER BY bm25(episodes_fts), e.created_at DESC LIMIT ?`,
        )
        .all(ftsQuery, limit) as Record<string, unknown>[];
      return rows.map((r) => this.hydrateEpisode(r));
    } catch {
      const like = `%${clean}%`;
      const rows = this.db
        .prepare("SELECT * FROM episodes WHERE title LIKE ? OR summary LIKE ? ORDER BY created_at DESC LIMIT ?")
        .all(like, like, limit) as Record<string, unknown>[];
      return rows.map((r) => this.hydrateEpisode(r));
    }
  }

  deleteEpisode(id: string): boolean {
    const info = this.db.prepare("DELETE FROM episodes WHERE id = ?").run(id);
    this.deleteEmbedding("episode", id);
    return Number(info.changes ?? 0) > 0;
  }

  // ─── Engineered Context Compaction Checkpoints ───────────────────────────
  private hydrateCompaction(r: Record<string, unknown>): ContextCompaction {
    let structured: CompactionStructuredData = {
      activeGoals: [],
      decisionsAndConstraints: [],
      hardConstraints: [],
      filesAndIds: [],
      openQuestions: [],
      userPreferences: [],
      narrativeSummary: "",
    };
    try {
      const parsed = JSON.parse(String(r.structured_json ?? "{}")) as Partial<CompactionStructuredData>;
      structured = {
        activeGoals: Array.isArray(parsed.activeGoals) ? parsed.activeGoals.map(String) : [],
        decisionsAndConstraints: Array.isArray(parsed.decisionsAndConstraints) ? parsed.decisionsAndConstraints.map(String) : [],
        hardConstraints: Array.isArray(parsed.hardConstraints) ? parsed.hardConstraints.map(String) : [],
        filesAndIds: Array.isArray(parsed.filesAndIds) ? parsed.filesAndIds.map(String) : [],
        openQuestions: Array.isArray(parsed.openQuestions) ? parsed.openQuestions.map(String) : [],
        userPreferences: Array.isArray(parsed.userPreferences) ? parsed.userPreferences.map(String) : [],
        narrativeSummary: typeof parsed.narrativeSummary === "string" ? parsed.narrativeSummary : "",
      };
    } catch {
      // keep defaults
    }
    return {
      id: String(r.id),
      fromSeq: Number(r.from_seq),
      toSeq: Number(r.to_seq),
      turnsCompacted: Number(r.turns_compacted ?? 0),
      summary: String(r.summary),
      structured,
      tokenEstimate: Number(r.token_estimate ?? 0),
      modelWindow: Number(r.model_window ?? 128000),
      createdAt: Number(r.created_at),
    };
  }

  addCompaction(input: {
    fromSeq: number;
    toSeq: number;
    turnsCompacted: number;
    summary: string;
    structured: CompactionStructuredData;
    tokenEstimate: number;
    modelWindow: number;
  }): ContextCompaction {
    const id = `cmp_${randomBytes(5).toString("hex")}`;
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO compactions (id, from_seq, to_seq, turns_compacted, summary, structured_json, token_estimate, model_window, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.fromSeq,
        input.toSeq,
        input.turnsCompacted,
        redactSecrets(input.summary),
        redactSecrets(JSON.stringify(input.structured)),
        input.tokenEstimate,
        input.modelWindow,
        now,
      );
    return this.hydrateCompaction(
      this.db.prepare("SELECT * FROM compactions WHERE id = ?").get(id) as Record<string, unknown>,
    );
  }

  getLatestCompaction(): ContextCompaction | null {
    const row = this.db
      .prepare("SELECT * FROM compactions ORDER BY to_seq DESC, created_at DESC LIMIT 1")
      .get() as Record<string, unknown> | undefined;
    return row ? this.hydrateCompaction(row) : null;
  }

  listCompactions(limit = 20): ContextCompaction[] {
    const rows = this.db
      .prepare("SELECT * FROM compactions ORDER BY created_at DESC LIMIT ?")
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateCompaction(r));
  }

  deleteCompaction(id: string): boolean {
    const info = this.db.prepare("DELETE FROM compactions WHERE id = ?").run(id);
    return Number(info.changes ?? 0) > 0;
  }

  // ─── Local Vector Embeddings Store (SQLite BLOB) ─────────────────────────
  upsertEmbedding(input: {
    itemType: EmbeddingItemType;
    itemId: string;
    modelId: string;
    vector: Float32Array;
    textHash: string;
  }): void {
    const buf = Buffer.from(input.vector.buffer, input.vector.byteOffset, input.vector.byteLength);
    this.db
      .prepare(
        `INSERT INTO embeddings (item_type, item_id, model_id, dim, vector_blob, text_hash, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(item_type, item_id) DO UPDATE SET
           model_id = excluded.model_id,
           dim = excluded.dim,
           vector_blob = excluded.vector_blob,
           text_hash = excluded.text_hash,
           updated_at = excluded.updated_at`,
      )
      .run(input.itemType, input.itemId, input.modelId, input.vector.length, buf, input.textHash, Date.now());
  }

  getEmbeddingsByType(
    itemType: EmbeddingItemType,
    modelId: string,
  ): { itemId: string; vector: Float32Array; textHash: string }[] {
    const rows = this.db
      .prepare("SELECT item_id, dim, vector_blob, text_hash FROM embeddings WHERE item_type = ? AND model_id = ?")
      .all(itemType, modelId) as { item_id: string; dim: number; vector_blob: Uint8Array; text_hash: string }[];
    return rows.map((r) => {
      const bytes = new Uint8Array(r.vector_blob);
      const aligned = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(aligned).set(bytes);
      return {
        itemId: String(r.item_id),
        vector: new Float32Array(aligned, 0, Math.min(r.dim, Math.floor(bytes.byteLength / 4))),
        textHash: String(r.text_hash),
      };
    });
  }

  deleteEmbedding(itemType: EmbeddingItemType, itemId: string): void {
    this.db.prepare("DELETE FROM embeddings WHERE item_type = ? AND item_id = ?").run(itemType, itemId);
  }

  /** One-time / startup backfill ensuring all historical interactive events are indexed in `event_entities`. */
  backfillEventEntities(limit = 2000): number {
    const rows = this.db
      .prepare(
        `SELECT e.id, e.content, e.created_at FROM events e
         WHERE e.off_record = 0 AND e.role IN ('user', 'assistant')
           AND NOT EXISTS (SELECT 1 FROM event_entities ee WHERE ee.event_id = e.id)
         ORDER BY e.created_at DESC LIMIT ?`,
      )
      .all(limit) as { id: string; content: string; created_at: number }[];
    let indexed = 0;
    for (const r of rows) {
      const ents = extractQuickEntities(String(r.content ?? ""));
      if (ents.length > 0) {
        this.indexEventEntities(String(r.id), ents, Number(r.created_at));
        indexed += 1;
      }
    }
    return indexed;
  }

  /** Return compact dialogue rounds (User + following Assistant reply) for semantic turn-level embeddings. */
  listDialogueRounds(limit = 160): { id: string; eventId: string; seq: number; text: string; createdAt: number }[] {
    const rows = this.db
      .prepare(
        `SELECT rowid AS seq, id, role, content, created_at FROM events
         WHERE origin = 'interactive' AND off_record = 0 AND role IN ('user', 'assistant')
         ORDER BY seq DESC LIMIT ?`,
      )
      .all(limit * 2) as { seq: number; id: string; role: string; content: string; created_at: number }[];
    rows.reverse();
    const rounds: { id: string; eventId: string; seq: number; text: string; createdAt: number }[] = [];
    for (let i = 0; i < rows.length; i++) {
      const cur = rows[i]!;
      if (cur.role !== "user") continue;
      const uText = String(cur.content ?? "").replace(/\s+/g, " ").trim();
      if (uText.length < 14) continue;
      const next = rows[i + 1];
      const aText =
        next && next.role === "assistant"
          ? String(next.content ?? "").replace(/\s+/g, " ").trim().slice(0, 220)
          : "";
      const text = aText ? `User: ${uText.slice(0, 220)} | Agent: ${aText}` : `User: ${uText.slice(0, 320)}`;
      rounds.push({
        id: `rnd_${cur.id}`,
        eventId: String(cur.id),
        seq: Number(cur.seq),
        text,
        createdAt: Number(cur.created_at),
      });
    }
    return rounds.slice(-limit);
  }

  // ─── Prospective Memory ("Remember-to-Trigger" Intent Gates) ─────────────

  private hydrateProspective(r: Record<string, unknown>): ProspectiveMemory {
    const statusRaw = String(r.status ?? "active");
    const status: ProspectiveMemoryStatus =
      statusRaw === "triggered" || statusRaw === "dismissed" || statusRaw === "expired" ? statusRaw : "active";
    return {
      id: String(r.id),
      triggerText: String(r.trigger_text),
      actionNote: String(r.action_note),
      sourceEventId: r.source_event_id ? String(r.source_event_id) : null,
      status,
      expiresAt: r.expires_at ? Number(r.expires_at) : null,
      createdAt: Number(r.created_at),
      triggeredAt: r.triggered_at ? Number(r.triggered_at) : null,
      lastMatchedEventId: r.last_matched_event_id ? String(r.last_matched_event_id) : null,
    };
  }

  addProspectiveMemory(input: {
    triggerText: string;
    actionNote: string;
    sourceEventId?: string | null;
    expiresAt?: number | null;
  }): ProspectiveMemory {
    const triggerText = redactSecrets(input.triggerText.trim().slice(0, 220));
    const actionNote = redactSecrets(input.actionNote.trim().slice(0, 420));
    const now = Date.now();
    const existing = this.listProspectiveMemories({ status: "active", limit: 60 }).find(
      (p) =>
        p.triggerText.toLowerCase() === triggerText.toLowerCase() &&
        p.actionNote.toLowerCase().slice(0, 48) === actionNote.toLowerCase().slice(0, 48),
    );
    if (existing) return existing;

    const id = `pm_${randomBytes(5).toString("hex")}`;
    this.db
      .prepare(
        `INSERT INTO prospective_memories (id, trigger_text, action_note, source_event_id, status, expires_at, created_at)
         VALUES (?, ?, ?, ?, 'active', ?, ?)`,
      )
      .run(id, triggerText, actionNote, input.sourceEventId ?? null, input.expiresAt ?? null, now);
    return this.getProspectiveMemory(id)!;
  }

  getProspectiveMemory(id: string): ProspectiveMemory | null {
    const row = this.db.prepare("SELECT * FROM prospective_memories WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? this.hydrateProspective(row) : null;
  }

  listProspectiveMemories(opts: { status?: ProspectiveMemoryStatus | "all"; limit?: number } = {}): ProspectiveMemory[] {
    const now = Date.now();
    this.db
      .prepare("UPDATE prospective_memories SET status = 'expired' WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at < ?")
      .run(now);
    const limit = opts.limit ?? 50;
    const rows =
      !opts.status || opts.status === "all"
        ? (this.db.prepare("SELECT * FROM prospective_memories ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'triggered' THEN 1 ELSE 2 END, created_at DESC LIMIT ?").all(limit) as Record<string, unknown>[])
        : (this.db.prepare("SELECT * FROM prospective_memories WHERE status = ? ORDER BY created_at DESC LIMIT ?").all(opts.status, limit) as Record<string, unknown>[]);
    return rows.map((r) => this.hydrateProspective(r));
  }

  markProspectiveTriggered(id: string, matchedEventId?: string | null): ProspectiveMemory | null {
    this.db
      .prepare("UPDATE prospective_memories SET status = 'triggered', triggered_at = ?, last_matched_event_id = ? WHERE id = ?")
      .run(Date.now(), matchedEventId ?? null, id);
    this.deleteEmbedding("prospective", id);
    return this.getProspectiveMemory(id);
  }

  dismissProspectiveMemory(id: string): ProspectiveMemory | null {
    this.db.prepare("UPDATE prospective_memories SET status = 'dismissed' WHERE id = ?").run(id);
    this.deleteEmbedding("prospective", id);
    return this.getProspectiveMemory(id);
  }

  deleteProspectiveMemory(id: string): boolean {
    this.deleteEmbedding("prospective", id);
    const info = this.db.prepare("DELETE FROM prospective_memories WHERE id = ?").run(id);
    return Number(info.changes ?? 0) > 0;
  }

  countActiveProspectiveMemories(): number {
    const now = Date.now();
    const row = this.db
      .prepare("SELECT COUNT(*) AS c FROM prospective_memories WHERE status = 'active' AND (expires_at IS NULL OR expires_at >= ?)")
      .get(now) as { c?: number } | undefined;
    return Number(row?.c ?? 0);
  }

  // ─── Lightweight Local Entity Knowledge Graph (`entity_edges`) ───────────

  private hydrateEdge(r: Record<string, unknown>): EntityEdge {
    return {
      id: String(r.id),
      srcEntity: String(r.src_entity),
      srcNorm: String(r.src_norm),
      relation: String(r.relation),
      dstEntity: String(r.dst_entity),
      dstNorm: String(r.dst_norm),
      confidence: Number(r.confidence ?? 0.85),
      sourceEventId: r.source_event_id ? String(r.source_event_id) : null,
      validFrom: r.valid_from ? Number(r.valid_from) : null,
      validUntil: r.valid_until ? Number(r.valid_until) : null,
      createdAt: Number(r.created_at),
    };
  }

  upsertEntityEdge(input: {
    srcEntity: string;
    relation: string;
    dstEntity: string;
    confidence?: number;
    sourceEventId?: string | null;
    validFrom?: number | null;
  }): EntityEdge | null {
    const srcEntity = input.srcEntity.trim().slice(0, 80);
    const dstEntity = input.dstEntity.trim().slice(0, 80);
    const relation = input.relation
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_ -]/g, "")
      .replace(/[\s-]+/g, "_")
      .slice(0, 48);
    const srcNorm = srcEntity.toLowerCase();
    const dstNorm = dstEntity.toLowerCase();
    if (srcNorm.length < 2 || dstNorm.length < 2 || !relation || srcNorm === dstNorm) return null;
    const now = Date.now();
    const id = `edge_${randomBytes(5).toString("hex")}`;
    const conf = Math.max(0.1, Math.min(1.0, input.confidence ?? 0.85));
    this.db
      .prepare(
        `INSERT INTO entity_edges (id, src_entity, src_norm, relation, dst_entity, dst_norm, confidence, source_event_id, valid_from, valid_until, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
         ON CONFLICT(src_norm, relation, dst_norm) DO UPDATE SET
           confidence = MAX(entity_edges.confidence, excluded.confidence),
           valid_until = NULL,
           source_event_id = COALESCE(excluded.source_event_id, entity_edges.source_event_id)`,
      )
      .run(id, srcEntity, srcNorm, relation, dstEntity, dstNorm, conf, input.sourceEventId ?? null, input.validFrom ?? now, now);
    const row = this.db
      .prepare("SELECT * FROM entity_edges WHERE src_norm = ? AND relation = ? AND dst_norm = ?")
      .get(srcNorm, relation, dstNorm) as Record<string, unknown> | undefined;
    return row ? this.hydrateEdge(row) : null;
  }

  listEntityEdges(entity?: string, limit = 50): EntityEdge[] {
    if (!entity || !entity.trim()) {
      const rows = this.db
        .prepare("SELECT * FROM entity_edges WHERE valid_until IS NULL ORDER BY created_at DESC LIMIT ?")
        .all(limit) as Record<string, unknown>[];
      return rows.map((r) => this.hydrateEdge(r));
    }
    const norm = entity.trim().toLowerCase();
    const like = `%${norm}%`;
    const rows = this.db
      .prepare(
        `SELECT * FROM entity_edges WHERE valid_until IS NULL AND (src_norm = ? OR dst_norm = ? OR src_norm LIKE ? OR dst_norm LIKE ?)
         ORDER BY confidence DESC, created_at DESC LIMIT ?`,
      )
      .all(norm, norm, like, like, limit) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateEdge(r));
  }

  /** Fast 1–2 hop graph traversal in SQLite to surface connected entities not named directly in the query. */
  getConnectedEntities(seedEntities: string[], maxHops = 2, maxResults = 12): { entities: string[]; edges: EntityEdge[] } {
    const visited = new Set<string>(seedEntities.map((e) => e.trim().toLowerCase()).filter((e) => e.length >= 2));
    if (visited.size === 0) return { entities: [], edges: [] };
    let frontier = [...visited];
    const discoveredNames = new Map<string, string>();
    const edgeMap = new Map<string, EntityEdge>();

    for (let hop = 0; hop < maxHops && frontier.length > 0; hop++) {
      const nextFrontier: string[] = [];
      for (const node of frontier.slice(0, 8)) {
        const rows = this.db
          .prepare(
            "SELECT * FROM entity_edges WHERE valid_until IS NULL AND (src_norm = ? OR dst_norm = ?) ORDER BY confidence DESC LIMIT 8",
          )
          .all(node, node) as Record<string, unknown>[];
        for (const r of rows) {
          const edge = this.hydrateEdge(r);
          edgeMap.set(edge.id, edge);
          const neighborNorm = edge.srcNorm === node ? edge.dstNorm : edge.srcNorm;
          const neighborName = edge.srcNorm === node ? edge.dstEntity : edge.srcEntity;
          if (!visited.has(neighborNorm)) {
            visited.add(neighborNorm);
            discoveredNames.set(neighborNorm, neighborName);
            nextFrontier.push(neighborNorm);
            if (discoveredNames.size >= maxResults) break;
          }
        }
        if (discoveredNames.size >= maxResults) break;
      }
      frontier = nextFrontier;
    }

    return { entities: [...discoveredNames.values()], edges: [...edgeMap.values()] };
  }

  countEntityEdges(): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS c FROM entity_edges WHERE valid_until IS NULL")
      .get() as { c?: number } | undefined;
    return Number(row?.c ?? 0);
  }

  listTopEntities(limit = 40): { entity: string; entityNorm: string; mentionCount: number; edgeCount: number; lastSeenAt: number }[] {
    const rows = this.db
      .prepare(
        `SELECT entity, entity_norm, COUNT(*) AS mention_count, MAX(created_at) AS last_seen_at
         FROM event_entities GROUP BY entity_norm ORDER BY mention_count DESC, last_seen_at DESC LIMIT ?`,
      )
      .all(limit) as { entity: string; entity_norm: string; mention_count: number; last_seen_at: number }[];
    const edgeCounts = new Map<string, number>();
    const edgeRows = this.db
      .prepare("SELECT src_norm, dst_norm FROM entity_edges WHERE valid_until IS NULL")
      .all() as { src_norm: string; dst_norm: string }[];
    for (const er of edgeRows) {
      edgeCounts.set(er.src_norm, (edgeCounts.get(er.src_norm) ?? 0) + 1);
      edgeCounts.set(er.dst_norm, (edgeCounts.get(er.dst_norm) ?? 0) + 1);
    }
    const map = new Map<string, { entity: string; entityNorm: string; mentionCount: number; edgeCount: number; lastSeenAt: number }>();
    for (const r of rows) {
      if (QUICK_SKIP_ENTITIES.has(r.entity) || QUICK_SKIP_ENTITIES.has(r.entity.charAt(0).toUpperCase() + r.entity.slice(1))) {
        continue;
      }
      map.set(r.entity_norm, {
        entity: r.entity,
        entityNorm: r.entity_norm,
        mentionCount: Number(r.mention_count),
        edgeCount: edgeCounts.get(r.entity_norm) ?? 0,
        lastSeenAt: Number(r.last_seen_at),
      });
    }
    const graphOnly = this.db
      .prepare("SELECT src_entity AS entity, src_norm AS entity_norm, MAX(created_at) AS last_seen_at FROM entity_edges WHERE valid_until IS NULL GROUP BY src_norm LIMIT ?")
      .all(limit) as { entity: string; entity_norm: string; last_seen_at: number }[];
    for (const g of graphOnly) {
      if (!map.has(g.entity_norm)) {
        map.set(g.entity_norm, {
          entity: g.entity,
          entityNorm: g.entity_norm,
          mentionCount: 0,
          edgeCount: edgeCounts.get(g.entity_norm) ?? 1,
          lastSeenAt: Number(g.last_seen_at),
        });
      }
    }
    return [...map.values()]
      .sort((a, b) => b.edgeCount * 3 + b.mentionCount - (a.edgeCount * 3 + a.mentionCount))
      .slice(0, limit);
  }

  getEntityDossier(entity: string): EntityDossier {
    const clean = entity.trim();
    const norm = clean.toLowerCase();
    const edges = this.listEntityEdges(clean, 30);
    const memories = this.searchMemories(clean, 15);
    const recentEvents = this.searchEventsFiltered({ entity: clean, limit: 15 });
    return {
      entity: clean,
      entityNorm: norm,
      edges,
      memories,
      recentEvents,
    };
  }

  countEmbeddings(modelId?: string): number {
    const row = modelId
      ? (this.db.prepare("SELECT COUNT(*) AS c FROM embeddings WHERE model_id = ?").get(modelId) as { c: number })
      : (this.db.prepare("SELECT COUNT(*) AS c FROM embeddings").get() as { c: number });
    return Number(row?.c ?? 0);
  }

  archiveMemory(id: string): void {
    this.db.prepare("UPDATE memories SET archived = 1 WHERE id = ?").run(id);
    this.deleteEmbedding("memory", id);
  }

  deleteMemory(id: string): boolean {
    const info = this.db.prepare("DELETE FROM memories WHERE id = ?").run(id);
    this.deleteEmbedding("memory", id);
    return Number(info.changes ?? 0) > 0;
  }

  /** Atomic Purge: wipe all memories AND timeline events matching a keyword across SQLite + FTS5. */
  purgeEverythingAbout(keyword: string): { memoriesDeleted: number; eventsDeleted: number } {
    const like = `%${keyword.trim()}%`;
    if (!keyword.trim()) return { memoriesDeleted: 0, eventsDeleted: 0 };
    const memIds = (
      this.db.prepare("SELECT id FROM memories WHERE content LIKE ? OR entities_json LIKE ?").all(like, like) as { id: string }[]
    ).map((r) => r.id);
    const m = this.db.prepare("DELETE FROM memories WHERE content LIKE ? OR entities_json LIKE ?").run(like, like);
    for (const id of memIds) this.deleteEmbedding("memory", id);
    const e = this.db.prepare("DELETE FROM events WHERE content LIKE ?").run(like);
    return {
      memoriesDeleted: Number(m.changes ?? 0),
      eventsDeleted: Number(e.changes ?? 0),
    };
  }

  recordSleepRun(input: Omit<SleepRunSummary, "id" | "undone">): SleepRunSummary {
    const id = `slp_${randomBytes(4).toString("hex")}`;
    this.db
      .prepare(
        "INSERT INTO sleep_runs (id, ran_at, turns_scanned, facts_added, facts_decayed, profile_updated, undone, notes) VALUES (?, ?, ?, ?, ?, ?, 0, ?)",
      )
      .run(id, input.ranAt, input.turnsScanned, input.factsAdded, input.factsDecayed, input.profileUpdated ? 1 : 0, input.notes);
    return { id, ...input, undone: false };
  }

  listSleepRuns(limit = 10): SleepRunSummary[] {
    const rows = this.db.prepare("SELECT * FROM sleep_runs ORDER BY ran_at DESC LIMIT ?").all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      ranAt: Number(r.ran_at),
      turnsScanned: Number(r.turns_scanned),
      factsAdded: Number(r.facts_added),
      factsDecayed: Number(r.facts_decayed),
      profileUpdated: Number(r.profile_updated) === 1,
      undone: Number(r.undone) === 1,
      notes: String(r.notes ?? ""),
    }));
  }

  undoSleepRun(sleepRunId: string): number {
    const memIds = (
      this.db.prepare("SELECT id FROM memories WHERE sleep_run_id = ?").all(sleepRunId) as { id: string }[]
    ).map((r) => r.id);
    const info = this.db.prepare("DELETE FROM memories WHERE sleep_run_id = ?").run(sleepRunId);
    for (const id of memIds) this.deleteEmbedding("memory", id);
    this.db.prepare("UPDATE sleep_runs SET undone = 1 WHERE id = ?").run(sleepRunId);
    return Number(info.changes ?? 0);
  }

  appendConnectorEvent(input: Omit<LiveConnectorEvent, "id" | "createdAt"> & { createdAt?: number }): LiveConnectorEvent {
    const id = `cev_${randomBytes(5).toString("hex")}`;
    const createdAt = input.createdAt ?? Date.now();
    this.db
      .prepare(
        "INSERT INTO connector_events (id, source, kind, resource_uri, title, summary, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        id,
        input.source,
        input.kind,
        input.resourceUri,
        input.title,
        input.summary,
        input.payload ? JSON.stringify(input.payload) : null,
        createdAt,
      );
    // Keep table compact (latest 500 live events)
    this.db
      .prepare("DELETE FROM connector_events WHERE id NOT IN (SELECT id FROM connector_events ORDER BY created_at DESC LIMIT 500)")
      .run();
    return { id, ...input, createdAt };
  }

  listConnectorEvents(limit = 50, source?: string): LiveConnectorEvent[] {
    const rows = source
      ? (this.db
          .prepare("SELECT * FROM connector_events WHERE source = ? ORDER BY created_at DESC LIMIT ?")
          .all(source, limit) as Record<string, unknown>[])
      : (this.db
          .prepare("SELECT * FROM connector_events ORDER BY created_at DESC LIMIT ?")
          .all(limit) as Record<string, unknown>[]);
    return rows.map((r) => ({
      id: String(r.id),
      source: String(r.source) as LiveConnectorEvent["source"],
      kind: String(r.kind),
      resourceUri: String(r.resource_uri),
      title: String(r.title),
      summary: String(r.summary),
      payload: r.payload_json ? (JSON.parse(String(r.payload_json)) as Record<string, unknown>) : undefined,
      createdAt: Number(r.created_at),
    }));
  }

  // ─── Pass 4B: Customizable HOME Panel Framework ──────────────────────────
  private mapPanelRow(r: Record<string, unknown>): HomePanel {
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(String(r.data_json ?? "{}")) as Record<string, unknown>;
    } catch {
      data = {};
    }
    return {
      id: String(r.id),
      kind: String(r.kind) as HomePanelKind,
      title: String(r.title),
      subtitle: String(r.subtitle ?? ""),
      size: Number(r.size) === 2 ? 2 : 1,
      sortOrder: Number(r.sort_order ?? 0),
      pinned: Number(r.pinned) === 1,
      accent: String(r.accent ?? "terracotta") as HomePanelAccent,
      updatedBy: String(r.updated_by ?? "system") as HomePanel["updatedBy"],
      data,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  listHomePanels(): HomePanel[] {
    const rows = this.db
      .prepare("SELECT * FROM home_panels ORDER BY sort_order ASC, created_at ASC")
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapPanelRow(r));
  }

  getHomePanel(id: string): HomePanel | null {
    const r = this.db.prepare("SELECT * FROM home_panels WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? this.mapPanelRow(r) : null;
  }

  upsertHomePanel(input: {
    id?: string;
    kind: HomePanelKind;
    title: string;
    subtitle?: string;
    size?: 1 | 2;
    pinned?: boolean;
    accent?: HomePanelAccent;
    updatedBy?: "kiran" | "founder" | "system";
    data?: Record<string, unknown>;
  }): HomePanel {
    const cleanId =
      (input.id ?? "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-_]/g, "-")
        .replace(/-+/g, "-") || `pnl_${randomBytes(4).toString("hex")}`;
    const existing = this.getHomePanel(cleanId);
    const now = Date.now();
    if (existing) {
      const mergedData = input.data ? { ...existing.data, ...input.data } : existing.data;
      const title = input.title || existing.title;
      const subtitle = input.subtitle !== undefined ? input.subtitle : existing.subtitle;
      const size = input.size ?? existing.size;
      const pinned = input.pinned !== undefined ? input.pinned : existing.pinned;
      const accent = input.accent ?? existing.accent;
      const updatedBy = input.updatedBy ?? "kiran";
      this.db
        .prepare(
          "UPDATE home_panels SET kind = ?, title = ?, subtitle = ?, size = ?, pinned = ?, accent = ?, updated_by = ?, data_json = ?, updated_at = ? WHERE id = ?",
        )
        .run(
          input.kind ?? existing.kind,
          title,
          subtitle,
          size,
          pinned ? 1 : 0,
          accent,
          updatedBy,
          JSON.stringify(mergedData),
          now,
          cleanId,
        );
      return this.getHomePanel(cleanId)!;
    }

    const maxRow = this.db.prepare("SELECT COALESCE(MAX(sort_order), -1) AS m FROM home_panels").get() as { m: number };
    const sortOrder = Number(maxRow?.m ?? -1) + 1;
    this.db
      .prepare(
        "INSERT INTO home_panels (id, kind, title, subtitle, size, sort_order, pinned, accent, updated_by, data_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        cleanId,
        input.kind,
        input.title,
        input.subtitle ?? "",
        input.size === 2 ? 2 : 1,
        sortOrder,
        input.pinned ? 1 : 0,
        input.accent ?? "terracotta",
        input.updatedBy ?? "kiran",
        JSON.stringify(input.data ?? {}),
        now,
        now,
      );
    return this.getHomePanel(cleanId)!;
  }

  updateHomePanel(
    id: string,
    patch: {
      title?: string;
      subtitle?: string;
      size?: 1 | 2;
      pinned?: boolean;
      accent?: HomePanelAccent;
      updatedBy?: "kiran" | "founder" | "system";
      data?: Record<string, unknown>;
      replaceData?: boolean;
    },
  ): HomePanel | null {
    const existing = this.getHomePanel(id);
    if (!existing) return null;
    const now = Date.now();
    const nextData =
      patch.data !== undefined ? (patch.replaceData ? patch.data : { ...existing.data, ...patch.data }) : existing.data;
    this.db
      .prepare(
        "UPDATE home_panels SET title = ?, subtitle = ?, size = ?, pinned = ?, accent = ?, updated_by = ?, data_json = ?, updated_at = ? WHERE id = ?",
      )
      .run(
        patch.title ?? existing.title,
        patch.subtitle !== undefined ? patch.subtitle : existing.subtitle,
        patch.size ?? existing.size,
        patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : existing.pinned ? 1 : 0,
        patch.accent ?? existing.accent,
        patch.updatedBy ?? existing.updatedBy,
        JSON.stringify(nextData),
        now,
        id,
      );
    return this.getHomePanel(id);
  }

  reorderHomePanels(orderedIds: string[]): HomePanel[] {
    const stmt = this.db.prepare("UPDATE home_panels SET sort_order = ? WHERE id = ?");
    orderedIds.forEach((id, idx) => {
      stmt.run(idx, id);
    });
    return this.listHomePanels();
  }

  deleteHomePanel(id: string): boolean {
    const info = this.db.prepare("DELETE FROM home_panels WHERE id = ?").run(id);
    return Number(info.changes ?? 0) > 0;
  }

  resetDefaultHomePanels(): HomePanel[] {
    this.db.prepare("DELETE FROM home_panels").run();
    this.seedStarterPanels();
    return this.listHomePanels();
  }

  // ─── Pass 4B / v7: Unified 8-Type Interactive "Needs Me" Decision Queue ──
  private mapNeedsMeRow(r: Record<string, unknown>): NeedsMeItem {
    const parseJson = <T>(raw: unknown): T | null => {
      if (!raw) return null;
      try {
        return JSON.parse(String(raw)) as T;
      } catch {
        return null;
      }
    };
    const category = String(r.category ?? "blocked_job") as NeedsMeCategory;
    const severity = (r.severity === "high" || r.severity === "low" ? r.severity : "medium") as NeedsMeItem["severity"];
    const kindRaw = r.kind ? String(r.kind) : null;
    const validKinds = new Set<NeedsMeKind>([
      "draft_review",
      "content_review",
      "decision_choice",
      "input_needed",
      "money_approval",
      "action_approval",
      "human_handoff",
      "alert_escalation",
    ]);
    const inferredKind: NeedsMeKind =
      kindRaw && validKinds.has(kindRaw as NeedsMeKind)
        ? (kindRaw as NeedsMeKind)
        : category === "money_commitment"
          ? "money_approval"
          : category === "ops_exception" || category === "proactive_move"
            ? "alert_escalation"
            : "human_handoff";
    const urgencyRaw = String(r.urgency ?? (severity === "high" ? "high" : severity === "low" ? "low" : "normal"));
    const urgency: NeedsMeUrgency =
      urgencyRaw === "urgent" || urgencyRaw === "high" || urgencyRaw === "low" ? urgencyRaw : "normal";

    return {
      id: String(r.id),
      source: "custom",
      category,
      severity,
      kind: inferredKind,
      urgency,
      title: String(r.title),
      impact: String(r.impact ?? ""),
      recommendation: String(r.recommendation ?? ""),
      primaryLabel: String(r.primary_label ?? "Approve"),
      secondaryLabel: String(r.secondary_label ?? "Decline"),
      rightTarget: parseJson<NeedsMeItem["rightTarget"]>(r.right_target_json) ?? undefined,
      status: String(r.status) as NeedsMeItem["status"],
      surface: r.surface === "chat" ? "chat" : "away_desk",
      snoozedUntil: r.snoozed_until ? Number(r.snoozed_until) : null,
      payload: parseJson<NeedsMePayload>(r.payload_json),
      onApprove: parseJson<NeedsMeCallbackSpec>(r.on_approve_json),
      response: parseJson<NeedsMeResponsePayload>(r.response_json),
      taskId: r.task_id ? String(r.task_id) : null,
      missionId: r.mission_id ? String(r.mission_id) : null,
      triggerId: r.trigger_id ? String(r.trigger_id) : null,
      triggerEventId: r.trigger_event_id ? String(r.trigger_event_id) : null,
      dedupeKey: r.dedupe_key ? String(r.dedupe_key) : null,
      expiresAt: r.expires_at ? Number(r.expires_at) : null,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  getNeedsMeItem(id: string): NeedsMeItem | null {
    const r = this.db.prepare("SELECT * FROM needs_me_items WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? this.mapNeedsMeRow(r) : null;
  }

  setNeedsMeSurface(id: string, surface: NeedsMeDeliverySurface): NeedsMeItem | null {
    const next: NeedsMeDeliverySurface = surface === "chat" ? "chat" : "away_desk";
    this.db
      .prepare("UPDATE needs_me_items SET surface = ?, updated_at = ? WHERE id = ?")
      .run(next, Date.now(), id);
    return this.getNeedsMeItem(id);
  }

  createNeedsMeItem(input: {
    category?: NeedsMeCategory;
    severity?: "high" | "medium" | "low";
    kind?: NeedsMeKind;
    urgency?: NeedsMeUrgency;
    surface?: NeedsMeDeliverySurface;
    title: string;
    impact?: string;
    recommendation?: string;
    primaryLabel?: string;
    secondaryLabel?: string;
    rightTarget?: NeedsMeItem["rightTarget"];
    payload?: NeedsMePayload | null;
    onApprove?: NeedsMeCallbackSpec | null;
    taskId?: string | null;
    missionId?: string | null;
    triggerId?: string | null;
    triggerEventId?: string | null;
    dedupeKey?: string | null;
    expiresAt?: number | null;
  }): NeedsMeItem {
    const now = Date.now();
    const surface: NeedsMeDeliverySurface = input.surface === "chat" ? "chat" : "away_desk";
    const kind: NeedsMeKind =
      input.kind ??
      (input.payload?.draft
        ? "draft_review"
        : input.payload?.content
          ? "content_review"
          : input.payload?.choices?.length
            ? "decision_choice"
            : input.payload?.fields?.length
              ? "input_needed"
              : input.payload?.money
                ? "money_approval"
                : input.payload?.handoff
                  ? "human_handoff"
                  : input.category === "money_commitment"
                    ? "money_approval"
                    : input.category === "ops_exception" || input.category === "proactive_move"
                      ? "alert_escalation"
                      : "human_handoff");
    const category: NeedsMeCategory =
      input.category ??
      (kind === "money_approval"
        ? "money_commitment"
        : kind === "alert_escalation"
          ? "ops_exception"
          : kind === "draft_review" || kind === "content_review"
            ? "proactive_move"
            : "blocked_job");
    const urgency: NeedsMeUrgency =
      input.urgency ?? (input.severity === "high" ? "high" : input.severity === "low" ? "low" : "normal");
    const severity: "high" | "medium" | "low" =
      input.severity ?? (urgency === "urgent" || urgency === "high" ? "high" : urgency === "low" ? "low" : "medium");
    const defaultPrimary =
      kind === "draft_review"
        ? "Approve & Send"
        : kind === "content_review"
          ? "Approve & Publish"
          : kind === "decision_choice"
            ? "Confirm Choice"
            : kind === "input_needed"
              ? "Submit Answer"
              : kind === "money_approval"
                ? "Approve Payment"
                : kind === "human_handoff"
                  ? "Done — Resume"
                  : kind === "alert_escalation"
                    ? "Let Agent Handle"
                    : "Approve";

    const dedupeKey = input.dedupeKey?.trim() || null;
    if (dedupeKey) {
      const existing = this.db
        .prepare("SELECT id FROM needs_me_items WHERE dedupe_key = ? AND status IN ('open', 'snoozed') ORDER BY created_at DESC LIMIT 1")
        .get(dedupeKey) as { id?: string } | undefined;
      if (existing?.id) {
        this.db
          .prepare(
            `UPDATE needs_me_items SET
               category = ?, severity = ?, kind = ?, urgency = ?, surface = ?, title = ?, impact = ?, recommendation = ?,
               primary_label = ?, secondary_label = ?, right_target_json = ?, payload_json = ?, on_approve_json = ?,
               task_id = COALESCE(?, task_id), mission_id = COALESCE(?, mission_id),
               trigger_id = COALESCE(?, trigger_id), trigger_event_id = COALESCE(?, trigger_event_id),
               expires_at = ?, status = 'open', snoozed_until = NULL, updated_at = ?
             WHERE id = ?`,
          )
          .run(
            category,
            severity,
            kind,
            urgency,
            surface,
            input.title,
            input.impact ?? "",
            input.recommendation ?? "",
            input.primaryLabel ?? defaultPrimary,
            input.secondaryLabel ?? "Decline",
            input.rightTarget ? JSON.stringify(input.rightTarget) : null,
            input.payload ? JSON.stringify(input.payload) : null,
            input.onApprove ? JSON.stringify(input.onApprove) : null,
            input.taskId ?? null,
            input.missionId ?? null,
            input.triggerId ?? null,
            input.triggerEventId ?? null,
            input.expiresAt ?? null,
            now,
            existing.id,
          );
        return this.getNeedsMeItem(existing.id)!;
      }
    }

    const id = `need_${randomBytes(5).toString("hex")}`;
    this.db
      .prepare(
        `INSERT INTO needs_me_items (
           id, category, severity, kind, urgency, surface, title, impact, recommendation,
           primary_label, secondary_label, right_target_json, payload_json, on_approve_json,
           task_id, mission_id, trigger_id, trigger_event_id, dedupe_key, expires_at,
           status, snoozed_until, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, ?, ?)`,
      )
      .run(
        id,
        category,
        severity,
        kind,
        urgency,
        surface,
        input.title,
        input.impact ?? "",
        input.recommendation ?? "",
        input.primaryLabel ?? defaultPrimary,
        input.secondaryLabel ?? "Decline",
        input.rightTarget ? JSON.stringify(input.rightTarget) : null,
        input.payload ? JSON.stringify(input.payload) : null,
        input.onApprove ? JSON.stringify(input.onApprove) : null,
        input.taskId ?? null,
        input.missionId ?? null,
        input.triggerId ?? null,
        input.triggerEventId ?? null,
        dedupeKey,
        input.expiresAt ?? null,
        now,
        now,
      );
    return this.getNeedsMeItem(id)!;
  }

  listNeedsMeItems(): NeedsMeItem[] {
    const now = Date.now();
    // Auto-unsnooze expired snoozed items
    this.db
      .prepare("UPDATE needs_me_items SET status = 'open', snoozed_until = NULL, updated_at = ? WHERE status = 'snoozed' AND snoozed_until IS NOT NULL AND snoozed_until <= ?")
      .run(now, now);
    // Auto-resolve expired time-sensitive items
    this.db
      .prepare("UPDATE needs_me_items SET status = 'resolved', updated_at = ? WHERE status IN ('open', 'snoozed') AND expires_at IS NOT NULL AND expires_at <= ?")
      .run(now, now);

    const customRows = this.db
      .prepare(
        `SELECT * FROM needs_me_items WHERE status = 'open'
         ORDER BY CASE urgency WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
                  CASE severity WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
                  created_at DESC
         LIMIT 40`,
      )
      .all() as Record<string, unknown>[];

    const customItems: NeedsMeItem[] = customRows.map((r) => this.mapNeedsMeRow(r));

    // Merge live waiting ActionGate approvals as top-priority Needs Me items!
    // Auto-expire any stale approvals older than 5 minutes so zombies never linger.
    this.expireStaleApprovals(5 * 60_000, "Approval timed out");
    const waitingApprovals = this.listApprovals({ status: "waiting", limit: 25 });
    const approvalItems: NeedsMeItem[] = waitingApprovals.map((a) => {
      let argsPreview: Record<string, unknown> | undefined;
      try {
        const parsed = JSON.parse(a.payloadJson) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          argsPreview = parsed as Record<string, unknown>;
        }
      } catch {
        argsPreview = undefined;
      }
      const isMoney = a.actionKind === "money" || /pay|refund|charge|invoice|transfer|purchase|stripe/i.test(a.toolName);
      const isEmailSend = a.toolName === "gmail_send";
      const isDelete = a.actionKind === "delete";
      const humanReason = a.reason?.trim()
        ? a.reason.trim()
        : isEmailSend
          ? "Sending an email requires your approval before it goes out."
          : isMoney
            ? "Financial or billing actions always pause for your explicit sign-off."
            : isDelete
              ? "Deleting files or records requires your confirmation."
              : a.actionKind === "send"
                ? "External messages always pause for your sign-off before sending."
                : "Paused for your confirmation before running.";
      const contextPrefix = a.taskTitle
        ? `Requested during "${a.taskTitle}". `
        : a.origin === "autonomous"
          ? "Triggered by background monitoring. "
          : "";
      const primaryLabel = isEmailSend
        ? "Send Email"
        : isMoney
          ? "Approve Payment"
          : isDelete
            ? "Approve & Delete"
            : "Approve & Run";
      return {
        id: a.id,
        source: "approval",
        category: isMoney ? "money_commitment" : "blocked_job",
        severity: "high",
        kind: isMoney ? "money_approval" : "action_approval",
        urgency: isMoney ? "urgent" : "high",
        title: a.summary,
        impact: `${contextPrefix}${humanReason}`,
        recommendation: humanReason,
        primaryLabel,
        secondaryLabel: "Decline",
        status: "open",
        surface: a.surface === "away_desk" ? "away_desk" : "chat",
        snoozedUntil: null,
        approvalId: a.id,
        toolName: a.toolName,
        payload: {
          ...(argsPreview ? { toolArgsPreview: argsPreview } : {}),
          actionKind: a.actionKind,
          reason: humanReason,
          ...(a.taskTitle ? { taskTitle: a.taskTitle } : {}),
        },
        createdAt: a.createdAt,
        updatedAt: a.createdAt,
      };
    });

    return [...approvalItems, ...customItems];
  }

  /**
   * Returns a concise, high-signal list of background work handled quietly since `sinceMs`
   * (completed autonomous tasks, silent schedule runs, and fresh articles/deliverables)
   * for the collapsible "Handled silently" drawer inside the While-You-Were-Away Desk.
   */
  listQuietHandledSince(sinceMs: number, limit = 12): QuietHandledReceipt[] {
    const receipts: QuietHandledReceipt[] = [];
    const cutoff = Math.max(0, sinceMs);

    // 1. Completed autonomous / background agent tasks
    try {
      const taskRows = this.db
        .prepare(
          `SELECT id, title, result_summary, last_progress, updated_at
           FROM agent_tasks
           WHERE status = 'done' AND origin != 'interactive' AND updated_at >= ?
           ORDER BY updated_at DESC LIMIT 8`,
        )
        .all(cutoff) as Record<string, unknown>[];
      for (const r of taskRows) {
        const title = String(r.title ?? "").replace(/^\[(?:Proactive|Schedule|Mission|Trigger)\]\s*/i, "").trim();
        const summary = String(r.result_summary || r.last_progress || "Handled quietly").trim();
        if (!title) continue;
        receipts.push({
          id: `qt_task_${String(r.id)}`,
          kind: "task_done",
          icon: "✓",
          title,
          summary: summary.slice(0, 140),
          createdAt: Number(r.updated_at ?? Date.now()),
        });
      }
    } catch {
      // table may not have rows yet
    }

    // 2. Recent schedule runs that ran silently or completed cleanly
    try {
      const runRows = this.db
        .prepare(
          `SELECT sr.id, sr.ran_at, sr.outcome, sr.summary, s.name
           FROM schedule_runs sr
           LEFT JOIN schedules s ON s.id = sr.schedule_id
           WHERE sr.ran_at >= ? AND sr.outcome IN ('silent_no_action', 'completed', 'done')
           ORDER BY sr.ran_at DESC LIMIT 8`,
        )
        .all(cutoff) as Record<string, unknown>[];
      for (const r of runRows) {
        const name = String(r.name || "Routine check").trim();
        const sum = String(r.summary || (r.outcome === "silent_no_action" ? "Checked — all clear" : "Completed quietly")).trim();
        receipts.push({
          id: `qt_sched_${String(r.id)}`,
          kind: "schedule_run",
          icon: "✓",
          title: name,
          summary: sum.slice(0, 140),
          createdAt: Number(r.ran_at ?? Date.now()),
        });
      }
    } catch {
      // ignore if schedule_runs empty
    }

    // 3. Ready deliverables / articles created while away
    try {
      const delivRows = this.db
        .prepare(
          `SELECT id, name, path, created_at FROM deliverables WHERE created_at >= ? ORDER BY created_at DESC LIMIT 4`,
        )
        .all(cutoff) as Record<string, unknown>[];
      for (const r of delivRows) {
        const name = String(r.name || "Deliverable");
        const pathStr = String(r.path || "");
        receipts.push({
          id: `qt_deliv_${String(r.id)}`,
          kind: "deliverable",
          icon: "📄",
          title: name,
          summary: "Ready to open in Viewport",
          createdAt: Number(r.created_at ?? Date.now()),
          ...(pathStr ? { rightTarget: { app: "browser", label: name, pathOrUrl: pathStr } } : {}),
        });
      }
    } catch {
      // ignore
    }

    try {
      const artRows = this.db
        .prepare(
          `SELECT id, title, summary, created_at FROM articles WHERE created_at >= ? ORDER BY created_at DESC LIMIT 4`,
        )
        .all(cutoff) as Record<string, unknown>[];
      for (const r of artRows) {
        const title = String(r.title || "Article");
        receipts.push({
          id: `qt_art_${String(r.id)}`,
          kind: "article",
          icon: "📰",
          title,
          summary: String(r.summary || "Visual brief ready to read").slice(0, 140),
          createdAt: Number(r.created_at ?? Date.now()),
          articleId: String(r.id),
        });
      }
    } catch {
      // ignore
    }

    // Deduplicate by title+kind and sort newest first
    const seen = new Set<string>();
    return receipts
      .sort((a, b) => b.createdAt - a.createdAt)
      .filter((r) => {
        const k = `${r.kind}:${r.title.toLowerCase()}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, limit);
  }

  /**
   * Returns normalized titles of all open, snoozed, or recently decided (approved/declined/resolved)
   * Needs Me items so background Heartbeat scans never respawn dismissed or snoozed cards.
   */
  listRecentNeedsMeTitles(sinceMs: number): Set<string> {
    const rows = this.db
      .prepare(
        "SELECT title FROM needs_me_items WHERE status IN ('open', 'snoozed') OR updated_at >= ?",
      )
      .all(sinceMs) as { title?: string }[];
    return new Set(rows.map((r) => String(r.title ?? "").trim().toLowerCase()).filter(Boolean));
  }

  decideNeedsMeItem(
    id: string,
    outcome: "approved" | "declined" | "resolved" | "snoozed",
    snoozeMs = 2 * 60 * 60 * 1000,
    response?: NeedsMeResponsePayload | null,
  ): { ok: boolean; title?: string; item?: NeedsMeItem } {
    const existing = this.getNeedsMeItem(id);
    if (!existing) return { ok: false };
    const now = Date.now();
    const snoozedUntil = outcome === "snoozed" ? now + snoozeMs : null;
    const responseJson = response ? JSON.stringify({ ...response, respondedAt: now }) : existing.response ? JSON.stringify(existing.response) : null;
    this.db
      .prepare("UPDATE needs_me_items SET status = ?, snoozed_until = ?, response_json = ?, updated_at = ? WHERE id = ?")
      .run(outcome, snoozedUntil, responseJson, now, id);
    const updated = this.getNeedsMeItem(id) ?? existing;
    return { ok: true, title: existing.title, item: updated };
  }

  /**
   * Auto-resolves away-mode chat catch-up notifications once the user returns and
   * interacts in Chat. Structured action/decision cards (approvals, drafts, choices,
   * handoffs, etc.) are intentionally left untouched until explicitly decided.
   */
  resolveChatCatchupNeedsMe(beforeMs = Date.now()): number {
    const now = Date.now();
    const res = this.db
      .prepare(
        `UPDATE needs_me_items
         SET status = 'resolved', snoozed_until = NULL, updated_at = ?
         WHERE status IN ('open', 'snoozed')
           AND created_at <= ?
           AND (dedupe_key LIKE 'chat_catchup:%' OR primary_label = 'Answer in chat')`,
      )
      .run(now, beforeMs);
    return Number(res.changes ?? 0);
  }

  /**
   * Persist confirmed/rejected status back into any chat `meta.memoryInbox` card
   * snapshot referencing `memoryId`, so page refreshes always show the real state.
   */
  syncMemoryInboxEventStatus(memoryId: string, status: "confirmed" | "rejected"): number {
    const rows = this.db
      .prepare("SELECT id, meta FROM events WHERE meta LIKE '%memoryInbox%' ORDER BY seq DESC LIMIT 25")
      .all() as { id: string; meta: string | null }[];
    let updated = 0;
    for (const row of rows) {
      if (!row.meta) continue;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(row.meta) as Record<string, unknown>;
      } catch {
        continue;
      }
      const inbox = parsed.memoryInbox as { items?: Array<Record<string, unknown>> } | undefined;
      if (!inbox || !Array.isArray(inbox.items)) continue;
      let changed = false;
      const nextItems = inbox.items.map((it) => {
        if (it && it.id === memoryId && it.status !== status) {
          changed = true;
          return { ...it, status };
        }
        return it;
      });
      if (changed) {
        parsed.memoryInbox = { ...inbox, items: nextItems };
        this.db.prepare("UPDATE events SET meta = ? WHERE id = ?").run(JSON.stringify(parsed), row.id);
        updated += 1;
      }
    }
    return updated;
  }

  /**
   * Auto-resolves open/snoozed Needs Me cards whose `dedupe_key` starts with `prefix`
   * (e.g. `memory_inbox:` once every pending inbox memory has been reviewed).
   */
  resolveNeedsMeByDedupePrefix(prefix: string): number {
    const now = Date.now();
    const res = this.db
      .prepare(
        `UPDATE needs_me_items
         SET status = 'resolved', snoozed_until = NULL, updated_at = ?
         WHERE status IN ('open', 'snoozed')
           AND dedupe_key LIKE ?`,
      )
      .run(now, `${prefix}%`);
    return Number(res.changes ?? 0);
  }

  /**
   * Auto-resolves any open/snoozed Needs Me cards linked to a specific task once
   * the founder answers, resumes, or cancels that task.
   */
  resolveNeedsMeByTaskId(taskId: string): number {
    const now = Date.now();
    const res = this.db
      .prepare(
        `UPDATE needs_me_items
         SET status = 'resolved', snoozed_until = NULL, updated_at = ?
         WHERE status IN ('open', 'snoozed')
           AND task_id = ?`,
      )
      .run(now, taskId);
    return Number(res.changes ?? 0);
  }

  // ─── Pass 6 / v6: Living Autonomous Missions & Self-Scheduling ───────────
  private mapScheduleRow(r: Record<string, unknown>, includeRuns = false): ScheduleRule {
    let intervalSpec: ScheduleIntervalSpec | null = null;
    if (r.interval_spec_json) {
      try {
        intervalSpec = JSON.parse(String(r.interval_spec_json)) as ScheduleIntervalSpec;
      } catch {
        intervalSpec = null;
      }
    }
    let stateJson: Record<string, unknown> | null = null;
    if (r.state_json) {
      try {
        stateJson = JSON.parse(String(r.state_json)) as Record<string, unknown>;
      } catch {
        stateJson = null;
      }
    }
    let autoMatchKeywords: string[] = [];
    if (r.auto_match_keywords_json) {
      try {
        const arr = JSON.parse(String(r.auto_match_keywords_json));
        if (Array.isArray(arr)) autoMatchKeywords = arr.map(String);
      } catch {
        autoMatchKeywords = [];
      }
    }
    const kindRaw = String(r.kind ?? "recurring");
    const kind: ScheduleKind =
      kindRaw === "until_resolved" || kindRaw === "strategic_monitor" || kindRaw === "once" ? kindRaw : "recurring";
    const enabled = Number(r.enabled) === 1;
    const statusRaw = String(r.status ?? (enabled ? "active" : "paused"));
    let status: ScheduleStatus =
      statusRaw === "active" ||
      statusRaw === "paused" ||
      statusRaw === "snoozed" ||
      statusRaw === "resolved" ||
      statusRaw === "expired"
        ? statusRaw
        : enabled
          ? "active"
          : "paused";
    if (!enabled && status === "active") status = "paused";
    const delivRaw = String(r.delivery_mode ?? "always_chat");
    const deliveryMode: ScheduleDeliveryMode =
      delivRaw === "diff_only" || delivRaw === "draft_and_ask" || delivRaw === "silent_log" ? delivRaw : "always_chat";
    const escRaw = String(r.escalation_policy ?? "auto_expire_silent");
    const escalationPolicy: ScheduleEscalationPolicy =
      escRaw === "escalate_needs_me" || escRaw === "summary_in_chat" ? escRaw : "auto_expire_silent";
    const id = String(r.id);

    return {
      id,
      name: String(r.name),
      description: String(r.description ?? ""),
      cronExpr: String(r.cron_expr),
      prompt: String(r.prompt),
      builtinAction: r.builtin_action === "sleep" ? "sleep" : null,
      runnerId: r.runner_id ? (String(r.runner_id) as RunnerId) : null,
      enabled,
      respectQuietHours: Number(r.respect_quiet_hours) === 1,
      nextRunAt: r.next_run_at ? Number(r.next_run_at) : null,
      lastRunAt: r.last_run_at ? Number(r.last_run_at) : null,
      lastStatus: String(r.last_status ?? "idle") as ScheduleRule["lastStatus"],
      lastJobId: r.last_job_id ? String(r.last_job_id) : null,
      lastNote: String(r.last_note ?? ""),
      runCount: Number(r.run_count ?? 0),
      createdBy: r.created_by === "agent" ? "agent" : r.created_by === "system" ? "system" : "user",
      lastTaskId: r.last_task_id ? String(r.last_task_id) : null,
      kind,
      status,
      intervalSpec,
      expiresAt: r.expires_at ? Number(r.expires_at) : null,
      maxRuns: r.max_runs !== undefined && r.max_runs !== null ? Number(r.max_runs) : null,
      stopCondition: r.stop_condition ? String(r.stop_condition) : null,
      deliveryMode,
      escalationPolicy,
      stateJson,
      snoozedUntil: r.snoozed_until ? Number(r.snoozed_until) : null,
      resolvedAt: r.resolved_at ? Number(r.resolved_at) : null,
      resolvedNote: r.resolved_note ? String(r.resolved_note) : null,
      autoMatchKeywords,
      ...(includeRuns ? { recentRuns: this.listScheduleRuns(id, 6) } : {}),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  listSchedules(opts: { includeRuns?: boolean } = {}): ScheduleRule[] {
    const rows = this.db.prepare("SELECT * FROM schedules ORDER BY created_at ASC").all() as Record<string, unknown>[];
    return rows.map((r) => this.mapScheduleRow(r, opts.includeRuns === true));
  }

  getSchedule(id: string, includeRuns = false): ScheduleRule | null {
    const r = this.db.prepare("SELECT * FROM schedules WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? this.mapScheduleRow(r, includeRuns) : null;
  }

  upsertSchedule(input: {
    id?: string;
    name: string;
    description?: string;
    cronExpr: string;
    prompt: string;
    builtinAction?: "sleep" | null;
    runnerId?: RunnerId | null;
    enabled?: boolean;
    respectQuietHours?: boolean;
    nextRunAt?: number | null;
    createdBy?: "user" | "agent" | "system";
    kind?: ScheduleKind;
    status?: ScheduleStatus;
    intervalSpec?: ScheduleIntervalSpec | null;
    expiresAt?: number | null;
    maxRuns?: number | null;
    stopCondition?: string | null;
    deliveryMode?: ScheduleDeliveryMode;
    escalationPolicy?: ScheduleEscalationPolicy;
    stateJson?: Record<string, unknown> | null;
    snoozedUntil?: number | null;
    autoMatchKeywords?: string[];
  }): ScheduleRule {
    const id =
      (input.id ?? "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-_]/g, "_") || `sched_${randomBytes(4).toString("hex")}`;
    const existing = this.getSchedule(id);
    const now = Date.now();
    const enabled = input.enabled !== undefined ? input.enabled : existing ? existing.enabled : true;
    const status: ScheduleStatus = input.status ?? (enabled ? "active" : "paused");
    const kind: ScheduleKind = input.kind ?? existing?.kind ?? "recurring";
    const intervalSpecJson =
      input.intervalSpec !== undefined
        ? input.intervalSpec
          ? JSON.stringify(input.intervalSpec)
          : null
        : existing?.intervalSpec
          ? JSON.stringify(existing.intervalSpec)
          : null;
    const stateJsonStr =
      input.stateJson !== undefined
        ? input.stateJson
          ? JSON.stringify(input.stateJson)
          : null
        : existing?.stateJson
          ? JSON.stringify(existing.stateJson)
          : null;
    const keywords =
      input.autoMatchKeywords !== undefined
        ? input.autoMatchKeywords
        : existing?.autoMatchKeywords ??
          (kind === "until_resolved" ? extractQuickEntities(`${input.name} ${input.prompt}`).slice(0, 6) : []);
    const keywordsJson = keywords.length > 0 ? JSON.stringify(keywords) : null;

    if (existing) {
      this.db
        .prepare(
          `UPDATE schedules SET
             name = ?, description = ?, cron_expr = ?, prompt = ?, builtin_action = ?, runner_id = ?,
             enabled = ?, respect_quiet_hours = ?, next_run_at = ?,
             kind = ?, status = ?, interval_spec_json = ?, expires_at = ?, max_runs = ?,
             stop_condition = ?, delivery_mode = ?, escalation_policy = ?, state_json = ?,
             snoozed_until = ?, auto_match_keywords_json = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.name,
          input.description ?? existing.description,
          input.cronExpr,
          input.prompt,
          input.builtinAction !== undefined ? input.builtinAction : existing.builtinAction ?? null,
          input.runnerId !== undefined ? input.runnerId : existing.runnerId ?? null,
          enabled ? 1 : 0,
          input.respectQuietHours !== undefined ? (input.respectQuietHours ? 1 : 0) : existing.respectQuietHours ? 1 : 0,
          input.nextRunAt !== undefined ? input.nextRunAt : existing.nextRunAt,
          kind,
          status,
          intervalSpecJson,
          input.expiresAt !== undefined ? input.expiresAt : existing.expiresAt ?? null,
          input.maxRuns !== undefined ? input.maxRuns : existing.maxRuns ?? null,
          input.stopCondition !== undefined ? input.stopCondition : existing.stopCondition ?? null,
          input.deliveryMode ?? existing.deliveryMode ?? "always_chat",
          input.escalationPolicy ?? existing.escalationPolicy ?? "auto_expire_silent",
          stateJsonStr,
          input.snoozedUntil !== undefined ? input.snoozedUntil : existing.snoozedUntil ?? null,
          keywordsJson,
          now,
          id,
        );
      return this.getSchedule(id, true)!;
    }

    this.db
      .prepare(
        `INSERT INTO schedules (
           id, name, description, cron_expr, prompt, builtin_action, runner_id, enabled, respect_quiet_hours,
           next_run_at, last_run_at, last_status, last_job_id, last_note, run_count, created_at, updated_at, created_by,
           kind, status, interval_spec_json, expires_at, max_runs, stop_condition, delivery_mode, escalation_policy,
           state_json, snoozed_until, auto_match_keywords_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'idle', NULL, '', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.description ?? "",
        input.cronExpr,
        input.prompt,
        input.builtinAction ?? null,
        input.runnerId ?? null,
        enabled ? 1 : 0,
        input.respectQuietHours !== false ? 1 : 0,
        input.nextRunAt ?? null,
        now,
        now,
        input.createdBy ?? "user",
        kind,
        status,
        intervalSpecJson,
        input.expiresAt ?? null,
        input.maxRuns ?? null,
        input.stopCondition ?? null,
        input.deliveryMode ?? (kind === "strategic_monitor" ? "diff_only" : "always_chat"),
        input.escalationPolicy ?? (kind === "until_resolved" ? "escalate_needs_me" : "auto_expire_silent"),
        stateJsonStr,
        input.snoozedUntil ?? null,
        keywordsJson,
      );
    return this.getSchedule(id, true)!;
  }

  updateSchedule(
    id: string,
    patch: Partial<{
      name: string;
      description: string;
      cronExpr: string;
      prompt: string;
      enabled: boolean;
      respectQuietHours: boolean;
      nextRunAt: number | null;
      lastRunAt: number | null;
      lastStatus: ScheduleRule["lastStatus"];
      lastJobId: string | null;
      lastNote: string;
      runCount: number;
      lastTaskId: string | null;
      kind: ScheduleKind;
      status: ScheduleStatus;
      intervalSpec: ScheduleIntervalSpec | null;
      expiresAt: number | null;
      maxRuns: number | null;
      stopCondition: string | null;
      deliveryMode: ScheduleDeliveryMode;
      escalationPolicy: ScheduleEscalationPolicy;
      stateJson: Record<string, unknown> | null;
      snoozedUntil: number | null;
      resolvedAt: number | null;
      resolvedNote: string | null;
      autoMatchKeywords: string[];
    }>,
  ): ScheduleRule | null {
    const existing = this.getSchedule(id);
    if (!existing) return null;
    const now = Date.now();
    const nextEnabled = patch.enabled !== undefined ? patch.enabled : existing.enabled;
    let nextStatus: ScheduleStatus = patch.status ?? existing.status ?? (nextEnabled ? "active" : "paused");
    if (patch.enabled !== undefined && patch.status === undefined) {
      if (patch.enabled && (nextStatus === "paused" || nextStatus === "snoozed")) nextStatus = "active";
      if (!patch.enabled && nextStatus === "active") nextStatus = "paused";
    }
    const nextIntervalSpec =
      patch.intervalSpec !== undefined
        ? patch.intervalSpec
          ? JSON.stringify(patch.intervalSpec)
          : null
        : existing.intervalSpec
          ? JSON.stringify(existing.intervalSpec)
          : null;
    const nextStateJson =
      patch.stateJson !== undefined
        ? patch.stateJson
          ? JSON.stringify(patch.stateJson)
          : null
        : existing.stateJson
          ? JSON.stringify(existing.stateJson)
          : null;
    const nextKeywordsJson =
      patch.autoMatchKeywords !== undefined
        ? patch.autoMatchKeywords.length > 0
          ? JSON.stringify(patch.autoMatchKeywords)
          : null
        : existing.autoMatchKeywords?.length
          ? JSON.stringify(existing.autoMatchKeywords)
          : null;

    this.db
      .prepare(
        `UPDATE schedules SET
           name = ?, description = ?, cron_expr = ?, prompt = ?, enabled = ?, respect_quiet_hours = ?,
           next_run_at = ?, last_run_at = ?, last_status = ?, last_job_id = ?, last_note = ?, run_count = ?,
           last_task_id = ?, kind = ?, status = ?, interval_spec_json = ?, expires_at = ?, max_runs = ?,
           stop_condition = ?, delivery_mode = ?, escalation_policy = ?, state_json = ?, snoozed_until = ?,
           resolved_at = ?, resolved_note = ?, auto_match_keywords_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name ?? existing.name,
        patch.description !== undefined ? patch.description : existing.description,
        patch.cronExpr ?? existing.cronExpr,
        patch.prompt ?? existing.prompt,
        nextEnabled ? 1 : 0,
        patch.respectQuietHours !== undefined ? (patch.respectQuietHours ? 1 : 0) : existing.respectQuietHours ? 1 : 0,
        patch.nextRunAt !== undefined ? patch.nextRunAt : existing.nextRunAt,
        patch.lastRunAt !== undefined ? patch.lastRunAt : existing.lastRunAt,
        patch.lastStatus ?? existing.lastStatus,
        patch.lastJobId !== undefined ? patch.lastJobId : existing.lastJobId,
        patch.lastNote !== undefined ? patch.lastNote : existing.lastNote,
        patch.runCount !== undefined ? patch.runCount : existing.runCount,
        patch.lastTaskId !== undefined ? patch.lastTaskId : existing.lastTaskId ?? null,
        patch.kind ?? existing.kind ?? "recurring",
        nextStatus,
        nextIntervalSpec,
        patch.expiresAt !== undefined ? patch.expiresAt : existing.expiresAt ?? null,
        patch.maxRuns !== undefined ? patch.maxRuns : existing.maxRuns ?? null,
        patch.stopCondition !== undefined ? patch.stopCondition : existing.stopCondition ?? null,
        patch.deliveryMode ?? existing.deliveryMode ?? "always_chat",
        patch.escalationPolicy ?? existing.escalationPolicy ?? "auto_expire_silent",
        nextStateJson,
        patch.snoozedUntil !== undefined ? patch.snoozedUntil : existing.snoozedUntil ?? null,
        patch.resolvedAt !== undefined ? patch.resolvedAt : existing.resolvedAt ?? null,
        patch.resolvedNote !== undefined ? patch.resolvedNote : existing.resolvedNote ?? null,
        nextKeywordsJson,
        now,
        id,
      );
    return this.getSchedule(id, true);
  }

  deleteSchedule(id: string): boolean {
    const info = this.db.prepare("DELETE FROM schedules WHERE id = ?").run(id);
    return Number(info.changes ?? 0) > 0;
  }

  recordScheduleRun(input: {
    scheduleId: string;
    outcome: ScheduleRunRecord["outcome"];
    summary: string;
    diffDetected?: boolean;
    nextWakeReason?: string | null;
    ranAt?: number;
  }): ScheduleRunRecord {
    const id = `srun_${randomBytes(5).toString("hex")}`;
    const ranAt = input.ranAt ?? Date.now();
    const summary = redactSecrets(input.summary.trim().slice(0, 500));
    const nextWakeReason = input.nextWakeReason ? redactSecrets(input.nextWakeReason.trim().slice(0, 200)) : null;
    this.db
      .prepare(
        `INSERT INTO schedule_runs (id, schedule_id, ran_at, outcome, summary, diff_detected, next_wake_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.scheduleId, ranAt, input.outcome, summary, input.diffDetected ? 1 : 0, nextWakeReason);
    return {
      id,
      scheduleId: input.scheduleId,
      ranAt,
      outcome: input.outcome,
      summary,
      diffDetected: Boolean(input.diffDetected),
      nextWakeReason,
    };
  }

  listScheduleRuns(scheduleId: string, limit = 12): ScheduleRunRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY ran_at DESC LIMIT ?")
      .all(scheduleId, limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      scheduleId: String(r.schedule_id),
      ranAt: Number(r.ran_at),
      outcome: String(r.outcome ?? "ok") as ScheduleRunRecord["outcome"],
      summary: String(r.summary ?? ""),
      diffDetected: Number(r.diff_detected) === 1,
      nextWakeReason: r.next_wake_reason ? String(r.next_wake_reason) : null,
    }));
  }

  /** Fast (<1ms) match of user chat or live connector text against active `until_resolved` missions for automatic loop-closure! */
  matchMissionsByText(text: string, limit = 3): ScheduleRule[] {
    const clean = text.toLowerCase().trim();
    if (clean.length < 4) return [];
    const active = this.listSchedules().filter(
      (s) => s.enabled && s.status === "active" && (s.kind === "until_resolved" || s.kind === "strategic_monitor"),
    );
    if (active.length === 0) return [];
    const scored: { s: ScheduleRule; score: number }[] = [];
    for (const s of active) {
      let score = 0;
      const keywords = [
        ...(s.autoMatchKeywords ?? []),
        ...s.name.split(/\s+/).filter((w) => w.length >= 4),
      ].map((k) => k.toLowerCase().trim());
      const uniq = [...new Set(keywords)].filter((k) => k.length >= 3 && !STOP_WORDS.has(k));
      for (const kw of uniq) {
        if (clean.includes(kw)) {
          score += kw.length >= 6 ? 2 : 1;
        }
      }
      if (score >= 2) scored.push({ s, score });
    }
    return scored
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((x) => x.s);
  }

  // ─── Async Agent Engine: durable AgentTasks ──────────────────────────────────────
  private mapAgentTaskRow(r: Record<string, unknown>): AgentTask {
    const id = String(r.id);
    const pendingNotes = Number(
      (this.db.prepare("SELECT COUNT(*) AS c FROM agent_task_messages WHERE task_id = ? AND pending = 1").get(id) as { c: number })?.c ?? 0,
    );
    return {
      id,
      number: Number(r.number),
      title: String(r.title),
      prompt: String(r.prompt),
      status: String(r.status) as AgentTaskStatus,
      providerId: String(r.provider_id) as RunnerId,
      model: String(r.model ?? ""),
      providerOverride: Number(r.provider_override) === 1,
      sessionId: r.session_id ? String(r.session_id) : null,
      transport: r.transport ? (String(r.transport) as SessionTransport) : null,
      origin: String(r.origin) as AgentTaskOrigin,
      scheduleId: r.schedule_id ? String(r.schedule_id) : null,
      topicId: r.topic_id ? String(r.topic_id) : null,
      sourceEventId: r.source_event_id ? String(r.source_event_id) : null,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
      startedAt: r.started_at != null ? Number(r.started_at) : null,
      finishedAt: r.finished_at != null ? Number(r.finished_at) : null,
      lastProgress: String(r.last_progress ?? ""),
      progressPct: r.progress_pct != null ? Number(r.progress_pct) : null,
      resultSummary: r.result_summary != null ? String(r.result_summary) : null,
      error: r.error != null ? String(r.error) : null,
      question: r.question != null ? String(r.question) : null,
      pendingNotes,
      attempts: Number(r.attempts ?? 0),
    };
  }

  createAgentTask(input: {
    title: string;
    prompt: string;
    providerId: RunnerId;
    model: string;
    origin: AgentTaskOrigin;
    providerOverride?: boolean;
    scheduleId?: string | null;
    topicId?: string | null;
    sourceEventId?: string | null;
  }): AgentTask {
    const id = `task_${randomBytes(5).toString("hex")}`;
    const now = Date.now();
    const number =
      Number((this.db.prepare("SELECT MAX(number) AS n FROM agent_tasks").get() as { n: number | null })?.n ?? 0) + 1;
    this.db
      .prepare(
        `INSERT INTO agent_tasks (id, number, title, prompt, status, provider_id, model, provider_override, origin, schedule_id, topic_id, source_event_id, created_at, updated_at, last_progress)
         VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Queued')`,
      )
      .run(
        id,
        number,
        input.title.slice(0, 120),
        redactSecrets(input.prompt),
        input.providerId,
        input.model,
        input.providerOverride ? 1 : 0,
        input.origin,
        input.scheduleId ?? null,
        input.topicId ?? null,
        input.sourceEventId ?? null,
        now,
        now,
      );
    this.addAgentTaskMessage(id, "user", input.prompt, { eventId: input.sourceEventId ?? null });
    return this.getAgentTask(id)!;
  }

  getAgentTask(idOrNumber: string): AgentTask | null {
    const asNum = /^#?\d+$/.test(idOrNumber) ? Number(idOrNumber.replace("#", "")) : null;
    const r = (asNum !== null
      ? this.db.prepare("SELECT * FROM agent_tasks WHERE number = ?").get(asNum)
      : this.db.prepare("SELECT * FROM agent_tasks WHERE id = ?").get(idOrNumber)) as Record<string, unknown> | undefined;
    return r ? this.mapAgentTaskRow(r) : null;
  }

  listAgentTasks(opts: { statuses?: AgentTaskStatus[]; limit?: number } = {}): AgentTask[] {
    const limit = opts.limit ?? 60;
    let rows: Record<string, unknown>[];
    if (opts.statuses && opts.statuses.length > 0) {
      const marks = opts.statuses.map(() => "?").join(",");
      rows = this.db
        .prepare(`SELECT * FROM agent_tasks WHERE status IN (${marks}) ORDER BY created_at DESC LIMIT ?`)
        .all(...opts.statuses, limit) as Record<string, unknown>[];
    } else {
      rows = this.db.prepare("SELECT * FROM agent_tasks ORDER BY created_at DESC LIMIT ?").all(limit) as Record<string, unknown>[];
    }
    return rows.map((r) => this.mapAgentTaskRow(r));
  }

  /** Oldest-first queue of tasks waiting for a worker slot. */
  listQueuedAgentTasks(): AgentTask[] {
    const rows = this.db
      .prepare("SELECT * FROM agent_tasks WHERE status = 'queued' ORDER BY created_at ASC, number ASC")
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapAgentTaskRow(r));
  }

  updateAgentTask(
    id: string,
    patch: Partial<{
      title: string;
      status: AgentTaskStatus;
      providerId: RunnerId;
      model: string;
      providerOverride: boolean;
      sessionId: string | null;
      transport: SessionTransport | null;
      startedAt: number | null;
      finishedAt: number | null;
      lastProgress: string;
      progressPct: number | null;
      resultSummary: string | null;
      error: string | null;
      question: string | null;
      attempts: number;
      topicId: string | null;
    }>,
  ): AgentTask | null {
    const cur = this.getAgentTask(id);
    if (!cur) return null;
    const pick = <K extends keyof typeof patch>(k: K, fallback: unknown) => (patch[k] !== undefined ? patch[k] : fallback);
    this.db
      .prepare(
        `UPDATE agent_tasks SET title = ?, status = ?, provider_id = ?, model = ?, provider_override = ?, session_id = ?, transport = ?,
          started_at = ?, finished_at = ?, last_progress = ?, progress_pct = ?, result_summary = ?, error = ?, question = ?, attempts = ?,
          topic_id = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        String(pick("title", cur.title)).slice(0, 120),
        pick("status", cur.status) as string,
        pick("providerId", cur.providerId) as string,
        pick("model", cur.model) as string,
        pick("providerOverride", cur.providerOverride) ? 1 : 0,
        pick("sessionId", cur.sessionId) as string | null,
        pick("transport", cur.transport) as string | null,
        pick("startedAt", cur.startedAt) as number | null,
        pick("finishedAt", cur.finishedAt) as number | null,
        redactSecrets(String(pick("lastProgress", cur.lastProgress) ?? "")).slice(0, 400),
        pick("progressPct", cur.progressPct ?? null) as number | null,
        (() => {
          const v = pick("resultSummary", cur.resultSummary ?? null) as string | null;
          return v === null ? null : redactSecrets(v);
        })(),
        pick("error", cur.error ?? null) as string | null,
        pick("question", cur.question ?? null) as string | null,
        pick("attempts", cur.attempts) as number,
        pick("topicId", cur.topicId ?? null) as string | null,
        Date.now(),
        id,
      );
    return this.getAgentTask(id);
  }

  addAgentTaskMessage(
    taskId: string,
    role: AgentTaskMessage["role"],
    content: string,
    opts: { pending?: boolean; eventId?: string | null } = {},
  ): AgentTaskMessage {
    const id = `tmsg_${randomBytes(5).toString("hex")}`;
    const now = Date.now();
    this.db
      .prepare("INSERT INTO agent_task_messages (id, task_id, role, content, pending, event_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, taskId, role, redactSecrets(content).slice(0, 200_000), opts.pending ? 1 : 0, opts.eventId ?? null, now);
    return { id, taskId, role, content, pending: Boolean(opts.pending), eventId: opts.eventId ?? null, createdAt: now };
  }

  listAgentTaskMessages(taskId: string, limit = 200): AgentTaskMessage[] {
    const rows = this.db
      .prepare("SELECT * FROM (SELECT * FROM agent_task_messages WHERE task_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?) ORDER BY created_at ASC")
      .all(taskId, limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      taskId: String(r.task_id),
      role: String(r.role) as AgentTaskMessage["role"],
      content: String(r.content),
      pending: Number(r.pending) === 1,
      eventId: r.event_id ? String(r.event_id) : null,
      createdAt: Number(r.created_at),
    }));
  }

  /** Atomically take all undelivered notes for a task (marks them delivered). */
  drainPendingAgentTaskNotes(taskId: string): AgentTaskMessage[] {
    const pending = this.listAgentTaskMessages(taskId, 500).filter((m) => m.pending);
    if (pending.length > 0) {
      this.db.prepare("UPDATE agent_task_messages SET pending = 0 WHERE task_id = ? AND pending = 1").run(taskId);
    }
    return pending;
  }

  /** Move a message (and its timeline link) from one task to another — used by "make it a new task" undo. */
  deleteAgentTaskMessageByEvent(taskId: string, eventId: string): number {
    const info = this.db.prepare("DELETE FROM agent_task_messages WHERE task_id = ? AND event_id = ?").run(taskId, eventId);
    return Number(info.changes ?? 0);
  }

  getEvent(id: string): TimelineEvent | null {
    const r = this.db.prepare("SELECT * FROM events WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? this.hydrateEvent(r) : null;
  }

  /** Merge extra keys into an event's meta JSON (e.g. attach taskId / routing decision to a user message). */
  patchEventMeta(id: string, extra: Record<string, unknown>): void {
    const r = this.db.prepare("SELECT meta FROM events WHERE id = ?").get(id) as { meta: string | null } | undefined;
    if (!r) return;
    let meta: Record<string, unknown> = {};
    try {
      meta = r.meta ? (JSON.parse(r.meta) as Record<string, unknown>) : {};
    } catch {
      meta = {};
    }
    this.db.prepare("UPDATE events SET meta = ? WHERE id = ?").run(JSON.stringify({ ...meta, ...extra }), id);
  }

  /**
   * Crash reconciliation on boot: tasks that were `running` when the daemon died go back to `queued`
   * so the engine resumes them (their persistent session id is kept for provider-side resume).
   */
  reconcileAgentTasks(): number {
    const info = this.db
      .prepare(
        "UPDATE agent_tasks SET status = 'queued', last_progress = 'Resuming after daemon restart', updated_at = ? WHERE status = 'running'",
      )
      .run(Date.now());
    return Number(info.changes ?? 0);
  }

  private mapTriggerRow(r: Record<string, unknown>, includeRuns = false): EventTriggerRule {
    let conditions: TriggerCondition[] = [];
    if (r.conditions_json) {
      try {
        const parsed = JSON.parse(String(r.conditions_json));
        if (Array.isArray(parsed)) conditions = parsed as TriggerCondition[];
      } catch {
        conditions = [];
      }
    }
    const modeRaw = String(r.action_mode ?? "draft_and_ask");
    const actionMode: TriggerActionMode =
      modeRaw === "auto_safe" || modeRaw === "notify_only" ? modeRaw : "draft_and_ask";
    const id = String(r.id);
    return {
      id,
      name: String(r.name),
      description: String(r.description ?? ""),
      source: String(r.source ?? "any") as TriggerSource,
      eventKind: r.event_kind ? String(r.event_kind) : null,
      matchQuery: String(r.match_query ?? ""),
      conditions,
      actionMode,
      promptTemplate: String(r.prompt_template ?? ""),
      cooldownMinutes: Number(r.cooldown_minutes ?? 15),
      enabled: Number(r.enabled) === 1,
      fireCount: Number(r.fire_count ?? 0),
      lastFiredAt: r.last_fired_at ? Number(r.last_fired_at) : null,
      lastJobId: r.last_job_id ? String(r.last_job_id) : null,
      lastTaskId: r.last_task_id ? String(r.last_task_id) : null,
      lastNote: String(r.last_note ?? ""),
      ...(includeRuns ? { recentRuns: this.listTriggerRuns(id, 6) } : {}),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  listTriggers(opts: { includeRuns?: boolean } = {}): EventTriggerRule[] {
    const rows = this.db.prepare("SELECT * FROM event_triggers ORDER BY created_at ASC").all() as Record<string, unknown>[];
    return rows.map((r) => this.mapTriggerRow(r, opts.includeRuns === true));
  }

  getTrigger(id: string, includeRuns = false): EventTriggerRule | null {
    const r = this.db.prepare("SELECT * FROM event_triggers WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? this.mapTriggerRow(r, includeRuns) : null;
  }

  upsertTrigger(input: {
    id?: string;
    name: string;
    description?: string;
    source: TriggerSource;
    eventKind?: string | null;
    matchQuery?: string;
    conditions?: TriggerCondition[];
    actionMode?: TriggerActionMode;
    promptTemplate: string;
    cooldownMinutes?: number;
    enabled?: boolean;
  }): EventTriggerRule {
    const id =
      (input.id ?? "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-_]/g, "_") || `trig_${randomBytes(4).toString("hex")}`;
    const existing = this.getTrigger(id);
    const now = Date.now();
    const condJson =
      input.conditions !== undefined
        ? input.conditions.length > 0
          ? JSON.stringify(input.conditions)
          : null
        : existing?.conditions?.length
          ? JSON.stringify(existing.conditions)
          : null;
    const actionMode: TriggerActionMode = input.actionMode ?? existing?.actionMode ?? "draft_and_ask";
    if (existing) {
      this.db
        .prepare(
          `UPDATE event_triggers SET
             name = ?, description = ?, source = ?, event_kind = ?, match_query = ?,
             conditions_json = ?, action_mode = ?, prompt_template = ?, cooldown_minutes = ?,
             enabled = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.name,
          input.description ?? existing.description,
          input.source,
          input.eventKind !== undefined ? input.eventKind : existing.eventKind ?? null,
          input.matchQuery ?? existing.matchQuery,
          condJson,
          actionMode,
          input.promptTemplate,
          input.cooldownMinutes ?? existing.cooldownMinutes,
          input.enabled !== undefined ? (input.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
          now,
          id,
        );
      return this.getTrigger(id, true)!;
    }

    this.db
      .prepare(
        `INSERT INTO event_triggers (
           id, name, description, source, event_kind, match_query, conditions_json, action_mode,
           prompt_template, cooldown_minutes, enabled, fire_count, last_fired_at, last_job_id,
           last_task_id, last_note, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, '', ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.description ?? "",
        input.source,
        input.eventKind ?? null,
        input.matchQuery ?? "",
        condJson,
        actionMode,
        input.promptTemplate,
        Math.max(0, input.cooldownMinutes ?? 5),
        input.enabled !== false ? 1 : 0,
        now,
        now,
      );
    return this.getTrigger(id, true)!;
  }

  updateTrigger(
    id: string,
    patch: Partial<{
      name: string;
      description: string;
      source: TriggerSource;
      eventKind: string | null;
      matchQuery: string;
      conditions: TriggerCondition[];
      actionMode: TriggerActionMode;
      promptTemplate: string;
      cooldownMinutes: number;
      enabled: boolean;
      fireCount: number;
      lastFiredAt: number | null;
      lastJobId: string | null;
      lastTaskId: string | null;
      lastNote: string;
    }>,
  ): EventTriggerRule | null {
    const existing = this.getTrigger(id);
    if (!existing) return null;
    const now = Date.now();
    const condJson =
      patch.conditions !== undefined
        ? patch.conditions.length > 0
          ? JSON.stringify(patch.conditions)
          : null
        : existing.conditions?.length
          ? JSON.stringify(existing.conditions)
          : null;
    this.db
      .prepare(
        `UPDATE event_triggers SET
           name = ?, description = ?, source = ?, event_kind = ?, match_query = ?,
           conditions_json = ?, action_mode = ?, prompt_template = ?, cooldown_minutes = ?,
           enabled = ?, fire_count = ?, last_fired_at = ?, last_job_id = ?, last_task_id = ?,
           last_note = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name ?? existing.name,
        patch.description !== undefined ? patch.description : existing.description,
        patch.source ?? existing.source,
        patch.eventKind !== undefined ? patch.eventKind : existing.eventKind ?? null,
        patch.matchQuery !== undefined ? patch.matchQuery : existing.matchQuery,
        condJson,
        patch.actionMode ?? existing.actionMode ?? "draft_and_ask",
        patch.promptTemplate ?? existing.promptTemplate,
        patch.cooldownMinutes ?? existing.cooldownMinutes,
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        patch.fireCount !== undefined ? patch.fireCount : existing.fireCount,
        patch.lastFiredAt !== undefined ? patch.lastFiredAt : existing.lastFiredAt,
        patch.lastJobId !== undefined ? patch.lastJobId : existing.lastJobId,
        patch.lastTaskId !== undefined ? patch.lastTaskId : existing.lastTaskId ?? null,
        patch.lastNote !== undefined ? patch.lastNote : existing.lastNote,
        now,
        id,
      );
    return this.getTrigger(id, true);
  }

  deleteTrigger(id: string): boolean {
    const info = this.db.prepare("DELETE FROM event_triggers WHERE id = ?").run(id);
    return Number(info.changes ?? 0) > 0;
  }

  recordTriggerRun(input: {
    triggerId: string;
    eventId?: string | null;
    source: string;
    eventTitle: string;
    outcome: TriggerRunRecord["outcome"];
    taskId?: string | null;
    note: string;
    ranAt?: number;
  }): TriggerRunRecord {
    const id = `trun_${randomBytes(5).toString("hex")}`;
    const ranAt = input.ranAt ?? Date.now();
    const note = redactSecrets(input.note.trim().slice(0, 400));
    const eventTitle = redactSecrets(input.eventTitle.trim().slice(0, 180));
    this.db
      .prepare(
        `INSERT INTO trigger_runs (id, trigger_id, event_id, source, event_title, ran_at, outcome, task_id, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.triggerId, input.eventId ?? null, input.source, eventTitle, ranAt, input.outcome, input.taskId ?? null, note);
    return {
      id,
      triggerId: input.triggerId,
      eventId: input.eventId ?? null,
      source: input.source,
      eventTitle,
      ranAt,
      outcome: input.outcome,
      taskId: input.taskId ?? null,
      note,
    };
  }

  listTriggerRuns(triggerId: string, limit = 15): TriggerRunRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM trigger_runs WHERE trigger_id = ? ORDER BY ran_at DESC LIMIT ?")
      .all(triggerId, limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      triggerId: String(r.trigger_id),
      eventId: r.event_id ? String(r.event_id) : null,
      source: String(r.source ?? ""),
      eventTitle: String(r.event_title ?? ""),
      ranAt: Number(r.ran_at),
      outcome: String(r.outcome ?? "fired") as TriggerRunRecord["outcome"],
      taskId: r.task_id ? String(r.task_id) : null,
      note: String(r.note ?? ""),
    }));
  }

  // ─── v7 Universal Inbound Webhooks (`POST /api/webhooks/in/:hookId`) ────
  private mapWebhookRow(r: Record<string, unknown>): WebhookEndpointRule {
    const authRaw = String(r.auth_mode ?? "bearer");
    const authMode: WebhookAuthMode =
      authRaw === "shopify_hmac" || authRaw === "stripe_hmac" || authRaw === "github_hmac" || authRaw === "none"
        ? authRaw
        : "bearer";
    return {
      id: String(r.id),
      name: String(r.name),
      description: String(r.description ?? ""),
      source: String(r.source),
      authMode,
      secret: String(r.secret),
      eventKindPath: r.event_kind_path ? String(r.event_kind_path) : null,
      titlePath: r.title_path ? String(r.title_path) : null,
      summaryPath: r.summary_path ? String(r.summary_path) : null,
      dedupeKeyPath: r.dedupe_key_path ? String(r.dedupe_key_path) : null,
      enabled: Number(r.enabled) === 1,
      hitCount: Number(r.hit_count ?? 0),
      lastHitAt: r.last_hit_at ? Number(r.last_hit_at) : null,
      lastEventTitle: r.last_event_title ? String(r.last_event_title) : null,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  listWebhookEndpoints(): WebhookEndpointRule[] {
    const rows = this.db.prepare("SELECT * FROM webhook_endpoints ORDER BY created_at DESC").all() as Record<string, unknown>[];
    return rows.map((r) => this.mapWebhookRow(r));
  }

  getWebhookEndpoint(id: string): WebhookEndpointRule | null {
    const r = this.db.prepare("SELECT * FROM webhook_endpoints WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? this.mapWebhookRow(r) : null;
  }

  upsertWebhookEndpoint(input: {
    id?: string;
    name: string;
    description?: string;
    source: string;
    authMode?: WebhookAuthMode;
    secret?: string;
    eventKindPath?: string | null;
    titlePath?: string | null;
    summaryPath?: string | null;
    dedupeKeyPath?: string | null;
    enabled?: boolean;
  }): WebhookEndpointRule {
    const id =
      (input.id ?? "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-_]/g, "_") || `wh_${randomBytes(5).toString("hex")}`;
    const existing = this.getWebhookEndpoint(id);
    const now = Date.now();
    const secret = input.secret?.trim() || existing?.secret || `neev_wh_${randomBytes(16).toString("hex")}`;
    const source = input.source.trim().toLowerCase() || `webhook:${id}`;
    const authMode: WebhookAuthMode = input.authMode ?? existing?.authMode ?? "bearer";

    if (existing) {
      this.db
        .prepare(
          `UPDATE webhook_endpoints SET
             name = ?, description = ?, source = ?, auth_mode = ?, secret = ?,
             event_kind_path = ?, title_path = ?, summary_path = ?, dedupe_key_path = ?,
             enabled = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.name,
          input.description ?? existing.description,
          source,
          authMode,
          secret,
          input.eventKindPath !== undefined ? input.eventKindPath : existing.eventKindPath ?? null,
          input.titlePath !== undefined ? input.titlePath : existing.titlePath ?? null,
          input.summaryPath !== undefined ? input.summaryPath : existing.summaryPath ?? null,
          input.dedupeKeyPath !== undefined ? input.dedupeKeyPath : existing.dedupeKeyPath ?? null,
          input.enabled !== undefined ? (input.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
          now,
          id,
        );
      return this.getWebhookEndpoint(id)!;
    }

    this.db
      .prepare(
        `INSERT INTO webhook_endpoints (
           id, name, description, source, auth_mode, secret,
           event_kind_path, title_path, summary_path, dedupe_key_path,
           enabled, hit_count, last_hit_at, last_event_title, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.description ?? "",
        source,
        authMode,
        secret,
        input.eventKindPath ?? null,
        input.titlePath ?? null,
        input.summaryPath ?? null,
        input.dedupeKeyPath ?? null,
        input.enabled !== false ? 1 : 0,
        now,
        now,
      );
    return this.getWebhookEndpoint(id)!;
  }

  touchWebhookEndpoint(id: string, eventTitle: string): void {
    const now = Date.now();
    this.db
      .prepare(
        "UPDATE webhook_endpoints SET hit_count = hit_count + 1, last_hit_at = ?, last_event_title = ?, updated_at = ? WHERE id = ?",
      )
      .run(now, eventTitle.slice(0, 160), now, id);
  }

  deleteWebhookEndpoint(id: string): boolean {
    const info = this.db.prepare("DELETE FROM webhook_endpoints WHERE id = ?").run(id);
    return Number(info.changes ?? 0) > 0;
  }

  // ─── v7 $0 MCP Delta Watchers ────────────────────────────────────────────
  private mapMcpWatcherRow(r: Record<string, unknown>): McpWatcherRule & { seenIds: string[] } {
    let toolArgs: Record<string, unknown> = {};
    try {
      const p = JSON.parse(String(r.tool_args_json ?? "{}"));
      if (p && typeof p === "object" && !Array.isArray(p)) toolArgs = p as Record<string, unknown>;
    } catch {
      toolArgs = {};
    }
    let seenIds: string[] = [];
    try {
      const p = JSON.parse(String(r.seen_ids_json ?? "[]"));
      if (Array.isArray(p)) seenIds = p.map(String);
    } catch {
      seenIds = [];
    }
    return {
      id: String(r.id),
      name: String(r.name),
      description: String(r.description ?? ""),
      serverId: String(r.server_id),
      toolName: String(r.tool_name),
      toolArgs,
      source: String(r.source),
      eventKind: String(r.event_kind ?? "mcp.item.new"),
      itemsPath: r.items_path ? String(r.items_path) : null,
      idField: String(r.id_field ?? "id"),
      titleField: String(r.title_field ?? "title"),
      summaryField: r.summary_field ? String(r.summary_field) : null,
      intervalMinutes: Math.max(1, Number(r.interval_minutes ?? 5)),
      enabled: Number(r.enabled) === 1,
      lastPolledAt: r.last_polled_at ? Number(r.last_polled_at) : null,
      lastEmittedCount: Number(r.last_emitted_count ?? 0),
      lastError: r.last_error ? String(r.last_error) : null,
      seenIdsCount: seenIds.length,
      seenIds,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  listMcpWatchers(): McpWatcherRule[] {
    const rows = this.db.prepare("SELECT * FROM mcp_watchers ORDER BY created_at DESC").all() as Record<string, unknown>[];
    return rows.map((r) => {
      const { seenIds: _seen, ...pub } = this.mapMcpWatcherRow(r);
      void _seen;
      return pub;
    });
  }

  getMcpWatcherWithCursor(id: string): (McpWatcherRule & { seenIds: string[] }) | null {
    const r = this.db.prepare("SELECT * FROM mcp_watchers WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? this.mapMcpWatcherRow(r) : null;
  }

  listMcpWatchersWithCursor(): (McpWatcherRule & { seenIds: string[] })[] {
    const rows = this.db.prepare("SELECT * FROM mcp_watchers ORDER BY created_at DESC").all() as Record<string, unknown>[];
    return rows.map((r) => this.mapMcpWatcherRow(r));
  }

  upsertMcpWatcher(input: {
    id?: string;
    name: string;
    description?: string;
    serverId: string;
    toolName: string;
    toolArgs?: Record<string, unknown>;
    source?: string;
    eventKind?: string;
    itemsPath?: string | null;
    idField?: string;
    titleField?: string;
    summaryField?: string | null;
    intervalMinutes?: number;
    enabled?: boolean;
  }): McpWatcherRule {
    const id =
      (input.id ?? "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-_]/g, "_") || `mcpw_${randomBytes(4).toString("hex")}`;
    const existing = this.getMcpWatcherWithCursor(id);
    const now = Date.now();
    const source = (input.source ?? existing?.source ?? `mcp:${input.serverId}`).trim().toLowerCase();
    const toolArgsJson = JSON.stringify(input.toolArgs ?? existing?.toolArgs ?? {});

    if (existing) {
      this.db
        .prepare(
          `UPDATE mcp_watchers SET
             name = ?, description = ?, server_id = ?, tool_name = ?, tool_args_json = ?,
             source = ?, event_kind = ?, items_path = ?, id_field = ?, title_field = ?,
             summary_field = ?, interval_minutes = ?, enabled = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          input.name,
          input.description ?? existing.description,
          input.serverId,
          input.toolName,
          toolArgsJson,
          source,
          input.eventKind ?? existing.eventKind,
          input.itemsPath !== undefined ? input.itemsPath : existing.itemsPath ?? null,
          input.idField ?? existing.idField,
          input.titleField ?? existing.titleField,
          input.summaryField !== undefined ? input.summaryField : existing.summaryField ?? null,
          Math.max(1, input.intervalMinutes ?? existing.intervalMinutes),
          input.enabled !== undefined ? (input.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
          now,
          id,
        );
      const { seenIds: _seen, ...pub } = this.getMcpWatcherWithCursor(id)!;
      void _seen;
      return pub;
    }

    this.db
      .prepare(
        `INSERT INTO mcp_watchers (
           id, name, description, server_id, tool_name, tool_args_json,
           source, event_kind, items_path, id_field, title_field, summary_field,
           interval_minutes, enabled, seen_ids_json, last_polled_at, last_emitted_count, last_error, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', NULL, 0, NULL, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.description ?? "",
        input.serverId,
        input.toolName,
        toolArgsJson,
        source,
        input.eventKind ?? "mcp.item.new",
        input.itemsPath ?? null,
        input.idField ?? "id",
        input.titleField ?? "title",
        input.summaryField ?? null,
        Math.max(1, input.intervalMinutes ?? 5),
        input.enabled !== false ? 1 : 0,
        now,
        now,
      );
    const { seenIds: _seen, ...pub } = this.getMcpWatcherWithCursor(id)!;
    void _seen;
    return pub;
  }

  updateMcpWatcherCursor(
    id: string,
    patch: { seenIds?: string[]; lastPolledAt?: number; lastEmittedCount?: number; lastError?: string | null },
  ): void {
    const existing = this.getMcpWatcherWithCursor(id);
    if (!existing) return;
    const now = Date.now();
    const seen = patch.seenIds ? patch.seenIds.slice(-400) : existing.seenIds;
    this.db
      .prepare(
        `UPDATE mcp_watchers SET seen_ids_json = ?, last_polled_at = ?, last_emitted_count = ?, last_error = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        JSON.stringify(seen),
        patch.lastPolledAt ?? now,
        patch.lastEmittedCount ?? existing.lastEmittedCount,
        patch.lastError !== undefined ? patch.lastError : existing.lastError ?? null,
        now,
        id,
      );
  }

  deleteMcpWatcher(id: string): boolean {
    const info = this.db.prepare("DELETE FROM mcp_watchers WHERE id = ?").run(id);
    return Number(info.changes ?? 0) > 0;
  }

  getHeartbeatConfig(): HeartbeatConfig {
    const raw = this.getKv("heartbeat_config");
    const defaults: HeartbeatConfig = {
      enabled: true,
      intervalMinutes: 60,
      quietStartHour: 22,
      quietEndHour: 7,
      lastCheckedAt: null,
      lastSummary: "Waiting for first proactive check.",
      proactiveTriageEnabled: true,
      proactiveSources: ["gmail", "calendar", "github"],
      proactiveCoalesceSeconds: 90,
      proactiveMaxWakeupsPerDay: 12,
      proactiveLastSummary: "Watching Gmail, Calendar & GitHub for actionable signals.",
      proactiveWakeupsToday: 0,
    };
    if (!raw) return defaults;
    try {
      return { ...defaults, ...(JSON.parse(raw) as Partial<HeartbeatConfig>) };
    } catch {
      return defaults;
    }
  }

  saveHeartbeatConfig(patch: Partial<HeartbeatConfig>): HeartbeatConfig {
    const next = { ...this.getHeartbeatConfig(), ...patch };
    this.setKv("heartbeat_config", JSON.stringify(next));
    return next;
  }

  // ─── Rich Visual Articles ─────────────────────────────────────────────────
  private mapArticleRow(r: Record<string, unknown>): import("@neev/core").AgentArticle {
    return {
      id: String(r.id),
      title: String(r.title),
      subtitle: String(r.subtitle ?? ""),
      category: String(r.category ?? "Visual Guide"),
      readMinutes: Number(r.read_minutes ?? 1),
      summary: String(r.summary ?? ""),
      highlights: String(r.highlights ?? ""),
      coverSvg: typeof r.cover_svg === "string" ? r.cover_svg : null,
      filePath: String(r.file_path ?? ""),
      messageEventId: typeof r.message_event_id === "string" ? r.message_event_id : null,
      taskId: typeof r.task_id === "string" ? r.task_id : null,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  upsertArticle(article: import("@neev/core").AgentArticle): import("@neev/core").AgentArticle {
    this.db
      .prepare(
        `INSERT INTO articles (id, title, subtitle, category, read_minutes, summary, highlights, cover_svg, file_path, message_event_id, task_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           subtitle = excluded.subtitle,
           category = excluded.category,
           read_minutes = excluded.read_minutes,
           summary = excluded.summary,
           highlights = excluded.highlights,
           cover_svg = excluded.cover_svg,
           file_path = excluded.file_path,
           message_event_id = COALESCE(excluded.message_event_id, articles.message_event_id),
           updated_at = excluded.updated_at`,
      )
      .run(
        article.id,
        article.title,
        article.subtitle,
        article.category,
        article.readMinutes,
        article.summary,
        article.highlights,
        article.coverSvg,
        article.filePath,
        article.messageEventId,
        article.taskId,
        article.createdAt,
        article.updatedAt,
      );
    return this.getArticle(article.id)!;
  }

  getArticle(id: string): import("@neev/core").AgentArticle | null {
    const row = this.db.prepare("SELECT * FROM articles WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? this.mapArticleRow(row) : null;
  }

  listArticles(limit = 50): import("@neev/core").AgentArticle[] {
    const rows = this.db
      .prepare("SELECT * FROM articles ORDER BY created_at DESC LIMIT ?")
      .all(Math.max(1, Math.min(200, limit))) as Record<string, unknown>[];
    return rows.map((r) => this.mapArticleRow(r));
  }

  deleteArticle(id: string): boolean {
    const res = this.db.prepare("DELETE FROM articles WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  // ─── Full-Text Drive File Content Index (SQLite FTS5) ────────────────────
  getFileIndexStamp(rootId: string, relPath: string): { sizeBytes: number; mtimeMs: number } | null {
    const row = this.db
      .prepare("SELECT size_bytes, mtime_ms FROM file_index WHERE id = ?")
      .get(`${rootId}:${relPath}`) as { size_bytes: number; mtime_ms: number } | undefined;
    return row ? { sizeBytes: Number(row.size_bytes), mtimeMs: Number(row.mtime_ms) } : null;
  }

  upsertFileIndex(input: {
    rootId: string;
    relPath: string;
    name: string;
    ext: string;
    sizeBytes: number;
    mtimeMs: number;
    content: string;
  }): void {
    const id = `${input.rootId}:${input.relPath}`;
    const safeContent = redactSecrets(input.content).slice(0, 64_000);
    this.db
      .prepare(
        `INSERT INTO file_index (id, root_id, rel_path, name, ext, size_bytes, mtime_ms, content, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           ext = excluded.ext,
           size_bytes = excluded.size_bytes,
           mtime_ms = excluded.mtime_ms,
           content = excluded.content,
           updated_at = excluded.updated_at`,
      )
      .run(id, input.rootId, input.relPath, input.name, input.ext, input.sizeBytes, input.mtimeMs, safeContent, Date.now());
  }

  deleteFileIndex(rootId: string, relPath: string): void {
    this.db.prepare("DELETE FROM file_index WHERE id = ?").run(`${rootId}:${relPath}`);
  }

  listIndexedFileRels(rootId: string): string[] {
    const rows = this.db.prepare("SELECT rel_path FROM file_index WHERE root_id = ?").all(rootId) as { rel_path: string }[];
    return rows.map((r) => String(r.rel_path));
  }

  searchFileContents(
    query: string,
    opts: { rootId?: string; limit?: number } = {},
  ): { rootId: string; relPath: string; name: string; ext: string; snippet: string; sizeBytes: number; mtimeMs: number }[] {
    const clean = query.trim().replace(/['"]/g, " ");
    if (!clean) return [];
    const limit = Math.min(Math.max(opts.limit ?? 15, 1), 60);
    const terms = clean.split(/\s+/).filter((w) => w.length >= 2);
    const ftsQuery = (terms.length ? terms : [clean]).map((w) => `"${w}"*`).join(" AND ");
    const rootClause = opts.rootId ? "AND f.root_id = ?" : "";
    const params: (string | number)[] = opts.rootId ? [ftsQuery, opts.rootId, limit] : [ftsQuery, limit];

    try {
      const rows = this.db
        .prepare(
          `SELECT f.root_id, f.rel_path, f.name, f.ext, f.size_bytes, f.mtime_ms,
                  snippet(file_index_fts, 2, '', '', '…', 22) AS snip
           FROM file_index_fts idx
           JOIN file_index f ON f.rowid = idx.rowid
           WHERE file_index_fts MATCH ? ${rootClause}
           ORDER BY bm25(file_index_fts), f.mtime_ms DESC
           LIMIT ?`,
        )
        .all(...params) as Record<string, unknown>[];
      if (rows.length > 0 || terms.length <= 1) {
        return rows.map((r) => ({
          rootId: String(r.root_id),
          relPath: String(r.rel_path),
          name: String(r.name),
          ext: String(r.ext),
          snippet: String(r.snip ?? "").replace(/\s+/g, " ").trim(),
          sizeBytes: Number(r.size_bytes ?? 0),
          mtimeMs: Number(r.mtime_ms ?? 0),
        }));
      }
      // Broaden to OR if strict AND returned 0 hits
      const orQuery = terms.map((w) => `"${w}"*`).join(" OR ");
      const orParams: (string | number)[] = opts.rootId ? [orQuery, opts.rootId, limit] : [orQuery, limit];
      const orRows = this.db
        .prepare(
          `SELECT f.root_id, f.rel_path, f.name, f.ext, f.size_bytes, f.mtime_ms,
                  snippet(file_index_fts, 2, '', '', '…', 22) AS snip
           FROM file_index_fts idx
           JOIN file_index f ON f.rowid = idx.rowid
           WHERE file_index_fts MATCH ? ${rootClause}
           ORDER BY bm25(file_index_fts), f.mtime_ms DESC
           LIMIT ?`,
        )
        .all(...orParams) as Record<string, unknown>[];
      return orRows.map((r) => ({
        rootId: String(r.root_id),
        relPath: String(r.rel_path),
        name: String(r.name),
        ext: String(r.ext),
        snippet: String(r.snip ?? "").replace(/\s+/g, " ").trim(),
        sizeBytes: Number(r.size_bytes ?? 0),
        mtimeMs: Number(r.mtime_ms ?? 0),
      }));
    } catch {
      const like = `%${clean}%`;
      const likeParams: (string | number)[] = opts.rootId ? [like, like, opts.rootId, limit] : [like, like, limit];
      const rows = this.db
        .prepare(
          `SELECT root_id, rel_path, name, ext, size_bytes, mtime_ms, substr(content, 1, 200) AS snip
           FROM file_index
           WHERE (content LIKE ? OR name LIKE ?) ${opts.rootId ? "AND root_id = ?" : ""}
           ORDER BY mtime_ms DESC LIMIT ?`,
        )
        .all(...likeParams) as Record<string, unknown>[];
      return rows.map((r) => ({
        rootId: String(r.root_id),
        relPath: String(r.rel_path),
        name: String(r.name),
        ext: String(r.ext),
        snippet: String(r.snip ?? "").replace(/\s+/g, " ").trim(),
        sizeBytes: Number(r.size_bytes ?? 0),
        mtimeMs: Number(r.mtime_ms ?? 0),
      }));
    }
  }
}
