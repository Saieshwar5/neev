import React, { useState } from "react";
import type { ConnectorStatus, GitHubData } from "@neev/core";
import { SectionLabel, StatusDot } from "@neev/ui-kit";
import { api } from "../../api.ts";

interface Props {
  status?: ConnectorStatus;
  data: GitHubData;
  onDraftToChat: (prompt: string) => void;
  onRefresh: () => void;
}

export function GitHubApp(props: Props) {
  const [tab, setTab] = useState<"repos" | "items" | "notifications">("repos");
  const [query, setQuery] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [newIssueOpen, setNewIssueOpen] = useState(false);
  const [issueRepo, setIssueRepo] = useState(props.data.repos[0]?.fullName ?? "");
  const [issueTitle, setIssueTitle] = useState("");
  const [issueBody, setIssueBody] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const connected = Boolean(props.status?.connected);

  async function handleSync() {
    setSyncing(true);
    setNotice(null);
    try {
      const res = await api.syncConnector("github");
      if (!res.ok) setNotice(res.error ?? "Sync failed");
      props.onRefresh();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setSyncing(false);
    }
  }

  async function handleCreateIssue(e: React.FormEvent) {
    e.preventDefault();
    const repo = issueRepo || props.data.repos[0]?.fullName || "";
    if (!repo || !issueTitle.trim()) return;
    try {
      const out = await api.createGitHubIssue(repo, issueTitle.trim(), issueBody.trim());
      setIssueTitle("");
      setIssueBody("");
      setNewIssueOpen(false);
      setNotice(`Created issue: ${out.url}`);
      props.onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    }
  }

  const q = query.trim().toLowerCase();
  const filteredRepos = props.data.repos.filter(
    (r) => !q || r.fullName.toLowerCase().includes(q) || r.description.toLowerCase().includes(q),
  );
  const filteredItems = props.data.items.filter(
    (i) => !q || i.title.toLowerCase().includes(q) || i.repo.toLowerCase().includes(q),
  );

  return (
    <div className="right-viewport">
      <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <SectionLabel>Native GitHub App · 0 LLM Tokens</SectionLabel>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <h2 style={{ margin: 0, fontSize: 21, fontWeight: 800 }}>GitHub</h2>
            <span className="neev-badge tabular">
              <StatusDot tone={connected ? "emerald" : "turmeric"} />
              {connected ? `@${props.status?.account ?? "connected"}` : "Not Connected"}
            </span>
          </div>
        </div>

        <div style={{ display: "flex", gap: 6 }}>
          {connected ? (
            <>
              <button className="neev-btn" onClick={() => setNewIssueOpen((v) => !v)}>
                + New Issue
              </button>
              <button className="neev-btn neev-btn-accent" disabled={syncing} onClick={handleSync}>
                {syncing ? "Syncing…" : "Sync Now"}
              </button>
            </>
          ) : (
            <button
              className="neev-btn neev-btn-accent"
              onClick={async () => {
                const res = await api.loginConnector("github");
                setNotice(res.message);
              }}
            >
              Connect GitHub
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div className="neev-card-quiet" style={{ padding: "8px 12px", fontSize: 12, fontWeight: 600 }}>
          {notice}
        </div>
      )}

      {!connected ? (
        <div className="neev-card-quiet" style={{ padding: 18 }}>
          <div style={{ fontWeight: 800, fontSize: 14, marginBottom: 6 }}>Sign in to GitHub once</div>
          <div style={{ fontSize: 13, color: "var(--ink-secondary)", lineHeight: 1.55, marginBottom: 12 }}>
            {props.status?.error ?? "Connect your GitHub account to browse repos, PRs, issues, and notifications directly inside Neev."}
          </div>
          <button
            className="neev-btn neev-btn-accent"
            onClick={async () => {
              const res = await api.loginConnector("github");
              setNotice(res.message);
            }}
          >
            Sign in with GitHub CLI (`gh`)
          </button>
        </div>
      ) : (
        <>
          {newIssueOpen && (
            <form className="neev-card" style={{ padding: 14, display: "flex", flexDirection: "column", gap: 8 }} onSubmit={handleCreateIssue}>
              <SectionLabel>Open New GitHub Issue</SectionLabel>
              <select
                className="neev-select tabular"
                value={issueRepo || props.data.repos[0]?.fullName || ""}
                onChange={(e) => setIssueRepo(e.target.value)}
              >
                {props.data.repos.map((r) => (
                  <option key={r.fullName} value={r.fullName}>{r.fullName}</option>
                ))}
              </select>
              <input
                className="neev-input"
                placeholder="Issue title…"
                value={issueTitle}
                onChange={(e) => setIssueTitle(e.target.value)}
              />
              <textarea
                className="neev-textarea"
                rows={3}
                placeholder="Details / reproduction steps…"
                value={issueBody}
                onChange={(e) => setIssueBody(e.target.value)}
              />
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 6 }}>
                <button type="button" className="neev-btn neev-btn-ghost" onClick={() => setNewIssueOpen(false)}>Cancel</button>
                <button type="submit" className="neev-btn neev-btn-accent" disabled={!issueTitle.trim()}>Create Issue</button>
              </div>
            </form>
          )}

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
            <div className="segmented">
              <button className={tab === "repos" ? "active" : ""} onClick={() => setTab("repos")}>
                Repos ({props.data.repos.length})
              </button>
              <button className={tab === "items" ? "active" : ""} onClick={() => setTab("items")}>
                Open PRs &amp; Issues ({props.data.items.length})
              </button>
              <button className={tab === "notifications" ? "active" : ""} onClick={() => setTab("notifications")}>
                Inbox ({props.data.notifications.length})
              </button>
            </div>
            <input
              className="neev-input"
              style={{ width: 220, padding: "5px 9px", fontSize: 12 }}
              placeholder="Filter repos or issues…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          {tab === "repos" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {filteredRepos.map((r) => (
                <div key={r.fullName} className="neev-card-quiet" style={{ padding: "11px 13px" }}>
                  <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flex: 1, minWidth: 0, flexWrap: "wrap" }}>
                      <a
                        href={r.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{
                          fontWeight: 800,
                          fontSize: 13.5,
                          color: "var(--ink-primary)",
                          textDecoration: "none",
                          overflowWrap: "anywhere",
                        }}
                      >
                        {r.fullName}
                      </a>
                      <span className="tabular" style={{ fontSize: 10, color: "var(--ink-muted)", whiteSpace: "nowrap" }}>
                        {r.private ? "PRIVATE" : "PUBLIC"}
                      </span>
                      {r.language && (
                        <span className="tabular" style={{ fontSize: 10.5, color: "var(--agent-accent)", fontWeight: 700, whiteSpace: "nowrap" }}>
                          {r.language}
                        </span>
                      )}
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
                      <button
                        className="micro-action-btn"
                        style={{ border: "1px solid var(--border-subtle)", whiteSpace: "nowrap" }}
                        onClick={() =>
                          props.onDraftToChat(
                            `Review recent activity and open issues in GitHub repo ${r.fullName} (${r.url}) and suggest top 3 next engineering moves.`,
                          )
                        }
                      >
                        Ask Kiran ↳
                      </button>
                      <a
                        href={r.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="micro-action-btn"
                        style={{ textDecoration: "none", whiteSpace: "nowrap" }}
                      >
                        ↗
                      </a>
                    </div>
                  </div>
                  {r.description && (
                    <div style={{ fontSize: 12, color: "var(--ink-secondary)", marginTop: 4 }}>{r.description}</div>
                  )}
                  <div className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)", marginTop: 5 }}>
                    ★ {r.stars} · {r.openIssues} open issues · updated {r.updatedAt.slice(0, 10)}
                  </div>
                </div>
              ))}
              {filteredRepos.length === 0 && (
                <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>
                  {props.data.syncedAt ? "No matching repositories." : "Click Sync Now to load your GitHub repositories."}
                </div>
              )}
            </div>
          )}

          {tab === "items" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {filteredItems.map((it) => (
                <div key={it.id} className="neev-card-quiet" style={{ padding: "10px 13px" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <div style={{ fontWeight: 700, fontSize: 13 }}>
                      <span style={{ color: it.kind === "pr" ? "var(--pigment-cobalt)" : "var(--pigment-emerald)", marginRight: 6 }}>
                        [{it.kind.toUpperCase()} #{it.number}]
                      </span>
                      {it.title}
                    </div>
                    <button
                      className="micro-action-btn"
                      style={{ border: "1px solid var(--border-subtle)" }}
                      onClick={() =>
                        props.onDraftToChat(
                          `Inspect GitHub ${it.kind.toUpperCase()} ${it.repo}#${it.number} ("${it.title}", ${it.url}) and summarize what needs attention.`,
                        )
                      }
                    >
                      Review with Kiran ↳
                    </button>
                  </div>
                  <div className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)", marginTop: 4 }}>
                    {it.repo} · by {it.author} · updated {it.updatedAt.slice(0, 10)}
                  </div>
                </div>
              ))}
              {filteredItems.length === 0 && (
                <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>No open PRs or issues involving you right now.</div>
              )}
            </div>
          )}

          {tab === "notifications" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
              {props.data.notifications.map((n) => (
                <div key={n.id} className="neev-card-quiet" style={{ padding: "9px 12px" }}>
                  <div style={{ fontWeight: n.unread ? 800 : 600, fontSize: 12.5 }}>{n.title}</div>
                  <div className="tabular" style={{ fontSize: 10.5, color: "var(--ink-muted)", marginTop: 3 }}>
                    {n.repo} · {n.type} · {n.reason} · {n.updatedAt.slice(0, 10)}
                  </div>
                </div>
              ))}
              {props.data.notifications.length === 0 && (
                <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>Inbox zero on GitHub notifications.</div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
