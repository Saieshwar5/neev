import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import type { ConnectorStatus, GitHubData, GitHubItem, GitHubNotification, GitHubRepo } from "@neev/core";
import { resolveWorkingBinary } from "../runners/resolve-bin.ts";

const execFileAsync = promisify(execFile);

export class GitHubConnector {
  private binPath: string | null = null;

  private findGh(): string | null {
    if (this.binPath) return this.binPath;
    const found = resolveWorkingBinary("gh");
    this.binPath = found?.path ?? null;
    return this.binPath;
  }

  async status(lastSyncedAt: number | null): Promise<ConnectorStatus> {
    const gh = this.findGh();
    if (!gh) {
      return {
        id: "github",
        label: "GitHub",
        connected: false,
        needsReauth: false,
        account: null,
        authMethod: "none",
        binaryPath: null,
        lastSyncedAt,
        error: "Install GitHub CLI (`gh`) to connect.",
      };
    }

    try {
      const { stdout } = await execFileAsync(gh, ["api", "user", "--jq", ".login"], {
        encoding: "utf8",
        timeout: 8_000,
      });
      const login = stdout.trim();
      if (login) {
        return {
          id: "github",
          label: "GitHub",
          connected: true,
          needsReauth: false,
          account: login,
          authMethod: "gh-cli",
          binaryPath: gh,
          lastSyncedAt,
        };
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return {
        id: "github",
        label: "GitHub",
        connected: false,
        needsReauth: true,
        account: null,
        authMethod: "gh-cli",
        binaryPath: gh,
        lastSyncedAt,
        error: msg.includes("auth login") ? "Run `gh auth login` to connect GitHub." : msg.slice(0, 140),
      };
    }

    return {
      id: "github",
      label: "GitHub",
      connected: false,
      needsReauth: true,
      account: null,
      authMethod: "gh-cli",
      binaryPath: gh,
      lastSyncedAt,
      error: "Not authenticated with GitHub.",
    };
  }

  async sync(): Promise<GitHubData> {
    const gh = this.findGh();
    if (!gh) throw new Error("gh CLI not found");

    const [reposOut, issuesOut, prsOut, notifsOut] = await Promise.allSettled([
      execFileAsync(gh, ["api", "user/repos?sort=updated&per_page=24&affiliation=owner,collaborator"], {
        encoding: "utf8",
        timeout: 15_000,
      }),
      execFileAsync(gh, ["search", "issues", "--involves", "@me", "--state", "open", "--limit", "20", "--json", "number,title,state,url,updatedAt,author,repository,labels"], {
        encoding: "utf8",
        timeout: 15_000,
      }),
      execFileAsync(gh, ["search", "prs", "--involves", "@me", "--state", "open", "--limit", "20", "--json", "number,title,state,url,updatedAt,author,repository,labels"], {
        encoding: "utf8",
        timeout: 15_000,
      }),
      execFileAsync(gh, ["api", "notifications?per_page=20"], {
        encoding: "utf8",
        timeout: 15_000,
      }),
    ]);

    const repos: GitHubRepo[] = [];
    if (reposOut.status === "fulfilled") {
      try {
        const raw = JSON.parse(reposOut.value.stdout) as Record<string, unknown>[];
        for (const r of raw) {
          repos.push({
            fullName: String(r.full_name ?? ""),
            name: String(r.name ?? ""),
            description: String(r.description ?? ""),
            private: Boolean(r.private),
            language: r.language ? String(r.language) : null,
            stars: Number(r.stargazers_count ?? 0),
            openIssues: Number(r.open_issues_count ?? 0),
            updatedAt: String(r.updated_at ?? ""),
            url: String(r.html_url ?? ""),
          });
        }
      } catch {
        // ignore parse error
      }
    }

    const items: GitHubItem[] = [];
    const parseItems = (rawStr: string, kind: "pr" | "issue") => {
      try {
        const raw = JSON.parse(rawStr) as Record<string, unknown>[];
        for (const it of raw) {
          const repoObj = it.repository as { nameWithOwner?: string } | undefined;
          const authObj = it.author as { login?: string } | undefined;
          const labelArr = Array.isArray(it.labels)
            ? (it.labels as { name?: string }[]).map((l) => String(l.name ?? "")).filter(Boolean)
            : [];
          const repo = String(repoObj?.nameWithOwner ?? "");
          const num = Number(it.number ?? 0);
          items.push({
            id: `${kind}:${repo}#${num}`,
            number: num,
            repo,
            title: String(it.title ?? ""),
            kind,
            state: String(it.state ?? "open"),
            author: String(authObj?.login ?? ""),
            updatedAt: String(it.updatedAt ?? ""),
            url: String(it.url ?? ""),
            labels: labelArr,
          });
        }
      } catch {
        // ignore
      }
    };
    if (prsOut.status === "fulfilled") parseItems(prsOut.value.stdout, "pr");
    if (issuesOut.status === "fulfilled") parseItems(issuesOut.value.stdout, "issue");
    items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    const notifications: GitHubNotification[] = [];
    if (notifsOut.status === "fulfilled") {
      try {
        const raw = JSON.parse(notifsOut.value.stdout) as Record<string, unknown>[];
        for (const n of raw) {
          const repo = (n.repository as { full_name?: string; html_url?: string } | undefined) ?? {};
          const subj = (n.subject as { title?: string; type?: string } | undefined) ?? {};
          notifications.push({
            id: String(n.id ?? ""),
            repo: String(repo.full_name ?? ""),
            title: String(subj.title ?? ""),
            type: String(subj.type ?? "Notification"),
            reason: String(n.reason ?? ""),
            unread: Boolean(n.unread),
            updatedAt: String(n.updated_at ?? ""),
            url: String(repo.html_url ?? "https://github.com/notifications"),
          });
        }
      } catch {
        // ignore
      }
    }

    return { repos, items, notifications, syncedAt: Date.now() };
  }

  async createIssue(repo: string, title: string, body: string): Promise<{ url: string }> {
    const gh = this.findGh();
    if (!gh) throw new Error("gh CLI not found");
    const { stdout } = await execFileAsync(gh, ["issue", "create", "--repo", repo, "--title", title, "--body", body], {
      encoding: "utf8",
      timeout: 15_000,
    });
    return { url: stdout.trim() };
  }

  triggerLogin(): { started: boolean; message: string } {
    const gh = this.findGh();
    if (!gh) return { started: false, message: "Install `gh` CLI first." };
    const child = spawn(gh, ["auth", "login", "--web", "--hostname", "github.com"], {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    return { started: true, message: "Opened GitHub browser sign-in flow (`gh auth login --web`)." };
  }
}
