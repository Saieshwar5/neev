# Neev (नींव) — 24/7 General Personal AI Operating System

> **Your own local-first, provider-agnostic 24/7 Personal AI OS** — customizable for any role (*Personal Assistant, Co-Founder, Coding Partner, Design Partner, Research Partner, or Custom*), bringing together warm BYOS CLI subscriptions (`claude`, `agy`, `codex`) + full-parity `pi-dev` APIs + `\$0`-output `gemini-decision-2`, a 5-layer self-evolving memory & 4-axis archive engine, a pure-LLM non-blocking async task runtime, and an **Agent-First Adaptive Viewport**.

![Neev — Dual-Wing Activity View & Founder Courtyard](designs/renders/01-neev-left-activity-and-courtyard.jpg)

---

## What Is Neev?

**Neev** (*नींव — "Foundation"*) is a **24/7 personal AI companion and operating layer** that runs natively on your Linux machine (via `systemd --user`) and lets you plug any AI brain underneath without losing your memory, workflow, or interface:

* **General Personal AI Agent with 6 Swappable Role Packs:** Switch effortlessly between **Personal Assistant**, **Co-Founder**, **Coding Partner**, **Design Partner**, **Research Partner**, and **Custom Role**. Switching roles swaps *only* `ROLE.md` and role behavior — your `USER.md`, `MEMORY.md`, `LESSONS.md`, and single chronological chat archive stay 100% unified.
* **Warm Native Subscriptions + Full-Parity API Mode (Zero Lock-In):** Runs persistent warm native sessions for **`codex app-server`** (JSON-RPC 2.0), **`claude stream-json`**, and **Antigravity ACP**, plus full-parity **`pi-dev` (`@earendil-works/pi-ai`)** direct API tool loops and **`gemini-decision-2`** (`\$0` output cost for fast closed-ended triage). Includes real native auth probes, mid-flight `authExpired` failover, and `neev auth` CLI / inline UI sign-in.
* **Pure-LLM Non-Blocking Front Desk + Parallel Async Workers:** Send messages naturally anytime — chat never freezes. A lean, warm Front Desk replies like a real human partner (zero robotic templates, zero leaked internal task numbers) and spins up parallel background Worker tasks with native Neev MCP tool injection, live `chat_progress` updates, and **Proactive Wake-Up (Draft & Ask)** across Gmail, Calendar, and GitHub.
* **Neev v5 5-Layer Cognitive Context & Memory System:**
  * **Fixed System Kernel (~450 tok) + Swappable Role Pack (`ROLE.md`)**
  * **Hermes-Style Frozen System Prefix Snapshot** per session (preserving provider KV prompt caches)
  * **Curated Memory Cap (6k–10k tok, default `8k`)** across `USER.md`, Role Context, `DECISIONS.md`, `MEMORY.md`, and fairly balanced `knowhow/` notebooks
  * **Model-Aware Dynamic Working Context** (`35%` of active model window, capped at `96k` tokens), auto-compacting asynchronously at `75%` with **OpenClaw Pre-Compaction Memory Flush**, non-droppable **`hardConstraints`**, 7-section structured checkpoints, and **Immutable Episode Sealing**
  * **Ebbinghaus Half-Life Decay** (`short: 10d`, `medium: 45d`, `long: 180d`, `immutable: ∞`), single-touch recall reinforcement, **Write-Time Contradiction Gate** (`NOOP / SUPERSEDE`), bi-temporal `valid_from`, and soft-archived **Cold Archive** with 1-click **Restore** & **`∞` Pin**
  * **Prospective Memory ("Remember-to-Trigger"):** Remembers conditional future intentions (*"Next time we talk about LinkedIn, remind me to update my portfolio"*) and fires proactively in both chat turns and incoming live Gmail/GitHub/Calendar events
  * **Invisible 4-Axis Archive + Local SQLite Entity Graph:** Unified **Reciprocal Rank Fusion (RRF)** across BM25 FTS5, **Local ONNX `all-MiniLM-L6-v2` embeddings** (including **Dialogue Rounds**), **Natural Temporal Query Expansion**, **2-Hop Entity Graph & Dossiers**, **Two-Speed Topic Filing**, **Git-Backed Brain Time-Travel**, transparent **"Memory used"** chat attribution, and a built-in **25-scenario Mini-LongMemEval benchmark (24/25 = 96%)**.
* **Neev v6–v7.2 Autonomous Missions, Universal Triggers & Calm Studio UX:**
  * **Living Autonomous Missions:** 4 archetypes (**Recurring**, **Bounded Follow-Ups (`until_resolved`)**, **Adaptive Strategic Monitors (`strategic_monitor`, `diff_only`)**, and **One-Shot Wake-Ups (`once`)**) with persistent `state_json`, `schedule_runs` ledger, `mission_manage` tool, multi-line `NO_ACTION` silence suppression, and automatic chat/event loop-closure.
  * **Zero-Sub-Tab Automations & Webhooks in Integrations:** Clean manual-only calendar-grade **Routines Builder** (Once / Every N Hours / Daily / Weekly `S M T W T F S` / Monthly 1–28 grid / Agent Decides + Live Next 3 Wake-Ups + full in-place `Edit`), unified **Live Watching** read/toggle list (create new event rules & `$0` MCP watchers naturally via chat `trigger_manage`), compact `🌙 Quiet hours` pill, and **Custom Inbound Webhooks** (`POST /api/webhooks/in/:hookId` with Bearer/Shopify/Stripe/GitHub HMAC verification) tucked cleanly inside **Integrations**.
  * **Human-Readable ActionGate & 8-Type Interactive `Needs Me`:** Native **Gmail MIME multipart attachments** (up to ~18 MB raw / 25 MB Base64), chat-native hybrid choices, **Email Envelope** & Key-Value approval cards (with startup zombie sweep, deduplication, and read-only burst-guard exemption), and **8 rich interactive `Needs Me` card types** with live resume/tool/followup callbacks and Decline-to-Memory learning.
* **Agent-First Adaptive Viewport & Resilient Desktop/Web Shell:** Calm single-chat interface by default while your agent works silently in the background. Opens a **40% Chat / 60% Adaptive Viewport** only when collaborating or handing off login/review, with Electron URL deduplication + LRU/WebGL tab cap (`MAX_LIVE_STAGE_TABS = 6`), crash/restart auto-recovery, seamless non-destructive daemon reconnect, live `webBuildId` refresh banners, and a 6-view **Agent Studio** (`Home`, `Files`, `Memory`, `Automations`, `Integrations`, `Preferences`).
* **Local-First Tools Built In:** **Neev Drive v2** (workspace + mounts + `.xlsx`/`.docx`/`.pptx`/`.pdf` + FTS5 content search), **Shared Raw-CDP Real Chromium Browser** (with 0% CPU idle auto-sleep), **AES-256-GCM Password Vault + Blind Autofill**, **Self-Contained Local Voice Dictation** (`Parakeet TDT v3` / Whisper ONNX + Silero VAD), and **Visual Rich Articles**.

---

## Quick Start

```bash
# Install dependencies & build web UI
pnpm install
pnpm --filter @neev/web build

# CLI-first guided setup & 24/7 daemon launch
neev start           # Detects/sets up AI providers, starts neevd, opens UI
neev doctor          # Verifies Node, providers, auth, Chromium, systemd, models
neev service install # Installs & enables 24/7 systemd --user daemon (neevd.service)
neev status          # Inspects running daemon, memory, clients, tasks & browser state
neev auth status     # Checks real CLI auth status (agy / claude / codex / pi)

# Run full automated test suite (core + daemon)
NEEV_DISABLE_KEYRING=1 pnpm test
```

Default local endpoint: `http://127.0.0.1:4747` (strict localhost binding + Origin protection by default).

---

## Monorepo Architecture

```text
neev/
├── packages/
│   ├── core/      # Shared Zod schemas & TypeScript contracts (roles, memory v5, tasks, events, Living Missions v6, Universal Triggers & 8-Type Needs Me v7)
│   ├── daemon/    # Always-on neevd HTTP/SSE server, CLI (`bin/neev`), warm native runners, Front Desk & Task Engine, v5 Context & Memory, 4-Axis Archive, Living Missions v6, Universal Triggers/Webhooks/$0 MCP Watchers & NeedsMeEngine v7, Neev Drive, MCP Hub, Vault, Voice
│   ├── browser/   # Raw-CDP real Chromium engine, auto-diff AXTree snapshots, cubic-Bézier hands, Co-Design, idle auto-sleep
│   ├── web/       # React 19 + Vite Agent-First Adaptive Viewport, Soft Liquid Glass Studio, Interactive 8-Type NeedsMeCard, RoutinesStudio, IntegrationsStudio (with Webhooks), Chat-Native Choices & Approvals, 3D Companion Avatars
│   ├── desktop/   # Linux Electron desktop shell wired to neevd + CDP/notifications, LRU/WebGL tab cap & crash auto-recovery
│   └── ui-kit/    # Shared Modernist Indian component & token kit for sandboxed custom apps
├── docs/          # Full architecture evolution, specifications, v5–v7 system references & research
├── designs/       # Visual renders & UI references
└── prototypes/    # Early interactive HTML spatial UI prototypes
```

---

## Documentation Map (`docs/`)

### Current Live Architecture & Evolution (v4 → v7.2)
* **[08 — Live Architecture, Context & Memory System (v4/v5) & Design Evolution](docs/08-context-memory-and-architecture-evolution.md)** *(Start Here)* — Complete breakdown of how Neev evolved from v3.5 spec to the live personal AI OS, including the 5-layer Context & Memory architecture, Role Packs, Ebbinghaus decay, Prospective Memory, 2-Hop Entity Graph, Write-Time Contradiction Gate, Temporal RRF, Git Brain Time-Travel, warm transports, CLI/systemd daemon, and API/CLI reference.
* **[09 — Living Autonomous Missions & Self-Scheduling Architecture (v6)](docs/09-living-autonomous-missions-and-self-scheduling.md)** — Deep-dive into the 4 autonomous mission archetypes (`recurring`, `until_resolved`, `strategic_monitor`, `once`), structured `ScheduleIntervalSpec` engine, `$0` NL lifespan parser, persistent `state_json` & `schedule_runs` ledger, `diff_only` silent `NO_ACTION` monitoring, `mission_manage` tool, automatic chat/connector loop-closure, and the manual calendar-grade `RoutinesStudio` UI with in-place `PATCH` editing.
* **[10 — Universal Event Triggers, Inbound Webhooks, \$0 MCP Watchers & 8-Type Interactive `Needs Me` (v7)](docs/10-universal-triggers-webhooks-and-needs-me.md)** — Deep-dive into the 3 universal ingestion pathways (inbox-scoped native connectors, authenticated `POST /api/webhooks/in/:hookId` for Shopify/Stripe/custom systems, and `$0` MCP Delta Watchers), `<untrusted_data>` hardened triggers on `TaskEngine`, `trigger_manage`, and the 8-type interactive `Needs Me` command center with live resume/tool/followup callbacks and Decline-to-Memory learning.
* **[11 — Studio UX Polish, Reliability Hardening & Product Positioning (v7.2)](docs/11-studio-ux-reliability-and-product-positioning.md)** — Native Gmail MIME multipart attachments, chat-native hybrid choices, human-readable Email Envelope approval cards, ActionGate zombie sweep & read-burst exemption, multi-line `NO_ACTION` suppression, zero-sub-tab Automations + Webhooks-in-Integrations, Electron 4.2 GB tab-cap & seamless reconnect resilience, and a clear **Neev vs. OpenClaw vs. Hermes Agent** comparison.

### Foundational Specifications & Design History
* **[01 — Master Specification (Original v3.5 Foundation)](docs/01-master-specification.md)** — Original product thesis, Brain + Local Node (`neev-node`) vision, Modernist Indian palette, and early milestone plan.
* **[02 — Left Wing Design Evolution](docs/02-left-wing-chat-and-activity.md)** — Early `CHAT` vs. `ACTIVITY` boundary that evolved into the single chronological chat + Agent Studio (`Home` / `Needs Me`).
* **[03 — Right Wing & Adaptive Viewport Design](docs/03-right-wing-app-platform.md)** — Sandboxed app runtime (`neevBridge`), shared browser, and maximize concepts that evolved into the Agent-First 40/60 Adaptive Viewport.
* **[04 — Reference Research: OpenClaw vs. Hermes Agent UI Teardown](docs/04-design-evolution-and-research.md)** — UI & architecture study of OpenClaw and Hermes Agent (directly inspiring v4's Pre-Compaction Memory Flush and Frozen Prefix Snapshot).
* **[05 — Future Maker / D2C 3D CAD Vision](docs/05-d2c-and-maker-vision.md)** — Long-term vision for parametric 3D CAD & maker workflows (paired with Tvashter Studio integration).
* **[06 — Reference Reuse & Adopted Engineering Patterns](docs/06-reference-reuse-architecture.md)** — Battle-tested patterns adapted from `ocean-v1`, `perpetual-v1`, and `perpetual` (raw-CDP browser, `Know-How`, `NoteQueue`, `LoopWatch`, `Gate`, durable SQLite jobs).
* **[07 — Right-Wing Custom App Runtime & Self-Updating Apps](docs/07-right-wing-custom-app-runtime.md)** — Sandboxed React/`esbuild` custom apps (`manifest.json` + `sync.ts` + `App.tsx`) with zero-LLM-token background sync.

---

## Status & Next Horizon

* **Shipped & Verified (v7.2 · 94/94 tests passing):** Always-on `systemd --user` daemon + `neev` CLI, CLI/UI setup wizard & auth health/failover, warm native `codex app-server` & `claude stream-json` + Antigravity ACP + `pi-dev` API mode + `gemini-decision-2`, pure-LLM Front Desk + parallel Async Worker Engine, **Neev v5 Context & Memory** (Role Packs, Frozen Prefix Snapshot, Dynamic Working Context, Pre-Compaction Flush, Immutable Episodes, Ebbinghaus Decay + Cold Archive, Prospective Memory, Write-Time Contradiction Gate, Temporal Expansion, Unified RRF + Dialogue-Round Embeddings + 2-Hop Entity Graph, Git Brain Time-Travel, 24/25 Mini-LongMemEval), **Neev v6–v7.2 Autonomous Missions, Universal Triggers & Calm Studio UX** (4 mission archetypes, `IntervalSpec` engine, persistent `state_json` & `schedule_runs`, `mission_manage` & `trigger_manage` tools, multi-line `NO_ACTION` suppression, inbox-scoped Gmail delta sync, Universal Inbound Webhooks in Integrations, `$0` MCP Delta Watchers, 8-type interactive `Needs Me` with live callbacks & Decline-to-Memory learning, native Gmail MIME multipart attachments, chat-native choices & Email Envelope approval cards, ActionGate startup sweep/dedupe & read-burst fix, zero-sub-tab manual `RoutinesStudio` with in-place editing, Electron LRU/WebGL tab cap & crash recovery, seamless Web reconnect & `webBuildId` update banner), Agent-First Adaptive Viewport, Neev Drive v2, Idle-Sleeping Real Chromium Browser + Co-Design + Password Vault, Local ONNX Voice Dictation, and Rich Visual Articles.
* **Next:** Hermes-style self-compiled procedural Playbooks/Skills (`SKILL.md` loop), OpenClaw-style Telegram/WhatsApp mobile companion bridge, Remote Cloud Brain ↔ Local `neev-node` split (Tailscale/WSS + WebRTC streaming), and automatic Git worktrees for parallel coding tasks.
