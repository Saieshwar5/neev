export type AgentAvatarId = "milo" | "kibo" | "gizo" | "poko" | "taku" | "mochi";

export interface AgentAvatarPreset {
  id: AgentAvatarId;
  name: string;
  archetype: string;
  tagline: string;
  /** Soft studio framing inside the circular glass medallion and studio showcase */
  cameraDistance: number;
  cameraYOffset: number;
  /** Subtle warm studio backdrop gradient behind the live 3D companion */
  backdropGradient: string;
  accentHex: string;
  monogram: string;
}

export const AGENT_AVATARS: AgentAvatarPreset[] = [
  {
    id: "milo",
    name: "Milo",
    archetype: "Retro CRT · Hardware Bot",
    tagline: "Chunky cream-and-sage mini terminal with live CRT eyes, blinking tool LEDs & holographic keyboard.",
    cameraDistance: 3.35,
    cameraYOffset: 0.04,
    backdropGradient: "radial-gradient(circle at 35% 24%, #F2F5EE 0%, #C6D5CA 56%, #596D63 100%)",
    accentHex: "#2F8F6B",
    monogram: "M",
  },
  {
    id: "kibo",
    name: "Kibo",
    archetype: "Spirit Fox · Porcelain 3D",
    tagline: "Porcelain-and-sage spirit fox with twitching ears, amber eyes & floating segmented spirit tail.",
    cameraDistance: 3.45,
    cameraYOffset: 0.06,
    backdropGradient: "radial-gradient(circle at 35% 24%, #F2ECE2 0%, #BCC7B4 56%, #506352 100%)",
    accentHex: "#3B7A62",
    monogram: "K",
  },
  {
    id: "gizo",
    name: "Gizo",
    archetype: "Clockwork · Studio Beetle",
    tagline: "Lacquered sage & copper automaton whose wing shells open to reveal spinning golden gears when working.",
    cameraDistance: 3.3,
    cameraYOffset: 0.02,
    backdropGradient: "radial-gradient(circle at 35% 24%, #EFF3EE 0%, #BAC9C0 56%, #455B52 100%)",
    accentHex: "#C48442",
    monogram: "G",
  },
  {
    id: "poko",
    name: "Poko",
    archetype: "Bonsai · Living Terracotta",
    tagline: "Glazed terracotta planter buddy with glowing rune eyes and a living bonsai canopy that blooms on completion.",
    cameraDistance: 3.55,
    cameraYOffset: 0.14,
    backdropGradient: "radial-gradient(circle at 35% 24%, #F4F1E7 0%, #C7D1B7 56%, #5A6B4C 100%)",
    accentHex: "#BF5E3E",
    monogram: "P",
  },
  {
    id: "taku",
    name: "Taku",
    archetype: "Octopus · Matte Clay",
    tagline: "Plump indigo-clay studio octopus with multitasking tentacles and a flip-down brass inspector monocle.",
    cameraDistance: 3.4,
    cameraYOffset: 0.0,
    backdropGradient: "radial-gradient(circle at 35% 24%, #EEF0F7 0%, #B3BED9 56%, #434E73 100%)",
    accentHex: "#4D639C",
    monogram: "T",
  },
  {
    id: "mochi",
    name: "Mochi",
    archetype: "Lantern · Forest Spirit",
    tagline: "Warm ceramic shrine lantern spirit with woven leaf hat, living ember core & drifting fireflies.",
    cameraDistance: 3.5,
    cameraYOffset: 0.1,
    backdropGradient: "radial-gradient(circle at 35% 24%, #F3EDE4 0%, #C7BAAA 56%, #5B4F46 100%)",
    accentHex: "#D97542",
    monogram: "O",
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
  return "milo";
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
