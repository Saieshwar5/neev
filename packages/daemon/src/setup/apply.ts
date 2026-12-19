import type { AgentIdentity, NeevConfig, RunnerId } from "@neev/core";
import {
  atomicWriteText,
  bootstrapNeevHome,
  loadConfig,
  loadIdentity,
  readOptionalText,
  readUserProfileText,
  saveConfig,
  saveIdentity,
  writeUserProfileText,
  type NeevPaths,
} from "../paths.ts";
import { PROVIDER_CATALOG, type SetupBrainId } from "./catalog.ts";

export interface CompleteSetupPayload {
  activeRunner: SetupBrainId;
  activeModel?: string;
  failoverChain?: RunnerId[];
  autoFailover?: boolean;
  dailyApiSpendCapUsd?: number;
  founderName?: string;
  companyFocus?: string;
  agentName?: string;
  agentAvatar?: string;
}

export interface AppliedSetupResult {
  config: NeevConfig;
  identity: AgentIdentity;
}

/**
 * Persist setup selections cleanly to ~/neev (shared by CLI wizard and POST /api/setup/complete).
 */
export function applySetupCompletion(
  paths: NeevPaths,
  payload: CompleteSetupPayload,
): AppliedSetupResult {
  bootstrapNeevHome(paths);

  const prevConfig = loadConfig(paths);
  const activeRunner = payload.activeRunner;
  const activeModel =
    (payload.activeModel ?? "").trim() || PROVIDER_CATALOG[activeRunner].defaultModel();

  const failoverChain: RunnerId[] =
    payload.failoverChain && payload.failoverChain.length > 0
      ? payload.failoverChain
      : [activeRunner, ...prevConfig.failoverChain.filter((r) => r !== activeRunner)];

  const nextConfig: NeevConfig = {
    ...prevConfig,
    activeRunner,
    activeModel,
    failoverChain,
    autoFailover: payload.autoFailover ?? (failoverChain.length > 1 ? true : prevConfig.autoFailover),
    tiers: {
      fast:
        activeRunner === prevConfig.tiers.fast.runner
          ? prevConfig.tiers.fast
          : { runner: activeRunner, model: activeModel },
      balanced: { runner: activeRunner, model: activeModel },
      deep:
        activeRunner === prevConfig.tiers.deep.runner
          ? prevConfig.tiers.deep
          : { runner: activeRunner, model: activeModel },
    },
    ...(typeof payload.dailyApiSpendCapUsd === "number" && payload.dailyApiSpendCapUsd > 0
      ? { dailyApiSpendCapUsd: payload.dailyApiSpendCapUsd }
      : {}),
    setupCompleted: true,
  };
  saveConfig(paths, nextConfig);

  const prevIdentity = loadIdentity(paths);
  const nextName = (payload.agentName ?? "").trim() || prevIdentity.name;
  const nextAvatar = (payload.agentAvatar ?? "").trim() || prevIdentity.avatar;
  const updatedPersona =
    nextName !== prevIdentity.name
      ? prevIdentity.personaMarkdown.replace(
          new RegExp(`^You are ${prevIdentity.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i"),
          `You are ${nextName}`,
        )
      : prevIdentity.personaMarkdown;

  const nextIdentity: AgentIdentity = {
    ...prevIdentity,
    name: nextName,
    avatar: nextAvatar.slice(0, 8),
    personaMarkdown: updatedPersona,
  };
  saveIdentity(paths, nextIdentity);

  const founderName = (payload.founderName ?? "").trim();
  const companyFocus = (payload.companyFocus ?? "").trim();

  if (founderName || companyFocus) {
    const existingProfile = readUserProfileText(paths, 24_000);
    const defaultAboutRe = /- (?:Personal AI workspace powered by Neev|Solo founder building and running products with Neev)\./;
    const hasCustomAbout = existingProfile && !defaultAboutRe.test(existingProfile);
    if (!hasCustomAbout) {
      const aboutLines = [
        founderName ? `- Name: ${founderName}` : null,
        companyFocus ? `- Focus: ${companyFocus}` : "- Personal AI workspace powered by Neev.",
      ]
        .filter(Boolean)
        .join("\n");
      const nextProfile = existingProfile.replace(defaultAboutRe, aboutLines);
      if (nextProfile !== existingProfile) {
        writeUserProfileText(paths, nextProfile);
      }
    }
  }

  if (companyFocus) {
    const existingCompany = readOptionalText(paths.companyMdPath, 24_000);
    const defaultMissionRe =
      /- (?:Organizing projects, research, and daily work with Neev|Building and operating solo with Neev as the 24\/7 operational foundation)\./;
    if (defaultMissionRe.test(existingCompany)) {
      const nextCompany = existingCompany.replace(defaultMissionRe, `- ${companyFocus}`);
      atomicWriteText(paths.companyMdPath, nextCompany);
    }
  }

  return { config: nextConfig, identity: nextIdentity };
}
