# Neev — Left Agent Wing Design (`CHAT` vs. `ACTIVITY` + Customization Shutter)

![Neev Left Wing Activity View & Founder Courtyard](../designs/renders/01-neev-left-activity-and-courtyard.jpg)

> **Interactive Prototype:** Open [`prototypes/01-neev-left-chat-vs-activity.html`](../prototypes/01-neev-left-chat-vs-activity.html) directly in a browser.

---

## Why Splitting the Left Wing Into `CHAT` vs. `ACTIVITY` Works

Almost every AI app dumps **human conversation**, **40 raw tool logs**, **permission popups**, **cron alerts**, and **subagent traces** into one single chat scroll. Separating the Left Wing into two crisp modes keeps both calm and legible:

| Mode | Purpose | What Lives Here |
| :--- | :--- | :--- |
| **`CHAT` View** | **Human ↔ Co-Founder Dialogue** | Clean Infinite Timeline, strategy discussions, crisp 1-line summary chips (`✓ Checked 3 suppliers · Open in Activity →`), and an always-unblocked composer. Zero tool-log spam. |
| **`ACTIVITY` View** | **Autonomous Ops (Zero Chatting Required)** | 1. **`NEEDS PERMISSION`** (Vermilion top deck — 1-click `Approve / Edit / Reject`)<br>2. **`NEEDS INPUT`** (paused background job quick clarifications)<br>3. **`WORKING NOW`** (live async jobs & subagents with `Peek / Steer / Pause / Kill` + `Raw CLI` toggle + `Interrupted` Resume)<br>4. **`EVENT TRIGGERS & AUTO-DONE`** (webhooks, cron briefings, auto-executed safe receipts with `Undo`) |
| **Left Top Shutter (`Alt+1`)** | **Agent Customization Studio** | Custom Name, Avatar/Pigment, Personality Dials & `IDENTITY.md`, Runner Switcher (`claude`/`agy`/`codex`/`pi`), Rate-Limit Failover, Subagent Caps, MCP & Encrypted Secrets, Skills Review Drawer, and the **Memory Inspector**. |
| **Slim Far-Left Sidebar** | **Instant Search & Auto-Topics** | Quick `Search history... ⌘K`, read-only auto-organized Topic Chapters with vibrant pigment dots, and a bottom `LIVE WORKERS` strip that only lights up while background jobs/subagents run. |

---

## 5 Core UX Refinements

1. **Floating `CHAT | ACTIVITY • 2` Pill Right Below the Shutter Tab (Zero Header Bar):** Pulsing Vermilion badge whenever Tier-2 permissions or `Needs Input` items wait in `ACTIVITY`, flip instantly via click or `Ctrl+Tab`.
2. **Shared Topic Filtering Across Both `CHAT` and `ACTIVITY`:** Clicking a Topic Chapter in the Far-Left Sidebar jumps to that chapter in `CHAT` *or* filters the live Execution/Permission feed to that topic in `ACTIVITY`.
3. **Fire-and-Forget `⚡ Queue Background Task` Bar in `ACTIVITY`:** Drop a 1-line background task without starting a discussion; dispatches straight into `WORKING NOW`.
4. **One-Click `Discuss in Chat ↗` Escalation:** Any Permission, Event, or Job card can be escalated into `CHAT` with full context pre-attached.
5. **Dual-Density Collapsible Far-Left Sidebar (`168px` ↔ `58px`):** Collapses cleanly to a compact strip of vibrant pigment squares + pulsing worker dots on smaller screens.
