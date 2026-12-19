# 07 — Right-Wing Custom App Runtime & Self-Updating App Architecture

> **Status:** Implemented in `packages/daemon/src/apps/runtime.ts` (renders inside Neev v4's 60% Agent-First Adaptive Viewport; see [08 — Neev v4 Architecture & Design Evolution](08-context-memory-and-architecture-evolution.md))  
> **Core Principle:** **The AI Agent _builds_ the app once. After that, `neevd` _runs_ and _syncs_ the app deterministically with ZERO LLM tokens and `0ms` local SQLite reads.**

This document explains exactly how AI-built Right-Side apps (like a custom **Mail App**, **Supplier Order Tracker**, **CRM**, or **GST Ledger**) are built, compiled, sandboxed, synced automatically in the background, and updated without breaking.

---

## 1. The 2-Tier App Model + Open-Source MCP Apps Compatibility

| Tier | Stack | Compile Time | Best For |
| :--- | :--- | :--- | :--- |
| **Tier 1 — Instant Declarative Views** | Built-in **App Quartet** (`rows`, `fields`, `form`, `confirm`) + **Universal Artifact Viewer** (PDF, CSV, Markdown, diffs, images, JSON) | `0ms` (no compile) | Instant tables, quick reviews, approvals, and file previews. |
| **Tier 2 — Full AI-Built Custom Apps** | **React 19 + TypeScript + Tailwind CSS + `@neev/ui-kit` + `esbuild`** inside `<iframe sandbox="allow-scripts">` | `~50–100ms` | Full interactive software: Mail Client, CRM, Order Tracker, Inventory, Ledger, Dashboards. |
| **Bonus — Open-Source MCP Apps** | `@modelcontextprotocol/ext-apps` (same sandboxed `<iframe>` + `postMessage` pattern) | Pre-built by MCP server | Plug-and-play interactive UIs shipped by external MCP servers. |

### Why React + `esbuild` + `@neev/ui-kit`?
* **React + TypeScript:** Every LLM (`claude`, `agy`, `codex`, `pi`/OpenRouter) produces cleaner, higher first-shot compile rates in React TSX than any other framework.
* **`esbuild` (Single Shared Runtime):** Compiles `App.tsx` in under `100ms` directly inside `neevd`—**zero Docker containers, zero extra dev-server ports, and zero per-app `node_modules`**.
* **`@neev/ui-kit` (Radix/Base UI + Tailwind + Modernist Indian Tokens):** Pre-bundled with ~15–20 accessible primitives (`Page`, `SplitPane`, `Card`, `Tabs`, `Drawer`, `DataTable`, `List`, `MetricTile`, `Chart`, `Badge`, `Button`, `Input`, `Select`, `Form`, `ConfirmBar`) plus hooks (`useNeevQuery`, `useNeevSubscribe`, `useNeevDb`). The AI writes clean business logic instead of reinventing CSS, and every custom app automatically matches Neev's **Limestone Day / Basalt Night** aesthetic.

---

## 2. How a Self-Updating App Works (Zero LLM Cost at Runtime)

```text
  EXTERNAL SERVICE (Gmail API / IMAP / Stripe / Shopify / No-API Portal)
                      │
                      ▼  (1) Deterministic sync every 60s or on Webhook — 0 LLM tokens!
  ┌─────────────────────────────────────────────────────────────────────┐
  │  neevd CONNECTOR HUB + APP SYNC WORKER (~/neev/apps/<id>/sync.ts)   │
  │  • Uses sealed credentials in neevd (never exposed to the iframe)   │
  │  • Pulls delta updates → upserts into namespaced SQLite (app_<id>)  │
  │  • Broadcasts lightweight SSE event: "app:<id>:updated"             │
  └───────────────────┬─────────────────────────────────────────────────┘
                      │
                      ▼  (2) Instant <50ms live UI refresh — 0 LLM tokens!
  ┌─────────────────────────────────────────────────────────────────────┐
  │  RIGHT WING SANDBOXED IFRAME (~/neev/apps/<id>/App.tsx)             │
  │  • Reads local SQLite immediately (0ms tab switch, works offline!)  │
  │  • User clicks Open / Delete / Archive / Send → calls neevBridge    │
  │  • ONLY invokes your AI Agent when YOU ask ("Draft reply", etc.)    │
  └─────────────────────────────────────────────────────────────────────┘
```

### Concrete Walkthrough: Your Custom Mail App
1. **Background auto-update:** Every 60 seconds (or via push webhook), `sync.ts` runs inside `neevd`, fetches new threads through your already-connected **Gmail** or **IMAP** connector, writes them into `app_mail` in `index.sqlite`, and emits `app:mail:updated`. Your Mail App refreshes live in `<50ms`—**\$0 / 0 LLM tokens**.
2. **Reading & organizing:** Clicking an email reads straight from local SQLite (`0ms`). Clicking **Archive / Delete / Star / Send** calls `neevBridge.mcp("gmail", ...)` directly through `neevd` (pure API call, zero AI latency; irreversible actions respect Neev's `Gate` rules).
3. **AI Co-Working on demand:** Clicking **"Draft Reply with Neev"** calls `neevBridge.agent.sendContext({ type: "email", threadId })` so your agent in `CHAT` immediately sees that exact thread without copy-pasting.

---

## 3. The 3 Data Patterns (Covering Every Possible App)

| Pattern | Example Apps | Data Source | Updates Automatically? |
| :--- | :--- | :--- | :--- |
| **1. Official API / Protocol Apps** | Mail (Gmail API / IMAP+SMTP), Stripe Revenue, Shopify Orders, GitHub PRs, Calendar | Neev's central **Connector / MCP Hub** (connect once, shared by Agent + all Apps) | Yes — via `sync.ts` timer or incoming Webhook (0 LLM tokens). |
| **2. No-API Website Apps** | Indian Supplier Portals, GST Portal, Courier Tracking, Marketplace Seller Dashboards | Local **`neev-node` Browser Routine** (`.routine` / isolated-world `browser fetch` using your residential Chromium session) | Yes — `sync.ts` triggers the saved routine every 15–30m and saves rows to SQLite (0 LLM tokens). |
| **3. Pure Local Company Apps** | Personal CRM, Expense Ledger, Product Roadmap, Inventory Tracker | Own namespaced SQLite tables (`app_<id>`) via `neevBridge.db` | Yes — live-shared between your clicks in the Right App AND your AI Agent in `CHAT` / `ACTIVITY`. |

---

## 4. Portable 3-File App Folder (`~/neev/apps/<app-id>/`)

Every AI-built app is a tiny, self-contained, Git-versioned folder on disk:

```text
~/neev/apps/mail/
├── manifest.json     # Metadata, declared capabilities, and optional background sync trigger
├── sync.ts           # (Optional) Deterministic background worker executed inside neevd
└── App.tsx           # React UI compiled via esbuild → served at /apps/mail/
```

### Example `manifest.json`
```json
{
  "id": "mail",
  "name": "Mail",
  "icon": "mail",
  "pigment": "cobalt",
  "capabilities": ["mcp:gmail", "db:app_mail", "agent:context"],
  "sync": {
    "entry": "sync.ts",
    "intervalSeconds": 60,
    "webhook": "gmail-push"
  }
}
```

### Security & Capability Enforcement
* **Strict Least Privilege:** `neevd` checks `manifest.json` on *every* `neevBridge` call and `sync.ts` execution. A Mail app with `["mcp:gmail", "db:app_mail"]` is hard-blocked from calling `bash`, `mcp:stripe`, or reading another app's tables.
* **Zero Secrets in UI:** OAuth tokens and IMAP passwords stay sealed inside `neevd`'s write-only credential store and OS keyring—never visible to the iframe or the LLM.
* **Safe `sync.ts` Execution:** Background sync workers run with bounded timeouts, zero raw shell access, and access *only* to declared connectors + the app's own `app_<id>` SQLite namespace.

---

## 5. `window.neevBridge` SDK Contract

Injected automatically into every Tier-2 Custom App iframe (`postMessage` JSON-RPC to parent shell → `neevd`):

| Method | Purpose |
| :--- | :--- |
| `neevBridge.db.query(sql, params)` / `.exec(...)` | Read/write the app's own namespaced SQLite tables (`app_<id>`), also queryable by your AI Agent in Chat. |
| `neevBridge.mcp(server, tool, args)` | Call an authorized Connector / MCP tool through `neevd` (subject to `manifest.json` capabilities + unified `Gate` + Outbound Audit Log). |
| `neevBridge.routine(name, params)` | Trigger an authorized local `neev-node` Browser Routine for no-API websites. |
| `neevBridge.subscribe(channel, cb)` | Live push notifications from `neevd`'s thin SSE invalidation stream (`app:<id>:updated`, `db:app_<id>`). |
| `neevBridge.agent.sendContext(item)` | Send a selected email, invoice, or record straight into `CHAT` for co-working with your AI Agent. |
| `neevBridge.files.read/write(path)` | Scoped access to `~/neev/files/` (only if declared in `manifest.json`). |

---

## 6. Safe Editing Lifecycle: Shadow Preview + Git Rollback

When you tell Neev *"Add a Kanban view to my CRM app"* or *"Add quick snooze buttons to Mail"*:
1. **Async Build Job:** Runs in the background so `CHAT` never freezes; a subtle pulsing pill appears on the Center Spine.
2. **Shadow Compilation & Smoke Check:** `neevd` compiles the updated `App.tsx` into a shadow bundle and verifies zero TypeScript/esbuild errors and zero uncaught runtime console errors inside a hidden error-bounded check—**never overwriting your live working app mid-edit**.
3. **Shadow Preview (`v3 live ↔ v4 preview`):** You can inspect the new version before swapping it live (or auto-swap on clean compile).
4. **Auto-Commit & 1-Click Rollback:** Every accepted edit is auto-committed in `~/neev/apps/<id>/`'s local Git history (`v1 → v2 → v3`) so you can roll back any change in one click.
5. **LRU Warm Keep-Alive:** The 3–4 most recently used Right Apps remain warm in memory for instant `0ms` tab switching.
