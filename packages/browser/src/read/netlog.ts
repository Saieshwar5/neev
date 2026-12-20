/**
 * Per-tab ring-buffered network activity log for XHR, Fetch, and Document calls.
 *
 * Adapted from ocean-v1: skips static asset noise and analytics trackers,
 * preserves unusual API headers while redacting cookies and opaque secrets,
 * and formats a compact summary for agent inspection.
 */
import type { CdpSubscribable, NetLogEntry } from "./types.ts";

export const DEFAULT_NETLOG_CAPACITY = 80;

const STATIC_RESOURCE_TYPES = new Set([
  "Image",
  "Font",
  "Stylesheet",
  "Media",
  "Manifest",
  "Ping",
  "CSPViolationReport",
]);

const TRACKER_HOSTS =
  /(^|\.)(google-analytics|googletagmanager|doubleclick|scorecardresearch|hotjar|segment|mixpanel|sentry|datadog|newrelic|branch|amplitude|clarity\.ms)\./i;

const BOILERPLATE_HEADERS =
  /^(user-agent|referer|origin|host|connection|accept-encoding|accept-language|content-length|cache-control|pragma|sec-.*|upgrade-insecure-requests|dnt|te|priority|range|if-.*|purpose|x-requested-with)$/i;

const NEVER_HEADERS = /^(cookie|set-cookie)$/i;

const looksLikeSecret = (v: string): boolean =>
  v.length >= 32 && /^[A-Za-z0-9+/=_.\-]+$/.test(v);

export function isInterestingRequest(url: string, resourceType: string): boolean {
  if (STATIC_RESOURCE_TYPES.has(resourceType)) return false;
  if (!/^https?:/i.test(url)) return false;
  try {
    if (TRACKER_HOSTS.test(new URL(url).hostname)) return false;
  } catch {
    return false;
  }
  return true;
}

/** Filter noisy headers and redact credentials while preserving custom API headers. */
export function sanitizeHeaders(raw: Record<string, unknown> | undefined): Record<string, string> {
  if (!raw) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (NEVER_HEADERS.test(k) || BOILERPLATE_HEADERS.test(k)) continue;
    let value = String(v ?? "");
    if (/^authorization$/i.test(k)) {
      value = `${value.split(" ")[0] ?? "set"} …`;
    } else if (looksLikeSecret(value)) {
      value = `${value.slice(0, 6)}… (${value.length} chars)`;
    }
    out[k] = value.length > 120 ? `${value.slice(0, 119)}…` : value;
  }
  return out;
}

export function isDataRequest(entry: NetLogEntry): boolean {
  return (
    entry.resourceType === "XHR" ||
    entry.resourceType === "Fetch" ||
    /json|graphql/i.test(entry.mimeType ?? "") ||
    /\/api\/|\/graphql|\.json(\?|$)/i.test(entry.url)
  );
}

function shortenUrl(url: string, maxLen = 96): string {
  try {
    const u = new URL(url);
    const short = `${u.host}${u.pathname}${u.search}`;
    return short.length > maxLen ? `${short.slice(0, maxLen - 1)}…` : short;
  } catch {
    return url.length > maxLen ? `${url.slice(0, maxLen - 1)}…` : url;
  }
}

function formatBytes(n: number | undefined): string {
  if (n === undefined || n <= 0) return "";
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)}kB`;
  return `${(n / 1_048_576).toFixed(1)}MB`;
}

function formatEntryLine(entry: NetLogEntry): string {
  const status = entry.errorText
    ? "ERR"
    : entry.status !== undefined
      ? String(entry.status)
      : "…";
  const timing = entry.errorText
    ? entry.errorText.slice(0, 40)
    : entry.durationMs !== undefined
      ? `${entry.durationMs}ms${entry.encodedDataLength ? `/${formatBytes(entry.encodedDataLength)}` : ""}`
      : "pending";
  return `  ${status.padEnd(4)} ${entry.method.padEnd(5)} ${shortenUrl(entry.url)}  (${timing})`;
}

/** Standalone formatter for an array of `NetLogEntry` records. */
export function renderNetLog(
  entries: NetLogEntry[],
  limit = 25,
  opts: { all?: boolean } = {},
): string {
  if (!entries.length) {
    return "No network activity recorded on this tab yet.";
  }

  const data = entries.filter(isDataRequest);
  const other = entries.filter((e) => !isDataRequest(e));
  const selected = opts.all ? entries.slice(-limit) : (data.length ? data : entries).slice(-limit);

  const lines: string[] = [];
  if (opts.all) {
    lines.push(`Recent network requests (${selected.length} of ${entries.length}):`);
  } else if (data.length) {
    lines.push(`Recent XHR/Fetch/API requests (${selected.length} of ${data.length}):`);
  } else {
    lines.push(`Recent document/other requests (${selected.length} of ${entries.length}; no XHR/Fetch calls):`);
  }

  for (const entry of selected) {
    lines.push(formatEntryLine(entry));
    const hdrs = Object.entries(entry.headers);
    if (hdrs.length > 0 && isDataRequest(entry)) {
      lines.push(`         headers: ${hdrs.map(([k, v]) => `${k}: ${v}`).join(" · ")}`);
    }
  }

  if (!opts.all && data.length > 0 && other.length > 0) {
    lines.push(`  (+ ${other.length} document/script/other request(s) omitted)`);
  }

  return lines.join("\n");
}

/** Ring-buffered network request tracker (default capacity: 80 entries). */
export class NetLog {
  private readonly capacity: number;
  private rows: NetLogEntry[] = [];
  private byId = new Map<string, NetLogEntry>();
  private activeDataIds = new Set<string>();
  private lastActivityMs = 0;

  constructor(capacity = DEFAULT_NETLOG_CAPACITY) {
    this.capacity = Math.max(1, capacity);
  }

  /** Number of currently in-flight XHR/Fetch/Document API requests. */
  get inFlightCount(): number {
    return this.activeDataIds.size;
  }

  /** Timestamp (ms) of the most recent network start/finish event. */
  get lastActivityAt(): number {
    return this.lastActivityMs;
  }

  recordRequest(entry: {
    requestId: string;
    method: string;
    url: string;
    resourceType: string;
    startedAt?: number;
    headers?: Record<string, unknown>;
  }): void {
    if (!isInterestingRequest(entry.url, entry.resourceType)) return;
    const now = entry.startedAt ?? Date.now();
    this.lastActivityMs = Math.max(this.lastActivityMs, now);
    const row: NetLogEntry = {
      requestId: entry.requestId,
      method: entry.method.toUpperCase(),
      url: entry.url,
      resourceType: entry.resourceType,
      startedAt: now,
      headers: sanitizeHeaders(entry.headers),
    };
    if (isDataRequest(row) || row.resourceType === "Document") {
      this.activeDataIds.add(row.requestId);
    }
    this.rows.push(row);
    this.byId.set(row.requestId, row);
    while (this.rows.length > this.capacity) {
      const oldest = this.rows.shift();
      if (oldest) {
        this.byId.delete(oldest.requestId);
        this.activeDataIds.delete(oldest.requestId);
      }
    }
  }

  recordResponse(requestId: string, status: number, mimeType = ""): void {
    const row = this.byId.get(requestId);
    if (!row) return;
    row.status = status;
    if (mimeType) row.mimeType = mimeType;
    this.lastActivityMs = Date.now();
  }

  recordFinished(requestId: string, encodedDataLength?: number): void {
    this.activeDataIds.delete(requestId);
    const row = this.byId.get(requestId);
    if (!row) return;
    row.finishedAt = Date.now();
    this.lastActivityMs = row.finishedAt;
    row.durationMs = Math.max(0, row.finishedAt - row.startedAt);
    if (encodedDataLength !== undefined && encodedDataLength > 0) {
      row.encodedDataLength = encodedDataLength;
    }
  }

  recordFailed(requestId: string, errorText: string): void {
    this.activeDataIds.delete(requestId);
    const row = this.byId.get(requestId);
    if (!row) return;
    row.finishedAt = Date.now();
    this.lastActivityMs = row.finishedAt;
    row.durationMs = Math.max(0, row.finishedAt - row.startedAt);
    row.errorText = errorText || "failed";
  }

  /** Handle raw CDP `Network.requestWillBeSent` params. */
  onRequestWillBeSent(params: Record<string, unknown>): void {
    const requestId = String(params.requestId ?? "");
    const req = params.request as { url?: string; method?: string; headers?: Record<string, unknown> } | undefined;
    if (!requestId || !req?.url) return;
    this.recordRequest({
      requestId,
      method: req.method ?? "GET",
      url: req.url,
      resourceType: String(params.type ?? "Other"),
      headers: req.headers,
    });
  }

  /** Handle raw CDP `Network.responseReceived` params. */
  onResponseReceived(params: Record<string, unknown>): void {
    const requestId = String(params.requestId ?? "");
    const res = params.response as { status?: number; mimeType?: string } | undefined;
    if (!requestId || !res || typeof res.status !== "number") return;
    this.recordResponse(requestId, res.status, res.mimeType ?? "");
  }

  /** Handle raw CDP `Network.loadingFinished` params. */
  onLoadingFinished(params: Record<string, unknown>): void {
    const requestId = String(params.requestId ?? "");
    if (!requestId) return;
    const bytes = typeof params.encodedDataLength === "number" ? params.encodedDataLength : undefined;
    this.recordFinished(requestId, bytes);
  }

  /** Handle raw CDP `Network.loadingFailed` params. */
  onLoadingFailed(params: Record<string, unknown>): void {
    const requestId = String(params.requestId ?? "");
    if (!requestId) return;
    this.recordFailed(requestId, String(params.errorText ?? "failed"));
  }

  /**
   * Subscribe to CDP Network events for a specific `sessionId`.
   * Returns an unsubscribe cleanup function.
   */
  attach(cdp: CdpSubscribable, sessionId: string): () => void {
    const unsubs = [
      cdp.on("Network.requestWillBeSent", (p, sid) => {
        if (sid === sessionId) this.onRequestWillBeSent(p);
      }),
      cdp.on("Network.responseReceived", (p, sid) => {
        if (sid === sessionId) this.onResponseReceived(p);
      }),
      cdp.on("Network.loadingFinished", (p, sid) => {
        if (sid === sessionId) this.onLoadingFinished(p);
      }),
      cdp.on("Network.loadingFailed", (p, sid) => {
        if (sid === sessionId) this.onLoadingFailed(p);
      }),
    ];
    return () => {
      for (const fn of unsubs) fn();
    };
  }

  clear(): void {
    this.rows = [];
    this.byId.clear();
    this.activeDataIds.clear();
  }

  entries(): NetLogEntry[] {
    return this.rows.slice();
  }

  /** Return formatted mutating HTTP requests (POST/PUT/PATCH/DELETE) started at or after `sinceMs`. */
  recentMutatingRequests(sinceMs: number): string[] {
    const out: string[] = [];
    for (const row of this.rows) {
      if (row.startedAt < sinceMs) continue;
      if (row.method === "GET" || row.method === "HEAD" || row.method === "OPTIONS") continue;
      let hostPath = row.url.slice(0, 72);
      try {
        const u = new URL(row.url);
        hostPath = `${u.host}${u.pathname}`;
      } catch {
        // fallback
      }
      const statusSuffix = row.errorText
        ? ` -> ERR (${row.errorText.slice(0, 28)})`
        : row.status !== undefined
          ? ` -> ${row.status}`
          : " (pending)";
      out.push(`${row.method} ${hostPath}${statusSuffix}`);
    }
    return out;
  }

  renderNetLog(limit = 25, opts: { all?: boolean } = {}): string {
    return renderNetLog(this.rows, limit, opts);
  }
}
