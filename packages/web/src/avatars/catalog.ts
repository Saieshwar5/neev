export type AgentAvatarId = "kiran" | "tara" | "orion" | "kibo" | "noa";

export interface AgentAvatarPreset {
  id: AgentAvatarId;
  name: string;
  archetype: string;
  tagline: string;
  vrmUrl: string;
  /** Soft studio framing inside the circular glass medallion and studio showcase */
  cameraDistance: number;
  cameraYOffset: number;
  /** Subtle warm studio backdrop gradient behind the live 3D character */
  backdropGradient: string;
  accentHex: string;
  monogram: string;
}

export const AGENT_AVATARS: AgentAvatarPreset[] = [
  {
    id: "kiran",
    name: "Kiran",
    archetype: "Co-Pilot · Stylized 3D",
    tagline: "Calm, focused modern founder co-pilot with natural blinking & hair physics.",
    vrmUrl: "/avatars/kiran.vrm",
    cameraDistance: 0.84,
    cameraYOffset: 0.02,
    backdropGradient: "radial-gradient(circle at 35% 24%, #EAE2D7 0%, #C6A390 56%, #7D5847 100%)",
    accentHex: "#B05A3E",
    monogram: "K",
  },
  {
    id: "tara",
    name: "Tara",
    archetype: "Strategist · Anime 3D",
    tagline: "Expressive 3D anime companion with dynamic twin-tail physics and warm presence.",
    vrmUrl: "/avatars/tara.vrm",
    cameraDistance: 0.86,
    cameraYOffset: 0.02,
    backdropGradient: "radial-gradient(circle at 35% 24%, #ECE4DA 0%, #C9A99B 56%, #7E5E54 100%)",
    accentHex: "#B05A3E",
    monogram: "T",
  },
  {
    id: "orion",
    name: "Orion",
    archetype: "Architect · Sci-Fi 3D",
    tagline: "Poised futuristic studio architect built for deep technical & CAD sessions.",
    vrmUrl: "/avatars/orion.vrm",
    cameraDistance: 0.96,
    cameraYOffset: 0.03,
    backdropGradient: "radial-gradient(circle at 35% 24%, #E3E4E6 0%, #9FA8B4 56%, #4A5463 100%)",
    accentHex: "#3B5E86",
    monogram: "O",
  },
  {
    id: "kibo",
    name: "Kibo",
    archetype: "Sidekick · Lucky 3D Cat",
    tagline: "Charming 3D terracotta-and-sage spirit cat companion for playful daily flow.",
    vrmUrl: "/avatars/kibo.vrm",
    cameraDistance: 1.55,
    cameraYOffset: 0.14,
    backdropGradient: "radial-gradient(circle at 35% 24%, #EDE6DA 0%, #B8BFA9 56%, #5B6B56 100%)",
    accentHex: "#2F6F56",
    monogram: "B",
  },
  {
    id: "noa",
    name: "Noa",
    archetype: "Bot · Tactile 3D Visor",
    tagline: "Friendly ceramic & terracotta-vest 3D companion bot with curved glass visor.",
    vrmUrl: "/avatars/noa.vrm",
    cameraDistance: 1.48,
    cameraYOffset: 0.16,
    backdropGradient: "radial-gradient(circle at 35% 24%, #E9E4DC 0%, #B7A593 56%, #6C5849 100%)",
    accentHex: "#A97E38",
    monogram: "N",
  },
];

const STORAGE_KEY = "neev:avatar3d";

export function getStoredAvatarId(): AgentAvatarId {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw && AGENT_AVATARS.some((a) => a.id === raw)) {
      return raw as AgentAvatarId;
    }
  } catch {
    // ignore
  }
  return "kiran";
}

export function setStoredAvatarId(id: AgentAvatarId): void {
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // ignore
  }
}

export function getAvatarPreset(id: AgentAvatarId): AgentAvatarPreset {
  return AGENT_AVATARS.find((a) => a.id === id) ?? AGENT_AVATARS[0]!;
}
