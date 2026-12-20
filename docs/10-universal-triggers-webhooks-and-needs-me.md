# 10 — Neev v7: Universal Event Triggers, Inbound Webhooks, \$0 MCP Watchers & 8-Type Interactive `Needs Me`

> **Status:** Live Implemented Architecture (`v7` — commit `5a7c856`, UI simplified & hardened in `f68df71` / `a0c7bf9`)  
> **Primary Modules:** `packages/core/src/index.ts`, `packages/core/src/connectors.ts`, `packages/daemon/src/autonomy/webhooks.ts`, `packages/daemon/src/autonomy/mcp-watchers.ts`, `packages/daemon/src/autonomy/needs-me-engine.ts`, `packages/daemon/src/autonomy/engine.ts`, `packages/daemon/src/tools/registry.ts`, `packages/web/src/components/NeedsMeCard.tsx`, `packages/web/src/components/RoutinesStudio.tsx`, `packages/web/src/components/IntegrationsStudio.tsx`

---

## 1. Universal Event Trigger Architecture (One Bus for Everything)

To run a real company autonomously, **any external system** — Gmail, Calendar, GitHub, future connected MCPs (Shopify, Stripe, Linear, Instagram), OR your own custom backend/scripts — must be able to wake your agent safely without custom glue code per app.

```mermaid
flowchart LR
    A["1. Native Connectors<br/>(Gmail, Calendar, Drive, GitHub)"] --> BUS["Unified LiveConnectorEvent Bus<br/>(SQLite + EventBroker)"]
    B["2. Universal Inbound Webhooks<br/>POST /api/webhooks/in/:hookId<br/>(Shopify, Stripe, Custom Systems)"] --> BUS
    C["3. $0 MCP Delta Watchers<br/>(Read-Only Tool Diff Pollers)<br/>(Any Connected MCP Server)"] --> BUS
    BUS --> MATCH["EventTriggerRule Matcher<br/>(Open source, eventKind, keywords, $0 JSON conditions)"]
    MATCH --> MODE{"Action Mode"}
    MODE -->|"notify_only ($0)"| NM0["Instant Needs Me Alert Card<br/>(Bound spawn_followup on click)"]
    MODE -->|"draft_and_ask / auto_safe"| TE["Async TaskEngine Worker<br/>(<untrusted_data> wrapped + trigger_runs ledger)"]
    TE --> NM["Rich 8-Type Needs Me Card<br/>(Draft / Content / Decision / Input / Money / Handoff)"]
    NM -->|"User clicks Approve / Edit / Choose / Submit"| RES["NeedsMeEngine Callback<br/>(resume_task | spawn_followup | invoke_tool | Mission close | Memory learn)"]
```

### The 3 Universal Ingestion Pathways

1. **Pathway 1 — Native Built-In Connectors (`packages/daemon/src/connectors/live-engine.ts`)**
   - Gmail (`historyId` delta scoped to `labelId: "INBOX"` and matched against synced inbox messages so outbound replies/drafts never self-trigger), Calendar (upcoming & schedule updates), Drive (`changes.list`), and GitHub (`If-Modified-Since` 304).
2. **Pathway 2 — Universal Inbound Webhooks (`POST /api/webhooks/in/:hookId`, `packages/daemon/src/autonomy/webhooks.ts`)**
   - Supports any external SaaS or custom company system you build.
   - **Constant-Time Auth Verification (`verifyWebhookAuth`):**
     - `bearer`: `Authorization: Bearer <secret>` or `X-Neev-Secret: <secret>` (ideal for your own scripts, apps, cron servers, n8n).
     - `shopify_hmac`: Verifies `X-Shopify-Hmac-Sha256` (HMAC-SHA256 Base64 over exact raw UTF-8 body bytes).
     - `stripe_hmac`: Verifies `Stripe-Signature` (`t=<ts>,v1=<hex>`).
     - `github_hmac`: Verifies `X-Hub-Signature-256` (`sha256=<hex>`).
     - `none`: Local-only unauthenticated webhook for loopback experiments.
   - **Dot-Path JSON Mapping + Smart Auto-Detection (`normalizeWebhookPayload`):** Optional `eventKindPath`, `titlePath`, `summaryPath`, `dedupeKeyPath` (e.g., `ticket.subject`, `customer.email`, `order.id`), with automatic fallback for Shopify headers (`X-Shopify-Topic`), GitHub headers (`X-GitHub-Event`), Stripe (`type`), and generic JSON (`title`, `subject`, `message`, `summary`).
   - **Optional Public Base URL (`config.publicWebhookBaseUrl`):** Point Tailscale Funnel or Cloudflare Tunnel at `127.0.0.1:4747` to display ready-to-paste external URLs in Automations.
3. **Pathway 3 — \$0 MCP Delta Watchers (`packages/daemon/src/autonomy/mcp-watchers.ts`)**
   - Most remote MCP servers today (Shopify, Linear, Stripe, Notion, Zendesk) expose read tools rather than pushing real-time webhooks.
   - `McpWatcherEngine` polls a configured read-only tool on an interval (`intervalMinutes`), unwraps standard MCP `content: [{ type: "text", text }]` JSON envelopes, diffs item IDs against `mcp_watchers.seen_ids_json` in SQLite at **\$0 LLM cost**, seeds baseline IDs on initial poll so old history never floods triggers, and emits `LiveConnectorEvent`s ONLY for brand-new items.

### Example: Triggering Neev From Your Own Custom System

```bash
curl -X POST "http://127.0.0.1:4747/api/webhooks/in/wh_my_company_app" \
  -H "Authorization: Bearer neev_wh_your_secret_here" \
  -H "Content-Type: application/json" \
  -d '{
    "event": "review.posted",
    "title": "2-star product review on Insulated Bottle",
    "summary": "Customer reported a loose lid seal after 3 days",
    "rating": 2,
    "orderId": "ORD-402"
  }'
```

### Hardened Trigger Matching, Safety & `trigger_manage`
- **Open Source Matching:** Exact source (`shopify`, `gmail`, `custom_reviews`), `"mcp"` / `"mcp:<serverId>"`, `"webhook"` / `"webhook:<hookId>"`, or `"any"`.
- **\$0 Structured Payload Conditions (`evaluateTriggerConditions`):** Operators `eq`, `neq`, `contains`, `not_contains`, `gt`, `gte`, `lt`, `lte`, `exists` (e.g., `{ field: "rating", op: "lte", value: 3 }`).
- **Prompt-Injection Defense:** Every `{{title}}`, `{{summary}}`, and `{{payload}}` is wrapped inside `<untrusted_data>` before entering `TaskEngine` — external emails/reviews can never hijack instructions.
- **3 Playbook Modes (`actionMode`):**
  - `draft_and_ask` *(default)* — Agent investigates, prepares drafts/proposals, and raises a rich `Needs Me` card (never sends/mutates externally without approval).
  - `auto_safe` — Safe internal actions (summarize, save to Drive/Memory/Home panels).
  - `notify_only` — Raises an instant `alert_escalation` `Needs Me` card at **\$0 LLM cost** (with a pre-bound `spawn_followup` button so clicking **Let Agent Handle** launches the worker on demand).
- **Quiet-Hours Precision:** `notify_only` triggers and active-user sessions never silently drop events; LLM triggers respect quiet hours when the user is away.
- **Unified `trigger_manage` Tool:** Single LLM tool covering `create_trigger`, `list_triggers`, `update_trigger`, `test_trigger`, `pause_trigger`, `resume_trigger`, `delete_trigger`, `create_webhook`, `list_webhooks`, `delete_webhook`, `create_mcp_watcher`, `list_mcp_watchers`, `delete_mcp_watcher`.

---

## 2. Full 8-Type Interactive `Needs Me` System & Live Resume Engine

Previously, custom `Needs Me` cards were passive dead-ends — clicking Approve only marked SQLite `status = 'approved'` without waking the agent or executing anything. In v7, `NeedsMeEngine` (`packages/daemon/src/autonomy/needs-me-engine.ts`) turns `Needs Me` into a live two-way command center.

### The 8 First-Class Request Types (`NeedsMeKind`)

| # | Type (`kind`) | Structured Payload | Interactive Card UI (`NeedsMeCard.tsx`) | Live Action When You Respond |
| :--- | :--- | :--- | :--- | :--- |
| **1** | **`draft_review`** | `draft: { channel, recipient, subject, body, draftId?, editable?, sourceContext? }` | Channel/recipient/subject header, collapsible context, **inline editable draft `<textarea>`** | **Approve & Send** passes your `editedBody` to `invoke_tool` / `resume_task` / `spawn_followup`; **Request Changes** wakes agent to revise |
| **2** | **`content_review`** | `content: { platform?, title?, body, mediaPath?, scheduledFor? }` | Platform/schedule badges, media path/preview, editable copy box | **Approve & Publish** executes callback; **Request Changes** spawns revision worker + saves brand tone note |
| **3** | **`decision_choice`** | `choices: [{ id, label, description?, recommended? }]` | 2–6 clickable option cards with `★ Pick` tag on agent's recommendation | Clicking any option **resumes task, auto-closes linked Living Mission (`missionId`), and logs choice to v5 Memory** |
| **4** | **`input_needed`** | `fields: [{ id, label, type, placeholder?, options?, required? }]` | 1–6 typed form inputs (`text`, `number`, `select`, `boolean`) + *"Remember as default"* toggle | **Submit Answer** delivers answers straight into paused `waiting_on_you` task (`tasks.deliverNote`) & optionally saves defaults to Memory |
| **5** | **`money_approval`** | `money: { amount, currency, payee, reason?, recurring?, reversible? }` | Prominent amount/currency/payee callout + reversibility badge | **Approve Payment** runs ActionGate/bound tool; **Decline** opens inline founder-rule input saved to Memory |
| **6** | **`action_approval`** | `toolArgsPreview`, `actionKind`, `reason`, `taskTitle` (auto-attached & deduplicated by ActionGate, swept on startup) | Context-aware badge (`✉️ Send Email`, `🗑️ Confirm Delete`, `🛡️ Tool Approval`), **Email Envelope Preview** (To/Cc/Subject/Body/Attachment pills) or clean Key-Value summary + collapsible `Technical details` | **Send Email / Approve & Run** unblocks ActionGate synchronously |
| **7** | **`human_handoff`** | `handoff: { wall?, url?, instructions? }` + `rightTarget` | Wall/auth explanation + 1-click **Open Browser / Reconnect** button | **Done — Resume** sends `handoff_done` to unblock paused worker right where it stopped |
| **8** | **`alert_escalation`** | Severity/urgency, impact, recommendation | Urgent/high tag, evidence, agent's proposed next move | **Let Agent Handle** launches bound follow-up task; **Snooze 2h** or **Dismiss** |

### Executable Continuation Callbacks (`onApprove`)

Every `needs_me_raise` call can attach a typed continuation callback:
1. `{ mode: "resume_task", taskId }` — Calls `tasks.deliverNote(taskId, formattedResponse, null)` to wake a paused `waiting_on_you` worker (falls back to spawning a continuation task if the original task already exited so your decision is never lost).
2. `{ mode: "spawn_followup", title, promptTemplate }` — Spawns a fresh `TaskEngine` worker interpolating `{{decision}}`, `{{editedDraft}}`, `{{selectedChoice}}`, `{{answers}}`, and `{{note}}` (ideal for overnight drafts where the drafting worker exited hours ago to save tokens).
3. `{ mode: "invoke_tool", toolName, args, editedBodyArgKey? }` — Runs the pre-bound tool directly through `ToolRegistry` with ActionGate bypass recorded for this card, injecting `args[editedBodyArgKey] = editedBody` if you tweaked the text inline!
4. `{ mode: "notify_only" }` — Clean acknowledgement only.

### Deduplication, Auto-Expiry & Continuous Learning Loop
- **In-Place Deduplication (`dedupeKey`):** Raising a card with the same `dedupeKey` (e.g., `shopify:order:402`) updates the existing open/snoozed card in place instead of creating duplicates.
- **Auto-Expiry (`expiresAt` / `expiresInMinutes`):** Stale time-bound requests auto-resolve cleanly on `listNeedsMeItems()`.
- **Automatic Memory Learning:**
  - `decision_choice` → saves founder decision (`category: "decision"`) via `upsertMemorySmart`.
  - `input_needed` with `rememberDefault: true` → saves defaults (`category: "preference"`, `permanence: "long"`).
  - `decline` or `request_changes` with a note → saves founder boundary/tone preference (`category: "preference"`, `permanence: "long"`) so the agent improves after every rejection or revision.

---

## 3. UI & REST API Reference

### Agent Studio Surfaces
- **Home → Needs You:** Filter pills (`All` · `Drafts & Content` · `Decisions & Inputs` · `Approvals & Handoffs`) + interactive `<NeedsMeCard />` components (with human-readable Email Envelope and Key-Value previews for ActionGate approvals).
- **Automations → `Live Watching · When Events Happen` (`RoutinesStudio.tsx`):** Clean read/toggle surface with inline connected-app pills (`✓ Gmail`, `✓ Calendar`, `✓ GitHub`) and active custom Watch Rules & MCP Watchers (`Test` / `Check`, On/Off switch, `✕` Delete) — new watch rules and MCP watchers are created naturally via **Chat** (`trigger_manage`) rather than developer forms.
- **Integrations → `🔗 Custom Inbound Webhooks` (`IntegrationsStudio.tsx`):** Collapsible webhook connection panel for Shopify, Stripe, GitHub, and custom user systems (Generate URL, Auth Mode, Copy URL, Copy `curl`, Test, optional Tunnel URL).

### REST Endpoints
- **Inbound Webhook Receiver:** `POST /api/webhooks/in/:hookId` (`202 Accepted` on valid auth, `401` on invalid secret/HMAC)
- **Webhooks CRUD & Test:** `GET /api/autonomy/webhooks` · `POST /api/autonomy/webhooks` · `PATCH /api/autonomy/webhooks/:id` · `DELETE /api/autonomy/webhooks/:id` · `POST /api/autonomy/webhooks/:id/test`
- **\$0 MCP Watchers CRUD & Poll:** `GET /api/autonomy/mcp-watchers` · `POST /api/autonomy/mcp-watchers` · `PATCH /api/autonomy/mcp-watchers/:id` · `DELETE /api/autonomy/mcp-watchers/:id` · `POST /api/autonomy/mcp-watchers/:id/poll`
- **Triggers CRUD, Test & Ledger:** `POST /api/autonomy/triggers` · `PATCH /api/autonomy/triggers/:id` · `DELETE /api/autonomy/triggers/:id` · `POST /api/autonomy/triggers/:id/test` · `GET /api/autonomy/triggers/:id/runs`
- **Interactive `Needs Me`:** `GET /api/needs-me` · `POST /api/needs-me` · `POST /api/needs-me/:id/respond` (and legacy-compatible `POST /api/needs-me/:id/decide`)
