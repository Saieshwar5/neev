# Neev (नींव) — Master Specification & Technical Architecture (v3.5 Foundation)

> **Evolution Notice (v4 Implemented):** This document is the foundational v3.5 specification that launched Neev's build. Through live daily usage, Neev evolved into a **general-purpose 24/7 Personal AI OS** with **6 swappable Role Packs**, an **Agent-First Adaptive Viewport (40/60 split + Floating Companion Pill)**, **Soft Liquid Glass Agent Studio**, **warm native provider transports (`codex app-server`, `claude stream-json`, ACP, `pi-dev`, `gemini-decision-2`)**, `systemd --user` 24/7 daemon + CLI setup/auth, and the **v4 5-Layer Context & Memory / 4-Axis Archive engine**. See **[08 — Neev v4: Live Architecture, Context & Memory System & Design Evolution](08-context-memory-and-architecture-evolution.md)** for the current implemented system.
> **Original Foundation Status:** Master Spec v3.5 (incorporates 40 battle-tested architectural & product patterns + **Brain `neevd` + Local Machine Node `neev-node`** topology; see [06 — Reference Reuse & Brain+Node Architecture](06-reference-reuse-architecture.md))
> **Core Concept:** **"T3 Code for General Work & Running a Solo Company"** — a personal, customizable, 24/7 BYOS (Bring Your Own Subscription) + `pi` API control plane with a single harness-agnostic memory, non-blocking async job engine, local residential raw-CDP browser & GPU capability node, and a living Right-Side software/app platform.  
> **Rollout:** Local-First Linux Desktop + Tailscale Remote MVP (`v0.1`) → Cloud Brain + Remote `neev-node` (Browser/CAD/GPU/BYOS) + Semantic Vectors + Worktrees (`v0.2`) → Maker Viewports & Mobile App (`v0.3–v1.0`)

---

## 1. Why Neev Exists (Product Thesis)

Existing AI tools trap solo founders in three broken constraints:
1. **Vendor UI & Subscription Lock-In:** If you dislike ChatGPT's UI or hit Claude's rate limit, switching tools wipes out your memory, habits, and workflows.
2. **Blocking Chat Loops:** Give a normal AI chat a 5-minute task and your input freezes until it finishes — forcing you to wait instead of working.
3. **Disconnected Chat vs. Real Software:** Talking to an AI in one tab while juggling Mail, Browser, Shopify, Stripe, and CAD in 20 other tabs creates constant friction.

**Neev's Solution:**
* **YOU own the UI, the unified Memory, the custom Apps, and the 24/7 Daemon** — running on **either your personal Linux laptop OR a cloud Linux VPS** (`100% local-first, zero telemetry`).
* **Subscriptions & APIs are swappable brains plugged underneath** (`claude` CLI, `agy` CLI, `codex` CLI, `pi` SDK → OpenRouter).
* **One customizable AI co-founder** talks to you on an **always-unblocked Front-Desk loop**, offloading heavy tasks into **persistent Async Background Jobs** and spawning **ephemeral subagents** when parallelism helps.
* **The Right Side is a living software & app platform** (Founder Courtyard, Real Mini Browser, Pinned Web Apps, and AI-Built Custom Working Apps like your own Mail App) that expands to **100% fullscreen** with a **Floating Agent System** whenever you need pure focus.

---

## 2. Spatial UI Architecture & Symmetric Maximize

### Default Split View (4-Column, Zero Permanent Top Headers)

```text
┌────────────┬──────────────────────────────┬────────┬──────────────────────────────────────┐
│  FAR-LEFT  │          LEFT WING           │ CENTER │             RIGHT WING               │
│  SIDEBAR   │    (1 UNIFIED AI AGENT)      │ SPINE  │   (STRICTLY 1 ACTIVE LIVE VIEWPORT)  │
│ (168↔58px) │                              │ (62px) │                                      │
│ ⌕ Search   │   ┌──────────────────────┐   │        │       ┌──────────────────────┐       │
│            │   │ Left Top Shutter     │   │ [HOME] │       │ Right Top Shutter    │       │
│ AUTO       │   │ (Alt+1 · Customize)  │   │        │       │ (Alt+2 · Apps/Theme) │       │
│ TOPICS     │   └──────────────────────┘   │ [WEB ] │       └──────────────────────┘       │
│ (Read-only)│   [ CHAT | ACTIVITY • 1 ]    │        │                                      │
│ • Sourcing │                              │ [MAIL] │  Full-Height Interactive Software:   │
│ • Webhook  │  CHAT (Co-Working):          │        │  • Home Courtyard (Pulse/Proposals)  │
│ • Pricing  │   Infinite Stream + Inline   │ [+APP] │  • Live Mini Browser (Tabs/TakeOver) │
│            │   Jobs, Approvals & Inputs   │        │  • AI-Built Custom Apps (Mail, CRM)  │
│ ────────── │  ACTIVITY (Autonomous 24/7): │        │  • Pinned Web/Localhost URLs         │
│ LIVE JOBS  │   Cron, Webhooks, Watchers,  │        │                                      │
│ ⚡ job-1   │   Heartbeats & Sleep Logs    │        │                                      │
│            │  [Always-Unblocked Composer] │        │                                      │
└────────────┴──────────────────────────────┴────────┴──────────────────────────────────────┘
```

### Symmetric Maximize Modes (Zero-Friction Switching)
* **Maximize Right App (`Alt+M`):**
  * Collapses the **Far-Left Topic Sidebar + Left Agent Wing to `0px`**.
  * Slim **App Spine** stays on the far-left edge so you can jump between `HOME`, `MAIL`, `WEB`, `CAD`, `+ APP` fullscreen.
  * Your Agent morphs into a compact **Floating Agent Pill** (bottom-right) showing its Pigment Avatar, pulsing Vermilion badge (pending permissions / needs input), and Turmeric worker dot. Click or press **`Alt+Space`** to pop open the **Floating Agent Popover** (`CHAT | ACT` + `◧ Restore Split`).
* **Maximize Left Agent (`Alt+L`):**
  * Collapses the **Right Wing to `0px`** so `CHAT` or `ACTIVITY` gets full-screen focus.
  * Keeps only the slim **App Spine** neatly tucked on the **far-right edge** — click *any* Right App icon (or press `Alt+L`) to snap right back into Split View with that app open.

### Key Keyboard Shortcuts
* `Alt+1` / `Alt+2` → Toggle **Left / Right Top Shutter** (click-only tabs, zero accidental hover triggers; `Esc` closes)
* `Alt+M` → Toggle **Maximize Right App ↔ Dual-Wing Split**
* `Alt+L` → Toggle **Maximize Left Agent ↔ Dual-Wing Split**
* `Alt+Space` → Toggle **Floating Agent Popover** (when Right is maximized)
* `Ctrl+Tab` → Flip **`CHAT` ↔ `ACTIVITY`** inside the Left Wing
* `⌘K` / `Ctrl+K` → **Universal Command Palette** (instant history/topic search, jump to any Right App, toggle Maximize Left/Right, switch runners, or open Left/Right Shutters)

---

## 3. Modernist Indian Design System (*Balanced Bold — 7/10, Zero Kitsch*)

Grounded in **Charles Correa architectural color-blocking, stepped *baoli* depth, and NID modernist signage clarity** — strictly **zero** decorative clichés (no lotus clip-art, no wedding-card gold filigree, no faux-royal fonts).

| Layer | Role | **Limestone Day** | **Basalt Night** |
| :--- | :--- | :--- | :--- |
| **80% Ground** | Warm matte canvas for 10-hour daily use | `#EFECE4` Ground · `#F7F4ED` Left · `#EAE6DC` Right | `#101215` Ground · `#15181D` Left · `#111317` Right |
| **Elevated Surfaces** | Stepped cards (`1.5px` line + `3px 3px 0` shadow) | `#FDFCF9` Card · `#E6E1D6` Soft | `#1C2027` Card · `#252A33` Soft |
| **15% Structure** | Dark stone rails & structural hairlines | Left Rail `#16181E` · Spine `#1C221F` · Line `#CFC9BC` · Strong `#151412` | Left Rail `#0A0B0E` · Spine `#0D1210` · Line `#303540` · Strong `#586070` |
| **Typography** | **`Plus Jakarta Sans` / `Space Grotesk`** (human prose) + **`JetBrains Mono`** (`tabular-nums` for zero-jitter telemetry) | Primary `#151412` · Muted `#5C574E` | Primary `#F3EFE6` · Muted `#A29D93` |
| **5% Functional Pigments** | Identity, spatial territories & live signals | Terracotta `#D94E28` · Indian Cobalt `#1E4DD8` · Tulsi Emerald `#137A4B` · Turmeric `#E59A0B` · Kumkum Vermilion `#C92A2A` · Neel Indigo `#4638B5` | Luminous variants: `#F0623A`, `#4E7EFF`, `#26A86C`, `#F4B41A`, `#EF4747`, `#8172FF` |

### Visual & Motion Craft Rules
* **Strict Spatial Grid & Radii:** Locked to a `4px / 8px` spacing grid with consistent radii (`8px` cards, `6px` controls, `10px` shutter tabs) across the OS and `packages/ui-kit`.
* **Tactile Mechanical Motion & Optimistic Zero-Lag UI:** Single physical motion curve (`cubic-bezier(0.2, 0.9, 0.25, 1)`, `180–250ms`) for weighted shutters, smooth Maximize transitions, and pigment-pulse progress bars. Optimistic `0ms` local UI updates reconcile seamlessly with canonical server event IDs over WebSockets (even over 80ms cloud VPS links).
* **Personal Pigment Reflection:** Your agent's chosen pigment (Terracotta, Cobalt, Emerald, or Indigo) subtly tints active borders, composer send button, and Floating Agent ring — while **Kumkum Vermilion** stays strictly reserved for Tier-2 permissions and urgent alerts.
* **Rich Structured Rendering & Thoughtful Empty States:** First-class syntax-highlighted diffs, crisp tabular tables, and clean Markdown inside both `CHAT` and Vermilion Approval cards; Day-1 empty states offer direct 1-click starter actions instead of blank void boxes.

---

## 4. Technical Architecture (Headless Server-Client TypeScript Monorepo)

Inspired by **T3 Code's** clean server-client separation, extended for **general work, async jobs, memory, and custom apps**:
* **Single Process, Single Port (`neevd` on `127.0.0.1:4747`) + `systemd --user` Service:** One headless Node/TS daemon serves **everything** on one port — HTTP API (`/api/*`), WebSocket event bus (`/ws` with `lastEventId` zero-drop replay & auto-reconnect), local Memory & Tool MCP server (`/mcp`), Webhook receiver (`/webhooks/*`), and the compiled React Web UI. Binds strictly to `127.0.0.1` by default (remote access requires explicit opt-in with a 256-bit bearer token, strict CORS allowlist & rate-limited auth, paired with Tailscale / Cloudflare Tunnel / Caddy HTTPS). `neev service install` registers a Linux `systemd --user` service with auto-restart so Neev runs truly 24/7 even when Electron is closed.
* **Single Unified `events` Stream (`origin: 'interactive' | 'autonomous'`) + Auto-Migrations:** Every chat turn, async job update, permission card, clarification, webhook, cron run, and heartbeat writes to **one append-only SQLite `events` table** (`WAL` mode). Schema evolves safely via forward-only `PRAGMA user_version` `.sql` migrations with automatic `index.sqlite.bak` snapshots before every upgrade. `CHAT` (`origin = 'interactive'`) and `ACTIVITY` (`origin = 'autonomous'`) are two clean filtered views over the exact same stream.
* **Define Every Tool Once (Zod → `pi` + MCP):** Every Neev tool (`memory.*`, `tasks.*`, `browser.*`, `app.*`) is defined once using Zod schemas and auto-registered natively into `pi` AND over local MCP for `claude`, `agy`, and `codex`.
* **Desktop App (Linux Electron)**, **Web App (React/Vite)**, and **future Mobile App** are pure thin clients connecting to your chosen server URL over HTTP + WebSockets.

```mermaid
flowchart LR
    subgraph Clients["Thin Clients (Connect to Laptop OR Cloud Server)"]
        Desktop["Linux Desktop App (Electron + Native Webview)"]
        Web["Web App (Browser via Tailscale / HTTPS)"]
        Mobile["Future Mobile App"]
    end

    subgraph Daemon["Headless Node/TS Server Daemon (packages/daemon)"]
        API["HTTP + WebSocket Bus (Bearer Token Auth)"]
        FrontDesk["Non-Blocking Front-Desk Agent (<2s Replies)"]
        JobQ["Persistent Async Job Queue & Ephemeral Worker Pool"]
        TopicMgr["Auto-Topic Segmentation & Context Assembler"]
        Proactive["24/7 Proactive Engine (Heartbeat + Cron + Webhooks + File Watch)"]
        Runners["BYOS + pi Runner Layer (Auto-Detect + Failover)"]
        MemMCP["Harness-Agnostic Memory MCP + CLI (SQLite FTS5 + Wikilinks + Sleep)"]
        MCPHub["MCP Connector Hub + Encrypted Secrets Vault"]
        AppHost["Right App Sandbox Compiler (esbuild + Git Rollback + neevBridge)"]
        BrowserCtl["Playwright / Chromium Multi-Tab Controller"]
    end

    subgraph Backends["Interchangeable Brains"]
        Pi["pi SDK (pi-ai + pi-agent-core -> OpenRouter)"]
        Claude["claude CLI (Subscription + Raw PTY)"]
        Agy["agy CLI (Subscription + Raw PTY)"]
        Codex["codex CLI (Subscription + Raw PTY)"]
    end

    Desktop <--> API
    Web <--> API
    Mobile <--> API

    API <--> FrontDesk
    API <--> JobQ
    API <--> AppHost
    FrontDesk <--> JobQ
    Proactive --> FrontDesk
    Proactive --> JobQ
    FrontDesk <--> TopicMgr
    FrontDesk <--> MemMCP
    JobQ <--> MemMCP
    FrontDesk <--> Runners
    JobQ <--> Runners
    JobQ <--> BrowserCtl
    JobQ <--> MCPHub
    AppHost <--> MCPHub

    Runners <--> Pi
    Runners <--> Claude
    Runners <--> Agy
    Runners <--> Codex
```

### Monorepo Directory Structure (`pnpm` Workspaces)
```text
neev/
├── packages/
│   ├── core/          # Shared TS contracts: TimelineEvent, TopicChapter, AsyncJob, Approval, AppManifest
│   ├── daemon/        # Headless Fastify/WS server, Runners, Async JobQueue, Memory MCP, Proactive Engine, AppCompiler
│   ├── web/           # React + Vite + Tailwind Modernist Indian UI (Zero-Header, Shutters, Symmetric Maximize, Floating Agent)
│   ├── desktop/       # Linux Electron shell: native <webview>, OS notifications, daemon auto-launch
│   └── ui-kit/        # Shared Modernist Indian component & CSS token kit auto-injected into AI-built Right Apps
└── ~/neev/            # 100% local-first, zero-telemetry user workspace (Git-syncable, secrets excluded)
```

---

## 5. Deep Specification of Core Subsystems

### A. Non-Blocking Asynchronous Job Engine & Clean `CHAT` vs. `ACTIVITY` Boundary
1. **Strict Ownership Boundary (`interactive` vs. `autonomous`):**
   * **`CHAT` View (`origin = 'interactive'`):** Everything you and the agent work on **together**. Even when a task detaches into an Async Background Job, needs a **Tier-2 Vermilion Permission**, or asks a **Needs Input** clarification, **its live progress, approval buttons, and results appear right inline in `CHAT`** — you never have to switch to `ACTIVITY` to approve or monitor something you yourself asked the agent to do.
   * **`ACTIVITY` View (`origin = 'autonomous'`):** Strictly reserved for **24/7 autonomous background work** — Cron schedules, HTTP Webhooks, Filesystem Watchers, Heartbeat Reflections, Nightly Sleep Consolidation logs, and any Tier-2 permission triggered autonomously while you weren't chatting (with 1-click **`Discuss in Chat ↗`** whenever you want to pull an autonomous item into conversation).
2. **Smart Auto-Offload:** Quick answers/lookups return inline in `CHAT`. Any multi-step or slow request (> ~10s, browsing, coding, scraping, building custom apps) is **immediately promoted to an Async Background Job (`job-id`)**, confirming in ~2s so Chat unlocks instantaneously while the job's compact live progress & approval card updates in place.
3. **Exact Payload Hash Verification & Stale-Approval Protection:** Every Tier-2 Vermilion approval card renders the **exact payload** about to execute (exact recipient + email body, exact shell command, exact amount) and binds approval to a cryptographic hash of that exact payload so nothing can be altered after you click Approve. Pending autonomous approvals also carry a TTL (default `24h`) and auto-mark **`Stale`** if underlying files/context changed since drafting.
4. **Crash-Safe `WAL` Checkpoints & Linux Process-Group Reaping:** SQLite runs in **`WAL` mode** flushing job state at every tool-step boundary. If a laptop reboots or daemon restarts mid-job, incomplete jobs cleanly mark **`Interrupted`** with a 1-click **`Resume`** or **`Discard`**. Every spawned CLI/job executes in its own Linux process group (`detached: true`, terminated via `-pid`) with an automatic zombie reaper so clicking **`Kill`** or shutting down never leaks orphan processes.
5. **Concurrency & Safety Caps (Left Top Shutter):** Default max **4 concurrent workers** (v0.1: max 1 write/coding job + N parallel read/browser jobs; auto git worktrees added in v0.2), **10-minute timeout**, and **per-task API dollar cap** (with 1-click Extend).
6. **Real 1-Click `Undo` Action Snapshots:** Before any autonomous job mutates local workspace files or custom apps, the daemon records a lightweight snapshot (local git commit/stash or SQLite checkpoint) so the **`Undo`** button on Auto-Done receipts performs a real, instant rollback.

### B. BYOS + `pi` Runner Layer, Health Doctor, Cost Ledger & Smart Failover
* **First-Launch Auto-Detection & `Health Check / Doctor`:** On boot, the daemon detects installed & authenticated CLIs (`claude`, `agy`, `codex`, `pi`) and exposes a 1-click **`Doctor / Health Check`** inside the Left Top Shutter verifying binary presence, login status, and response latency for every runner in ~2 seconds, with 1-click guided login and OpenRouter key entry.
* **Isolated CLI Drivers + Graceful PTY Fallback:** Each external CLI (`claude`, `agy`, `codex`) runs behind a tiny isolated driver module. Clean normalized streaming is used by default (with a 1-click **`RAW CLI`** toggle), and if an upstream CLI update ever changes flags or breaks structured JSON parsing, the driver automatically falls back to raw `node-pty` mode so Neev never breaks completely.
* **1-Line `Subscriptions vs. API Spend` Counter:** Inside the Left Top Shutter, a crisp tabular monospace readout tracks daily hybrid economics at a glance (e.g., `Today: 14 CLI turns (\$0) · 9 pi/OpenRouter jobs (\$0.18)`).
* **Manual Mid-Thread Switching, Cooldown Tracking & Rate-Limit Failover:** Because the daemon owns the canonical timeline, you can switch runners mid-conversation seamlessly. When a CLI hits its rolling quota limit, Neev remembers its cooldown window (so it stops wasting time retrying a rate-limited runner and notifies you when it recovers), shows an instant **1-click failover banner** (*"Claude CLI hit limit — switch to agy CLI or pi/OpenRouter?"*), and supports an optional **auto-failover priority chain** toggle.
* **Prompt Context Budget Inspector (Inside `RAW CLI`):** Logs exact per-turn assembled token slices (`IDENTITY`, `COMPANY`, `Topic`, `Memory`) so you can inspect exactly what context any runner received in 1 click.
* **Smart Hybrid Subagent Routing:** Main Agent runs on your primary runner; background jobs/subagents default to a fast/cheap runner (`pi`/OpenRouter Flash or `codex` CLI).

### C. Identity, Personality & Sleep-Consolidated Harness-Agnostic Memory
Stored cleanly inside `~/neev/` (100% local-first, 1-click Git sync / export backup, encrypted secrets excluded from git):
```text
~/neev/
├── neev.config.json          # Single human-readable, Git-friendly settings file (themes, runner chain, caps, quiet hours)
├── IDENTITY.md               # Editable Name, Avatar/Pigment, Trait Dials & Persona (synced into ALL runners)
├── PROFILE.md                # Fixed-section founder profile (about you, your voice, standing constraints, details for forms)
├── COMPANY.md                # Compiled Truth on top + append-only dated timeline below (GBrain style)
├── DECISIONS.md              # Compiled "Why" Ledger (major founder decisions, reasoning & rejected alternatives)
├── MEMORY.md                 # Curated long-term memories with [[wikilinks]]
├── knowhow/                  # Procedural working notebooks (rules.md, apis.md, pitfalls.md, playbook.md, sites/<domain>.md, scripts/)
├── routines/                 # Plain-text, role+name browser routines (*.routine) that pass through the safety Gate
├── entities/<slug>.md        # Self-wiring entity pages with YAML aliases (people, suppliers, products)
├── files/                    # Default general workspace for PDFs, docs, images, CSVs (+ linked external folders/repos)
├── browser-profile/          # Isolated Chromium profile for Mini Browser logins/cookies (.gitignored)
├── skills/<name>/SKILL.md    # Portable single-folder playbooks (with Skill Review Approval Drawer)
├── apps/<app-id>/            # Portable 3-file custom Right Apps (manifest.json + optional sync.ts + App.tsx, git-versioned)
├── triggers.yaml             # Cron, HTTP Webhook & Filesystem Watcher definitions
├── secrets.enc               # Encrypted local credentials vault (.gitignored)
└── index.sqlite              # Canonical Infinite Timeline, Auto-Topics, Async Jobs, Structured Operational Ledger (tasks/schedules/proposals/approvals), FTS5 BM25, Wikilink Graph & Bi-Temporal Facts
```
* **Automatic Secret Redaction Filter:** Masks API keys, Bearer tokens, passwords, and payment numbers automatically before writing to `events`, `RAW CLI` logs, or Nightly Sleep Consolidation so credentials never leak into Markdown memory or Git backups.
* **Universal Access via Memory MCP + CLI:** Every runner (`pi`, `claude`, `agy`, `codex`) connects to our local Memory MCP Server (`memory.recall`, `memory.history`, `memory.remember`, `memory.supersede`, `memory.forget`, `memory.purge_topic`) plus structured operational tools (`tasks.*`, `schedules.*`, `proposals.*`).
* **Narrative Markdown + Structured Operational Ledger:** Keep qualitative company truth in Markdown (`COMPANY.md`, `DECISIONS.md`, `MEMORY.md`), while crisp operational records (**`tasks`**, **`schedules`**, **`proposals`**, **`approvals`**) live in dedicated SQLite tables — keeping the **`Home` Courtyard** fast, exact, and never reliant on fragile Markdown parsing.
* **Off-Record / Throwaway Mode (`◌`) & Atomic Purge:** A compact **`◌ Off-Record`** toggle in the composer lets you ask random one-off questions that never create Auto-Topics, never enter Nightly Sleep Consolidation, and stay strictly ephemeral. For anything already stored, an atomic **`Purge / Forget Everything About X`** action wipes it cleanly across `index.sqlite`, `FTS5`, `MEMORY.md`, and `entities/`.
* **Daytime Compaction + Nightly Sleep Consolidation:**
  * **All Day:** Instant verbatim write to SQLite + FTS5 (zero lag, zero extraction token cost); working context auto-compacts into a rolling summary near ~75% context budget with a pinned **`turn note`** scratchpad that never trims; exact history searchable anytime.
  * **Every Night (Sleep Consolidation) + High-Trust Poisoning Guard + Alias Merging:** Single batch extracts durable facts, updates GBrain Compiled Markdown (`COMPANY.md`, `DECISIONS.md`, `MEMORY.md`, `entities/*.md` with `[[wikilink]]` wiring and automatic **Entity Alias Merging** like `[[Rajkot Steel]]` → `[[Rajkot Precision Steel]]`), and updates fixed-section `PROFILE.md` reading **only founder messages + declined approvals/corrections/undos** (never untrusted web/tool text, locking founder-pinned lines). The agent dynamically classifies permanence (`Immutable ∞` / `Long` / `Medium` / `Short`), resolves contradictions bi-temporally (`valid_until`), and **soft-decays** unused low-salience memories into Cold Archive. Every consolidated memory stores a **Source Quote Link** back to its exact verbatim turn, and a compact **"Last Night's Memory Updates"** strip inside the Left Top Shutter lets you 1-click **`✕ Undo`** any misextracted fact in 5 seconds.
  * **Procedural Know-How (`~/neev/knowhow/`):** Separate from declarative facts, operational tricks, API quirks, site workarounds (`sites/<domain>.md`), and pitfalls are stored as concise 1-line Markdown entries written via a secret-checked, injection-filtered, provenance-stamped `knowhow` command.

### D. Proactive 24/7 Engine, Circuit Breakers & High-Signal Notifications
* **Periodic Heartbeat Reflection Loop + Zero-LLM Habit Detection:** Runs a deterministic zero-LLM habit detector (when you ask for a similar task on 3+ different days within a 90-minute window, offers a 1-click schedule proposal) alongside a fast/cheap `pi` Heartbeat reviewing `COMPANY.md` goals, `DECISIONS.md`, structured SQLite `tasks`/`schedules`, recent files, and logs to propose **high-leverage next moves** quietly in the Right **`Home` Courtyard `Proposals` Zone**. Every **`Accept`** or **`Dismiss`** logs a preference signal.
* **Scoped Standing Grants & "Prepare Mode":** Schedules can carry scoped standing grants (e.g., *"up to 10 `send` actions on domain X per run"*; `money` and `delete` can never be auto-granted), plus a 1-click **"Prepare Mode"** toggle where Neev runs 95% of an autonomous workflow and pauses right before the final Submit/Send button for your review in `ACTIVITY`.
* **v0.1 Event Triggers + Smart Debouncing:** Built-in **Cron Scheduler**, **HTTP Webhooks** (`POST /api/webhooks/<id>`), and **Filesystem Watchers (`chokidar`)** with **3–5s duplicate-event coalescing** (so 15 dropped files or 4 rapid push webhooks trigger one clean wake-up instead of 15 redundant jobs). IMAP email watcher deferred cleanly to v0.2.
* **3 Built-In Safety Circuit Breakers (Day 1):**
  * **Trigger Loop Breaker:** Automatically pauses any webhook or file watcher firing more than `10x` in 5 minutes and raises one Vermilion alert (prevents infinite agent-writes-file → watcher-wakes-agent loops).
  * **Daily Autonomous Spend Cap:** Configurable hard daily ceiling (e.g., `\$1–\$2/day`) on background `pi`/OpenRouter Heartbeat & Sleep Consolidation runs.
  * **Quiet Hours (e.g., `22:00 – 08:00`):** Background jobs and Nightly Sleep Consolidation run silently with zero OS desktop notifications until morning.
* **Auto-Execute Safe, Gate Risky + Unified Action Gate & Burst Cap:** Safe investigations/drafts/prep run automatically with real Undo snapshots. Consequential verbs (`money`, `delete`, `send`, `apply`, `signup`, `signout`) are gated uniformly across **browser clicks, implicit `Enter` form submits, AND MCP/API tool slugs** with `ask / told / never` modes, server-side approval Cards (inline in `CHAT` when co-working, in `ACTIVITY` when autonomous), and a hard **20-action-per-turn runaway burst cap**.
* **Native Linux Notifications:** Fires OS notifications (`Electron Notification` / `notify-send`) **only** outside Quiet Hours for Tier-2 Permissions, Job `Needs Input`, and Completed/Failed long jobs.

### E. Right-Side Customizable App Platform (`neevBridge` + MCP Hub)
* **4 Unified Runtimes behind 1 `AppManifest`:** `native` (`Home`), `browser` (Shared raw-CDP Real Chromium Mini Browser + Browser Control + frameless pinned URLs), `custom-app` (Tier-1 Declarative **App Quartet** `rows/fields/form/confirm` + Tier-2 AI-built sandboxed React/TSX apps), and `heavy-tool` (WebGL/CAD/IDE).
* **Shared Raw-CDP Real Chromium Engine (`packages/browser`):** Directly launches real Chromium (passing Google Sign-In!) inside `neevd` with isolated `~/neev/browser-profile/`, live frame streaming + human mouse/keyboard takeover (working identically in **Electron Desktop AND headless Linux Server Web Mode** from v0.1), viewport auto-diff snapshots, human-paced cubic-Bézier hands, unified **Browser Control** (History + subdomain-walking `act/read/ask/never` rules + adaptive pacing), plain-text role/name `.routine` replay files, and a **zero-LLM-exposure OS-keyring Password Vault** with exact frame-origin matching.
* **Lean v0.1 Sandbox + Per-App Capability Declarations:** Custom Right Apps run inside an isolated **`<iframe sandbox="allow-scripts">`** with a hard React Error Boundary, communicating exclusively over `postMessage` (`window.neevBridge`). Each app's `manifest.json` explicitly declares allowed capabilities (e.g., Mail App gets `mcp:gmail` only, never `bash` or `mcp:stripe`), limiting blast radius while keeping v0.1 fast and clean to build.
* **Safe Capability Bridge (`window.neevBridge`) & Zero-LLM Background Sync (`sync.ts`):** Custom apps (like a user-built **Mail App**) never see raw API keys; they call `neevBridge.db` (agent-queryable SQLite), `neevBridge.mcp(server, tool, args)` (routed through our **MCP Connector Hub** + Vermilion Gate), `neevBridge.subscribe` (live <50ms updates), and `neevBridge.agent.sendContext(item)`. An optional deterministic `sync.ts` worker runs inside `neevd` (API/IMAP/Webhook or local Browser Routine for no-API sites) so custom apps update automatically 24/7 with **zero LLM tokens** (see [07 — Right-Wing Custom App Runtime](07-right-wing-custom-app-runtime.md)).
* **Async Build + Auto-Styled + Shadow Preview & Git Rollback:** Asking *"Build me a custom Mail app"* spawns an Async Job showing a live building pill on the Center Spine, compiles in `<100ms` via `esbuild` with pre-bundled React + `@neev/ui-kit` (Modernist Indian tokens), validates in a zero-downtime **Shadow Preview** (`live ↔ preview`), auto-commits every edit in local git (`v1 → v2`) with **1-click Rollback**, and keeps the **3–4 most recently used Right Apps warm in RAM** (LRU Keep-Alive) for instant 0ms switching. Also natively supports open-source **MCP Apps** (`@modelcontextprotocol/ext-apps`).

---

## 6. Lean v0.1 Build Plan (4 Vertical-Slice Milestones)

| Milestone | Scope & Deliverable | What You Can Run & Test Immediately |
| :--- | :--- | :--- |
| **M1 — Foundation, UI Shell & Hybrid Runners** | • Scaffold `pnpm` monorepo (`core`, `daemon`, `browser`, `web`, `desktop`, `ui-kit`) with single-port `neevd` (`127.0.0.1:4747`), SQLite `WAL` authoritative state + thin SSE/WS invalidation stream, Linux `bwrap` command sandbox, write-only `0600` credential store & offline `replay` test harness<br>• Zero-header 4-column Modernist Indian UI (Limestone/Basalt, `Plus Jakarta Sans` + `JetBrains Mono` `tabular-nums`, physical shutter motion, personal pigment tinting, `Alt+1`/`Alt+2` Top Shutters, Symmetric Maximize `Alt+M`/`Alt+L`, Floating Agent `Alt+Space`, `CHAT` [interactive] vs `ACTIVITY` [autonomous], `◌ Off-Record` toggle)<br>• Isolated CLI drivers (`claude`, `agy`, `codex`) in Linux process groups with PTY fallback, zombie reaper & `Doctor` health check + `pi` (OpenRouter) runner + mid-thread switching + rate-limit failover banner + 1-line BYOS vs API cost counter + prompt-cache-breakpoint context layout + `NoteQueue` mid-turn steering + `LoopWatch` runaway-loop detector | Open the Linux Electron app (or web browser on `:4747`), customize your Agent's Name/Avatar/Pigment/Personality, chat seamlessly across `pi` & your subscription CLIs with mid-turn steering and live inline approvals, and toggle Split / Maximize Left / Maximize Right + Floating Agent. |
| **M2 — Non-Blocking Async Jobs, Memory & Auto-Topics** | • SQLite-owned durable Async Job Queue, worker leases & crash reconciliation + smart auto-offload (<2s non-blocking Front-Desk) + per-step `WAL` checkpoints + unified `Gate` (exact-payload-hash Vermilion Approvals + 20-action burst cap) + real 1-click `Undo` action snapshots<br>• Ephemeral Subagent Pool (inline Peek / Steer / Pause / Kill / `Needs Input` / `Interrupted` Resume right in `CHAT` for interactive work, and in `ACTIVITY` for autonomous work)<br>• Single Zod tool registry auto-exposing to both `pi` & local MCP<br>• Infinite Timeline + Read-only Auto-Topic Sidebar + `⌘K` Lookup + Structured SQLite Operational Ledger (`tasks`, `schedules`, `proposals`, `approvals`)<br>• Harness-Agnostic Memory MCP + CLI (SQLite FTS5 + `[[wikilink]]` graph + `knowhow/` procedural notebooks + fixed-section `PROFILE.md` [`Your Voice`, `Details for Forms`] + pinned `turn note` + High-Trust-Only Nightly Sleep Consolidation with Source Quote Links & Morning `✕ Undo` strip + Left Shutter Memory Inspector + Skill Review Drawer) | Fire off slow background tasks without ever blocking Chat, approve exact payloads inline in Chat without switching tabs, undo auto-executed edits cleanly, inspect/delete memories & Know-How notebooks, and switch runners while keeping 100% shared memory. |
| **M3 — Right App Platform (`Home`, Shared Browser, Custom Apps & MCP)** | • `Home` Courtyard backed by structured SQLite tables (pulse, approvals, proposals, live triggers)<br>• Shared Raw-CDP Real Chromium Engine (`packages/browser`: live frame streaming + human click/key takeover in both Desktop & Server Web, Google Sign-In support, auto-diff viewport snapshots, Smart Ladder `network`/`fetch`/`extract`, cubic-Bézier hands, unified **Browser Control** with subdomain-walking rules, plain-text role/name `.routine` files, and zero-LLM OS-keyring Password Vault)<br>• Standard MCP Connector Hub + Tier-1 Declarative **App Quartet** (`rows`, `fields`, `form`, `confirm`) + Tier-2 `<iframe sandbox="allow-scripts">` Custom Right App Sandbox (`manifest.json` + `App.tsx`, `postMessage` `neevBridge`, esbuild async build job, LRU Keep-Alive, Error Boundary + Git Rollback) + Pin any URL | Browse live websites (including Google Sign-In) alongside your agent from Desktop or VPS Web, save reusable `.routine` workflows, plug in Gmail/Stripe/GitHub MCPs, and ask your agent to render instant Quartet views or build a custom working **Mail App** on the Right Side. |
| **M4 — 24/7 Proactive Engine & Packaging** | • Deterministic Zero-LLM Habit Detection + Heartbeat Reflection Loop (Proactive `Proposals` & self-proposed schedules)<br>• Cron Scheduler + HTTP Webhooks + Filesystem Watchers (`chokidar`) + Scoped Standing Grants & **"Prepare Mode"** + **3 Circuit Breakers** (loop auto-pause, daily autonomous spend cap, Quiet Hours)<br>• High-signal native Linux desktop notifications + 1-click Git Sync / Export Backup + Linux desktop packaging & Cloud VPS run script | Leave it running 24/7 on your Linux laptop or cloud VPS — waking up safely to consolidated memory, morning briefings, habit-detected schedule suggestions, Prepare Mode drafts, and live webhook reactions. |

### Intentionally Deferred to v0.2 (Keeping v0.1 Clean & Fast — Interfaces Built in v0.1)
* **Cloud Brain + Remote `neev-node` Split** *(outbound encrypted WSS/Tailscale pairing, Adaptive WebRTC H.264/AV1 streamer for remote Browser & native CAD/GPU apps, Wake-on-Return TTL queue, and local `~/.config/neev-node/policy.json` defense-in-depth — `NodeTransport` seam built in M1 so v0.2 drops in with zero rewrite!)*
* Real-time IMAP Email Watcher *(use Cron/MCP polling in v0.1)*
* Automatic Git Worktrees for parallel write jobs *(1 write job + N parallel read/browser jobs in v0.1)*
* `sqlite-vec` Semantic Vector Embeddings + RRF *(FTS5 + `[[wikilink]]` graph in v0.1)*
* Local Whisper Push-to-Talk Voice & Global Linux OS Capture Hotkey
