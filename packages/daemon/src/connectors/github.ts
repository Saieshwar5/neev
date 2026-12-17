import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import type {
  ConnectorStatus,
  GitHubData,
  GitHubItem,
  GitHubNotification,
  GitHubRepo,
  GitHubWorkflowRun,
} from "@neev/core";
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

  async commentOnIssueOrPr(repo: string, number: number, body: string): Promise<{ ok: boolean }> {
    const gh = this.findGh();
    if (!gh) throw new Error("gh CLI not found");
    await execFileAsync(gh, ["issue", "comment", String(number), "--repo", repo, "--body", body], {
      encoding: "utf8",
      timeout: 15_000,
    });
    return { ok: true };
  }

  async getPrDetails(repo: string, number: number): Promise<{
    title: string;
    state: string;
    author: string;
    url: string;
    body: string;
    filesChanged: string[];
    diffPreview: string;
    comments: { author: string; body: string; createdAt: string }[];
  }> {
    const gh = this.findGh();
    if (!gh) throw new Error("gh CLI not found");
    const [viewOut, diffOut] = await Promise.allSettled([
      execFileAsync(
        gh,
        ["pr", "view", String(number), "--repo", repo, "--json", "title,state,author,url,body,files,comments"],
        { encoding: "utf8", timeout: 15_000 },
      ),
      execFileAsync(gh, ["pr", "diff", String(number), "--repo", repo], {
        encoding: "utf8",
        timeout: 15_000,
        maxBuffer: 4 * 1024 * 1024,
      }),
    ]);
    const meta =
      viewOut.status === "fulfilled"
        ? (JSON.parse(viewOut.value.stdout) as {
            title?: string;
            state?: string;
            author?: { login?: string };
            url?: string;
            body?: string;
            files?: { path?: string }[];
            comments?: { author?: { login?: string }; body?: string; createdAt?: string }[];
          })
        : {};
    return {
      title: String(meta.title ?? `PR #${number}`),
      state: String(meta.state ?? "UNKNOWN"),
      author: String(meta.author?.login ?? ""),
      url: String(meta.url ?? ""),
      body: String(meta.body ?? ""),
      filesChanged: (meta.files ?? []).map((f) => String(f.path ?? "")).filter(Boolean),
      diffPreview: diffOut.status === "fulfilled" ? diffOut.value.stdout.slice(0, 14_000) : "",
      comments: (meta.comments ?? []).slice(-15).map((c) => ({
        author: String(c.author?.login ?? ""),
        body: String(c.body ?? ""),
        createdAt: String(c.createdAt ?? ""),
      })),
    };
  }

  async getRepoFile(repo: string, filePath: string, ref?: string): Promise<{ path: string; content: string; url: string }> {
    const gh = this.findGh();
    if (!gh) throw new Error("gh CLI not found");
    const qs = ref ? `?ref=${encodeURIComponent(ref)}` : "";
    const { stdout } = await execFileAsync(gh, ["api", `repos/${repo}/contents/${filePath}${qs}`], {
      encoding: "utf8",
      timeout: 12_000,
    });
    const obj = JSON.parse(stdout) as { content?: string; encoding?: string; html_url?: string; path?: string };
    const decoded =
      obj.encoding === "base64" && obj.content
        ? Buffer.from(obj.content.replace(/\n/g, ""), "base64").toString("utf8")
        : String(obj.content ?? "");
    return { path: String(obj.path ?? filePath), content: decoded.slice(0, 28_000), url: String(obj.html_url ?? "") };
  }

  async searchCode(query: string, repo?: string, limit = 15): Promise<{ repo: string; path: string; url: string }[]> {
    const gh = this.findGh();
    if (!gh) throw new Error("gh CLI not found");
    const args = ["search", "code", query, "--limit", String(Math.min(30, limit)), "--json", "repository,path,url"];
    if (repo) args.push("--repo", repo);
    const { stdout } = await execFileAsync(gh, args, { encoding: "utf8", timeout: 15_000 });
    const raw = JSON.parse(stdout) as { repository?: { nameWithOwner?: string }; path?: string; url?: string }[];
    return raw.map((r) => ({
      repo: String(r.repository?.nameWithOwner ?? ""),
      path: String(r.path ?? ""),
      url: String(r.url ?? ""),
    }));
  }

  async listWorkflowRuns(repo: string, limit = 10): Promise<GitHubWorkflowRun[]> {
    const gh = this.findGh();
    if (!gh) throw new Error("gh CLI not found");
    const { stdout } = await execFileAsync(
      gh,
      ["api", `repos/${repo}/actions/runs?per_page=${Math.min(20, limit)}`],
      { encoding: "utf8", timeout: 12_000 },
    );
    const obj = JSON.parse(stdout) as { workflow_runs?: Record<string, unknown>[] };
    return (obj.workflow_runs ?? []).map((r) => ({
      id: Number(r.id ?? 0),
      repo,
      name: String(r.name ?? "Workflow"),
      branch: String(r.head_branch ?? ""),
      status: String(r.status ?? ""),
      conclusion: r.conclusion ? String(r.conclusion) : null,
      url: String(r.html_url ?? ""),
      updatedAt: String(r.updated_at ?? ""),
    }));
  }

  async getWorkflowFailureLogs(repo: string, runId: number): Promise<string> {
    const gh = this.findGh();
    if (!gh) throw new Error("gh CLI not found");
    const { stdout } = await execFileAsync(
      gh,
      ["run", "view", String(runId), "--repo", repo, "--log-failed"],
      { encoding: "utf8", timeout: 20_000, maxBuffer: 4 * 1024 * 1024 },
    );
    return stdout.slice(-14_000);
  }

  /**
   * Conditional ETag / If-Modified-Since check on GitHub Notifications.
   * When GitHub returns 304 Not Modified, it consumes 0 API rate-limit quota!
   */
  async checkNotificationsConditional(lastModified?: string): Promise<{
    changed: boolean;
    lastModified?: string;
    notifications: GitHubNotification[];
  }> {
    const gh = this.findGh();
    if (!gh) return { changed: false, lastModified, notifications: [] };
    const args = ["api", "-i", "notifications?per_page=15"];
    if (lastModified) args.push("-H", `If-Modified-Since: ${lastModified}`);
    try {
      const { stdout } = await execFileAsync(gh, args, { encoding: "utf8", timeout: 10_000 });
      const sep = stdout.indexOf("\r\n\r\n") >= 0 ? "\r\n\r\n" : "\n\n";
      const splitIdx = stdout.indexOf(sep);
      const headerBlock = splitIdx >= 0 ? stdout.slice(0, splitIdx) : stdout;
      const bodyStr = splitIdx >= 0 ? stdout.slice(splitIdx + sep.length).trim() : "";

      if (/^HTTP\/\S+\s+304\b/m.test(headerBlock)) {
        return { changed: false, lastModified, notifications: [] };
      }

      const lmMatch = /^last-modified:\s*(.+)$/im.exec(headerBlock);
      const nextLm = lmMatch ? lmMatch[1]!.trim() : lastModified;
      const raw = bodyStr ? (JSON.parse(bodyStr) as Record<string, unknown>[]) : [];
      const notifications: GitHubNotification[] = raw.map((n) => {
        const repo = (n.repository as { full_name?: string; html_url?: string } | undefined) ?? {};
        const subj = (n.subject as { title?: string; type?: string } | undefined) ?? {};
        return {
          id: String(n.id ?? ""),
          repo: String(repo.full_name ?? ""),
          title: String(subj.title ?? ""),
          type: String(subj.type ?? "Notification"),
          reason: String(n.reason ?? ""),
          unread: Boolean(n.unread),
          updatedAt: String(n.updated_at ?? ""),
          url: String(repo.html_url ?? "https://github.com/notifications"),
        };
      });
      return { changed: true, lastModified: nextLm, notifications };
    } catch {
      return { changed: false, lastModified, notifications: [] };
    }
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
