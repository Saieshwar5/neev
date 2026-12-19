# 08 — Neev v4–v7: Live Architecture, Context & Memory System, and Design Evolution

> **Status:** Live Implemented Architecture (`v4 → v7` — `packages/core`, `packages/daemon`, `packages/browser`, `packages/web`, `packages/desktop`, `packages/ui-kit`)  
> **Scope:** Documents how Neev evolved from the original v3.5 specification ([01 — Master Specification](01-master-specification.md)) through real daily usage into a **general-purpose, 24/7 Personal AI Operating System** with swappable Role Packs, warm native provider transports, an Agent-First Adaptive Viewport, a 5-layer v5 Context & Memory engine, v6 Living Autonomous Missions ([09 — Living Autonomous Missions](09-living-autonomous-missions-and-self-scheduling.md)), and v7 Universal Event Triggers + 8-Type Interactive `Needs Me` ([10 — Universal Triggers & Needs Me](10-universal-triggers-webhooks-and-needs-me.md)).

---

## 1. How Neev's Architecture & Design Evolved (v3.5 Spec → v4 Live System)

Real day-to-day testing exposed friction points that looked clean on paper in v3.5 but broke down during genuine multi-hour daily work. Below is every major architectural pivot and **why** we made it:

| Area | Original v3.5 Design | Live v4 Architecture | Why It Evolved |
| :--- | :--- | :--- | :--- |
| **Product Scope & Identity** | Hardcoded for a *"Solo-Company Co-Founder"* (`IDENTITY.md`, `PROFILE.md`, `COMPANY.md`) | **General Personal AI Agent** with **6 Swappable Role Packs** (`Personal Assistant`, `Co-Founder`, `Coding Partner`, `Design Partner`, `Research Partner`, `Custom Role`) + fixed ~450-token **System Kernel** + shared neutral `USER.md` | One person wears multiple hats across life, engineering, design, research, and business. Swapping *only* `ROLE.md` while sharing one `USER.md`, `MEMORY.md`, `LESSONS.md`, and single chat archive keeps the agent deeply personal without creating siloed bots. |
| **Main Layout & Viewport** | Permanent 4-column split (`Far-Left Sidebar` + `Left Wing CHAT/ACTIVITY` + `Center Spine` + `Right Wing`) with Top Shutters | **Agent-First Adaptive Viewport:** Calm full-focus single chat by default; agent works **silently in the background**; opens a **40% Chat / 60% Adaptive Viewport** (browser, document viewer, image/CAD studio, custom app, or visual article) **only when presenting work or asking for human takeover**, while the companion floats smoothly at the top of chat as a **Floating Companion Pill** | Users shouldn't be forced to watch raw browser automation or juggle permanent chrome. An agent-first OS hides mechanics during autonomous work and surfaces the exact right viewport only for collaboration, review, or sign-in. |
| **Agent Control Center** | Top Shutters (`Alt+1` / `Alt+2`) + raw MCP Gateway panel | **Soft Liquid Glass Agent Studio Modal** (`Home`, `Files`, `Memory`, `Automations`, `Integrations`, `Preferences`) with clean **IntegrationsStudio** (compact grid + 1-click official connectors) and **Preferences** horizontal pills (`Role & Avatar`, `AI Brain`, `Voice`, `Safety`) | Top shutters and raw JSON-style MCP panels became cluttered as capabilities grew. Organizing into 6 calm Studio views with collapsible technical disclosures keeps daily use effortless while retaining full power-user control. |
| **Chat & Async Execution** | Request/response chat + deterministic status/route templates (`Task #3 started...`) | **Pure-LLM Non-Blocking Front Desk + Parallel Async Worker Engine:** Every reply is a genuine, warm, natural LLM response; zero internal task IDs leaked in prose; real-time `chat_progress` milestones when helpful; **Visual Articles** (rich HTML/SVG/table pop-out reader with PDF export) for deep explanations; **Proactive Wake-Up (Draft & Ask)** coalescing Gmail/Calendar/GitHub signals | Deterministic templates felt robotic and leaking internal backend task numbers broke conversational immersion. Separating instant pure-LLM Front Desk routing from parallel background tool-using Workers makes chat feel like texting a smart partner. |
| **Provider Transports** | Spawn-per-turn CLI subprocesses (`claude`, `agy`, `codex`) + `pi` OpenRouter | **Warm Persistent Native Transports + Full-Parity API Mode:** Persistent `codex app-server` (JSON-RPC 2.0, ~1s warm follow-ups), persistent bidirectional `claude stream-json`, Antigravity ACP, native Neev MCP tool injection into workers, full-parity `@earendil-works/pi-ai` agentic tool loop, and optional **`gemini-decision-2` (\$0 output)** decision model | Spawning a fresh CLI process on every turn added multi-second cold-start latency. Persistent native wire protocols keep sessions warm, hit KV prompt caches, and let subscription CLIs and direct API keys run at full parity. |
| **Daemon, Onboarding & Auth** | Manual `pnpm dev` process + basic config file | **True 24/7 `systemd --user` Service (`neevd.service`) + CLI-First Setup & Auth Health:** `neev start`, `neev setup`, `neev doctor`, `neev auth status\|login\|switch`, `neev restart`, real native CLI auth probes (`agy login --status`, `codex login status`, `claude auth status`), mid-flight `authExpired` auto-failover + deduplicated Needs Me reconnect card, inline AI Brain sign-in/install UI, wake recovery, and idle Chromium auto-sleep (0% CPU at rest) | A real personal AI agent must stay alive 24/7 without a terminal window open, handle expired CLI logins gracefully without losing work, and consume near-zero idle CPU/battery on a laptop. |
| **Context & Memory** | Flat `MEMORY.md` + fixed truncation + basic FTS5 + manual vector opt-in | **Neev v4 5-Layer Context & Memory Engine:** Hermes-style **Frozen Prefix Snapshot**, model-aware **Dynamic Working Context** (`35%` of window, capped at `96k`), **OpenClaw Pre-Compaction Memory Flush** + **Immutable Episode Sealing**, **Ebbinghaus Half-Life Decay** (`10d/45d/180d/∞`) + recall reinforcement + **Cold Archive** (1-click Restore & `∞` Pin), **Invisible 4-Axis Archive** (`Topic`, `Entity`, `Date`, `Hybrid FTS5 + Vector`) with **Two-Speed Filing** + **Semantic Topic-Shift Splitting** + **Auto Local ONNX MiniLM Embeddings** + sub-30ms **Past-Reference Pre-Recall** | Eliminates summary drift, protects LLM KV prompt caches, prevents memory bloat with a configurable `6k–10k` curated cap (default `8k`), keeps tool traces out of Working Context, and makes months of single-stream chat instantly searchable. |
| **Autonomy, Triggers & `Needs Me`** | Basic forever-crons + 4 hardcoded trigger sources on legacy `jobs` + flat 2-button dead-end `Needs Me` cards | **v6 Living Autonomous Missions + v7 Universal Triggers & 8-Type `Needs Me`:** 4 mission archetypes (`recurring`, `until_resolved`, `strategic_monitor`, `once`) with `state_json`, `schedule_runs`, `diff_only` `NO_ACTION` silence, auto loop-closure & Visual Builder; plus Universal Inbound Webhooks (`/api/webhooks/in/:hookId`), `$0` MCP Delta Watchers, `<untrusted_data>` hardened triggers on `TaskEngine`, and **8 interactive `Needs Me` types** with live `resume_task` / `spawn_followup` / `invoke_tool` callbacks | Running a real company requires bounded follow-ups, adaptive diff-only monitors, event triggers from future MCPs/custom systems, and human-in-the-loop cards that actually execute approved drafts, feed answers back to paused workers, and learn from rejections. |
| **Files, Voice & Safety** | Basic file folder + planned Whisper voice | **Neev Drive v2** (workspace + read-only/read-write mounts, native `.xlsx`/`.docx`/`.pptx`/`.pdf` parsing, FTS5 content search, smart in-chat file/document link opening directly in Adaptive Viewport), **Self-Contained Local Voice Engine** (`Parakeet TDT v3` / Whisper ONNX + cached Silero VAD — voice sent natively and transcribed in backend), **AES-256-GCM Password Vault + 3-Tier Blind Autofill**, and hardened localhost origin/path security | Documents and voice are first-class inputs in daily work. Native backend voice avoids brittle OS dictation tools, and smart viewport document opening fixes broken external-browser clicks for CSV/PDF/Markdown/HTML files. |

---

## 2. The Neev v4 5-Layer Context & Memory Architecture

```mermaid
flowchart TD
    subgraph FROZEN["FROZEN SYSTEM PREFIX (KV-Cache Stable per Session)"]
        L1["1. Fixed System Kernel (~450 tok) — Truthfulness, untrusted_data boundary, safety, archive discipline"]
        L2["2. Swappable Role Pack (ROLE.md) — Personal, Co-Founder, Coding, Design, Research, or Custom"]
        L3["3. Curated Memory (6k–10k tok, default 8k) — USER.md (20%) + Role Context (20%) + MEMORY.md (42%) + LESSONS.md (18%)"]
        L4A["4a. Rolling Compaction Checkpoint — Structured 6-section summary linked to fromSeq..toSeq"]
        L1 --> L2 --> L3 --> L4A
    end

    BP["=== HARD KV-CACHE BREAKPOINT ==="]

    subgraph DYNAMIC["DYNAMIC PER-TURN CONTEXT"]
        L4B["4b. Working Context — Clean verbatim User/Agent turns (35% of model window, max 96k)"]
        PRE["Per-Turn Recalled Hints — Hybrid facts/episodes/lessons + sub-30ms Past-Reference hits"]
        TURN["Isolated Turn/Task Scratchpad — Tool traces stay strictly inside tasks, never pollute Working Context"]
    end

    subgraph ARCHIVE["5. INVISIBLE 4-AXIS ARCHIVE (0 tokens by default — On-Demand Retrieval)"]
        A1["Verbatim SQLite Events + FTS5 (Never deleted)"]
        A2["Up to 500 Auto-Sorted Topics (Two-Speed Filing + Semantic Topic-Shift Split)"]
        A3["event_entities Index (People, Projects, Files)"]
        A4["Immutable Episodes + Local ONNX Vectors (all-MiniLM-L6-v2)"]
        A5["Cold Archive (Soft-decayed / budget-pruned memories with 1-click Restore)"]
    end

    FROZEN --> BP --> DYNAMIC
    ARCHIVE -. "archive_search / archive_read / hybrid recall" .-> PRE
```

### Layer 1 — Fixed System Kernel & Swappable Role Packs (`packages/daemon/src/roles.ts`)
- **`FIXED_SYSTEM_KERNEL` (~450 tokens):** Immutable core invariants shared by every role (truthfulness, `<untrusted_data>` prompt-injection boundary, explicit confirmation before irreversible external actions, clean replies without exposing internal task IDs, archive search instead of guessing, continuous learning via `memory_manage`).
- **6 Built-In Role Packs (`ROLE_PRESETS`):** `personal`, `cofounder`, `engineer`, `designer`, `researcher`, `custom`.
- **Unified Personal Brain:** Switching roles via `POST /api/roles/select` swaps only `ROLE.md` and the Role Context section heading while preserving `USER.md`, `MEMORY.md`, `LESSONS.md`, and the single chronological chat archive. `readUserProfileText()` / `writeUserProfileText()` keep `USER.md` and legacy `PROFILE.md` seamlessly synchronized, and `resolveActiveRoleId()` automatically preserves `cofounder` on pre-v4 founder workspaces.

### Layer 2 — Curated Memory Cap & Hermes-Style Frozen Prefix Snapshot (`packages/daemon/src/context.ts`)
- **Configurable Curated Memory Cap (`config.memoryBudgetTokens`):** Defaults to **`8,000` tokens** (UI presets: `6k / 8k / 10k`; safe range `4k–16k`), divided proportionally across:
  - `USER.md`: **20%** (`1,600` tok at 8k)
  - Role Context (`COMPANY.md`): **20%** (`1,600` tok)
  - `MEMORY.md`: **42%** (`3,360` tok)
  - `LESSONS.md` (`knowhow/*.md`): **18%** (`1,440` tok)
- **Hermes-Style Frozen Prefix Snapshot (`frozenPrefixes`):**
  - Cache key: `${frozenSessionKey}|${roleId}|${identity.name}|${compactionId}|${toolsFlag}|${memBudgetTok}`.
  - Writes to disk happen immediately so zero knowledge is lost, while the compiled system prefix stays **byte-identical** across turns inside an active session to preserve provider KV prompt caches.
  - Automatically invalidates (`invalidateFrozenSnapshots()`) on compaction, role/identity changes, sleep consolidation, memory cap updates, or manual memory edits/pins/restores.
  - Off-record turns bypass the frozen cache (`frozenSessionKey: null`) and use ephemeral sessions so private messages can never leak into future sessions.

### Layer 3 — Dynamic Working Context, Pre-Compaction Flush & Immutable Episodes (`packages/daemon/src/memory/compaction.ts`)
- **Model-Aware Dynamic Working Context:** `getTargetRawBudget(model) = min(floor(modelWindow * 0.35), 96_000)`:
  - `128k` models → **`44.8k` tokens**
  - `200k` models (`claude`, `gpt-5`, `codex`, `o3/o4`) → **`70k` tokens**
  - `1M` models (`gemini` / Neon / Carbon / Helium) → **`96k` tokens**
- **Two-Stage Micro-Compaction:** Tool outputs older than **6 turns** (`> 320` chars) fold into 1-line receipts; large messages older than **14 turns** (`> 3,600` chars) trim to `1,800` chars with verbatim SQLite pointers.
- **Background Auto-Compaction (`75%` + `≥ 12` raw turns):** Compacts the oldest **75%** of raw turns since the last checkpoint while keeping the newest **25%** raw verbatim.
- **OpenClaw Pre-Compaction Memory Flush (`flushMemoriesBeforeCompaction`):** Before summarizing, extracts explicit high-trust user rules/preferences and LLM-surfaced preferences into Curated Memory so compaction never erases durable truths.
- **Structured 6-Section Checkpoint + Immutable Episode Sealing:** Every compaction writes a Zod-validated checkpoint (`narrativeSummary`, `activeGoals`, `decisionsAndConstraints`, `filesAndIds`, `userPreferences`, `openQuestions`) AND seals that slice into an immutable `MemoryEpisode` (`kind: "conversation"`) indexed into embeddings via `embeddings.indexOne()` — preventing multi-cycle "telephone game" summary drift.
- **Front Desk vs. Worker Context Sharing:** Front Desk seeds the latest checkpoint + up to `32` recent clean turns (`clamp(targetBudget * 0.18, 6k, 16k)` tokens) into its warm persistent session and grows incrementally turn-by-turn; Workers read the full dynamic Working Context while isolating noisy tool traces strictly inside their own task scratchpads.

### Layer 4 — Memory v4: Ebbinghaus Half-Life Decay, Reinforcement & Cold Archive (`packages/daemon/src/store.ts`, `packages/daemon/src/memory/sleep.ts`)
- **SQLite Schema Additions:** `memories.strength` (default `0.78`), `memories.recall_count` (default `0`), `memories.superseded_by` (`TEXT`).
- **Ebbinghaus Exponential Decay Curve:**
  - `effectiveStrength = clamp(strength, 0.05, 1.0) * 0.5^(ageDays / halfLifeDays)`
  - Half-lives: `short = 10d`, `medium = 45d`, `long = 180d`, `immutable = ∞` (always `1.0`).
  - Auto-archive thresholds: `< 0.20` (`short`/`medium`), `< 0.15` (`long`); `immutable` never decays or prunes.
- **Recall Reinforcement:** `touchMemories()` resets `last_used_at = now`, increments `recall_count`, and boosts `strength = min(1.0, strength + 0.18)`.
- **Borderline Decision-Model Triage:** Aging memories in the borderline band (`0.20–0.42`) are triaged in a single batch by **`gemini-decision-2`** (`\$0` output cost when `GEMINI_API_KEY` is configured) into `keep | promote | archive` (`confidence >= 0.65`), with full fallback when API keys aren't set.
- **Curated Cap Enforcement & Cold Archive:** When active memories exceed `48%` of the curated budget, the lowest-strength non-immutable memories soft-archive down to `90%` of the slice cap (hysteresis). Nothing is hard-deleted — archived items remain inspectable in **Cold Archive** with 1-click **Restore** (`POST /api/memories/:id/restore`) and **Pin as Immutable (`∞`)** (`POST /api/memories/:id/pin`).
- **Anti-Poisoning Guard:** Daily consolidation reads *only* user messages, steering notes, and declined approvals (filtering pasted emails/dumps with `isNoisyPaste`), never raw untrusted web/email text.

### Layer 5 — Invisible 4-Axis Archive, Two-Speed Filing & Hybrid Recall (`packages/daemon/src/memory/topics.ts`, `embeddings.ts`, `registry.ts`)
- **Single Chronological Chat + Up to 500 Backend Topics:** Users never create manual chat folders; the backend classifies conversations silently into up to 500 topics with secondary links and duplicate merging.
- **Semantic Topic-Shift Splitting:** `groupEventsIntoBlocks()` splits continuous chat not only on `> 20 min` gaps or `16` messages, but also immediately on sharp subject pivots (`≥ 2` turns, substantial message `≥ 28` chars, `≥ 4` tokens each, `0` lexical overlap).
- **Two-Speed Filing:**
  - *Fast speed:* Every **15 minutes** (+ on compaction), files closed blocks idle `> 12 minutes` (`onlyClosedBlocks: true`) while leaving active conversations untouched; uses `gemini-decision-2` pre-matching against Top 12 candidate topics (`confidence >= 0.72`) before calling the fast LLM.
  - *Deep speed:* Nightly consolidation merges duplicate topics, updates living summaries, runs Ebbinghaus decay + budget pruning, and syncs vectors.
- **4-Axis Search (`event_entities` + `searchEventsFiltered` + `POST /api/archive/search`):** Slice history simultaneously by **Topic**, **Entity** (people, projects, filenames), **Date Range**, and **Hybrid FTS5 + Vector** similarity.
- **Auto Local ONNX Embeddings:** Quietly warms `Xenova/all-MiniLM-L6-v2` (`q8` quantized, ~23 MB) in the background on daemon startup (with lexical fallback while loading and disk-cache protection so existing ONNX vectors are never overwritten).
- **Sub-30ms Past-Reference Pre-Recall:** When a message references past time/decisions (`last week`, `yesterday`, `remember when`, `we decided`, etc.), Front Desk injects the Top 2 verbatim SQLite archive hits in `< 30ms` before replying.
- **Live v5 Upgrades (Prospective Memory, 2-Hop Local Entity Graph, Write-Time Contradiction Gate, Temporal Expansion, Dialogue-Round RRF & Git Brain Time-Travel):**
  - **Prospective Memory (`prospective_memories` + `packages/daemon/src/memory/prospective.ts`):** Remembers conditional future intentions (*"Next time we talk about LinkedIn, remind me to update my portfolio URL"*). Auto-detected in chat, configurable via the **Memory → 🔔 Triggers** UI or `memory_manage(action="prospective_add")`, and matched in `< 5ms` via ONNX vectors + keyword coverage across **both** chat turns and incoming live Gmail/GitHub/Calendar events (raising proactive Needs Me reminders!).
  - **Write-Time Contradiction Gate (`packages/daemon/src/memory/contradiction.ts`):** Every new memory checks active memories via vector + FTS5 + value-update heuristics (and `$0` `gemini-decision-2` on semantic overlaps) to immediately `noop` duplicates or `supersede` outdated values (`valid_until` + `superseded_by`) mid-day instead of waiting until night.
  - **Bi-Temporal Facts (`valid_from`) + Natural Temporal Query Expansion (`packages/daemon/src/memory/temporal.ts`):** Translates `"yesterday"`, `"last Tuesday"`, `"last week"`, `"3 days ago"`, `"in October"` into exact Unix ms windows before searching SQLite and enforces bi-temporal guards.
  - **Unified Reciprocal Rank Fusion (`RRF`, `k = 60`) + Dialogue-Round Embeddings + 2-Hop SQLite Entity Graph (`entity_edges`):** Replaces ad-hoc weights with true RRF across BM25 FTS5, ONNX vectors (memories, episodes, topics, dialogue rounds, prospective triggers), Ebbinghaus strength, and 1–2 hop `entity_edges` traversal — with strict abstention precision and single-touch reinforcement. Verified at **24/25 (96%)** on the built-in 25-scenario Mini-LongMemEval benchmark (`memory-v5-eval.test.ts`).
  - **Non-Droppable `hardConstraints` in Compaction + Quiet-Day Decay + Sleep Trajectory Reflection:** Negative rules carry forward verbatim across compaction checkpoints; Ebbinghaus decay runs even on zero-message quiet days; nightly consolidation reflects over completed/failed tasks to distill procedural playbook lessons.
  - **Unified 3-Tool LLM Surface:** Exposes only `archive_search`, `archive_read`, and `memory_manage` to LLMs while keeping legacy aliases invocable invisibly.
  - **Git-Backed Brain Time-Travel (`packages/daemon/src/memory/brain-git.ts`) + Chat Memory Attribution:** Isolated local Git snapshots in `~/neev/.brain-history/` with 1-click Restore from **Memory health**, plus **"Memory used"** attribution inside every chat message's `•••` menu with 1-click Pin (`∞`) / Forget (`✕`).
- **Unified Agent Tools:** `archive_search`, `archive_read`, and `memory_manage` (`remember | update | forget | restore | pin | inspect | lesson | prospective_add | prospective_list | prospective_dismiss | link_entities`).

---

## 3. Live Runtime, CLI & API Reference

### Workspace Files (`~/neev/`)
```text
~/neev/
├── neev.config.json        # Active provider, failover chain, memoryBudgetTokens (6k–10k), quiet hours
├── identity.json           # Agent name, avatar, pigment, active roleId, roleTitle, personaMarkdown
├── ROLE.md                 # Active Role Pack instructions (swapped when changing roles)
├── USER.md (+ PROFILE.md)  # Shared neutral user profile (synced cleanly with legacy PROFILE.md)
├── COMPANY.md              # Active Role Context / goals / projects
├── MEMORY.md               # Compiled active curated memories (enforced inside curated budget)
├── DECISIONS.md            # Compiled key decisions ledger
├── knowhow/                # Procedural lessons (rules.md, apis.md, pitfalls.md, playbook.md, sites/)
├── models/                 # Local ONNX models (embeddings/all-MiniLM-L6-v2, voice/Parakeet & Whisper)
├── workspace/              # Neev Drive workspace (inbox/, docs/, products/, downloads/)
├── apps/                   # AI-built sandboxed custom Right Apps
├── browser-profile/        # Isolated Chromium profile (auto-sleeps at 0% CPU when idle)
├── .brain-history/         # Isolated local Git time-travel history for Markdown brain files
└── index.sqlite            # SQLite WAL (`busy_timeout=5000`): events + FTS5, topics, event_entities, entity_edges, prospective_memories, memories, episodes, compactions, embeddings, agent_tasks, autonomy
```

### Core CLI Commands (`packages/daemon/bin/neev`)
- `neev start` — First-run setup check + starts/ensures `neevd` + opens UI
- `neev setup` — Interactive CLI onboarding wizard (detect/install/login providers + workspace identity)
- `neev doctor` — Full readiness diagnostics (Node, providers, auth status, Chromium, systemd, voice/embeddings)
- `neev auth status | login <provider> | switch <provider>` — Check real CLI auth state, re-authenticate expired sessions, or switch active brain
- `neev service install | status | restart | stop | logs` — Manage the 24/7 `systemd --user` background service (`neevd.service`)

### Key v4/v5 Memory, Role, Prospective, Entity & Brain-Git Endpoints
- `GET /api/roles` · `POST /api/roles/select`
- `GET /api/memory/overview` (includes `budget`, `memoryBudget`, `archiveStats`, `embeddings`, `classifierHealth`, `gitHistoryCount`, `lastSleepRun`)
- `GET /api/memories/archived` · `POST /api/memories/:id/restore` · `POST /api/memories/:id/pin`
- `GET /api/memories/prospective` · `POST /api/memories/prospective` · `POST /api/memories/prospective/:id/dismiss` · `DELETE /api/memories/prospective/:id`
- `GET /api/memory/entities` · `GET /api/memory/entities/:entity` (Entity Dossier + 2-hop graph edges)
- `GET /api/memory/history` · `GET /api/memory/history/:sha/diff` · `POST /api/memory/history/:sha/restore`
- `POST /api/memory/compact` · `POST /api/sleep/run` · `POST /api/topics/organize`
- `POST /api/archive/search` · `PATCH /api/config` (`memoryBudgetTokens`)

---

## 4. Neev v6: Living Autonomous Missions & Self-Scheduling Architecture

> Full specification, diagrams, tool schemas, and REST reference: **[09 — Living Autonomous Missions & Self-Scheduling](09-living-autonomous-missions-and-self-scheduling.md)**

Upgrades basic forever-cron schedules into **Living Autonomous Missions** with lifespans, persistent cross-run memory (`state_json`), dynamic self-rescheduling, automatic loop-closure, and a Visual Mission Builder UI:

- **4 Mission Archetypes (`ScheduleKind`):**
  1. `recurring` — Ongoing life & company habits (morning briefs, weekly reviews, nightly Sleep) with persistent `state_json`.
  2. `until_resolved` — Bounded-lifespan follow-ups (*"Ask me daily about next week's events until I pick one or Friday passes"*, *"Chase client about Invoice #1042 every 3 days, max 4 times, escalate to Needs Me if unpaid"*). Automatically enforces `expiresAt` and `maxRuns`, stopping cleanly via `auto_expire_silent`, `summary_in_chat`, or ONE deduplicated `escalate_needs_me` card.
  3. `strategic_monitor` — Adaptive long-running intelligence (*"Track top competitors' pricing & strategy"*). Defaults to `intervalSpec.mode = "agent_adaptive"` + `deliveryMode = "diff_only"`: compares fresh checks against `state_json`, stays 100% silent in chat (`NO_ACTION` -> logged as `no_change` in `schedule_runs`) when nothing changed, and dynamically tunes its next wake-up (`mission_manage(action="reschedule", wakeInHours=...)`) when activity spikes.
  4. `once` — Exact future timestamp deferred wake-up (`runAt`), auto-closing cleanly to `resolved` once executed.
- **Structured Interval Engine (`packages/daemon/src/autonomy/cron.ts`) + NL Lifespan Parser (`packages/daemon/src/engine/nl-cron.ts`):**
  - Supports `every_minutes`, `every_hours` (including multi-day intervals like `everyN: 72` = every 3 days beyond 5-field cron), `daily`, `weekdays`, `weekly` (any subset of `0..6`), `monthly`, `once`, `agent_adaptive`, and `cron`.
  - `parseNaturalMission()` extracts intervals, durations (`for 7 days`), deadline dates (`until Friday`, `until Dec 26`), run caps (`max 4 times`), stop conditions (`until paid`), and `diff_only` intent deterministically at `$0`.
- **Unified `mission_manage` Tool + Automatic Loop-Closure:**
  - Single LLM-facing tool (`create | list | update_state | reschedule | resolve | snooze | escalate | pause | resume | delete`), hiding legacy `schedule_*` aliases while keeping them callable.
  - Scheduled wake-ups receive a stateful **Mission Wake-Up Brief** injecting `MISSION ID`, run counter (`#N / maxRuns`), deadline, stop condition, delivery rules, `stateJson`, and the last 3 `schedule_runs`.
  - Fast `< 1ms` `store.matchMissionsByText()` matches active follow-up missions across **both** regular chat messages (`front-desk-runtime.ts` + `task-engine.ts`) and live incoming Gmail/Calendar/GitHub events (`autonomy/engine.ts`), so decisions or incoming payments auto-close the loop and write the outcome directly into **v5 Memory + Episodes**!
- **Visual Schedule & Mission Builder UI (`AgentOsModal.tsx` → Automations) & REST APIs:**
  - Dual creator (`🎛 Visual Builder` | `✨ Quick English`), interactive interval & weekday pickers, lifespan/stop-condition/delivery controls, filter pills (`Active` · `Paused / Snoozed` · `Resolved / History`), 1-click `Run now` / `Snooze 24h` / `✓ Resolve` / `Pause` / `✕ Delete`, and expandable **State & Run Ledger**.
  - Endpoints: `POST /api/autonomy/schedules/parse`, `POST /api/autonomy/schedules`, `PATCH /api/autonomy/schedules/:id`, `DELETE /api/autonomy/schedules/:id`, `POST /api/autonomy/schedules/:id/run`, `POST /api/autonomy/schedules/:id/snooze`, `POST /api/autonomy/schedules/:id/resolve`, `GET /api/autonomy/schedules/:id/runs`.

---

## 5. Neev v7: Universal Event Triggers, Inbound Webhooks, \$0 MCP Watchers & 8-Type Interactive `Needs Me`

> Full specification, webhook HMAC/curl examples, and 8-type `Needs Me` callback reference: **[10 — Universal Triggers, Webhooks & Needs Me](10-universal-triggers-webhooks-and-needs-me.md)**

Turns Neev into an event-driven company operating center where **any external app, connected MCP server, or custom user system** can safely wake your agent, and every human-in-the-loop ask is an interactive card with live resume/execution callbacks:

- **3 Universal Ingestion Pathways → One Event Bus:**
  1. **Native Built-In Connectors:** Gmail (`historyId` delta), Calendar, Drive, GitHub (`If-Modified-Since`).
  2. **Universal Inbound Webhooks (`POST /api/webhooks/in/:hookId`, `packages/daemon/src/autonomy/webhooks.ts`):** Constant-time verification for `bearer`, `shopify_hmac` (`X-Shopify-Hmac-Sha256`), `stripe_hmac` (`Stripe-Signature`), `github_hmac` (`X-Hub-Signature-256`), and local `none`, plus custom dot-path JSON field mapping (`eventKindPath`, `titlePath`, `summaryPath`, `dedupeKeyPath`) and optional `publicWebhookBaseUrl` for Tailscale Funnel / Cloudflare Tunnel.
  3. **\$0 MCP Delta Watchers (`packages/daemon/src/autonomy/mcp-watchers.ts`):** Polls read-only tools on any connected upstream MCP server on a timer, diffs item IDs in SQLite (`mcp_watchers`) at **\$0 LLM cost**, seeds baseline IDs on initial poll to prevent spam, and emits normalized `LiveConnectorEvent`s ONLY for brand-new items.
- **Upgraded Trigger Engine on `TaskEngine`:**
  - Open `source` string (`gmail`, `shopify`, `stripe`, `mcp:<id>`, `webhook:<id>`, custom tags, `any`), `eventKind` filtering, `matchQuery`, and **\$0 JSON payload `conditions`** (`eq`, `neq`, `contains`, `gt`, `gte`, `lt`, `lte`, `exists`).
  - **Prompt Injection Defense:** Every interpolated `{{title}}`, `{{summary}}`, and `{{payload}}` is wrapped inside `<untrusted_data>`.
  - **3 Playbook Modes:** `draft_and_ask` (default safe draft + `Needs Me`), `auto_safe`, and `notify_only` (raises a `Needs Me` card immediately at \$0 LLM cost). Every match/skip is logged in `trigger_runs`.
  - Unified **`trigger_manage`** LLM tool (`create_trigger | list_triggers | update_trigger | test_trigger | pause_trigger | resume_trigger | delete_trigger | create_webhook | list_webhooks | delete_webhook | create_mcp_watcher | list_mcp_watchers | delete_mcp_watcher`).
- **8-Type Interactive `Needs Me` Request & Live Resume Engine (`packages/daemon/src/autonomy/needs-me-engine.ts` + `NeedsMeCard.tsx`):**
  - 8 first-class card types (`draft_review`, `content_review`, `decision_choice`, `input_needed`, `money_approval`, `action_approval`, `human_handoff`, `alert_escalation`), `dedupeKey` update-in-place, time-sensitive `expiresAt` auto-expiry, and full rich `needs_me_raise` tool.
  - Real executable `onApprove` callbacks on `POST /api/needs-me/:id/respond`: `resume_task` (`tasks.deliverNote`), `spawn_followup` (template interpolation), `invoke_tool` (runs bound tool with user's `editedBody` + ActionGate approval), plus automatic linked **Living Mission resolution** (`missionId`) and **Decline / Revision / Choice / Default-to-Memory learning** into v5 Memory.
- **UI & REST APIs:**
  - **Home → Needs You:** Category filter pills (`All` · `Drafts & Content` · `Decisions & Inputs` · `Approvals & Handoffs`) + interactive `<NeedsMeCard />`.
  - **Automations → ⚡ Triggers, Webhooks & MCP Watchers:** Starter recipes strip, Visual Trigger Builder + Run Ledger, Inbound Webhooks manager (Copy URL / Copy `curl` / Send Test), and \$0 MCP Delta Watchers panel.
  - Endpoints: `POST /api/webhooks/in/:hookId`, `GET/POST /api/autonomy/webhooks`, `PATCH/DELETE /api/autonomy/webhooks/:id`, `POST /api/autonomy/webhooks/:id/test`, `GET/POST /api/autonomy/mcp-watchers`, `PATCH/DELETE /api/autonomy/mcp-watchers/:id`, `POST /api/autonomy/mcp-watchers/:id/poll`, `GET /api/autonomy/triggers/:id/runs`, `POST /api/needs-me/:id/respond`.
