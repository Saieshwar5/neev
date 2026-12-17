# Neev (नींव) — Personal Company Operating System

> **Your own 24/7 foundation for running an entire company solo** — bringing together BYOS subscriptions (`claude`, `agy`, `codex` CLIs) + `pi` APIs (OpenRouter), a single harness-agnostic sleep-consolidated memory, a non-blocking asynchronous job engine, and a living Right-Side app platform in a **Modernist Indian** visual language.

![Neev — Dual-Wing Activity View & Founder Courtyard](designs/renders/01-neev-left-activity-and-courtyard.jpg)

![Neev — Maximized Custom Mail App & Floating Agent System](designs/renders/02-neev-maximized-mail-floating-agent.jpg)

---

## What Is Neev?

**Neev** (*नींव — "Foundation"*) is **"T3 Code for General Work & Running a Solo Company"**:

* **Bring Your Own Subscriptions + APIs (Zero Lock-In):** You own the UI, the unified memory, the custom apps, and the 24/7 headless server daemon (running on either your **personal Linux laptop** or a **cloud Linux VPS**). Underneath, plug in `claude` CLI, `agy` CLI, `codex` CLI, and `pi` SDK (`pi-ai` / `pi-agent-core` → OpenRouter) with **mid-thread runner switching** and **rate-limit failover**.
* **1 Unified Customizable Co-Founder + Ephemeral Subagents:** Give your agent a custom **Name, Avatar, and Personality** (`IDENTITY.md`). Talk in **one continuous Infinite Timeline** (automatically organized into read-only **Topic Chapters** in the slim Far-Left Sidebar), while heavy/parallel tasks automatically offload into **non-blocking Async Background Jobs** and disposable subagents so Chat never freezes.
* **Two Clean Left Views (`CHAT` vs. `ACTIVITY`) + Top Shutter Customization:** Keep human dialogue calm in `CHAT`; switch to `ACTIVITY` for zero-chat live execution, **Needs Permission** (Vermilion Tier-2 gates), **Needs Input** clarifications, live subagent controls (`Peek / Steer / Pause / Kill`), and fire-and-forget `⚡ Queue` tasks.
* **Sleep-Consolidated Harness-Agnostic Memory:** Exposed locally via **Memory MCP Server + CLI** backed by **SQLite FTS5 + GBrain-style Compiled Markdown (`COMPANY.md`, `MEMORY.md`, `[[wikilink]]` graph)**. All-day verbatim capture + rolling context compaction, followed by a **Nightly Sleep Consolidation** batch with agent-classified permanence (`Immutable` / `Long` / `Medium` / `Short`), bi-temporal contradiction succession (`valid_until`), and soft decay into Cold Archive.
* **Living Right-Side App Platform + Symmetric Maximize:** Strictly **1 active interactive viewport** on the Right (`Home` Courtyard, real **Mini Browser**, pinned URLs, and **AI-Built Custom Working Apps** like your own Mail App wired safely through `window.neevBridge` + MCP Hub + Git Rollback). Press **`Alt+M`** to maximize the Right App into 100% fullscreen with a **Floating Agent System** (`Alt+Space`), or **`Alt+L`** to maximize the Left Agent wing.
* **Modernist Indian Design System (Zero Kitsch):** Grounded warm **Limestone Day** & deep **Volcanic Basalt Night** materiality, stepped architectural elevation, zero permanent top headers, mechanical Top Shutters (`Alt+1` / `Alt+2`), and fearless functional pigments (Terracotta, Indian Cobalt, Tulsi Emerald, Turmeric, Kumkum Vermilion).

---

## Repository Map

### Specifications & Design Docs (`docs/`)
* **[01 — Master Specification (v3.5)](docs/01-master-specification.md)** — Complete product thesis, Brain + Local Node (`neev-node`) architecture, hybrid runner layer, non-blocking async job engine, sleep-consolidated memory, shared raw-CDP browser, Right-Side `neevBridge` SDK, and 4-milestone `v0.1` build plan.
* **[02 — Left Wing Design (`CHAT` vs. `ACTIVITY` + Customization Shutter)](docs/02-left-wing-chat-and-activity.md)** — Deep dive on the dual Left views, auto-organized Topic Sidebar, live worker controls, and UX refinements.
* **[03 — Right Wing Design (Custom App Platform + Maximize to Floating Agent)](docs/03-right-wing-app-platform.md)** — How custom AI-built working apps (Mail, CRM, Ledger), Mini Browser, and CAD run safely via `neevBridge` + Git rollback, plus Symmetric Maximize.
* **[04 — Reference Research: OpenClaw vs. Hermes Agent UI Teardown](docs/04-design-evolution-and-research.md)** — Real screenshots and UX lessons from OpenClaw and Nous Research's Hermes Agent.
* **[06 — Reference Reuse, Brain + Local Node & Adopted Patterns (v3.5)](docs/06-reference-reuse-architecture.md)** — The **Brain (`neevd`) + Local Machine Node (`neev-node`)** hybrid topology plus all **40 locked engineering & product patterns** across v0.1 and v0.2.
* **[07 — Right-Wing Custom App Runtime & Self-Updating Apps](docs/07-right-wing-custom-app-runtime.md)** — Exact end-to-end architecture of AI-built Right Apps (`manifest.json` + optional `sync.ts` + `App.tsx`), React/`esbuild`/`@neev/ui-kit`, zero-LLM-token background sync (API/IMAP, No-API Browser Routines, Pure Local SQLite), `window.neevBridge`, Shadow Preview, and open-source MCP Apps compatibility.

### Visual Renders (`designs/renders/`)
* [`01-neev-left-activity-and-courtyard.jpg`](designs/renders/01-neev-left-activity-and-courtyard.jpg) — Dual-Wing Activity View + Founder Courtyard (Limestone Day)
* [`02-neev-maximized-mail-floating-agent.jpg`](designs/renders/02-neev-maximized-mail-floating-agent.jpg) — Maximized Custom AI-Built Mail App + Floating Agent Popover
* [`03-neev-d2c-cad-viewport-concept.jpg`](designs/renders/03-neev-d2c-cad-viewport-concept.jpg) — Future v0.3 Maker/D2C 3D Parametric CAD Viewport Concept

### Clickable HTML Prototypes (`prototypes/`)
Open any file directly in your browser to interact with the UI concepts:
* [`01-neev-left-chat-vs-activity.html`](prototypes/01-neev-left-chat-vs-activity.html) — Full Left Wing `CHAT` / `ACTIVITY` toggle, Agent Customization Top Shutter, Memory Inspector, and Auto-Topic Sidebar
* [`02-neev-right-apps-maximize.html`](prototypes/02-neev-right-apps-maximize.html) — Working custom Mail App, Mini Browser, 3D CAD, `+ Build Custom App`, and **`Alt+M` Maximize → Floating Agent**
* [`03-neev-modernist-base-shell.html`](prototypes/03-neev-modernist-base-shell.html) — Zero-kitsch Modernist Indian Limestone / Basalt materiality & Dual Top Shutter shell
* [`04-neev-d2c-3d-cad-studio.html`](prototypes/04-neev-d2c-3d-cad-studio.html) — Interactive rotatable 3D HTML5 Canvas CAD + Browser + D2C Storefront prototype
* [`prototypes/explorations/`](prototypes/explorations/) — Alternative spatial UI explorations (*Nabhya* Radial Chakra, *ThaliOS* Multi-Vessel Sutra Threads, *PothiOS* Folding Folios)

---

## Roadmap

1. **v0.1 (Local-First Desktop + Tailscale Remote MVP):** Headless TypeScript Brain (`neevd`) + in-process Local Node (`neev-node`) + React/Vite Modernist Indian UI + Linux Electron Wrapper + BYOS CLIs (`claude`, `agy`, `codex`) & `pi`/OpenRouter (3-slot tiering + Second Opinion) + Non-Blocking SQLite Async Jobs + Sleep-Consolidated Memory MCP & Know-How Notebooks + Shared Raw-CDP Real Chromium Browser + 24/7 Proactive Engine (Prepare Mode, Shadow Mode, Red Button) + Right `Home`, Artifact Viewer, App Quartet & reactive Custom Apps (`neevBridge.db` + Shadow Preview).
2. **v0.2 (Cloud Brain + Remote `neev-node` + Vectors):** Split `neevd` (Cloud 24/7) ↔ `neev-node` (Local residential Browser, GPU/CAD WebRTC streaming, BYOS CLIs, Wake-on-Return TTL, 60s QR pairing, local `policy.json`), `sqlite-vec` semantic vectors + RRF, auto git worktrees, IMAP inbox watcher, and local Whisper voice input.
3. **v0.3–v1.0 (Maker Viewports & Mobile):** First-class 3D/CAD & Code viewports, Mobile Companion App synced to your Linux server daemon, and shareable community Custom Apps & Skills.
