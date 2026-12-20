# 09 — Neev v6: Living Autonomous Missions & Self-Scheduling Architecture

> **Status:** Live Implemented Architecture (`v6` — commit `79aaa94`, refined in `3e6b590` / `4304a43` / `a0c7bf9`)  
> **Primary Modules:** `packages/core/src/index.ts`, `packages/daemon/src/store.ts`, `packages/daemon/src/autonomy/cron.ts`, `packages/daemon/src/engine/nl-cron.ts`, `packages/daemon/src/autonomy/engine.ts`, `packages/daemon/src/tools/registry.ts`, `packages/daemon/src/engine/task-engine.ts`, `packages/web/src/components/RoutinesStudio.tsx`

---

## 1. Why Basic Forever-Crons Break for a Real Co-Founder Agent

Traditional cron schedules assume every task repeats forever with amnesia between runs. Running your life or company with a personal AI agent requires **stateful, bounded, self-adapting missions** instead:

1. **Bounded Follow-Ups (`until_resolved`):** *"Ask me every day about next week's events until I pick one or Friday passes."* If the user decides on Tuesday in normal chat, the follow-up must stop immediately and record the decision in Memory — never keep nagging on Wednesday.
2. **External Chases with Escalation (`until_resolved` + `maxRuns`):** *"Remind Acme Corp about Invoice #1042 every 3 days, max 4 times — stop and escalate to me if still unpaid."* Must auto-match incoming payment emails to close early, keep external sends behind Draft & Ask, and raise ONE deduplicated `Needs Me` card when `maxRuns` hits.
3. **Adaptive Strategic Monitors (`strategic_monitor`):** *"Track top competitors' pricing and strategy."* The agent must remember last week's baseline in `stateJson`, stay **100% silent** (`NO_ACTION`) when nothing changed (`deliveryMode: "diff_only"`), and tighten its own wake-up cadence (`weekly → every 12h`) when a launch or price change is spotted.
4. **One-Shot Deferred Wake-Ups (`once`):** *"Wake up tomorrow at 4 PM to review the launch checklist"* — fires once at the exact timestamp and auto-resolves cleanly.

---

## 2. Architecture & Mission Lifecycle

```mermaid
stateDiagram-v2
    [*] --> active: Created via Visual Builder, Quick English, or Chat (mission_manage)
    active --> snoozed: Snooze (e.g. 24h)
    snoozed --> active: snoozedUntil <= now (auto-resume on tick)
    active --> paused: User pauses switch
    paused --> active: User resumes switch
    active --> active: Scheduled wake-up -> Stateful Brief -> update_state / reschedule / NO_ACTION
    active --> resolved: Stop condition met / User resolves / One-shot fired -> Writes outcome to v5 Memory + Episodes
    active --> expired: expiresAt or maxRuns reached -> auto_expire_silent | summary_in_chat | escalate_needs_me
```

### The 4 Mission Archetypes (`ScheduleKind`)

| Kind | Typical Use Case | Default Delivery | Default Escalation | Lifecycle |
| :--- | :--- | :--- | :--- | :--- |
| **`recurring`** | Morning brief, weekly review, Nightly Sleep (`$0`) | `always_chat` | `auto_expire_silent` | Runs indefinitely with persistent `stateJson` |
| **`until_resolved`** | Daily event decision nudge, client invoice chase, awaiting vendor quote | `always_chat` or `draft_and_ask` | `escalate_needs_me` (when `maxRuns` set) or `auto_expire_silent` | Stops early on chat/connector resolution or closes at `expiresAt` / `maxRuns` |
| **`strategic_monitor`** | Competitor pricing radar, release/regulatory watch | `diff_only` (`NO_ACTION` silence) | `auto_expire_silent` | Starts `agent_adaptive` (weekly baseline); agent adjusts `wakeInHours` dynamically |
| **`once`** | Deferred one-time wake-up at exact `runAt` timestamp | `always_chat` | `auto_expire_silent` | Auto-transitions to `resolved` immediately after executing |

---

## 3. Data Model & SQLite Schema (`schedules` + `schedule_runs`)

Extended on `schedules` (with safe backwards-compatible `ALTER TABLE` migrations in `packages/daemon/src/store.ts`):

- `kind`: `'recurring' | 'until_resolved' | 'strategic_monitor' | 'once'`
- `status`: `'active' | 'paused' | 'snoozed' | 'resolved' | 'expired'`
- `interval_spec_json`: Structured `ScheduleIntervalSpec` (`mode`, `everyN`, `hour`, `minute`, `weekdays`, `dayOfMonth`, `runAt`, `cronExpr`)
- `expires_at` (`INTEGER`) · `max_runs` (`INTEGER`) · `stop_condition` (`TEXT`)
- `delivery_mode`: `'always_chat' | 'diff_only' | 'draft_and_ask' | 'silent_log'`
- `escalation_policy`: `'auto_expire_silent' | 'escalate_needs_me' | 'summary_in_chat'`
- `state_json`: Persistent cross-run JSON baseline/counters merged via `updateMissionState()`
- `snoozed_until` (`INTEGER`) · `resolved_at` (`INTEGER`) · `resolved_note` (`TEXT`)
- `auto_match_keywords_json`: Keywords used by `< 1ms` `store.matchMissionsByText()`

**Run Ledger (`schedule_runs`):**
Every wake-up, silent `NO_ACTION` check, dynamic reschedule, resolution, or escalation records a row with `ran_at`, `outcome` (`ok | no_change | nudged | resolved | escalated | expired | error`), `summary`, `diff_detected`, and `next_wake_reason`.

---

## 4. Structured Interval Engine & `$0` NL Lifespan Parser

### Interval Engine (`packages/daemon/src/autonomy/cron.ts`)
- `intervalSpecToCron(spec)` converts visual specs to standard 5-field cron.
- `computeNextRunFromSpec(spec, fallbackCron, fromMs)` handles:
  - Exact one-shot timestamps (`mode: "once"`, `runAt`),
  - Multi-day intervals beyond 5-field cron (e.g., `mode: "every_hours"`, `everyN: 72` for *"every 3 days"*),
  - Weekday subsets (`mode: "weekly"`, `weekdays: [1, 4]`),
  - `daily`, `weekdays`, `monthly`, `every_minutes`, and `agent_adaptive`.
- `describeIntervalSpec(spec, fallbackCron)` renders human-readable cadence labels (`"Every 3 days"`, `"Mon, Thu at 18:30"`, `"Once on Dec 22 at 16:00"`, `"Agent-adaptive (Mondays at 09:00)"`).

### Deterministic Natural-Language Lifespan Parser (`packages/daemon/src/engine/nl-cron.ts`)
`parseNaturalMission(text, nowMs)` parses English at `$0` LLM cost:
- `"Ask me every day at 10am until Friday about next week events"` → `until_resolved`, daily `10:00` (strips `"until Friday"` before parsing cadence so it never mistakes the deadline for a weekly Friday schedule!), `expiresAt = Friday 23:59`, `auto_expire_silent`.
- `"Remind client every 3 days max 4 times until paid about Invoice #1042"` → `until_resolved`, `every_hours` (`everyN: 72`), `maxRuns: 4`, `stopCondition: "paid about Invoice #1042"`, `escalate_needs_me`.
- `"Once tomorrow at 4pm review launch checklist"` → `once`, exact `runAt` tomorrow `16:00`.
- `"Monitor competitor pricing strategy only if changed"` → `strategic_monitor`, `agent_adaptive`, `diff_only`.

---

## 5. Self-Scheduling Agent Surface & Automatic Loop-Closure

### Unified `mission_manage` Tool (`packages/daemon/src/tools/registry.ts`)
Exposes ONE clean tool to LLMs (hiding legacy `schedule_list` / `schedule_create` / `schedule_toggle` aliases while keeping them callable):
- `create` · `list` · `update_state` · `reschedule` (`wakeInHours` / `nextRunAt` / `intervalSpec` + `reason`) · `resolve` (`note` → closes mission & writes to **v5 Memory + Episodes**) · `snooze` (`snoozeHours`) · `escalate` (raises ONE deduplicated `Needs Me` card) · `pause` · `resume` · `delete`.

### Stateful Mission Wake-Up Brief (`packages/daemon/src/server.ts`)
Every scheduled `TaskEngine` run receives a structured wake-up header injecting:
- `MISSION ID`, `KIND`, `CADENCE`, `RUN #N / maxRuns`, `DEADLINE`, `STOP CONDITION`,
- `DELIVERY MODE` (explicitly instructing exact `NO_ACTION` output when `diff_only` finds zero material change),
- `PREVIOUS STATE (stateJson)`, and the last 3 `RECENT RUN HISTORY` rows.

When the task finishes in `TaskEngine.finish()`, `onScheduleTaskFinished` logs `no_change`, `ok`, or `error` cleanly into `schedule_runs`.

### Two-Path Automatic Loop-Closure
1. **Chat Auto-Matching (`front-desk-runtime.ts` + `task-engine.ts`):** Every user message runs `< 1ms` `store.matchMissionsByText(userText, 2)` and surfaces matched active follow-up mission IDs + stop conditions so answering in normal chat triggers `mission_manage(action="resolve")`.
2. **Live Connector Auto-Matching (`autonomy/engine.ts`):** Incoming Gmail, Calendar, GitHub, MCP, or Webhook events match open `until_resolved` missions (e.g., *"Payment received for Invoice #1042"*), attach `stateJson.lastMatchedEvent`, and wake the mission to verify & close cleanly.

---

## 6. Calendar-Grade Manual Routines UI & REST API Reference

### Automations → `Routines · On a Schedule` (`RoutinesStudio.tsx`)
Because natural-language routine creation already happens effortlessly in **Chat**, the Automations UI stays strictly calm and manual (with zero sub-tabs and no raw cron syntax):
- **Pure Manual 3-Step Visual Builder (`+ New Routine` / `Edit`):**
  1. *What should the agent do?* (Title + Instructions)
  2. *When should the agent wake up?* (`Once` with quick date chips + date/time picker, `Every N Hours`, `Daily` with Weekdays-only toggle, `Weekly` with circular **S M T W T F S** buttons + presets, `Monthly` with interactive **1–28 calendar grid**, or `✨ Agent Decides`, plus a **Live Proof Bar** displaying the human sentence and **exact Next 3 Wake-Ups** in local time)
  3. *How should the agent report back?* (`💬 Message me in chat`, `🤫 Quiet unless changed`, `✉️ Draft & ask first` + expandable `When to stop & quiet hours`).
- **List-First Routine Cards:** Filter tabs (`Active` · `Paused` · `History`), human-readable schedule sentences, delivery/lifespan badges, 1-click **`▶ Run`**, full in-place **`Edit`** (`PATCH /api/autonomy/schedules/:id`), **`+1d` snooze**, **`✓ Done`**, toggle switch, delete, and expandable **Recent Wake-Ups & State Ledger**.

### REST Endpoints
- `POST /api/autonomy/schedules/parse` — Deterministic NL mission & lifespan parser preview
- `POST /api/autonomy/schedules` — Create/upsert Living Mission (accepts `intervalSpec`, `when`, `cronExpr`, `kind`, `runAt`, `expiresAt`, `expiresInDays`, `maxRuns`, `stopCondition`, `deliveryMode`, `escalationPolicy`, `stateJson`, `autoMatchKeywords`)
- `PATCH /api/autonomy/schedules/:id` — Full visual editing of `name`, `prompt`, `intervalSpec`, `runAt`, ISO/epoch `expiresAt`, `maxRuns`, `stopCondition`, `deliveryMode`, `escalationPolicy`, `respectQuietHours`, and `enabled` (recomputes `cronExpr` and `nextRunAt` automatically) · `DELETE /api/autonomy/schedules/:id`
- `POST /api/autonomy/schedules/:id/run` — Execute immediately (honors guardrails unless `{ force: true }`)
- `POST /api/autonomy/schedules/:id/snooze` — Snooze for `{ hours }` or until `{ untilMs }` (auto-resumes on `tick()`)
- `POST /api/autonomy/schedules/:id/resolve` — Mark resolved & persist outcome to v5 Memory + Episodes
- `GET /api/autonomy/schedules/:id/runs` — Inspect chronological `schedule_runs` ledger
