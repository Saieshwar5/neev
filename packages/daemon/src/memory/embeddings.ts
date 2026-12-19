/**
 * 100% Local Offline Semantic Embedding Engine (Neev Memory v3).
 *
 * - Primary mode: `Xenova/all-MiniLM-L6-v2` (~23 MB quantized ONNX via `@huggingface/transformers`,
 *   cached privately inside `~/neev/models/embeddings/`). Zero API keys, zero cloud calls.
 * - Instant zero-dependency fallback: normalized 256-dim character-trigram + word-stem hashed
 *   embedding vector so cosine similarity works immediately out-of-the-box even before the ONNX
 *   model is downloaded (and in tests / air-gapped environments).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import type { EmbeddingEngineStatus } from "@neev/core";
import type { EmbeddingItemType, NeevStore } from "../store.ts";

const ONNX_MODEL_ID = "Xenova/all-MiniLM-L6-v2";
const FALLBACK_MODEL_ID = "neev-lexical-v1";
const FALLBACK_DIM = 256;

function hashText(text: string): string {
  return createHash("sha1").update(text).digest("hex").slice(0, 16);
}

/** Deterministic 256-dim L2-normalized word + character-trigram vector (zero dependencies, < 1 ms). */
export function lexicalEmbed(text: string): Float32Array {
  const vec = new Float32Array(FALLBACK_DIM);
  const clean = text.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return vec;

  const words = clean.split(" ").filter((w) => w.length >= 2);
  const addFeature = (feat: string, weight: number) => {
    let h = 2166136261;
    for (let i = 0; i < feat.length; i++) {
      h ^= feat.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const idx = (h >>> 0) % FALLBACK_DIM;
    const sign = (h & 1) === 0 ? 1 : -1;
    vec[idx] = vec[idx]! + sign * weight;
  };

  for (const w of words) {
    addFeature(`w:${w}`, 2.0);
    if (w.length >= 5) addFeature(`p:${w.slice(0, 4)}`, 1.2);
    const padded = `_${w}_`;
    for (let i = 0; i <= padded.length - 3; i++) {
      addFeature(`g:${padded.slice(i, i + 3)}`, 0.7);
    }
  }

  let norm = 0;
  for (let i = 0; i < vec.length; i++) norm += vec[i]! * vec[i]!;
  norm = Math.sqrt(norm);
  if (norm > 0) {
    for (let i = 0; i < vec.length; i++) vec[i] = vec[i]! / norm;
  }
  return vec;
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  let dot = 0;
  for (let i = 0; i < len; i++) dot += a[i]! * b[i]!;
  return dot;
}

type FeaturePipeline = (
  text: string,
  opts: { pooling: "mean"; normalize: boolean },
) => Promise<{ data: Float32Array | number[] }>;

export class NeevEmbeddingEngine {
  private readonly cacheDir: string;
  private extractor: FeaturePipeline | null = null;
  private downloading = false;
  private lastError: string | null = null;
  private cachedOnDisk = false;

  constructor(cacheDir: string) {
    this.cacheDir = cacheDir;
    mkdirSync(cacheDir, { recursive: true });
    // Check if quantized ONNX model cache already exists locally
    const cachedDir = `${cacheDir}/${ONNX_MODEL_ID}`;
    if (existsSync(cachedDir)) {
      this.cachedOnDisk = true;
    }
  }

  hasCachedOnnxOnDisk(): boolean {
    return this.cachedOnDisk;
  }

  activeModelId(): string {
    return this.extractor ? ONNX_MODEL_ID : FALLBACK_MODEL_ID;
  }

  status(store: NeevStore): EmbeddingEngineStatus {
    const ready = Boolean(this.extractor);
    const mode = ready ? "onnx" : "lexical-fallback";
    const modelId = ready ? ONNX_MODEL_ID : FALLBACK_MODEL_ID;
    return {
      mode,
      modelId,
      ready,
      downloading: this.downloading,
      indexedCount: store.countEmbeddings(),
      lastError: this.lastError,
    };
  }

  /** Download & warm `Xenova/all-MiniLM-L6-v2` (~23 MB quantized ONNX) into ~/neev/models/embeddings/. */
  async enableOnnx(store?: NeevStore): Promise<void> {
    if (this.extractor) {
      if (store) await this.syncIndex(store);
      return;
    }
    if (this.downloading) return;
    this.downloading = true;
    this.lastError = null;
    try {
      const tf = await import("@huggingface/transformers");
      tf.env.cacheDir = this.cacheDir;
      tf.env.allowLocalModels = true;
      const pipe = (await tf.pipeline("feature-extraction", ONNX_MODEL_ID, {
        dtype: "q8",
      })) as unknown as FeaturePipeline;
      this.extractor = pipe;
      this.cachedOnDisk = true;
      if (store) await this.syncIndex(store);
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
    } finally {
      this.downloading = false;
    }
  }

  async embed(text: string): Promise<{ modelId: string; vector: Float32Array }> {
    if (this.extractor) {
      try {
        const out = await this.extractor(text.slice(0, 1200), { pooling: "mean", normalize: true });
        const vec = out.data instanceof Float32Array ? out.data : new Float32Array(out.data);
        return { modelId: ONNX_MODEL_ID, vector: vec };
      } catch {
        // fall back cleanly
      }
    }
    return { modelId: FALLBACK_MODEL_ID, vector: lexicalEmbed(text) };
  }

  /** Incrementally index a single memory, episode, topic, dialogue round, or prospective trigger. */
  async indexOne(
    store: NeevStore,
    itemType: EmbeddingItemType,
    itemId: string,
    text: string,
  ): Promise<void> {
    const clean = text.trim();
    if (!clean) return;
    if (!this.extractor && this.cachedOnDisk && store.countEmbeddings(ONNX_MODEL_ID) > 0) {
      return;
    }
    const { modelId, vector } = await this.embed(clean);
    store.upsertEmbedding({ itemType, itemId, modelId, vector, textHash: hashText(clean) });
  }

  /** Sync embeddings for memories, episodes, topics, dialogue rounds & prospective triggers, pruning orphans. */
  async syncIndex(store: NeevStore): Promise<number> {
    // Never overwrite existing ONNX vectors with lexical fallback while ONNX is cached on disk and warming up.
    if (!this.extractor && this.cachedOnDisk && store.countEmbeddings(ONNX_MODEL_ID) > 0) {
      return 0;
    }
    const modelId = this.activeModelId();
    const existingMem = new Map(store.getEmbeddingsByType("memory", modelId).map((e) => [e.itemId, e.textHash]));
    const existingEp = new Map(store.getEmbeddingsByType("episode", modelId).map((e) => [e.itemId, e.textHash]));
    const existingTop = new Map(store.getEmbeddingsByType("topic", modelId).map((e) => [e.itemId, e.textHash]));
    const existingRnd = new Map(store.getEmbeddingsByType("round", modelId).map((e) => [e.itemId, e.textHash]));
    const existingPm = new Map(store.getEmbeddingsByType("prospective", modelId).map((e) => [e.itemId, e.textHash]));

    const activeMemIds = new Set<string>();
    const activeEpIds = new Set<string>();
    const activeTopIds = new Set<string>();
    const activeRndIds = new Set<string>();
    const activePmIds = new Set<string>();

    let indexed = 0;
    for (const m of store.listMemories({ limit: 500 })) {
      activeMemIds.add(m.id);
      const text = `${m.category}: ${m.content} ${m.entities.join(" ")}`.trim();
      const h = hashText(text);
      if (existingMem.get(m.id) === h) continue;
      const { modelId: usedModel, vector } = await this.embed(text);
      store.upsertEmbedding({ itemType: "memory", itemId: m.id, modelId: usedModel, vector, textHash: h });
      indexed += 1;
    }
    for (const oldId of existingMem.keys()) {
      if (!activeMemIds.has(oldId)) store.deleteEmbedding("memory", oldId);
    }

    for (const ep of store.listEpisodes(250)) {
      activeEpIds.add(ep.id);
      const text = `${ep.title}. ${ep.summary} ${ep.entities.join(" ")}`.trim();
      const h = hashText(text);
      if (existingEp.get(ep.id) === h) continue;
      const { modelId: usedModel, vector } = await this.embed(text);
      store.upsertEmbedding({ itemType: "episode", itemId: ep.id, modelId: usedModel, vector, textHash: h });
      indexed += 1;
    }
    for (const oldId of existingEp.keys()) {
      if (!activeEpIds.has(oldId)) store.deleteEmbedding("episode", oldId);
    }

    for (const top of store.listTopics(500)) {
      activeTopIds.add(top.id);
      const text = `${top.title}. ${top.summary}`.trim();
      const h = hashText(text);
      if (existingTop.get(top.id) === h) continue;
      const { modelId: usedModel, vector } = await this.embed(text);
      store.upsertEmbedding({ itemType: "topic", itemId: top.id, modelId: usedModel, vector, textHash: h });
      indexed += 1;
    }
    for (const oldId of existingTop.keys()) {
      if (!activeTopIds.has(oldId)) store.deleteEmbedding("topic", oldId);
    }

    // Dialogue-Round embeddings (enables semantic recall over raw past conversation turns!)
    for (const rnd of store.listDialogueRounds(160)) {
      activeRndIds.add(rnd.id);
      const h = hashText(rnd.text);
      if (existingRnd.get(rnd.id) === h) continue;
      const { modelId: usedModel, vector } = await this.embed(rnd.text);
      store.upsertEmbedding({ itemType: "round", itemId: rnd.id, modelId: usedModel, vector, textHash: h });
      indexed += 1;
    }
    for (const oldId of existingRnd.keys()) {
      if (!activeRndIds.has(oldId)) store.deleteEmbedding("round", oldId);
    }

    // Prospective Memory trigger embeddings
    for (const pm of store.listProspectiveMemories({ status: "active", limit: 60 })) {
      activePmIds.add(pm.id);
      const text = `${pm.triggerText} ${pm.actionNote}`.trim();
      const h = hashText(text);
      if (existingPm.get(pm.id) === h) continue;
      const { modelId: usedModel, vector } = await this.embed(text);
      store.upsertEmbedding({ itemType: "prospective", itemId: pm.id, modelId: usedModel, vector, textHash: h });
      indexed += 1;
    }
    for (const oldId of existingPm.keys()) {
      if (!activePmIds.has(oldId)) store.deleteEmbedding("prospective", oldId);
    }
    return indexed;
  }

  /** Fast cosine similarity lookup over SQLite-stored embeddings (sync when using lexical fallback). */
  searchVectorsSync(
    store: NeevStore,
    itemType: EmbeddingItemType,
    query: string,
    limit = 10,
  ): Map<string, number> {
    const scores = new Map<string, number>();
    const modelId = FALLBACK_MODEL_ID;
    const rows = store.getEmbeddingsByType(itemType, modelId);
    if (rows.length === 0) return scores;
    const qVec = lexicalEmbed(query);
    const ranked = rows
      .map((r) => ({ id: r.itemId, sim: cosineSimilarity(qVec, r.vector) }))
      .filter((x) => x.sim > 0.14)
      .sort((a, b) => b.sim - a.sim)
      .slice(0, limit);
    for (const r of ranked) scores.set(r.id, r.sim);
    return scores;
  }

  async searchVectorsAsync(
    store: NeevStore,
    itemType: EmbeddingItemType,
    query: string,
    limit = 10,
  ): Promise<Map<string, number>> {
    const scores = new Map<string, number>();
    const { modelId, vector: qVec } = await this.embed(query);
    const rows = store.getEmbeddingsByType(itemType, modelId);
    if (rows.length === 0) {
      return this.searchVectorsSync(store, itemType, query, limit);
    }
    const ranked = rows
      .map((r) => ({ id: r.itemId, sim: cosineSimilarity(qVec, r.vector) }))
      .filter((x) => x.sim > 0.18)
      .sort((a, b) => b.sim - a.sim)
      .slice(0, limit);
    for (const r of ranked) scores.set(r.id, r.sim);
    return scores;
  }
}
