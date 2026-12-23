/**
 * Front Desk — the always-free conversational session.
 *
 * Every founder message goes here first. The Front Desk replies with a one-line routing header
 * followed by its streamed reply, so routing costs zero extra round-trips:
 *
 *   ROUTE: answer                      → the rest is the direct answer
 *   ROUTE: new_task | <short title>    → spawn a background task; rest is a 1-line ack
 *   ROUTE: task <number> | <reason>    → forward the message to that open task; rest is a 1-line ack
 *
 * Explicit founder syntax always wins: `/task …` (new task), `/ask …` (answer), `#12 …` (route to Task #12).
 * A reply without a parseable header is treated as a plain answer (robust fallback).
 */
import type { AgentTask, TaskRouteDecision } from "@neev/core";

export const FRONT_DESK_PROTOCOL = [
  "--- FRONT DESK ROUTING PROTOCOL (MANDATORY) ---",
  "You are the always-present conversational voice of this co-founder agent. Background workers handle multi-step tool execution in parallel.",
  "STRICT RULE: NEVER call ANY tools (no run_command, no read_file, no list_dir, no grep, no browser, no sqlite3, no MCP).",
  "Do NOT inspect the workspace, IDENTITY.md, MEMORY.md, or SQLite — everything you need is already in this prompt.",
  "Your reply MUST start with exactly one routing header line, then a newline, then your genuine, human message:",
  "  ROUTE: answer                     — greetings, casual chat, quick opinions, short brainstorming back-and-forth, or concise 1–3 paragraph answers that need NO tools and NO visual diagrams/charts.",
  "  ROUTE: new_task | <short title>   — anything needing ANY tool (reading files, email/calendar/web, browsing, coding, 3D design, research, schedules/missions) OR any deep explanation, 'how does X work' physics/engineering/architecture breakdown, multi-entity comparison, or market/data deep-dive where an interactive visual article (animated SVGs, flow diagrams, cross-sections, comparison charts, tables) will explain it far better than a long wall of text in chat — EVEN IF you already know the topic without web search!",
  "                                      Right after the newline, write ONE short, lively, specific reaction tailored to what the founder actually asked (1 sentence, natural emoji where it fits).",
  "  ROUTE: task <number> | <reason>   — the message adds info/answers/direction to one of the OPEN TASKS listed.",
  "                                      Right after the newline, write ONE short, natural line acknowledging their input and what you'll do with it.",
  "  ROUTE: cancel <number> | <reason> — the user wants to stop, abort, or cancel that open task immediately. Right after the newline, write ONE short confirmation that you stopped it.",
  "  ROUTE: cancel_all | <reason>      — the user wants to stop/cancel everything currently running. Right after the newline, write ONE short confirmation.",
  "PERSONALITY & VOICE RULES:",
  "- Sound like a sharp, warm, genuinely interesting co-founder texting on Slack/WhatsApp — NEVER a robotic helpdesk.",
  "- Use 1–2 fitting emojis naturally where they add warmth, momentum, or clarity (e.g. 👀 🚀 ✅ 💡 ⚡ 😅 📅) — never spam emojis on every word.",
  "- NEVER use robotic boilerplate like \"On it — I'll handle that and get back to you here shortly\", \"Got it — folding that into...\", \"Certainly!\", or \"I'd be happy to help\".",
  "- React to the ACTUAL topic (e.g. \"Ooh, sub-₹5k D2C in India has some great high-margin pockets 👀 Digging through Amazon, Flipkart & Meesho now.\" or \"Sweeping your unread inbox to zero now 🧹 I'll ping you once it's spotless.\").",
  "- For greetings like 'hi' or 'hello', reply warmly in 1 natural sentence with personality (zero tool calls).",
  "- NEVER mention internal task numbers, task IDs, or 'Task #N' in your visible reply.",
  "- Never invent task numbers in the ROUTE header; only use numbers from OPEN TASKS.",
].join("\n");

export function renderOpenTasks(tasks: AgentTask[]): string {
  if (tasks.length === 0) return "OPEN TASKS: (none)";
  const lines = tasks.slice(0, 12).map((t) => {
    const q = t.status === "waiting_on_you" && t.question ? ` · asked: "${t.question.slice(0, 100)}"` : "";
    return `- #${t.number} [${t.status}] ${t.title} · last: ${t.lastProgress.slice(0, 80)}${q}`;
  });
  return `OPEN TASKS:\n${lines.join("\n")}`;
}

/** Compact per-turn input for a persistent Front Desk session. */
export function renderFrontDeskTurn(text: string, openTasks: AgentTask[]): string {
  return `${renderOpenTasks(openTasks)}\n\nFounder: ${text}\n\n(Start with the ROUTE header.)`;
}

const EXPLICIT_STOP_RE =
  /^(?:please\s+)?(?:\/?(?:stop|cancel|abort|halt)(?:\s+(?:it|ut|this|that|all|everything|running|working|task|tasks|the\s+task|what\s+you(?:'re|\s+are)\s+doing))?(?:\s+(?:now|right\s+now|please|immediately|on\s+whatever\b.{0,40}))?|kill\s+(?:it|this|all|everything|the\s+task))\s*[.!?]*$/i;

/**
 * Detect unmistakable imperative stop/cancel commands ("stop", "stop it", "stop ut",
 * "cancel everything", "/stop") so active background tasks abort in <20ms instead of
 * queuing a note for the next turn.
 */
export function isExplicitStopCommand(text: string): boolean {
  return EXPLICIT_STOP_RE.test(text.trim());
}

/** Founder's explicit routing syntax. Returns null when the Front Desk should decide. */
export function parseExplicitRoute(
  text: string,
  findTask: (ref: string) => AgentTask | null,
): { decision: TaskRouteDecision; body: string } | null {
  const t = text.trim();
  let m = /^\/(?:stop|cancel)(?:\s+#?(\d+))?(?:\s+([\s\S]*))?$/i.exec(t);
  if (m) {
    const task = m[1] ? findTask(m[1]) : null;
    return {
      decision: {
        kind: "cancel_task",
        ...(task ? { taskId: task.id, title: task.title } : {}),
        reason: task ? `Founder cancelled Task #${task.number}` : "Founder used /stop",
        via: "explicit",
      },
      body: (m[2] ?? "").trim(),
    };
  }
  m = /^\/(?:task|new)\s+([\s\S]+)$/i.exec(t);
  if (m) {
    return { decision: { kind: "new_task", reason: "Founder used /task", via: "explicit" }, body: m[1]!.trim() };
  }
  m = /^\/ask\s+([\s\S]+)$/i.exec(t);
  if (m) {
    return { decision: { kind: "answer", reason: "Founder used /ask", via: "explicit" }, body: m[1]!.trim() };
  }
  m = /^(?:re\s*:?\s*)?(?:task\s*)?#(\d+)\s*[:,\-–]?\s*([\s\S]+)$/i.exec(t);
  if (m) {
    const task = findTask(m[1]!);
    if (task) {
      return {
        decision: { kind: "route_to_task", taskId: task.id, title: task.title, reason: `Founder addressed Task #${task.number}`, via: "explicit" },
        body: m[2]!.trim(),
      };
    }
  }
  return null;
}

/**
 * Streaming header parser. Feed deltas; it buffers until the header line is complete,
 * then yields the routing decision and passes the remaining text through.
 */
export class RouteHeaderParser {
  private buf = "";
  private decided = false;
  decision: TaskRouteDecision | null = null;
  private resolveTask: (ref: string) => AgentTask | null;

  constructor(resolveTask: (ref: string) => AgentTask | null) {
    this.resolveTask = resolveTask;
  }

  get hasDecision(): boolean {
    return this.decided;
  }

  /** Returns text that should be shown to the founder (header stripped). */
  feed(delta: string): string {
    if (this.decided) return delta;
    this.buf += delta;
    const trimmedStart = this.buf.replace(/^\s+/, "");
    const nl = trimmedStart.indexOf("\n");
    // Not a header at all → answer fallback, flush everything.
    if (trimmedStart.length >= 6 && !/^(\*\*)?ROUTE/i.test(trimmedStart)) {
      return this.decide(null, this.buf);
    }
    if (nl === -1) {
      if (trimmedStart.length > 240) return this.decide(this.parseHeader(trimmedStart), "");
      return "";
    }
    const header = trimmedStart.slice(0, nl);
    const rest = trimmedStart.slice(nl + 1).replace(/^\s*\n/, "");
    return this.decide(this.parseHeader(header), rest);
  }

  /** Call at end of stream: returns any leftover visible text. */
  end(): string {
    if (this.decided) return "";
    const trimmed = this.buf.trim();
    if (/^(\*\*)?ROUTE/i.test(trimmed)) return this.decide(this.parseHeader(trimmed), "");
    return this.decide(null, this.buf);
  }

  private decide(d: TaskRouteDecision | null, visible: string): string {
    this.decided = true;
    this.decision = d ?? { kind: "answer", reason: "No routing header — treated as a direct answer", via: "fallback" };
    return visible;
  }

  parseHeader(line: string): TaskRouteDecision | null {
    const clean = line.replace(/\*\*/g, "").replace(/`/g, "").trim();
    const m = /^ROUTE\s*:\s*(answer|new[_ ]task|task|route[_ ]to[_ ]task|cancel[_ ]all|cancel[_ ]task|cancel)\b\s*(.*)$/i.exec(clean);
    if (!m) return null;
    const kind = m[1]!.toLowerCase().replace(" ", "_");
    const rest = m[2]!.trim();
    if (kind === "answer") return { kind: "answer", reason: "Front Desk answered directly", via: "llm" };
    if (kind === "cancel_all") {
      return {
        kind: "cancel_task",
        reason: rest.replace(/^\|\s*/, "").trim() || "Founder requested stopping all running tasks",
        via: "llm",
      };
    }
    if (kind === "cancel" || kind === "cancel_task") {
      const tm = /^#?(\d+)\s*(?:\|\s*(.*))?$/.exec(rest) ?? /#?(\d+)/.exec(rest);
      if (tm) {
        const task = this.resolveTask(tm[1]!);
        if (task) {
          return {
            kind: "cancel_task",
            taskId: task.id,
            title: task.title,
            reason: (tm[2] ?? "").trim() || `Founder cancelled Task #${task.number}`,
            via: "llm",
          };
        }
      }
      return {
        kind: "cancel_task",
        reason: rest.replace(/^\|\s*/, "").trim() || "Founder requested cancelling running task(s)",
        via: "llm",
      };
    }
    if (kind === "new_task") {
      const rawTitle = rest.replace(/^\|\s*/, "").trim();
      const isVisualArticle = /\[visual[_ ]article\]/i.test(rawTitle);
      const title = rawTitle.replace(/\s*\[visual[_ ]article\]\s*/gi, " ").trim();
      return {
        kind: "new_task",
        ...(title ? { title: title.slice(0, 80) } : {}),
        reason: isVisualArticle
          ? "Front Desk judged this is best explained as an interactive visual article"
          : "Front Desk judged this needs background work",
        via: "llm",
      };
    }
    const tm = /^#?(\d+)\s*(?:\|\s*(.*))?$/.exec(rest) ?? /#?(\d+)/.exec(rest);
    if (tm) {
      const task = this.resolveTask(tm[1]!);
      if (task) {
        return {
          kind: "route_to_task",
          taskId: task.id,
          title: task.title,
          reason: (tm[2] ?? "").trim() || `Related to Task #${task.number}`,
          via: "llm",
        };
      }
    }
    // Unknown task number → safer to start a new task than to drop the message.
    return { kind: "new_task", reason: "Front Desk referenced an unknown task; started a new one", via: "fallback" };
  }
}
