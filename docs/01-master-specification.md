# Neev (नींव) — Master Specification & Technical Architecture (v3.0)

> **Status:** Locked Master Spec v3.0 — Ready for Milestone 1 Implementation  
> **Core Concept:** **"T3 Code for General Work & Running a Solo Company"** — a personal, customizable, 24/7 BYOS (Bring Your Own Subscription) + `pi` API control plane with a single harness-agnostic memory, non-blocking async job engine, and a living Right-Side software/app platform.  
> **Rollout:** Linux Desktop MVP (`v0.1`) → Linux Server Web + Cloud Browser Streaming + Vectors + Worktrees (`v0.2`) → Maker Viewports & Mobile App (`v0.3–v1.0`)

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
│ (Read-only)│   [ CHAT | ACTIVITY • 2 ]    │        │                                      │
│ • Sourcing │                              │ [MAIL] │  Full-Height Interactive Software:   │
│ • Webhook  │  CHAT: Clean Infinite Stream │        │  • Home Courtyard (Pulse/Proposals)  │
│ • Pricing  │  ACTIVITY: Permissions,      │ [+APP] │  • Live Mini Browser (Tabs/TakeOver) │
│            │   Needs Input, Live Jobs,    │        │  • AI-Built Custom Apps (Mail, CRM)  │
│ ────────── │   Events & ⚡ Queue Bar      │        │  • Pinned Web/Localhost URLs         │
│ LIVE JOBS  │                              │        │                                      │
│ ⚡ job-1   │  [Always-Unblocked Composer] │        │                                      │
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
* `⌘K` / `Ctrl+K` → Instant Lookup across Auto-Topics & Full SQLite History

---

## 3. Modernist Indian Design System (*Balanced Bold — 7/10, Zero Kitsch*)

Grounded in **Charles Correa architectural color-blocking, stepped *baoli* depth, and NID modernist signage clarity** — strictly **zero** decorative clichés (no lotus clip-art, no wedding-card gold filigree, no faux-royal fonts).

| Layer | Role | **Limestone Day** | **Basalt Night** |
| :--- | :--- | :--- | :--- |
| **80% Ground** | Warm matte canvas for 10-hour daily use | `#EFECE4` Ground · `#F7F4ED` Left · `#EAE6DC` Right | `#101215` Ground · `#15181D` Left · `#111317` Right |
| **Elevated Surfaces** | Stepped cards (`1.5px` line + `3px 3px 0` shadow) | `#FDFCF9` Card · `#E6E1D6` Soft | `#1C2027` Card · `#252A33` Soft |
| **15% Structure** | Dark stone rails & structural hairlines | Left Rail `#16181E` · Spine `#1C221F` · Line `#CFC9BC` · Strong `#151412` | Left Rail `#0A0B0E` · Spine `#0D1210` · Line `#303540` · Strong `#586070` |
| **Typography** | Clean grotesque sans + tabular monospace | Primary `#151412` · Muted `#5C574E` | Primary `#F3EFE6` · Muted `#A29D93` |
| **5% Functional Pigments** | Identity, spatial territories & live signals | Terracotta `#D94E28` · Indian Cobalt `#1E4DD8` · Tulsi Emerald `#137A4B` · Turmeric `#E59A0B` · Kumkum Vermilion `#C92A2A` · Neel Indigo `#4638B5` | Luminous variants: `#F0623A`, `#4E7EFF`, `#26A86C`, `#F4B41A`, `#EF4747`, `#8172FF` |

---

## 4. Technical Architecture (Headless Server-Client TypeScript Monorepo)

Inspired by **T3 Code's** clean server-client separation, extended for **general work, async jobs, memory, and custom apps**:
* **One Headless Node/TS Daemon (`packages/daemon`)** runs identically on **your personal Linux laptop** OR **a cloud Linux VPS** (secured via your own Tailscale / Cloudflare Tunnel / Caddy HTTPS + built-in daemon bearer token).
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

### A. Non-Blocking Asynchronous Job Engine (Zero Chat Freezing)
1. **Smart Auto-Offload:** Quick answers/lookups return inline in `CHAT`. Any multi-step or slow request (> ~10s, browsing, coding, scraping, building custom apps) is **immediately promoted to an Async Background Job (`job-id`)**, confirming in ~2s so Chat unlocks instantaneously.
2. **Non-Intrusive Delivery:** When a job finishes while you're chatting about something else, it delivers a subtle completion toast + full result card in `ACTIVITY` & `Home` + a compact collapsed chip under its original Topic in the Infinite Timeline.
3. **Interactive Job States in `ACTIVITY` View:**
   * **`NEEDS PERMISSION` (Vermilion):** Tier-2 gates (external emails/messages, payments, publishing, destructive shell, spawning 4+ parallel workers).
   * **`NEEDS INPUT` (Turmeric):** If a background job needs a quick clarification mid-run, it pauses *only that job* and shows a 1-line inline reply card right at the top of `ACTIVITY` — answer in 3 seconds and it immediately resumes without interrupting your main `CHAT`.
   * **`WORKING NOW` (Cobalt):** Live progress bars, runner tag, `WATCH TAB →` (for browser jobs), `Peek`, `Steer`, `Pause`, and `Kill`.
   * **`INTERRUPTED` (Crash Recovery):** If your laptop sleeps/reboots or server restarts mid-job, incomplete jobs cleanly mark `Interrupted` with their saved checkpoint and a 1-click **`Resume`** or **`Discard`** button.
4. **Concurrency & Safety Caps (Left Top Shutter):** Default max **4 concurrent workers** (v0.1: max 1 write/coding job + N parallel read/browser jobs; auto git worktrees added in v0.2), **10-minute timeout**, and **per-task API dollar cap** (with 1-click Extend).

### B. BYOS + `pi` Runner Layer & Smart Failover
* **First-Launch Auto-Detection:** On boot, the daemon detects installed & authenticated CLIs (`claude`, `agy`, `codex`, `pi`) and displays a clean status checklist inside the Left Top Shutter with 1-click guided login and OpenRouter key entry.
* **Clean UI + Raw CLI Toggle:** Streams normalized events into our UI by default while buffering raw `node-pty` output behind a 1-click **`RAW CLI`** toggle.
* **Manual Mid-Thread Switching & Rate-Limit Failover:** Because the daemon owns the canonical timeline, you can switch runners mid-conversation seamlessly. If a CLI hits its rolling quota limit, an instant **1-click failover banner** appears (*"Claude CLI hit limit — switch to agy CLI or pi/OpenRouter?"*), with an optional **auto-failover priority chain** toggle.
* **Smart Hybrid Subagent Routing:** Main Agent runs on your primary runner; background jobs/subagents default to a fast/cheap runner (`pi`/OpenRouter Flash or `codex` CLI).

### C. Identity, Personality & Sleep-Consolidated Harness-Agnostic Memory
Stored cleanly inside `~/neev/` (100% local-first, 1-click Git sync / export backup, encrypted secrets excluded from git):
```text
~/neev/
├── IDENTITY.md               # Editable Name, Avatar/Pigment, Trait Dials & Persona (synced into ALL runners)
├── COMPANY.md                # Compiled Truth on top + append-only dated timeline below (GBrain style)
├── MEMORY.md                 # Curated long-term memories with [[wikilinks]]
├── entities/<slug>.md        # Self-wiring entity pages (people, suppliers, products, decisions)
├── files/                    # Default general workspace for PDFs, docs, images, CSVs (+ linked external folders/repos)
├── skills/<name>/SKILL.md    # Portable single-folder playbooks (with Skill Review Approval Drawer)
├── apps/<app-id>/            # Portable single-folder custom Right Apps (manifest.json + App.tsx, git-versioned)
├── triggers.yaml             # Cron, HTTP Webhook & Filesystem Watcher definitions
├── secrets.enc               # Encrypted local credentials vault (.gitignored)
└── index.sqlite              # Canonical Infinite Timeline, Auto-Topics, Async Jobs, FTS5 BM25, Wikilink Graph & Bi-Temporal Facts
```
* **Universal Access via Memory MCP + CLI:** Every runner (`pi`, `claude`, `agy`, `codex`) connects to our local Memory MCP Server (`memory.recall`, `memory.history`, `memory.remember`, `memory.supersede`, `memory.forget`).
* **Daytime Compaction + Nightly Sleep Consolidation:**
  * **All Day:** Instant verbatim write to SQLite + FTS5 (zero lag, zero extraction token cost); working context auto-compacts into a rolling summary near ~75% context budget; exact history searchable anytime.
  * **Every Night (Sleep Consolidation):** Single batch extracts durable facts, updates GBrain Compiled Markdown + `[[wikilink]]` graph, lets the **agent dynamically classify permanence** (`Immutable ∞` / `Long` / `Medium` / `Short`), resolves contradictions bi-temporally (`valid_until`, asking confirmation only if an `Immutable` fact is contradicted), and **soft-decays** unused low-salience memories into Cold Archive (permanent erasure ONLY via explicit hard-delete inside the Left Top Shutter Memory Inspector).

### D. Proactive 24/7 Engine & High-Signal Notifications
* **Periodic Heartbeat Reflection Loop** (fast/cheap `pi` model) reviews `COMPANY.md` goals, open tasks, recent files, and logs to propose **high-leverage next moves** and **ready-to-activate schedules** quietly in the Right **`Home` Courtyard `Proposals` Zone**.
* **v0.1 Event Triggers:** Built-in **Cron Scheduler**, **HTTP Webhooks** (`POST /api/webhooks/<id>`), and **Filesystem Watchers (`chokidar`)** (IMAP email watcher deferred cleanly to v0.2).
* **Auto-Execute Safe, Gate Risky:** Safe investigations/drafts/prep run automatically with receipts & undo; irreversible actions pause at Vermilion Approval Cards.
* **Native Linux Notifications:** Fires OS notifications (`Electron Notification` / `notify-send`) **only** for Tier-2 Permissions, Job `Needs Input`, and Completed/Failed long jobs.

### E. Right-Side Customizable App Platform (`neevBridge` + MCP Hub)
* **4 Unified Runtimes behind 1 `AppManifest`:** `native` (`Home`), `browser` (Real Chromium Mini Browser + frameless pinned URLs), `custom-app` (AI-built sandboxed React/TSX apps), and `heavy-tool` (WebGL/CAD/IDE).
* **Safe Capability Bridge (`window.neevBridge`):** Custom apps (like a user-built **Mail App**) never see raw API keys; they call `neevBridge.storage`, `neevBridge.mcp(server, tool, args)` (routed through our **MCP Connector Hub** + Tier-2 Vermilion Guardrails), and `neevBridge.agent.sendContext(item)`.
* **Async Build + Auto-Styled + Crash-Safe Rollback:** Asking *"Build me a custom Mail app"* spawns an Async Job showing a live building pill on the Center Spine, compiles with our auto-injected Modernist Indian `packages/ui-kit`, runs inside an isolated Error Boundary, auto-commits every edit in local git (`v1 → v2`) with **1-click Rollback**, and keeps the **3–4 most recently used Right Apps warm in RAM** (LRU Keep-Alive) for instant 0ms switching.

---

## 6. Lean v0.1 Build Plan (4 Vertical-Slice Milestones)

| Milestone | Scope & Deliverable | What You Can Run & Test Immediately |
| :--- | :--- | :--- |
| **M1 — Foundation, UI Shell & Hybrid Runners** | • Scaffold `pnpm` monorepo (`core`, `daemon`, `web`, `desktop`, `ui-kit`)<br>• Zero-header 4-column Modernist Indian UI (Limestone/Basalt, `Alt+1`/`Alt+2` Top Shutters, Symmetric Maximize `Alt+M`/`Alt+L`, Floating Agent `Alt+Space`, `CHAT` vs `ACTIVITY` views)<br>• Headless Fastify/WS daemon + auto-detect CLIs (`claude`, `agy`, `codex`) + `pi` (OpenRouter) runner + Raw CLI toggle + mid-thread switching + rate-limit failover banner | Open the Linux Electron app (or web browser), customize your Agent's Name/Avatar/Personality, chat seamlessly across `pi` & your subscription CLIs, and toggle Split / Maximize Left / Maximize Right + Floating Agent. |
| **M2 — Non-Blocking Async Jobs, Memory & Auto-Topics** | • Persistent SQLite Async Job Queue + smart auto-offload (<2s non-blocking Front-Desk)<br>• Ephemeral Subagent Pool (Peek / Steer / Pause / Kill, `Needs Input`, `Interrupted` crash recovery, safety caps, Tier-2 Vermilion Approvals)<br>• Infinite Timeline + Read-only Auto-Topic Sidebar + `⌘K` Lookup<br>• Harness-Agnostic Memory MCP + CLI (SQLite FTS5 + `[[wikilink]]` graph + Daytime Compaction + Nightly Sleep Consolidation + Left Shutter Memory Inspector + Skill Review Drawer) | Fire off slow background tasks without ever blocking Chat, approve permissions in `ACTIVITY`, inspect/delete memories in the Left Shutter, and switch runners while keeping 100% shared memory. |
| **M3 — Right App Platform (`Home`, Mini Browser, Custom Apps & MCP)** | • `Home` Courtyard (dense pulse, approvals, proposals, live triggers)<br>• Live Embedded Mini Browser (native Electron `<webview>` + Playwright control + background subagent tab pills + `Take Over`)<br>• Standard MCP Connector Hub + encrypted local secrets vault<br>• Custom Right App Sandbox (`manifest.json` + `App.tsx`, `neevBridge`, esbuild async build job, LRU Keep-Alive, Error Boundary + Git Rollback) + Pin any URL | Browse live websites alongside your agent, plug in Gmail/Stripe/GitHub MCPs, and ask your agent to build & mount a real working custom **Mail App** or **Tracker** on the Right Side. |
| **M4 — 24/7 Proactive Engine & Packaging** | • Heartbeat Reflection Loop (Proactive `Proposals` & self-proposed schedules)<br>• Cron Scheduler + HTTP Webhooks + Filesystem Watchers (`chokidar`)<br>• High-signal native Linux desktop notifications + 1-click Git Sync / Export Backup + Linux desktop packaging & Cloud VPS run script | Leave it running 24/7 on your Linux laptop or cloud VPS — waking up to consolidated memory, morning briefings, quiet Co-Founder Proposals, and live webhook reactions. |

### Intentionally Deferred to v0.2 (Keeping v0.1 Clean & Fast)
* Real-time IMAP Email Watcher *(use Cron/MCP polling in v0.1)*
* Cloud Remote Browser CDP Screencast / WebRTC Streaming *(native Electron webview in v0.1)*
* Automatic Git Worktrees for parallel write jobs *(1 write job + N parallel read/browser jobs in v0.1)*
* `sqlite-vec` Semantic Vector Embeddings + RRF *(FTS5 + `[[wikilink]]` graph in v0.1)*
* Local Whisper Push-to-Talk Voice & Global Linux OS Capture Hotkey
