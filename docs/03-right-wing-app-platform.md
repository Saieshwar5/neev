# Neev — Right Wing Design (Customizable App Platform & Maximize-to-Floating Agent)

> **Evolution Notice (v4 Implemented):** The always-open Right Wing evolved into the **Agent-First Adaptive Viewport**: the agent now executes browser/tool tasks silently in the background by default, and opens a **60% Right Adaptive Viewport** (browser takeover, native Neev Drive document/CSV/PDF/Office/HTML/image viewer, visual articles, or sandboxed custom apps) only when presenting deliverables or requesting user login/approval — while chat shifts smoothly to 40% with a **Floating Companion Pill**. Real Chromium also auto-sleeps at 0% CPU when idle. See **[08 — Neev v4 Architecture & Design Evolution](08-context-memory-and-architecture-evolution.md)**.

![Neev Maximized Custom Mail App & Floating Agent Popover](../designs/renders/02-neev-maximized-mail-floating-agent.jpg)

> **Interactive Prototype:** Open [`prototypes/02-neev-right-apps-maximize.html`](../prototypes/02-neev-right-apps-maximize.html) directly in a browser.

---

## How the Right-Side App Platform Works Safely & Cleanly

### 1. Real Capabilities Without Exposing Credentials (`window.neevBridge`)
Custom AI-built Right Apps (like your own Mail App, Invoice Ledger, or CRM) never touch raw Gmail OAuth tokens or Stripe API keys. Instead, our headless daemon exposes a clean local SDK inside the app sandbox:
* **`neevBridge.storage`** — Per-app persistent local SQLite/JSON storage.
* **`neevBridge.mcp(server, tool, args)`** — Calls authenticated connectors in our MCP Connector Hub (e.g., `gmail: list / read / draft / delete / send`), enforcing Tier-2 Vermilion Guardrails automatically before destructive or external sends.
* **`neevBridge.agent.sendContext(payload)`** — Powers `↙ Ask Agent` buttons inside any custom app, beaming the selected email, invoice, or CAD part straight into your Left (or Floating) Agent.

### 2. Crash-Safe Sandboxing & 1-Click Git Rollback
* Every custom app lives as a portable single-folder package (`~/neev/apps/<app-id>/` with `manifest.json` + `App.tsx`) and runs inside an isolated iframe/webview with a hard Error Boundary.
* Every AI edit auto-commits locally (`v1 → v2 → v3`) so a broken edit never crashes Neev — you immediately get **`Auto-Fix with Agent`** or **`Rollback to Previous Version`**.

### 3. Four Unified Viewport Runtimes Behind One Center Spine
| Runtime Type | Examples | How It Runs |
| :--- | :--- | :--- |
| **`native`** | `Home` Courtyard | First-party React view bundled inside Neev |
| **`browser`** | Mini Browser, frameless pinned URLs (Shopify, Figma, Onshape, Notion) | Native Electron `<webview>` on Linux Desktop (persistent cookies/logins, background subagent tab pills, `Take Over`); streams via CDP/WebRTC on Linux Server Web (v0.2) |
| **`custom-app`** | Custom Mail App, Invoice Ledger, Lead CRM, Inventory Tracker | Sandboxed React/TSX built via async job with `esbuild`, auto-styled with `packages/ui-kit` Modernist Indian tokens |
| **`heavy-tool`** | 3D Parametric CAD, Code IDE | WebGL/WASM CAD (Three.js, OpenCascade.js, CadQuery) or embedded local tool viewports (v0.3) |

* **LRU Keep-Alive Pool:** Keeps the 3–4 most recently used Right Apps alive in RAM (0ms switching without losing scroll/form state) and suspends idle ones cleanly.

### 4. Symmetric Maximize (`Alt+M` & `Alt+L`)
* **Maximize Right (`Alt+M`):** Collapses the entire Left Sidebar + Left Wing to `0px`, giving your Mail App, Mini Browser, or CAD ~96% of the screen while keeping the slim App Spine on the far-left edge. Your Agent morphs into a bottom-right **Floating Agent Pill** (Avatar + Vermilion permission badge + Turmeric worker pulse) that expands on click or **`Alt+Space`** into a compact **Floating Agent Popover** (`CHAT | ACT` + `◧ Restore Split`).
* **Maximize Left (`Alt+L`):** Collapses the Right Wing completely for fullscreen `CHAT` or `ACTIVITY`, keeping only the slim App Spine neatly along the far-right edge to snap back into Split View in one click.
