# OpenClaw vs. Hermes Agent — Real Web Client, Memory Research & UI Guide

> **How This Research Shaped Neev v4:** Beyond UI ergonomics, our deeper analysis of **OpenClaw**, **Hermes Agent**, **Instinct**, **Letta**, and **Zep/Graphiti** directly informed Neev v4's implemented Context & Memory architecture:
> - From **OpenClaw:** **Pre-Compaction Memory Flush** (saving durable user preferences before rolling compaction checkpoints) and transparent live context-usage meters.
> - From **Hermes Agent:** **Frozen System Prefix Snapshots** (keeping `FIXED_SYSTEM_KERNEL + ROLE.md + USER.md + MEMORY.md` byte-identical within an active session to preserve provider KV prompt caches while writing edits immediately to disk) and transparent plain-text memory files (`USER.md`, `MEMORY.md`).
> - Going further in **Neev v4:** Single chronological chat + invisible **4-Axis Archive** (`Topic`, `Entity`, `Date`, `Hybrid FTS5 + Vector`) with **Two-Speed Filing** + **Semantic Topic-Shift Splitting**, **Ebbinghaus Half-Life Decay (`10d/45d/180d/∞`)** + **Cold Archive** with 1-click Restore, and **6 Swappable Role Packs** sharing one unified brain. See **[08 — Neev v4 Architecture & Design Evolution](08-context-memory-and-architecture-evolution.md)**.

Below are **8 real screenshots** captured directly from the official OpenClaw (`openclaw.ai`) and Hermes Agent (`hermesagent.com`) websites and documentation, paired with a deep breakdown of how each interface is designed and how it feels to use.

---

## Part 1: OpenClaw — Real Web Client & Control UI

OpenClaw's UI is built around a **Chat + Live Canvas + Governance** loop. Its visual identity uses a clean dark obsidian canvas accented with signature coral-crimson highlights—designed to feel like a modern business workspace (think Linear + ChatGPT + live BI dashboards) rather than a raw developer terminal.

### 1. Chat + Live Dashboard Split View (Main Web App)

![OpenClaw Chat and Dashboard Split View](../designs/references/openclaw-chat-dashboard.png)

**What you are looking at:**
* **Far-left Icon Rail:** The red OpenClaw mascot at top, followed by navigation for People/Owners, Schedules/Cron, Dashboards, Usage/Telemetry, and bottom utility shortcuts (Home, Inbox, and your online user avatar).
* **Left Session Sidebar:** Organized around real-world business operations (`Overdue invoices`, `Friday payroll`, `Spring estimates`, `Crew schedule`, `Equipment rentals`) with an `All owners` filter—not cryptic code session IDs.
* **Center Chat Pane:** Notice how action-oriented it is. You say *"Build me a dashboard of overdue invoices and email each customer a reminder"* and *"Do this every morning."* OpenClaw quotes the actual email it sent, confirms the recurring 8 a.m. schedule, and logs deduplication so customers don't get spammed twice.
* **Right Live Dashboard Pane:** Instead of dumping numbers into plain chat text, OpenClaw spawns a dedicated **`Dashboard` tab** right beside the chat—complete with KPI cards (`Total overdue \$8,450`, `Over 30 days \$4,200`), a weekly bar chart, and an `Outstanding invoices` table.
* **Bottom Floating Composer:** Includes `+` file attach, a **permission shield selector** (`Default`), model picker (`GPT-5.5`), reasoning-effort toggle (`Medium`), voice mic, and send button.

---

### 2. Control UI — WebChat with Tool Pills & Context Meter

![OpenClaw Control UI WebChat View](../designs/references/openclaw-webchat-control.png)

**What stands out in the UI design:**
* **Collapsible Tool-Call Pills:** When the agent invokes tools (like `Skill Workshop create`), they render as compact, expandable pills with red wrench icons instead of flooding the conversation with raw JSON logs.
* **Structured Tool Output Cards:** Tool outputs appear in a clearly bordered `Tool` card with a `> Context` chip and clean Markdown/monospace file listings.
* **Live Context Budget Pill:** Floating directly above the input box is a real-time progress meter (`33% context used 42.8k / 128k`). This solves a classic single-agent problem: you can *see* when a session is getting bloated and hit `+ New session` or `Export` before accuracy degrades.
* **Voice & Quick Controls:** Bottom-left has `Attach file`, `Start Talk` (hands-free voice mode), and settings; bottom-right has `+ New session`, `Export`, and `Send`.

---

### 3. Control UI — Skill Workshop (Human-in-the-Loop Governance)

![OpenClaw Skill Workshop Board](../designs/references/openclaw-skill-workshop.png)

**Why this screen matters:**
* When you ask OpenClaw to learn a new repeatable workflow (like `launch-checklist`), it does **not** blindly modify its own instructions. Instead, it creates a **proposal** inside the **Skill Workshop**.
* **Status Pipeline Tabs:** `All`, `Pending`, `Applied`, `Rejected`, `Quarantined`, and `Stale`—giving you auditability over everything your agent knows how to do.
* **Master-Detail Review Pane:** Click a proposal on the left (`Create launch-checklist`, `Create flat-hunt`, `Create weekend-trip-planner`), inspect the exact Markdown instructions and support files on the right, and click **`Apply`**, **`Revise`**, or **`Reject`** at the bottom.

---

### 4. Multiplayer Workspace & Full-Screen Dashboard Mode

![OpenClaw Multiplayer Workspace Dashboard](../designs/references/openclaw-multiplayer-workspace.png)

**How it scales from solo to team:**
* **Top-Right View Switcher (`Chat | Split | Dashboard`):** You can toggle seamlessly between pure chat, split Chat + Canvas, or a full-width interactive dashboard/newsroom artifact.
* **Shared Sidebar + Live Presence:** On the left are shared team boards (`CI Status`, `Workboard`, `Activity`, `The Daily Claw`) plus an **`ONLINE`** roster of teammates and an inbox notification badge—turning an AI agent into a multiplayer operating space.

---

## Part 2: Hermes Agent (Nous Research) — Real Webapp & Admin Dashboard

Hermes Agent intentionally splits its user experience into **two distinct interfaces**:
1. A sleek, dark-navy **Webapp / Desktop Client** (`hermesagent.com/app`) for smooth everyday conversations, multi-agent folders, and 1-click actions.
2. A deeply transparent **Self-Hosted Admin Dashboard** (`hermes dashboard`) styled in its signature **"HERMES TEAL"** retro-editorial theme, exposing every operational dial—sessions, memory files, cron jobs, API key pools, and a multi-agent Kanban board.

### 5. Modern Hermes Agent Webapp (Chat + Structured Action Cards)

![Hermes Agent Modern Webapp](../designs/references/hermes-webapp.png)

**What you are looking at:**
* **Far-left Icon Rail:** Dedicated icons for Chat, Agents, Skills, MCP/Plugins, Files, Schedules/Cron, Notifications, and Settings.
* **Agent-Grouped Left Sidebar (`Hermes Agent // NOUS RESEARCH`):** Includes `New Session (⌘N)`, `Pinned` conversations (`Morning briefing`, `Kyoto in March`), and **visual Agent folders**—`Personal` (highlighted in indigo with `3 chats` nested under it: `Inbox for today`, `School pickup schedule`, `Weekend plans`) and `Household` (`1 chat`). You visually separate different areas of life or business into distinct agents right in the sidebar.
* **Action-First Chat Stream:**
  * Collapsible status pill: `✓ Read 48 new emails in Gmail · 36s`.
  * **Rich Interactive Card:** `Needs a reply today · 4 emails · 3 drafts ready` with sender, timestamps, draft statuses, and an `Open` button.
  * **Numbered 1-Click Next Steps:** `1 Review the drafts`, `2 Send all 3 now`, `3 Do this every morning at 8`. Instead of typing paragraphs back and forth, Hermes turns multi-step workflows into instant clickable choices.
* **Composer Box:** Displays the active model (`Gemini-4-neon`), `+` attachment/context button, mic icon, and `Send` over a warm subtle bottom accent bar.

---

### 6. Hermes Local Web Dashboard — Omnichannel Sessions View

![Hermes Local Dashboard Sessions](../designs/references/hermes-dashboard-sessions.png)

**What you are looking at:**
* **Signature "HERMES TEAL" Aesthetic:** Deep forest-teal backdrop with subtle classical texture, crisp serif/monospace headers, fine hairline borders, cream action buttons, and green `Live` indicators.
* **Complete Engine Visibility (Left Sidebar):** Every subsystem has its own tab—`SESSIONS`, `MODELS`, `LOGS`, `CRON`, `SKILLS`, `PLUGINS`, `MCP`, `WEBHOOKS`, `PAIRING`, `PROFILES`, `CONFIG`, `KEYS`—plus live `Gateway Status`, `Restart Gateway`, and `Update Hermes` buttons at the bottom.
* **Unified Multi-Channel Inbox:** Notice the top chips (`cron: 1`, `discord: 1`, `telegram: 1`, `cli: 1`). Every conversation across your terminal, Telegram, Discord, and scheduled cron jobs appears in one searchable list where you can inspect, rename, export, or prune old sessions.

---

### 7. Hermes Local Web Dashboard — System, Memory & Credential Pool

![Hermes Local Dashboard System and Memory](../designs/references/hermes-dashboard-system.png)

**Why builders love this screen:**
* **Skill Curator:** Shows whether Hermes's automated skill-refinement loop is `active` (`every 168h`), with manual `Pause` and `Run now` triggers.
* **Gateway Lifecycle:** Explicit `START`, `RESTART`, and `STOP` buttons to control the background daemon without touching a terminal.
* **Transparent Memory Panel:** Shows your memory provider (`Built-in only` or external via `hermes memory setup`), exact byte sizes of your plain-text memory files (`MEMORY.md`, `USER.md`), and individual red reset controls (`Reset MEMORY.md`, `Reset USER.md`, `Reset all`). Nothing is hidden in an opaque black box.
* **Credential Pool:** Manage multiple provider API keys (`openrouter`, `NOUS`, etc.) with labels and instant revocation right in the browser.

---

### 8. Hermes Dashboard — Multi-Agent Kanban Board

![Hermes Multi-Agent Kanban Board](../designs/references/hermes-dashboard-kanban.png)

**This connects directly back to your first question about Multi-AI Agent systems:**
* Instead of guessing what multiple agents are doing in the background, Hermes visualizes a **multi-agent workforce as a live Kanban board**: `TRIAGE` → `TODO` → `READY` → `IN PROGRESS` → `BLOCKED` → `DONE`.
* **Swimlanes by Agent Profile (`LANES BY PROFILE`):** Look at the `IN PROGRESS` column—each specialist AI agent has its own lane:
  * **`BACKEND-DEV`** → *Implement Auth API Endpoints*
  * **`COPYWRITER`** → *Generate Product Description: SKU-1003*
  * **`TRANSCRIBER`** → *Transcribe Q3 Customer Call #3*
  * **`TRANSLATOR`** → *Translate Homepage to German*
* **Human-in-the-Loop Escalation:** When an agent hits a wall (`Deploy to Staging (Missing Creds)`), the card automatically lands in **`BLOCKED — Worker asked for human input`** so you only step in when genuinely needed, and **`NUDGE DISPATCHER`** lets you manually wake the task router at any time.

---

## Deep Comparison: How the Two UIs Think Differently

| Design Dimension | OpenClaw | Hermes Agent (Nous Research) |
| :--- | :--- | :--- |
| **Visual Personality** | Sleek obsidian + coral-red; modern business/SaaS workspace feel | Two faces: midnight-navy consumer Webapp + iconic dark "Hermes Teal" ops console |
| **Core Layout Pattern** | **Chat + Side-by-Side Live Canvas** (`Chat \| Split \| Dashboard`) | **Agent-Grouped Chat** (Webapp) + **12-Tab Control Panel & Kanban Board** (Dashboard) |
| **How Work Is Organized** | By **business topic / thread** (`Overdue invoices`, `Friday payroll`) & shared team workspaces | By **Agent persona** (`Personal`, `Household`) and **Kanban specialist profiles** (`BACKEND-DEV`, `COPYWRITER`, etc.) |
| **How You Steer the Agent** | Natural chat + live generated dashboards + Skill Workshop `Apply / Revise / Reject` | Structured summary cards + numbered **1-click follow-ups** + Kanban dispatcher & direct memory/skill controls |
| **Operational Transparency** | Floating **context-usage meter** (`33% · 42.8k / 128k`), collapsible tool pills, permission shield | Explicit **Gateway controls**, `MEMORY.md` / `USER.md` byte sizes & resets, credential pools, omnichannel session logs |
| **Best Fit Visually** | Solo founder or small team wanting **chat-to-dashboard** operations and multiplayer visibility | Power user or builder wanting **clean daily chat** *plus* **full mission-control visibility** over memory, keys, channels, and multi-agent tasks |
