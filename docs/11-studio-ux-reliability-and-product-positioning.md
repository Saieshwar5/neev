# 11 — Studio UX Polish, Reliability Hardening & Product Positioning

> **Status:** Live Implemented Architecture (`v7.2` — commits `966d4e1`, `f68df71`, `3e6b590`, `4304a43`, `a0c7bf9`)  
> **Primary Modules:** `packages/daemon/src/connectors/google.ts`, `packages/daemon/src/connectors/google-suite.ts`, `packages/daemon/src/connectors/live-engine.ts`, `packages/daemon/src/gate.ts`, `packages/daemon/src/store.ts`, `packages/daemon/src/engine/task-engine.ts`, `packages/desktop/src/browser-stage.ts`, `packages/desktop/src/main.ts`, `packages/web/src/App.tsx`, `packages/web/src/components/RoutinesStudio.tsx`, `packages/web/src/components/IntegrationsStudio.tsx`, `packages/web/src/components/NeedsMeCard.tsx`, `packages/web/src/components/InlineAgentWidgets.tsx`, `packages/web/src/components/LeftWing.tsx`

---

## 1. Native Gmail MIME Multipart Attachments

Neev's built-in Gmail connector now sends and drafts **real file attachments** (PDFs, images, CSVs, Office docs, 3D STEP/STL/FCStd CAD files, ZIP archives) up to **~18 MB raw (~25 MB Base64)**:

- **RFC 2822 `multipart/mixed` Encoder (`packages/daemon/src/connectors/google.ts`):** `buildRfc2822Message()` and `guessAttachmentMimeType()` build plain `text/plain` messages when there are no attachments and valid Base64 `multipart/mixed` messages when attachments are included.
- **Large-Payload Upload Transport:** Instead of passing huge Base64 payloads on the command line (which hits Linux `argv` limits), `sendMail()` and `createDraft()` write `msg.eml` inside an isolated temporary directory and invoke `gws` with `cwd: tmpDir` and `--upload msg.eml --upload-content-type message/rfc822` (cleaning up in `finally {}`).
- **Unified Tool & HTTP Surface:** `gmail_send`, `gmail_create_draft` (`packages/daemon/src/tools/connector-tools.ts`), and `POST /api/connectors/gmail/send` (`packages/daemon/src/server.ts`) all accept `attachments?: string[]`, resolved safely through `NeevDrive.resolveLocalReference()`.

---

## 2. Chat-Native Interactions & Human-Readable Approvals

### Option C — Hybrid Smart Chat-Native Choices (`InlineAgentWidgets.tsx`)
Replaced boxed `1-TAP` cards with chat-native interactions that adapt automatically to content length:
- **Short choices (`≤ 26` chars, no subtitle):** Render as lightweight floating reply chips directly under the message.
- **Longer or multi-line choices:** Render as full-width hairline action rows with auto-inferred icons and `›` chevrons.
- **Natural Replies:** Clicking a choice sends the natural choice text directly (removing robotic `"Selected option: "` prefixes).

### Human-Readable Approval Cards (`LeftWing.tsx` & `NeedsMeCard.tsx`)
Replaced raw JSON dumps, `sha256:` hashes, and developer jargon (`Gated by ActionGate`) across both inline chat and `Home → Needs You`:
- **Email Envelope Preview (`gmail_send` / `gmail_create_draft`):** Displays `To`, `Cc`, `Subject`, formatted multi-line body, `📎` attachment filename pills, natural buttons (`Send Email` / `Cancel`), and collapses raw JSON under `Details` / `Technical details`.
- **Clean Key-Value Previews:** All other gated actions show friendly labels (`Query`, `File`, `Path`, `Recipient`, `Repository`) and plain-English explanations (`reason` + originating `taskTitle`).
- **1-Line Settled Receipts:** Once approved or declined in chat, inline approval cards collapse cleanly into a compact receipt line.

---

## 3. ActionGate & Proactive Autonomy Hardening

| Problem Solved | Architectural Fix |
| :--- | :--- |
| **Read-only calls stalling in `Needs Me`** | Exempted `actionKind === "read"` from `ActionGate.BURST_CAP_PER_TURN = 20` and switched mutating burst tracking to a 60-second sliding window (`packages/daemon/src/gate.ts`). |
| **Zombie approvals lingering across daemon restarts** | Added `ActionGate.expireOrphanedOnStartup()` on `NeevDaemon.start()` plus persistent 5-minute SQLite expiry (`store.expireStaleApprovals`) and `findWaitingApprovalByHash` deduplication so retries never spawn duplicate cards. |
| **Wrong `💳 Confirm` badge on non-money approvals** | Fixed `store.listNeedsMeItems()` so only real `money` actions use `category: "money_commitment"`, while other approvals map to `blocked_job` with context-aware icons (`✉️ Send Email`, `🗑️ Confirm Delete`, `🛡️ Tool Approval`). |
| **Multi-line `NO_ACTION` leaking into chat** | Replaced single-line `NO_ACTION_RE` with `isNoActionReply()` in `task-engine.ts` to suppress single-line, repeated multi-line (`NO_ACTION\n\nNO_ACTION`), and markdown-wrapped silence tokens without swallowing real prose, plus a defensive filter in `LeftWing.tsx`. |
| **Own sent replies & drafts self-triggering proactive Gmail checks** | Scoped `pollGmailHistory()` (`google-suite.ts`) to `labelId: "INBOX"` (excluding `DRAFT`, `SPAM`, `TRASH`, and pure `SENT`) and matched added IDs against actual synced inbox messages in `live-engine.ts`. |

---

## 4. Simplified Zero-Sub-Tab Automations Studio & Webhooks in Integrations

Guided by one clear product principle — **Chat creates natural-language rules & watchers; the Studio UI stays calm and manual**:

### Automations (`packages/web/src/components/RoutinesStudio.tsx`)
Retired all 3 overlapping sub-tabs (`Missions`, `Event Triggers`, `Quiet Hours & Log`), the legacy raw-cron `AutonomyPanel`, internal Heartbeat interval knobs, and duplicate activity logs. Opening **Automations** now presents **one clean screen**:
1. **Header Bar:** Compact `🌙 Quiet hours` dropdown (`22:00 – 07:00`, `23:00 – 07:00`, `00:00 – 07:00`, `01:00 – 08:00`, `Off (24/7)`) + **`+ New Routine`** button.
2. **Section 1 — Routines · On a Schedule (Pure Manual Visual Builder):**
   - List-first (`Active` · `Paused` · `History`) with human-readable schedule sentences and full in-place **`Edit`** (`PATCH /api/autonomy/schedules/:id`).
   - Clicking **`+ New Routine`** or **`Edit`** opens the focused 3-step manual picker (no Quick Fill text box or Starter Recipes clutter):
     1. *What should the agent do?* (Name + Instructions)
     2. *When should the agent wake up?* (`Once`, `Every N Hours`, `Daily`, `Weekly` with circular **S M T W T F S** buttons, `Monthly` with an interactive **1–28 calendar grid**, or `✨ Agent Decides` + Time chips + **Live Proof Bar showing the exact Next 3 Wake-Ups** in local time)
     3. *How should the agent report back?* (`💬 Message me in chat`, `🤫 Quiet unless changed`, `✉️ Draft & ask first` + expandable `When to stop & quiet hours`).
3. **Section 2 — Live Watching · When Events Happen (Read / Toggle Only):**
   - **Inbox & Connected Apps:** Inline toggle pills (`✓ Gmail`, `✓ Calendar`, `✓ GitHub`) for `$0` noise-filtered Draft & Ask triage.
   - **Active Watch Rules & MCP Watchers:** Clean read-only list of rules created via Chat (`trigger_manage`) with ONLY `Test` / `Check`, On/Off switch, and `✕` Delete — plus a 1-click **`Need a Webhook URL? → Integrations`** link.

### Custom Inbound Webhooks in Integrations (`IntegrationsStudio.tsx`)
Moved Inbound Webhook generation (App Name, Auth Mode `Bearer / Shopify HMAC / Stripe HMAC / GitHub HMAC / Local Open`, Copy URL, Copy `curl`, Test, and optional Tunnel URL) into a collapsible **`🔗 Custom Inbound Webhooks`** disclosure inside **Integrations**, right beside Connected Apps and MCPs where external connections naturally belong.

---

## 5. Desktop (Electron) & Web Resilience

- **Electron 4.2 GB Tab Leak Fixed (`packages/desktop/src/browser-stage.ts`):** `openTab(url)` now deduplicates existing tabs with matching normalized URLs, enforces an LRU cap of `MAX_LIVE_STAGE_TABS = 6` live `WebContentsView` tabs, evicts hidden heavy WebGL 3D viewers (`.stl`/`.glb`/Tvashter) first to protect Wayland GPU memory, and auto-recovers crashed tabs.
- **Electron Crash & Restart Recovery (`packages/desktop/src/main.ts`):** Added `did-fail-load` and `render-process-gone` listeners with automatic `ensureDaemon()` polling + reload backoff so `neev restart` or GPU hiccups never leave a black or dead Chromium error screen.
- **Seamless Web Daemon Reconnect & Update Detection (`App.tsx`, `api.ts`, `main.tsx`, `server.ts`):**
  - Never unmounts an already-loaded UI on transient daemon disconnects — displays a non-blocking `"Reconnecting to Neev daemon…"` top banner with 1.5s retry and SSE `onOpen` auto-resync.
  - Exposes `webBuildId` on `/api/bootstrap` and surfaces a 1-click `"A newer Neev UI build is ready · Refresh"` pill whenever frontend assets are rebuilt while a window stays open.
  - Wraps `<App />` in `AppErrorBoundary` so runtime errors show a clean styled recovery card instead of a blank screen.

---

## 6. Product Positioning: Neev vs. OpenClaw vs. Hermes Agent

| Dimension | OpenClaw | Hermes Agent (Nous) | **Neev (Your Product)** |
| :--- | :--- | :--- | :--- |
| **Core Identity** | Headless 24/7 messaging-gateway agent (WhatsApp, Telegram, Slack, Discord, iMessage) | Self-improving terminal & cloud agent harness with auto-compiled `SKILL.md` playbooks | **Agent-First Visual Personal Company OS** (continuous chat + 60% Adaptive Viewport + structured approvals) |
| **AI Cost Model** | Primarily pay-per-token API keys | Pay-per-token APIs / OpenRouter / local LLMs | **Subscription-first + API-ready** (warm native `claude` / `codex` / `agy` CLIs + `pi-dev` API + `$0`-output `gemini-decision-2`) |
| **Memory & Context** | `USER.md`, `MEMORY.md`, daily logs, background dreaming | `user.md`, `memory.md`, SQLite FTS5 search, auto-generated `SKILL.md` | **v5 Cognitive Memory:** Markdown + Git time-travel + Ebbinghaus decay + **Prospective Memory** + **2-Hop Entity Graph** + Contradiction Gate + auto-sorted ≤500 Topic archive |
| **Visual Co-Working** | Text/screenshots in messaging apps | CLI & headless browser tools | Shared **Real Chromium + 60% Adaptive Viewport**, 8-tool Co-Design, Excel/PDF/CSV/3D `.stl` viewers, interactive HTML/SVG Articles, local Parakeet voice notes |
| **Human-in-the-Loop & Security** | Chat confirmations + workspace config | Shell / Docker / SSH / Modal sandboxing | **ActionGate Firewall** (human-readable Email Envelope cards, 1-click Undo), **8-type interactive `Needs Me`**, **AES-256-GCM Blind-Fill Password Vault** |
| **Current Roadmap Opportunities** | Native mobile messaging channels (WhatsApp/Telegram) | Automatic procedural `SKILL.md` self-learning & cloud/Docker sandboxing | Next high-leverage additions for Neev: **Hermes-style auto-learned Playbooks/Skills**, **Telegram/WhatsApp mobile companion bridge**, and **Remote Cloud Brain ↔ Local Node** |
