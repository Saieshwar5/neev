# 06 — Reference Reuse, Brain + Local Node & Adopted Patterns (v3.5 → v4)

> **Status:** Implemented & Extended in Neev v4 — Patterns 1–40 (raw-CDP Chromium, Auto-Diff AXTree, Know-How, High-Trust Consolidation, NoteQueue, LoopWatch, Gate, SQLite WAL jobs, Blind-Fill Vault, etc.) are live in `packages/daemon` and `packages/browser`, and extended in v4 with **Role Packs, Frozen Prefix Snapshots, Dynamic Working Context, Ebbinghaus Decay, 4-Axis Archive, Auto ONNX Vectors, and Warm Native Transports** (see [08 — Neev v4 Architecture & Design Evolution](08-context-memory-and-architecture-evolution.md)).  
> **Sources Analyzed:** `Saieshwar5/ocean-v1` (primary browser, memory, automation & safety reference), `Saieshwar5/perpetual-v1` (sandbox, UI quartet, cache-friendly context & replay reference), and `Saieshwar5/perpetual` (Go controller durable SQLite jobs, leases & event-invalidation architecture), plus the **Brain (`neevd`) + Local Machine Node (`neev-node`)** hybrid topology.

Rather than inventing fragile new machinery from scratch, **Neev** adopts **20 battle-tested engineering patterns** directly proven across your previous repositories. Every pattern below solves a real production failure mode already observed and measured in live sessions.

---

## Summary of Reference Repositories

| Reference Repo | What We Reuse & Learn From It |
| :--- | :--- |
| **`Saieshwar5/ocean-v1`** | Complete raw-CDP dual-engine shared browser (`packages/browser/`), live user takeover/handoff, viewport auto-diff snapshots, role/name `.routine` files, unified Browser Control + subdomain-walking rules, `Know-How` Markdown notebooks, evidence-backed nightly user profile, `NoteQueue` mid-turn steering, `LoopWatch` runaway detector, zero-LLM habit detection, `Gate` + 20-action burst cap, standing grants + Prepare Mode, and zero-LLM OS-keyring Password Vault. |
| **`Saieshwar5/perpetual-v1`** | Linux `bwrap` command sandbox, write-only `0600` credential store, typed App Quartet declarative UI blocks (`rows`, `fields`, `form`, `confirm`), prompt-cache-breakpoint context layout (`context.ts`), process-group job leashes (`jobs.ts`), hardened Electron packaging, and offline replay test harness. |
| **`Saieshwar5/perpetual` (Go)** | SQLite-owned durable job queues, worker leases & crash reconciliation (`jobs.go`, `recovery.go`), and thin SSE/WS event-invalidation notices backed by authoritative SQLite reload (`events.go`). |

---

## The 20 Adopted Patterns

### A. Shared Browser & Right-Wing Power (Replaces `<webview>` + Playwright)

#### 1. Dual-Engine Raw-CDP Browser with Real Chromium as Default
* **Source:** `ocean-v1` → `packages/browser/src/driver.ts`, `chromium/chromium.ts`, `chromium/device.ts`, `controller/src/browser/engine.ts`
* **Why:** Google rejects sign-in inside Electron's embedder regardless of user-agent spoofing, whereas launching the system's real Chromium directly (bypassing distro wrapper flags like `~/.config/chromium-flags.conf`) passes real Google Sign-In cleanly with a reduced Chrome UA + `Sec-CH-UA` headers.
* **How Neev Uses It:**
  * Neev ships a dedicated **`packages/browser/`** package speaking pure Chrome DevTools Protocol (`CdpLike` + 8-method `PageSide`) with **zero Playwright/Puppeteer overhead**.
  * **`chromium` (default)** runs directly inside `neevd` (plain Node, isolated profile at `~/neev/browser-profile/`), streams live frames to the Right-Wing Mini Browser viewport, and forwards user mouse/keyboard/scroll events back (`hands`).
  * **Bonus unlock:** Neev's Right-Side Mini Browser now works identically in **both Electron Desktop AND headless Linux Server Web Mode** starting in **v0.1** (no longer deferred to v0.2!).

#### 2. Auto-Diff Viewport Snapshots + The "Smart Ladder"
* **Source:** `ocean-v1` → `packages/browser/src/read/snapshot.ts`, `driver.ts`, `skills/browser/SKILL.md`
* **Why:** Full accessibility trees burn ~4,800 tokens per step, and forcing a separate snapshot after every click doubles round-trips.
* **How Neev Uses It:**
  * Combine the a11y tree + `DOMSnapshot.captureSnapshot` (~7ms) to return **viewport-first readings**, detect clickable `<div>` icon buttons and unnamed `contenteditable` boxes, and assign persistent cross-frame refs (`session:backendNodeId`).
  * Every acting verb (`click`, `type`, `fill`, `select`, `dismiss`, `scroll`) automatically replies with `what changed: + / - / ~` (and attaches a screenshot *only* when nothing visibly changed or an overlay blocked the click).
  * Teach Neev the exact **Smart Ladder**: **Saved Routine → CLI/MCP → URL query/filter → Page's own JSON (`network` + isolated-world `fetch`) → Structured `extract` → Form/DOM click → Marked screenshot (`--marks`/`--zoom`)**.
  * Automatically trap `alert()`/`confirm()`/`prompt()` (defaulting to **dismiss**), intercept `will-download` into the workspace with a byte quota so native OS dialogs never freeze the renderer, and block `file://` URLs.

#### 3. Plain-Text, Role-Based Browser Routines (`.routine` files)
* **Source:** `ocean-v1` → `packages/controller/src/browser/routine.ts`
* **Why:** CSS selectors rot on minor class renames, and coordinate recordings break on window resize.
* **How Neev Uses It:**
  * Store repeatable business workflows (monthly GST/Shopify invoice exports, vendor portals, logistics lookups) in `~/neev/routines/<name>.routine` as human-editable plain-text steps referencing **role + accessible name** + `expect` assertions (`click button "Apply" expect download`).
  * Every routine step still executes through Neev's human-paced hands and safety `Gate` (routines can never smuggle unguarded payments or deletes).

#### 4. Unified "Browser Control" Panel with Subdomain-Walking Rules & Adaptive Pacing
* **Source:** `ocean-v1` → `packages/controller/src/browser/control.ts`, `profiles.ts`, `packages/browser/src/act/input.ts`
* **Why:** Splitting "History" and "Permissions" forces users to look up sites twice, and exact-origin blocks silently fail on banking/auth subdomains (`hdfcbank.com` vs `netbanking.hdfcbank.com`).
* **How Neev Uses It:**
  * One **Browser Control** view (accessible from Right Shutter / Browser bar) combines: active tabs (`Watching` / `You're in control` / `Needs you` / `Private`), visited sites, submitted forms, per-site rules (`act` / `read` / `ask` / `never`), and per-site pace (`brisk` / `normal` / `careful`).
  * Rules walk **up by whole DNS labels** (`netbanking.hdfcbank.com` inherits `hdfcbank.com`), and any site that raises a bot challenge automatically drops to `careful` with cubic-Bézier Fitts's-law cursor movement and keystroke read-back.

---

### B. Memory & Procedural Knowledge

#### 5. Split Procedural "Know-How Notebooks" from Declarative Facts
* **Source:** `ocean-v1` → `packages/controller/src/memory/knowhow.ts`
* **Why:** Facts-only DB memory fails to capture multi-step quirks, API tips, and workarounds—causing the agent to hit the same bug twice.
* **How Neev Uses It:**
  * Add `~/neev/knowhow/` (`rules.md`, `apis.md`, `pitfalls.md`, `playbook.md`, `sites/<domain>.md`, `scripts/`) alongside `COMPANY.md`, `DECISIONS.md`, and `MEMORY.md`.
  * The agent reads these Markdown files directly and writes *only* via a gated `knowhow` command that enforces 300-char single-line entries, secret redaction, deduplication, prompt-injection filtering, and `‹id · date · source · verified›` provenance stamps.

#### 6. High-Trust-Only Nightly Consolidation (Prompt-Injection Immune)
* **Source:** `ocean-v1` → `packages/controller/src/memory/profile.ts`
* **Why:** Feeding untrusted web page text or raw tool output into nightly profile consolidation lets prompt injection on a website permanently poison user memory.
* **How Neev Uses It:**
  * Neev's **Nightly Sleep Consolidation** profile pass reads *only* your own messages across the day plus **declined approvals, corrections, and undos** (the highest-trust signal).
  * Every synthesized profile line must cite specific source message turns, and lines manually written or pinned by the founder are strictly immutable to the nightly job.

#### 7. Fixed-Section Founder Profile Including `Your Voice` & `Details for Forms`
* **Source:** `ocean-v1` → `packages/controller/src/memory/profile.ts`
* **Why:** Unstructured profiles drift into vague essays, and agents repeatedly stall or hallucinate when filling real business forms.
* **How Neev Uses It:**
  * Maintain `~/neev/PROFILE.md` with fixed, non-drifting sections: `about you`, `how you want answers`, `your voice` (for emails/DMs in your natural style), `standing constraints`, `tools and accounts`, `rhythms`, and `details for forms` (phone, shipping/billing address, GSTIN, company boilerplate).

#### 8. Pinned `turn note` Scratchpad Above Context Trimming
* **Source:** `ocean-v1` → `skills/browser/SKILL.md`, `turn/trim.ts`
* **Why:** During 30-step research or operational runs, older tool outputs shrink during daytime compaction and the agent forgets completed sub-steps.
* **How Neev Uses It:**
  * Provide a single pinned per-job/per-turn scratchpad (`turn note "goal · done · left · answers"`) that is exempt from context trimming and compaction.

---

### C. Agent Loop Reliability & Proactivity

#### 9. Mid-Turn Steering Without Aborting (`NoteQueue`)
* **Source:** `ocean-v1` → `packages/controller/src/turn/notes.ts`
* **Why:** Clicking Stop when an agent drifts throws away minutes of work and forces you to restate the entire task.
* **How Neev Uses It:**
  * Sending a short message while an interactive turn or job is mid-flight drops into a bounded `NoteQueue` and injects cleanly into the next tool result boundary as a founder steering note—zero abort required.

#### 10. Streaming Runaway-Loop Detector (`LoopWatch`)
* **Source:** `ocean-v1` → `packages/controller/src/turn/runaway.ts`
* **Why:** Models occasionally enter a repetitive generation loop for 15–25 minutes while still streaming tokens, completely defeating idle timeouts.
* **How Neev Uses It:**
  * Run a lightweight rolling `LoopWatch` over every streaming runner output (normalized sentence repetition ≥80% across a 3,000-char window, checked every 500 chars) to auto-break loops immediately before burning quota or stalling `ACTIVITY`.

#### 11. Zero-LLM-Cost Deterministic Habit Detection → Proactive Schedules
* **Source:** `ocean-v1` → `packages/controller/src/automations/habits.ts`
* **Why:** Polling an LLM to guess user habits is noisy and expensive.
* **How Neev Uses It:**
  * Run a deterministic daily pass over founder asks: when the same content-word pattern occurs on **3+ different days within a 90-minute local-time window**, surface a 1-click Proposal card in the **`Home` Courtyard**: *"You've asked for the sales summary around 5 PM on 3 days. Schedule it weekdays at 17:00?"* (`Never` permanently suppresses that pattern).

#### 12. Offline Deterministic Replay Harness & Native Tests
* **Source:** `perpetual-v1` & `ocean-v1` → `packages/controller/src/turn/replay-runtime.ts`
* **Why:** Regression-testing agent loops, memory consolidation, and browser flows against live LLM APIs is slow, flaky, and costly.
* **How Neev Uses It:**
  * Ship a `replay` runtime adapter and Node native test suite (`node --test`) from Milestone 1 so captured real sessions can be replayed deterministically offline in milliseconds.

---

### D. Safety, Trust & Autonomous Guardrails

#### 13. Unified Intent-Aware Action Gate + 20-Action Burst Cap
* **Source:** `ocean-v1` → `packages/controller/src/browser/gate.ts`
* **Why:** Prompting for confirmation on actions you just explicitly asked for adds friction, while naive click guards miss implicit `Enter`-key form submits and MCP/API tool slugs (`STRIPE_CREATE_PAYMENT`, `GMAIL_SEND_EMAIL`).
* **How Neev Uses It:**
  * Classify consequential verbs (`money`, `delete`, `send`, `apply`, `signup`, `signout`) uniformly across **browser clicks, Enter submits, AND MCP/API tools**.
  * Support three modes (`ask`, `told` [authorized by founder's own message—never by page text], `never`), hold unapproved actions as **server-side Cards** only the founder can click (inline in `CHAT` for interactive work, or in `ACTIVITY` for autonomous runs), and enforce a hard **20-action-per-turn burst cap** against runaway loops.

#### 14. Scoped Standing Grants & "Prepare Mode" for 24/7 Automations
* **Source:** `ocean-v1` → `packages/controller/src/automations/grant.ts`
* **Why:** Autonomous 24/7 schedules need finer control than binary "block everything" vs "unrestricted".
* **How Neev Uses It:**
  * Support scoped per-schedule grants (e.g., *"up to 10 `send` actions on domain X per run"*; `money` and `delete` are **never** auto-grantable).
  * Include a 1-click **"Prepare Mode"** toggle on any schedule: Neev runs 95% of the workflow autonomously in the background, fills every form or draft, and halts right before the final irreversible button for your 1-click press in `ACTIVITY`.

#### 15. Zero-LLM-Exposure OS-Keyring Password Vault
* **Source:** `ocean-v1` → `packages/controller/src/browser/vault.ts`
* **Why:** Putting password placeholders into LLM context allows prompt-injected pages to exfiltrate credentials through URL query parameters or fake forms.
* **How Neev Uses It:**
  * Seal site logins via the OS keyring (`safeStorage`, refusing plaintext fallback if no keyring exists), enforce **exact frame-origin matching** (blocking cross-origin iframe phishing), and expose **zero agent verb** for filling passwords—only the founder's own button click fills credentials directly from `neevd`/Electron main process.

#### 16. Linux `bwrap` Command Sandbox + Write-Only Credential Store
* **Source:** `perpetual-v1` & `ocean-v1` → `connect/credentials.ts`
* **Why:** Autonomous 24/7 shell commands and subagents must never be able to casually read `~/.ssh`, `~/.env`, or raw provider keys.
* **How Neev Uses It:**
  * Run agent shell commands and subagents inside Linux **`bwrap`** namespaces with explicit read-only / workspace mounts.
  * Keep API and connector keys in a write-only `0600` credential store injected only into the exact tool process authorized to use them.

---

### E. Daemon, Execution & Custom App Architecture

#### 17. SQLite-Owned Durable Jobs, Leases & Crash Reconciliation
* **Source:** `perpetual` (Go) → `internal/workspace/jobs.go`, `recovery.go` + `perpetual-v1` → `jobs.ts`
* **Why:** External brokers (Redis/BullMQ/Celery) add operational fragility to a single-user local/VPS daemon.
* **How Neev Uses It:**
  * Own durable job queues, worker leases, per-step checkpoints, and Linux process-group PIDs directly inside `index.sqlite` (`WAL` mode). On startup after any crash or reboot, `neevd` reconciles orphaned leases, reaps zombie process groups, and offers clean `Interrupted` resume cards.

#### 18. Thin Event-Invalidation Stream + Authoritative SQLite Reload
* **Source:** `perpetual` (Go) → `internal/webapp/events.go`
* **Why:** Complex incremental client-side state patching over WebSockets drifts out of sync across laptop sleep/wake, reconnects, and simultaneous Desktop + Web tabs.
* **How Neev Uses It:**
  * Keep SQLite authoritative; broadcast lightweight invalidation events over SSE/WS (`run_changed`, `job_changed`, `tab_changed`, `approval_changed`) so any connected client re-fetches exact ground truth cleanly (while still streaming live LLM text tokens smoothly).

#### 19. Typed "App Quartet" Primitives Before Full Custom Apps
* **Source:** `perpetual-v1` (`rows`, `fields`, `form`, `confirm` + `OutputAccumulator`)
* **Why:** Generating a full React/HTML app from scratch for every quick operational view is slow and error-prone.
* **How Neev Uses It:**
  * Give Neev's Right Wing a fast **Tier-1 Declarative Quartet** (`rows`, `fields`, `form`, `confirm`) pre-styled in our Modernist Indian `packages/ui-kit`, alongside **Tier-2 Full Sandboxed Custom Apps** (`<iframe sandbox="allow-scripts">` + `neevBridge`)—so 80% of daily tables, trackers, and review dashboards render instantaneously with zero JS breakage.

#### 20. Prompt-Cache-Breakpoint Layout + Measured Self-Healing Feedback
* **Source:** `perpetual-v1` (`context.ts`) & `ocean-v1` (`turn/notes.ts`, `skills/browser/SKILL.md`)
* **Why:** Putting dynamic timestamps or live state at the top of prompts invalidates KV prompt caching on every turn (multiplying 24/7 token spend), and vague feedback (*"too long"*) fails to guide models compared to concrete measurements.
* **How Neev Uses It:**
  * Lay out every runner prompt with **immutable prefix first** (Identity + Skills + Know-How + Profile → **cache breakpoint**) and dynamic timeline/state last.
  * Pair Neev's **API/CLI-First Ladder** (`gh`, `gws`, MCP before launching a browser tab) with **measured diagnostics** (exact viewport dimensions, exact read-back mismatches, exact HTTP status/shape) so Neev self-corrects on the very next step.

---

## Final Target Topology: 1 Authoritative Brain (`neevd`) + Pluggable Local Machine Node (`neev-node`)

To eliminate datacenter IP bot detection (Cloudflare, Google Sign-In, LinkedIn, Indian banking/e-commerce portals) **without** sacrificing 24/7 cloud availability or remote control of graphics-heavy local software (3D CAD, Blender, WebGL studios), Neev separates **Brain** from **Local Capabilities** behind one async `NodeTransport` seam:

```text
          ┌────────────────────────────────────────────────────┐
          │       AUTHORITATIVE BRAIN (neevd · 24/7 Always-On) │
          │  • Canonical SQLite Timeline, Memory, Auto-Topics  │
          │  • Cron, Webhooks, Heartbeat, Habit Detection      │
          │  • API / MCP Tools (Gmail, Stripe, Shopify, GitHub)│
          │  • Cloud API Runner (pi / OpenRouter) & Web UI     │
          └─────────────────────────▲──────────────────────────┘
                                    │
            In-Process (v0.1 Local) │ Outbound Encrypted WSS / Tailscale (v0.2 Cloud)
                                    │
          ┌─────────────────────────▼──────────────────────────┐
          │       LOCAL MACHINE NODE (neev-node · Your Machine)│
          │  • Real Chromium Browser (Residential IP + Vault)  │
          │  • GPU / Heavy Apps (CAD, Blender, WebGL → Stream) │
          │  • Local Files, Git Repos & `bwrap` Sandbox        │
          │  • Local BYOS CLIs (`claude`, `agy`, `codex`)      │
          │  + Desktop App UI + Git/WAL Local Mirror           │
          └────────────────────────────────────────────────────┘
```

* **Zero Multi-Master Sync Bugs:** There is always **one** active authoritative Brain owning writes and cron schedules (never two competing schedulers). When running in Cloud mode, the Desktop App executes heavy/sensitive workloads locally via `neev-node`, keeps `~/neev/` Git-synced, and maintains a warm read-only SQLite WAL mirror.
* **Zero Rewrite Between v0.1 and v0.2:** In **v0.1**, `neevd` and `neev-node` run together in one local process on your laptop (accessible remotely via `tailscale serve --bg 4747`). In **v0.2+**, moving `neevd` to a Cloud VPS only swaps `NodeTransport` from in-process to outbound encrypted WSS/Tailscale.

---

## Additional 20 Adopted System & Product Upgrades (v3.5)

### Built Directly Into v0.1 (16 High-Leverage, Low-Bloat Additions)

| # | Pattern | Milestone | What It Delivers |
| :--- | :--- | :--- | :--- |
| **21** | **Capability-Tagged `NodeTransport` Seam** | M1 | Async interface tagging capabilities (`anywhere` vs `local-node-only`: `browser`, `gpu`, `cad`, `byos-*`, `home-ip`) so multi-node & Cloud Brain drop in with zero rewrite. |
| **22** | **3-Slot Automatic Model Tiering (`fast` / `balanced` / `deep`)** | M1 | Routes background chores (topic naming, compaction, webhook triage) to ultra-cheap fast models while saving flagship subscriptions for real thinking. |
| **23** | **`neevd --safe-mode` Recovery Boot Flag** | M1 | Boots Chat + Memory + Logs with all autonomous Cron/Webhooks/Watchers and Custom Apps paused for 10-second recovery from any bad config. |
| **24** | **Strict `<untrusted_data>` Prompt-Injection Quarantine** | M1 | Wraps all external content (emails, web pages, PDFs, webhooks) in an explicit untrusted envelope that can never invoke tools, widen permissions, or mutate memory. |
| **25** | **Global "Red Button" Autonomous Kill Switch** | M1 | Single atomic DB flag + UI toggle/hotkey freezing all autonomous triggers & background workers immediately while keeping interactive `CHAT` 100% live. |
| **26** | **Per-Job Hard Budgets (Steps + Wall-Clock + Spend)** | M2 | Default caps (e.g., 30 steps · 15m · \$0.50) on every Async Job/Subagent pausing cleanly with a `Continue +20 steps` button instead of runaway spend. |
| **27** | **1-Click Cross-Runner "Second Opinion"** | M2 | Optional button on high-stakes strategy/legal/architecture replies spawning an ephemeral subagent on a *different* model/CLI to show only where they disagree. |
| **28** | **Universal "Deliverables" Index** | M2 | Auto-indexes every file Neev creates, downloads, or exports into a filterable Deliverables shelf searchable in `⌘K` and previewable directly on the Right. |
| **29** | **Unified Outbound Audit Log ("What Left My Machine?")** | M2 | Single immutable SQLite log recording every outbound side effect across browser, email, webhooks, file uploads, and API mutations. |
| **30** | **Superhuman-Style Keyboard Triage in `ACTIVITY`** | M2 | Fast keyboard triage (`J`/`K` navigate, `A` approve, `D` dismiss, `E` edit/steer) to clear overnight autonomous queues in 10 seconds. |
| **31** | **Live Reactive `window.neevBridge.subscribe`** | M3 | Push-based reactive updates powered by `neevd`'s invalidation stream so Custom Right Apps update in <50ms whenever Chat/Agent mutates data. |
| **32** | **Agent-Queryable Per-App SQLite Store (`neevBridge.db`)** | M3 | Namespaced SQLite tables per Custom Right App (`app_<id>`) queryable by both the Right App AND your AI agent in Chat. |
| **33** | **Zero-Downtime "Shadow Preview" for Custom App Edits** | M3 | Compiles AI edits to a working Custom App in a shadow slot, checks for zero console errors, shows `live ↔ preview` toggle, and swaps atomically with Git rollback. |
| **34** | **Built-In Universal Artifact Viewer in Right Wing** | M3 | Native Modernist-Indian preview for PDFs, CSV/Excel tables, Markdown, code diffs, images, and JSON right inside the Right Wing (`.stl`/`.glb` in v0.2/v0.3). |
| **35** | **"Shadow / Dry-Run Mode" for New Automations** | M4 | Toggle on new Cron/Webhook rules to run full reasoning & drafts while logging exact intended side effects without executing until promoted live. |
| **36** | **Automated Encrypted Off-Box Backups (`sqlite3 .backup` + `age`)** | M4 | Nightly consistent encrypted snapshot of `index.sqlite`, Markdown memory, Know-How, Custom Apps, and Routines synced to private Git/S3/R2 for 1-command restore. |

### Staged Cleanly for v0.2 (Cloud Brain + Remote `neev-node` Rollout)

| # | Pattern | Why v0.2 (Powered by M1's `NodeTransport` Seam) |
| :--- | :--- | :--- |
| **37** | **Adaptive Bandwidth Streamer (Change-Only Frames ↔ 60fps WebRTC)** | Streams 2–5 fps WebP/JPEG keyframes while watching and shifts seamlessly to low-latency WebRTC H.264/AV1 when you click Take Over or orbit remote 3D CAD/Blender. |
| **38** | **"Wake-on-Return" TTL Queue for Offline Local Jobs** | Stamps `local-node-only` jobs with a `valid_for` TTL so missed jobs run on laptop wake if still fresh, or expire cleanly with an `ACTIVITY` summary. |
| **39** | **Zero-Config Node Pairing (60s Signed Claim Token / QR + Ed25519/mTLS)** | `neev node pair` links any laptop, home mini-PC, or GPU box to Cloud `neevd` over outbound WSS with zero firewall/nginx setup. |
| **40** | **Local Node Defense-in-Depth Policy (`~/.config/neev-node/policy.json`)** | Ensures even a compromised Cloud VPS can never bypass your laptop's own allowed folders, blocked banking domains, or mandatory local confirmation for `money`/`delete`/shell. |

---

## Milestone Integration Map

| Milestone | Adopted Patterns Built In |
| :--- | :--- |
| **M1 — Foundation, UI Shell & Hybrid Runners** | `#9 NoteQueue` steering, `#10 LoopWatch` detector, `#12 Replay` harness, `#16 bwrap` + write-only secrets, `#18` thin invalidation stream + SQLite truth, `#20` cache-breakpoint layout, `#21` capability-tagged `NodeTransport` seam, `#22` 3-slot model tiering, `#23 --safe-mode`, `#24 <untrusted_data>` quarantine, `#25` Red Button autonomous kill switch. |
| **M2 — Async Jobs, Memory & Auto-Topics** | `#5 Know-How` notebooks, `#6` high-trust nightly profile, `#7` fixed profile (`Your Voice`, `Details for Forms`), `#8` pinned `turn note`, `#13` unified `Gate` + 20-action burst cap, `#17` SQLite durable jobs/leases, `#26` per-job budgets, `#27` Cross-Runner Second Opinion, `#28` Deliverables index, `#29` Outbound Audit Log, `#30` `ACTIVITY` keyboard triage. |
| **M3 — Right App Platform (`Home`, Shared Browser & Apps)** | `#1` dual-engine raw-CDP `chromium` default, `#2` auto-diff snapshots + Smart Ladder, `#3` role/name `.routine` files, `#4` unified Browser Control + subdomain rules + Bézier hands, `#15` OS-keyring Vault, `#19` App Quartet + sandboxed Custom Apps, `#31 neevBridge.subscribe`, `#32 neevBridge.db`, `#33` Shadow Preview edits, `#34` Universal Artifact Viewer. |
| **M4 — 24/7 Proactive Engine & Packaging** | `#11` zero-LLM Habit Detection, `#14` scoped standing grants + **Prepare Mode**, `#35` Shadow/Dry-Run automation mode, `#36` automated encrypted `age` backups, circuit breakers & Tailscale-ready packaging. |
| **v0.2 — Cloud Brain + Remote `neev-node` & Vectors** | `#37` Adaptive WebRTC/frame streamer (remote Browser + native CAD/GPU), `#38` Wake-on-Return TTL queue, `#39` 60s QR/token node pairing, `#40` local `neev-node/policy.json` defense-in-depth, `sqlite-vec` vectors, Git worktrees, IMAP watcher & Whisper voice. |
