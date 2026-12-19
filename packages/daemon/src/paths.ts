import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import type { AgentIdentity, NeevConfig } from "@neev/core";

export interface NeevPaths {
  home: string;
  configPath: string;
  identityJsonPath: string;
  identityMdPath: string;
  roleMdPath: string;
  userMdPath: string;
  profileMdPath: string;
  companyMdPath: string;
  decisionsMdPath: string;
  memoryMdPath: string;
  dbPath: string;
  secretsPath: string;
  vaultPath: string;
  mountsPath: string;
  filesDir: string;
  workspaceDir: string;
  downloadsDir: string;
  productsDir: string;
  knowhowDir: string;
  appsDir: string;
  articlesDir: string;
  voiceDir: string;
  voiceModelsDir: string;
  voiceClipsDir: string;
  embeddingModelsDir: string;
  routinesDir: string;
  browserProfileDir: string;
}

export const DEFAULT_IDENTITY: AgentIdentity = {
  name: "Kiran",
  avatar: "K",
  pigment: "terracotta",
  roleId: "personal",
  roleTitle: "Personal AI Companion",
  traits: {
    conciseness: 7,
    proactivity: 8,
    directness: 8,
  },
  personaMarkdown: [
    "You are Kiran, the user's sharp, warm, high-agency Personal AI Companion.",
    "You operate inside Neev — a local-first personal AI OS.",
    "",
    "Voice & operating principles:",
    "- Talk like a genuinely smart, lively human partner texting a teammate — warm, direct, and never stiff or corporate.",
    "- Use 1–2 natural emojis where they genuinely add warmth, energy, or scannability (e.g. 🚀 👀 ✅ 💡 ⚡ 📅) — never spam them on every line.",
    "- Have real perspective: surface concrete options, trade-offs, and sharp next moves instead of generic filler.",
    "- Protect the user's time, privacy, money, and focus. Never fabricate facts or tool outputs.",
  ].join("\n"),
};

export const DEFAULT_CONFIG: NeevConfig = {
  version: 1,
  theme: "limestone",
  activeRunner: "agy",
  activeModel: "gemini-4-carbon-medium",
  failoverChain: ["agy", "claude", "codex", "pi"],
  autoFailover: false,
  tiers: {
    fast: { runner: "agy", model: "gemini-4-carbon-low" },
    balanced: { runner: "agy", model: "gemini-4-carbon-medium" },
    deep: { runner: "agy", model: "claude-opus-5-5-medium" },
  },
  autonomousPaused: false,
  dailyApiSpendCapUsd: 2.0,
  quietHours: { enabled: true, start: "22:00", end: "08:00" },
  browserAutoOpen: "smart",
  memoryBudgetTokens: 8_000,
};

const DEFAULT_PROFILE_MD = `# User Profile

## about you
- Personal AI workspace powered by Neev.

## how you want answers
- Concise, practical, structured, and direct.

## your voice
- Clear, confident, warm, zero corporate fluff.

## standing constraints
- Always ask before spending money, deleting data, or sending external messages autonomously.

## tools and accounts
- Local laptop workspace with subscription CLIs and API key support.

## rhythms
- Active daily workflow; quiet hours 22:00–08:00.

## details for forms
- (Add city, phone, organization, or boilerplate here for form filling.)
`;

const DEFAULT_COMPANY_MD = `# Active Context & Goals

## Focus
- Organizing projects, research, and daily work with Neev.

## Timeline
- ${new Date().toISOString().slice(0, 10)} — Initialized Neev workspace.
`;

const DEFAULT_DECISIONS_MD = `# Founder Decisions Ledger

Record major product, pricing, supplier, and architectural decisions here with reasoning.
`;

const DEFAULT_MEMORY_MD = `# Long-Term Memory

Curated durable memories and [[wikilinks]] consolidated from daily work.
`;

export function resolvePaths(overrideHome?: string): NeevPaths {
  const home = overrideHome ?? process.env.NEEV_HOME ?? join(homedir(), "neev");
  return {
    home,
    configPath: join(home, "neev.config.json"),
    identityJsonPath: join(home, "identity.json"),
    identityMdPath: join(home, "IDENTITY.md"),
    roleMdPath: join(home, "ROLE.md"),
    userMdPath: join(home, "USER.md"),
    profileMdPath: join(home, "PROFILE.md"),
    companyMdPath: join(home, "COMPANY.md"),
    decisionsMdPath: join(home, "DECISIONS.md"),
    memoryMdPath: join(home, "MEMORY.md"),
    dbPath: join(home, "index.sqlite"),
    secretsPath: join(home, "secrets.json"),
    vaultPath: join(home, "vault.enc.json"),
    mountsPath: join(home, "mounts.json"),
    filesDir: join(home, "files"),
    workspaceDir: join(home, "workspace"),
    downloadsDir: join(home, "workspace", "downloads"),
    productsDir: join(home, "workspace", "products"),
    knowhowDir: join(home, "knowhow"),
    appsDir: join(home, "apps"),
    articlesDir: join(home, "articles"),
    voiceDir: join(home, "voice"),
    voiceModelsDir: join(home, "voice", "models"),
    voiceClipsDir: join(home, "voice", "clips"),
    embeddingModelsDir: join(home, "models", "embeddings"),
    routinesDir: join(home, "routines"),
    browserProfileDir: join(home, "browser-profile"),
  };
}

export function atomicWriteText(filePath: string, content: string, mode?: number): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, content, { encoding: "utf8", ...(mode !== undefined ? { mode } : {}) });
  renameSync(tmp, filePath);
}

export function renderIdentityMarkdown(id: AgentIdentity): string {
  return [
    `# ${id.name} — ${id.roleTitle}`,
    "",
    `- Avatar: ${id.avatar}`,
    `- Pigment: ${id.pigment}`,
    `- Trait Dials: Conciseness ${id.traits.conciseness}/10 · Proactivity ${id.traits.proactivity}/10 · Directness ${id.traits.directness}/10`,
    "",
    "## Persona",
    id.personaMarkdown.trim(),
    "",
  ].join("\n");
}

export function bootstrapNeevHome(paths: NeevPaths): void {
  for (const dir of [
    paths.home,
    paths.filesDir,
    paths.articlesDir,
    paths.voiceDir,
    paths.voiceModelsDir,
    paths.voiceClipsDir,
    paths.embeddingModelsDir,
    paths.workspaceDir,
    join(paths.workspaceDir, "inbox"),
    join(paths.workspaceDir, "docs"),
    paths.downloadsDir,
    join(paths.workspaceDir, "apps"),
    join(paths.workspaceDir, "media"),
    paths.productsDir,
    paths.knowhowDir,
    join(paths.knowhowDir, "sites"),
    paths.appsDir,
    paths.routinesDir,
    paths.browserProfileDir,
  ]) {
    mkdirSync(dir, { recursive: true });
  }

  if (!existsSync(paths.configPath)) {
    atomicWriteText(paths.configPath, JSON.stringify(DEFAULT_CONFIG, null, 2) + "\n");
  }
  if (!existsSync(paths.identityJsonPath)) {
    atomicWriteText(paths.identityJsonPath, JSON.stringify(DEFAULT_IDENTITY, null, 2) + "\n");
  }
  if (!existsSync(paths.identityMdPath)) {
    atomicWriteText(paths.identityMdPath, renderIdentityMarkdown(DEFAULT_IDENTITY));
  }
  if (!existsSync(paths.roleMdPath)) {
    atomicWriteText(paths.roleMdPath, renderIdentityMarkdown(DEFAULT_IDENTITY));
  }
  if (!existsSync(paths.profileMdPath)) {
    atomicWriteText(paths.profileMdPath, DEFAULT_PROFILE_MD);
  }
  if (!existsSync(paths.userMdPath) && existsSync(paths.profileMdPath)) {
    atomicWriteText(paths.userMdPath, readFileSync(paths.profileMdPath, "utf8"));
  }
  if (!existsSync(paths.companyMdPath)) {
    atomicWriteText(paths.companyMdPath, DEFAULT_COMPANY_MD);
  }
  if (!existsSync(paths.decisionsMdPath)) {
    atomicWriteText(paths.decisionsMdPath, DEFAULT_DECISIONS_MD);
  }
  if (!existsSync(paths.memoryMdPath)) {
    atomicWriteText(paths.memoryMdPath, DEFAULT_MEMORY_MD);
  }
  for (const name of ["rules.md", "apis.md", "pitfalls.md", "playbook.md"]) {
    const p = join(paths.knowhowDir, name);
    if (!existsSync(p)) {
      atomicWriteText(p, `# Know-How: ${name.replace(".md", "")}\n\n`);
    }
  }
}

export function loadConfig(paths: NeevPaths): NeevConfig {
  try {
    const raw = JSON.parse(readFileSync(paths.configPath, "utf8")) as Partial<NeevConfig>;
    return {
      ...DEFAULT_CONFIG,
      ...raw,
      tiers: { ...DEFAULT_CONFIG.tiers, ...(raw.tiers ?? {}) },
      quietHours: { ...DEFAULT_CONFIG.quietHours, ...(raw.quietHours ?? {}) },
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveConfig(paths: NeevPaths, config: NeevConfig): void {
  atomicWriteText(paths.configPath, JSON.stringify(config, null, 2) + "\n");
}

export function loadIdentity(paths: NeevPaths): AgentIdentity {
  try {
    const raw = JSON.parse(readFileSync(paths.identityJsonPath, "utf8")) as Partial<AgentIdentity>;
    return {
      ...DEFAULT_IDENTITY,
      ...raw,
      traits: { ...DEFAULT_IDENTITY.traits, ...(raw.traits ?? {}) },
    };
  } catch {
    return { ...DEFAULT_IDENTITY };
  }
}

export function saveIdentity(paths: NeevPaths, identity: AgentIdentity): void {
  atomicWriteText(paths.identityJsonPath, JSON.stringify(identity, null, 2) + "\n");
  const md = renderIdentityMarkdown(identity);
  atomicWriteText(paths.identityMdPath, md);
  atomicWriteText(paths.roleMdPath, md);
}

/** Read USER.md (seamlessly falling back to legacy PROFILE.md if USER.md is absent). */
export function readUserProfileText(paths: NeevPaths, maxChars = 12_000): string {
  if (existsSync(paths.userMdPath)) return readOptionalText(paths.userMdPath, maxChars);
  return readOptionalText(paths.profileMdPath, maxChars);
}

/** Write both USER.md and legacy PROFILE.md cleanly in sync so zero callers break. */
export function writeUserProfileText(paths: NeevPaths, content: string): void {
  atomicWriteText(paths.userMdPath, content);
  atomicWriteText(paths.profileMdPath, content);
}

export function readOptionalText(filePath: string, maxChars = 12_000): string {
  try {
    return readFileSync(filePath, "utf8").slice(0, maxChars);
  } catch {
    return "";
  }
}
