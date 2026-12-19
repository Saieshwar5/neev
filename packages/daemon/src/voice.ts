import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import type {
  VoiceDownloadProgress,
  VoiceEngineStatus,
  VoiceModelId,
  VoiceModelInfo,
} from "@neev/core";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);

interface SherpaWave {
  samples: Float32Array;
  sampleRate: number;
}

interface SherpaOfflineStream {
  acceptWaveform: (input: { samples: Float32Array; sampleRate: number }) => void;
}

interface SherpaOfflineRecognizer {
  createStream: () => SherpaOfflineStream;
  decode: (stream: SherpaOfflineStream) => void;
  getResult: (stream: SherpaOfflineStream) => { text?: string };
}

interface SherpaVad {
  acceptWaveform: (samples: Float32Array) => void;
  flush: () => void;
  isEmpty: () => boolean;
  front: () => { samples: Float32Array; start: number };
  pop: () => void;
  reset: () => void;
}

interface SherpaOnnxModule {
  OfflineRecognizer: new (config: Record<string, unknown>) => SherpaOfflineRecognizer;
  Vad: new (config: Record<string, unknown>, bufferSizeInSeconds: number) => SherpaVad;
  readWave: (filename: string) => SherpaWave;
}

interface VoiceModelSpec {
  id: VoiceModelId;
  name: string;
  tagline: string;
  sizeLabel: string;
  languages: string;
  recommended?: boolean;
  archiveUrl: string;
  extractedDir: string;
  kind: "nemo_transducer" | "whisper";
  files: {
    encoder: string;
    decoder: string;
    joiner?: string;
    tokens: string;
  };
}

const SILERO_VAD_URL =
  "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx";

export const VOICE_MODEL_CATALOG: VoiceModelSpec[] = [
  {
    id: "parakeet-tdt-0.6b-v3",
    name: "Parakeet TDT 0.6B v3",
    tagline: "NVIDIA FastConformer · ultra-fast CPU dictation with punctuation & capitalization",
    sizeLabel: "~640 MB",
    languages: "English + 24 European languages",
    recommended: true,
    archiveUrl:
      "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2",
    extractedDir: "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8",
    kind: "nemo_transducer",
    files: {
      encoder: "encoder.int8.onnx",
      decoder: "decoder.int8.onnx",
      joiner: "joiner.int8.onnx",
      tokens: "tokens.txt",
    },
  },
  {
    id: "whisper-large-v3-turbo",
    name: "Whisper Large v3 Turbo",
    tagline: "OpenAI multilingual turbo · 99+ languages including Hindi, Telugu & code-switching",
    sizeLabel: "~540 MB",
    languages: "99+ languages (multilingual)",
    archiveUrl:
      "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-whisper-turbo.tar.bz2",
    extractedDir: "sherpa-onnx-whisper-turbo",
    kind: "whisper",
    files: {
      encoder: "turbo-encoder.int8.onnx",
      decoder: "turbo-decoder.int8.onnx",
      tokens: "turbo-tokens.txt",
    },
  },
];

// Known phantom outputs Whisper/transducers emit on pure silence or mic clicks.
// Intentionally excludes real short user replies like "Thank you" or "Bye".
const PHANTOM_HALLUCINATIONS = new Set([
  "thanks for watching",
  "thanks for watching.",
  "you",
  "you.",
  "[blank_audio]",
  "(silence)",
]);

function detectFfmpeg(): boolean {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore", timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

export interface TranscribeResult {
  text: string;
  modelId: VoiceModelId;
  transcribeMs: number;
  speechDetected: boolean;
}

export class NeevVoiceEngine {
  private readonly modelsDir: string;
  private activeModelId: VoiceModelId;
  private readonly onStatusChange?: (status: VoiceEngineStatus) => void;
  private readonly idleUnloadMs: number;
  private readonly ffmpegAvailable: boolean;

  private sherpa: SherpaOnnxModule | null = null;
  private recognizer: SherpaOfflineRecognizer | null = null;
  private vad: SherpaVad | null = null;
  private vadSampleRate = 0;
  private loadedModelId: VoiceModelId | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private downloading: VoiceDownloadProgress | null = null;
  private activeDownloadPromise: Promise<void> | null = null;
  private activeDownloadModelId: VoiceModelId | null = null;
  private lastError: string | null = null;

  constructor(opts: {
    modelsDir: string;
    activeModelId?: VoiceModelId;
    idleUnloadMs?: number;
    onStatusChange?: (status: VoiceEngineStatus) => void;
  }) {
    this.modelsDir = opts.modelsDir;
    this.activeModelId = opts.activeModelId ?? "parakeet-tdt-0.6b-v3";
    this.idleUnloadMs = opts.idleUnloadMs ?? 15 * 60 * 1000;
    this.onStatusChange = opts.onStatusChange;
    this.ffmpegAvailable = detectFfmpeg();
    mkdirSync(this.modelsDir, { recursive: true });
  }

  private getSpec(id: VoiceModelId): VoiceModelSpec {
    return VOICE_MODEL_CATALOG.find((m) => m.id === id) ?? VOICE_MODEL_CATALOG[0]!;
  }

  private modelDirPath(spec: VoiceModelSpec): string {
    return join(this.modelsDir, spec.extractedDir);
  }

  private vadPath(): string {
    return join(this.modelsDir, "silero_vad.onnx");
  }

  isModelInstalled(id: VoiceModelId = this.activeModelId): boolean {
    const spec = this.getSpec(id);
    const dir = this.modelDirPath(spec);
    if (!existsSync(join(dir, spec.files.encoder))) return false;
    if (!existsSync(join(dir, spec.files.decoder))) return false;
    if (spec.files.joiner && !existsSync(join(dir, spec.files.joiner))) return false;
    if (!existsSync(join(dir, spec.files.tokens))) return false;
    return true;
  }

  isVadInstalled(): boolean {
    return existsSync(this.vadPath());
  }

  getActiveModelId(): VoiceModelId {
    return this.activeModelId;
  }

  setActiveModel(id: VoiceModelId): VoiceEngineStatus {
    const spec = this.getSpec(id);
    if (this.activeModelId !== spec.id) {
      this.activeModelId = spec.id;
      if (this.loadedModelId && this.loadedModelId !== spec.id) {
        this.unloadRecognizer();
      }
      this.emitStatus();
    }
    return this.status();
  }

  status(): VoiceEngineStatus {
    const models: VoiceModelInfo[] = VOICE_MODEL_CATALOG.map((m) => ({
      id: m.id,
      name: m.name,
      tagline: m.tagline,
      sizeLabel: m.sizeLabel,
      languages: m.languages,
      installed: this.isModelInstalled(m.id),
      active: m.id === this.activeModelId,
      ...(m.recommended ? { recommended: true } : {}),
    }));
    return {
      engine: "neev-voice-onnx",
      activeModelId: this.activeModelId,
      ready: this.isModelInstalled(this.activeModelId),
      loaded: this.recognizer !== null && this.loadedModelId === this.activeModelId,
      vadInstalled: this.isVadInstalled(),
      ffmpegAvailable: this.ffmpegAvailable,
      downloading: this.downloading ? { ...this.downloading } : null,
      models,
      lastError: this.lastError,
    };
  }

  private emitStatus(): void {
    this.onStatusChange?.(this.status());
  }

  private loadSherpa(): SherpaOnnxModule {
    if (!this.sherpa) {
      this.sherpa = require("sherpa-onnx-node") as SherpaOnnxModule;
    }
    return this.sherpa;
  }

  private scheduleIdleUnload(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.idleUnloadMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      this.unloadRecognizer();
      this.emitStatus();
    }, this.idleUnloadMs);
    this.idleTimer.unref?.();
  }

  unloadRecognizer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.recognizer = null;
    this.vad = null;
    this.vadSampleRate = 0;
    this.loadedModelId = null;
  }

  dispose(): void {
    this.unloadRecognizer();
  }

  private ensureRecognizer(): SherpaOfflineRecognizer {
    if (this.recognizer && this.loadedModelId === this.activeModelId) {
      this.scheduleIdleUnload();
      return this.recognizer;
    }

    const spec = this.getSpec(this.activeModelId);
    if (!this.isModelInstalled(spec.id)) {
      throw new Error(`Voice model "${spec.name}" is not installed yet.`);
    }

    const sherpa = this.loadSherpa();
    const dir = this.modelDirPath(spec);
    const numThreads = Math.min(Math.max(Math.floor(cpus().length / 2), 4), 8);

    const modelConfig: Record<string, unknown> = {
      tokens: join(dir, spec.files.tokens),
      numThreads,
      provider: "cpu",
      debug: 0,
    };

    if (spec.kind === "nemo_transducer") {
      modelConfig.transducer = {
        encoder: join(dir, spec.files.encoder),
        decoder: join(dir, spec.files.decoder),
        joiner: join(dir, spec.files.joiner!),
      };
      modelConfig.modelType = "nemo_transducer";
    } else {
      modelConfig.whisper = {
        encoder: join(dir, spec.files.encoder),
        decoder: join(dir, spec.files.decoder),
        language: "",
        task: "transcribe",
        tailPaddings: -1,
      };
    }

    this.recognizer = new sherpa.OfflineRecognizer({
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig,
    });
    this.loadedModelId = spec.id;
    this.scheduleIdleUnload();
    this.emitStatus();
    return this.recognizer;
  }

  async ensureModel(modelId: VoiceModelId = this.activeModelId): Promise<VoiceEngineStatus> {
    const spec = this.getSpec(modelId);
    this.activeModelId = spec.id;
    if (this.isModelInstalled(spec.id) && this.isVadInstalled()) {
      this.lastError = null;
      this.emitStatus();
      return this.status();
    }
    if (this.activeDownloadPromise) {
      const sameModel = this.activeDownloadModelId === spec.id;
      await this.activeDownloadPromise.catch(() => {});
      if (sameModel || (this.isModelInstalled(spec.id) && this.isVadInstalled())) {
        return this.status();
      }
    }

    this.lastError = null;
    this.activeDownloadModelId = spec.id;
    this.activeDownloadPromise = this.downloadAndInstall(spec)
      .catch((err) => {
        this.lastError = err instanceof Error ? err.message : String(err);
        throw err;
      })
      .finally(() => {
        this.downloading = null;
        this.activeDownloadPromise = null;
        this.activeDownloadModelId = null;
        this.emitStatus();
      });

    await this.activeDownloadPromise;
    return this.status();
  }

  private async downloadFile(
    url: string,
    destPath: string,
    onProgress: (downloadedBytes: number, totalBytes: number) => void,
  ): Promise<void> {
    const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(10 * 60_000) });
    if (!res.ok || !res.body) {
      throw new Error(`Failed to download ${url} (HTTP ${res.status})`);
    }
    const totalBytes = Number(res.headers.get("content-length") ?? 0);
    const tmpPath = `${destPath}.${randomBytes(4).toString("hex")}.part`;
    const ws = createWriteStream(tmpPath);
    let downloaded = 0;
    let lastEmitAt = 0;

    try {
      const reader = res.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          downloaded += value.byteLength;
          if (!ws.write(value)) {
            await new Promise<void>((resolve, reject) => {
              const onDrain = () => {
                ws.off("error", onError);
                resolve();
              };
              const onError = (err: Error) => {
                ws.off("drain", onDrain);
                reject(err);
              };
              ws.once("drain", onDrain);
              ws.once("error", onError);
            });
          }
          const now = Date.now();
          if (now - lastEmitAt >= 250) {
            lastEmitAt = now;
            onProgress(downloaded, totalBytes);
          }
        }
      }
      await new Promise<void>((resolve, reject) => {
        ws.on("finish", resolve);
        ws.on("error", reject);
        ws.end();
      });
      onProgress(downloaded, totalBytes || downloaded);
      renameSync(tmpPath, destPath);
    } catch (err) {
      try {
        ws.destroy();
      } catch {
        // ignore
      }
      try {
        if (existsSync(tmpPath)) unlinkSync(tmpPath);
      } catch {
        // ignore
      }
      throw err;
    }
  }

  private async downloadAndInstall(spec: VoiceModelSpec): Promise<void> {
    mkdirSync(this.modelsDir, { recursive: true });

    if (!this.isModelInstalled(spec.id)) {
      const archivePath = join(this.modelsDir, `${spec.extractedDir}.tar.bz2`);
      this.downloading = {
        modelId: spec.id,
        stage: "downloading",
        percent: 0,
        downloadedBytes: 0,
        totalBytes: 0,
      };
      this.emitStatus();

      await this.downloadFile(spec.archiveUrl, archivePath, (downloadedBytes, totalBytes) => {
        const percent = totalBytes > 0 ? Math.min(95, Math.round((downloadedBytes / totalBytes) * 95)) : 0;
        this.downloading = {
          modelId: spec.id,
          stage: "downloading",
          percent,
          downloadedBytes,
          totalBytes,
        };
        this.emitStatus();
      });

      this.downloading = {
        modelId: spec.id,
        stage: "extracting",
        percent: 96,
        downloadedBytes: this.downloading?.downloadedBytes ?? 0,
        totalBytes: this.downloading?.totalBytes ?? 0,
      };
      this.emitStatus();

      try {
        const targetDir = this.modelDirPath(spec);
        if (existsSync(targetDir)) {
          rmSync(targetDir, { recursive: true, force: true });
        }
        await execFileAsync("tar", ["-xjf", archivePath, "-C", this.modelsDir], {
          timeout: 180_000,
        });
      } finally {
        try {
          if (existsSync(archivePath)) unlinkSync(archivePath);
        } catch {
          // ignore
        }
      }

      if (!this.isModelInstalled(spec.id)) {
        throw new Error(`Extracted archive did not contain expected files for ${spec.name}.`);
      }
    }

    if (!this.isVadInstalled()) {
      this.downloading = {
        modelId: spec.id,
        stage: "vad",
        percent: 98,
        downloadedBytes: 0,
        totalBytes: 0,
      };
      this.emitStatus();
      try {
        await this.downloadFile(SILERO_VAD_URL, this.vadPath(), () => {});
      } catch {
        // Silero VAD is an enhancement; do not fail installation if unavailable
      }
    }
  }

  private async toMono16kWav(inputPath: string): Promise<{ wavPath: string; cleanup: boolean }> {
    const lower = inputPath.toLowerCase();
    if (lower.endsWith(".wav")) {
      // Check if already 16kHz via sherpa readWave; if not, convert with ffmpeg if available
      const sherpa = this.loadSherpa();
      try {
        const w = sherpa.readWave(inputPath);
        if (w.sampleRate === 16000) {
          return { wavPath: inputPath, cleanup: false };
        }
      } catch {
        // Fall through to ffmpeg conversion
      }
    }

    if (!this.ffmpegAvailable) {
      throw new Error(
        "Audio conversion requires ffmpeg for non-WAV recordings. Please install ffmpeg or upload a 16kHz WAV file.",
      );
    }

    const tmpWav = join(tmpdir(), `neev-voice-${randomBytes(6).toString("hex")}.wav`);
    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-i",
        inputPath,
        "-ac",
        "1",
        "-ar",
        "16000",
        "-af",
        "highpass=f=70",
        "-f",
        "wav",
        tmpWav,
      ],
      { timeout: 30_000 },
    );
    return { wavPath: tmpWav, cleanup: true };
  }

  private extractSpeechSegments(samples: Float32Array, sampleRate: number): Float32Array[] {
    if (!this.isVadInstalled() || samples.length < sampleRate * 0.4) {
      return [samples];
    }

    try {
      const sherpa = this.loadSherpa();
      if (!this.vad || this.vadSampleRate !== sampleRate) {
        this.vad = new sherpa.Vad(
          {
            sileroVad: {
              model: this.vadPath(),
              threshold: 0.45,
              minSilenceDuration: 0.45,
              minSpeechDuration: 0.2,
              maxSpeechDuration: 28,
              windowSize: 512,
            },
            sampleRate,
            bufferSizeInSeconds: 120,
            numThreads: 2,
            provider: "cpu",
            debug: 0,
          },
          120,
        );
        this.vadSampleRate = sampleRate;
      } else {
        this.vad.reset();
      }
      const vad = this.vad;

      const windowSize = 512;
      for (let i = 0; i < samples.length; i += windowSize) {
        vad.acceptWaveform(samples.subarray(i, Math.min(i + windowSize, samples.length)));
      }
      vad.flush();

      const segments: Float32Array[] = [];
      while (!vad.isEmpty()) {
        const seg = vad.front();
        if (seg.samples && seg.samples.length > 0) {
          segments.push(new Float32Array(seg.samples));
        }
        vad.pop();
      }
      return segments;
    } catch {
      return [samples];
    }
  }

  async transcribeFile(inputPath: string): Promise<TranscribeResult> {
    const startedAt = Date.now();
    const recognizer = this.ensureRecognizer();
    const sherpa = this.loadSherpa();
    const { wavPath, cleanup } = await this.toMono16kWav(inputPath);

    try {
      const wave = sherpa.readWave(wavPath);
      if (!wave.samples || wave.samples.length === 0) {
        return {
          text: "",
          modelId: this.activeModelId,
          transcribeMs: Date.now() - startedAt,
          speechDetected: false,
        };
      }

      // Guard against pure dead-mic silence before running neural inference
      let sumSq = 0;
      for (let i = 0; i < wave.samples.length; i += 4) {
        const v = wave.samples[i]!;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / Math.max(1, Math.ceil(wave.samples.length / 4)));
      if (rms < 0.0005) {
        return {
          text: "",
          modelId: this.activeModelId,
          transcribeMs: Date.now() - startedAt,
          speechDetected: false,
        };
      }

      const segments = this.extractSpeechSegments(wave.samples, wave.sampleRate);
      if (segments.length === 0) {
        return {
          text: "",
          modelId: this.activeModelId,
          transcribeMs: Date.now() - startedAt,
          speechDetected: false,
        };
      }

      const parts: string[] = [];
      for (const seg of segments) {
        const stream = recognizer.createStream();
        stream.acceptWaveform({ samples: seg, sampleRate: wave.sampleRate });
        recognizer.decode(stream);
        const res = recognizer.getResult(stream);
        const piece = (res.text ?? "").trim();
        if (piece) parts.push(piece);
      }

      const raw = parts.join(" ").replace(/\s+/g, " ").trim();
      const cleaned = PHANTOM_HALLUCINATIONS.has(raw.toLowerCase()) ? "" : raw;
      return {
        text: cleaned,
        modelId: this.activeModelId,
        transcribeMs: Date.now() - startedAt,
        speechDetected: cleaned.length > 0,
      };
    } finally {
      if (cleanup) {
        try {
          if (existsSync(wavPath)) unlinkSync(wavPath);
        } catch {
          // ignore
        }
      }
    }
  }
}
