# Neev — Left Agent Wing Design (`CHAT` vs. `ACTIVITY` + Customization Shutter)

> **Evolution Notice (v4 Implemented):** The original `CHAT | ACTIVITY` split and Top Shutters evolved through live usage into a **single chronological chat stream** (pure-LLM non-blocking Front Desk + inline live progress & rich Visual Articles) paired with the **Soft Liquid Glass Agent Studio** modal (`Home` / `Needs Me`, `Files`, `Memory`, `Automations`, `Integrations`, `Preferences → Role & Avatar / AI Brain / Voice / Safety`), while the companion floats smoothly at the top of chat whenever the 60% Adaptive Viewport opens. See **[08 — Neev v4 Architecture & Design Evolution](08-context-memory-and-architecture-evolution.md)** for the current UI & runtime.

![Neev Left Wing Activity View & Founder Courtyard](../designs/renders/01-neev-left-activity-and-courtyard.jpg)

> **Interactive Prototype:** Open [`prototypes/01-neev-left-chat-vs-activity.html`](../prototypes/01-neev-left-chat-vs-activity.html) directly in a browser.

---

## The Crisp Boundary Between `CHAT` and `ACTIVITY`

Powered by **one unified SQLite `events` stream** (`origin: 'interactive' | 'autonomous'`), the Left Wing separates active co-working from 24/7 autonomous background operations cleanly — so you **never** have to bounce between views while actively working with your agent:

| Mode | Triggered By | What Lives Here |
| :--- | :--- | :--- |
| **`CHAT` View** *(Interactive Co-Working)* | **You + Agent working together** | Clean Infinite Timeline, inline live progress for jobs *you* kicked off, **inline Vermilion Approvals & `Needs Input` clarifications** (so you never leave Chat to approve what you asked for!), `◌ Off-Record` throwaway toggle, and an always-unblocked composer. |
| **`ACTIVITY` View** *(24/7 Autonomous Ops)* | **Schedules, Webhooks, File Watchers, Heartbeats & Nightly Sleep** | Strictly autonomous background work when you aren't chatting:<br>1. **`NEEDS PERMISSION` & `NEEDS INPUT`** (triggered by autonomous jobs only — exact payload hash preview)<br>2. **`WORKING NOW`** (live scheduled/triggered workers + `Interrupted` Resume)<br>3. **`EVENT TRIGGERS & AUTO-DONE`** (webhooks, cron briefings, Heartbeat prep with real 1-click `Undo`, and Sleep Consolidation receipts) |
| **Left Top Shutter (`Alt+1`)** | **On-Demand Customization** | Custom Name, Avatar/Pigment (subtly tinting active UI accents), Personality Dials & `IDENTITY.md`, Runner Switcher (`claude`/`agy`/`codex`/`pi`), **`Doctor` Health Check**, 1-line **BYOS vs. API Spend** counter, Subagent Caps, MCP & Encrypted Secrets, Skills Review Drawer, and the **Memory Inspector** (with Morning Memory `✕ Undo`). |
| **Slim Far-Left Sidebar** | **Instant Search & Lookup** | Quick `Search history... ⌘K`, read-only auto-organized Topic Chapters with vibrant pigment dots, and a bottom `LIVE WORKERS` strip that only lights up while background jobs run. |

---

## 5 Core UX Refinements

1. **Floating `CHAT | ACTIVITY • 2` Pill Right Below the Shutter Tab (Zero Header Bar):** Pulsing Vermilion badge whenever Tier-2 permissions or `Needs Input` items wait in `ACTIVITY`, flip instantly via click or `Ctrl+Tab`.
2. **Shared Topic Filtering Across Both `CHAT` and `ACTIVITY`:** Clicking a Topic Chapter in the Far-Left Sidebar jumps to that chapter in `CHAT` *or* filters the live Execution/Permission feed to that topic in `ACTIVITY`.
3. **Fire-and-Forget `⚡ Queue Background Task` Bar in `ACTIVITY`:** Drop a 1-line background task without starting a discussion; dispatches straight into `WORKING NOW`.
4. **One-Click `Discuss in Chat ↗` Escalation:** Any Permission, Event, or Job card can be escalated into `CHAT` with full context pre-attached.
5. **Dual-Density Collapsible Far-Left Sidebar (`168px` ↔ `58px`):** Collapses cleanly to a compact strip of vibrant pigment squares + pulsing worker dots on smaller screens.
