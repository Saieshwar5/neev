import React, { useEffect, useMemo, useRef, useState } from "react";
import type { TimelineEvent, VoiceClipMeta, VoiceEngineStatus } from "@neev/core";
import { api } from "../api.ts";

function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function modelLabel(id: string): string {
  return id === "whisper-large-v3-turbo" ? "Whisper Turbo" : "Parakeet v3";
}

interface Props {
  ev: TimelineEvent;
  voice: VoiceClipMeta;
  grouped?: boolean;
  tick: "sent" | "delivered" | "read";
  voiceStatus?: VoiceEngineStatus;
  onRefresh: () => void;
}

export function VoiceMessageBubble(props: Props) {
  const { ev, voice, grouped, tick, voiceStatus } = props;
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [currentSec, setCurrentSec] = useState<number | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [settingUp, setSettingUp] = useState(false);
  const [copied, setCopied] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const autoRetriedRef = useRef(false);

  const bars = useMemo(() => {
    if (voice.peaks && voice.peaks.length >= 8) {
      const target = 28;
      const out: number[] = [];
      for (let i = 0; i < target; i++) {
        const idx = Math.floor((i / target) * voice.peaks.length);
        out.push(Math.min(1, Math.max(0.14, voice.peaks[idx] ?? 0.2)));
      }
      return out;
    }
    return Array.from({ length: 28 }, (_, i) => 0.22 + ((Math.sin(i * 0.9) + 1) * 0.3));
  }, [voice.peaks]);

  // If user initiated setup from this bubble and model just finished downloading, auto-retry once
  useEffect(() => {
    if (
      voice.status === "needs_setup" &&
      voiceStatus?.ready &&
      !voiceStatus.downloading &&
      settingUp &&
      !autoRetriedRef.current
    ) {
      autoRetriedRef.current = true;
      setSettingUp(false);
      void handleRetry();
    }
  }, [voice.status, voiceStatus?.ready, voiceStatus?.downloading, settingUp]);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = "";
        audioRef.current = null;
      }
    };
  }, []);

  function ensureAudio(): HTMLAudioElement {
    if (!audioRef.current) {
      const audio = new Audio(voice.audioUrl);
      audio.addEventListener("timeupdate", () => {
        const dur = audio.duration && Number.isFinite(audio.duration) ? audio.duration : voice.durationMs / 1000;
        if (dur > 0) {
          setProgress(Math.min(1, audio.currentTime / dur));
        }
        setCurrentSec(audio.currentTime);
      });
      audio.addEventListener("ended", () => {
        setPlaying(false);
        setProgress(0);
        setCurrentSec(null);
      });
      audio.addEventListener("pause", () => setPlaying(false));
      audio.addEventListener("play", () => setPlaying(true));
      audioRef.current = audio;
    }
    return audioRef.current;
  }

  function togglePlay() {
    const audio = ensureAudio();
    if (playing) {
      audio.pause();
    } else {
      void audio.play().catch(() => setPlaying(false));
    }
  }

  function seekTo(fraction: number) {
    const audio = ensureAudio();
    const dur = audio.duration && Number.isFinite(audio.duration) ? audio.duration : voice.durationMs / 1000;
    if (dur > 0) {
      audio.currentTime = Math.max(0, Math.min(dur, fraction * dur));
      setProgress(fraction);
    }
  }

  async function handleRetry() {
    setRetrying(true);
    try {
      await api.retryVoiceChat(ev.id);
      props.onRefresh();
    } finally {
      setRetrying(false);
    }
  }

  async function handleSetup() {
    setSettingUp(true);
    autoRetriedRef.current = false;
    try {
      await api.setupVoice("parakeet-tdt-0.6b-v3");
      props.onRefresh();
    } catch {
      setSettingUp(false);
    }
  }

  async function handleCopy() {
    const text = voice.transcript || ev.content;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  }

  const transcript = voice.transcript?.trim() || (voice.status === "ready" ? ev.content : "");
  const dl = voiceStatus?.downloading;

  return (
    <div
      data-event-id={ev.id}
      className={`msg-bubble role-user msg-human voice-bubble ${grouped ? "is-grouped" : ""} ${ev.offRecord ? "off-record" : ""}`}
    >
      <div className="voice-player-row">
        <button
          type="button"
          className={`voice-play-btn ${playing ? "is-playing" : ""}`}
          onClick={togglePlay}
          aria-label={playing ? "Pause voice note" : "Play voice note"}
          title={playing ? "Pause" : "Play voice note"}
        >
          {playing ? "❚❚" : "▶"}
        </button>

        <div
          className="voice-wave"
          role="slider"
          aria-label="Voice note waveform"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
          tabIndex={0}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            if (rect.width > 0) {
              seekTo((e.clientX - rect.left) / rect.width);
            }
          }}
        >
          {bars.map((amp, i) => {
            const filled = i / bars.length <= progress && progress > 0;
            return (
              <span
                key={i}
                className={`voice-wave-bar ${filled ? "is-filled" : ""}`}
                style={{ height: `${Math.round(amp * 24)}px` }}
              />
            );
          })}
        </div>

        <span className="voice-dur tabular">
          {currentSec !== null ? formatDuration(currentSec * 1000) : formatDuration(voice.durationMs)}
        </span>
      </div>

      <div className="voice-footer-row">
        <div className="voice-transcript-col">
          {voice.status === "transcribing" && (
            <span className="voice-status-text is-working">
              <span className="voice-pulse-dot" />
              Transcribing with {modelLabel(voice.modelId)}…
            </span>
          )}

          {voice.status === "ready" && transcript && (
            <div className="voice-transcript">{transcript}</div>
          )}

          {voice.status === "needs_setup" && (
            <div className="voice-setup-box">
              {dl ? (
                <div className="voice-dl-progress tabular">
                  <span>
                    {dl.stage === "extracting"
                      ? "Extracting Parakeet v3…"
                      : dl.stage === "vad"
                        ? "Installing Silero VAD…"
                        : `Downloading Parakeet v3… ${dl.percent}%`}
                  </span>
                  <div className="voice-dl-bar">
                    <div className="voice-dl-fill" style={{ width: `${Math.max(4, dl.percent)}%` }} />
                  </div>
                </div>
              ) : (
                <>
                  <span className="voice-status-text">Neev Voice model not downloaded yet</span>
                  <button
                    type="button"
                    className="voice-inline-btn"
                    onClick={() => void handleSetup()}
                    disabled={settingUp}
                  >
                    Download Parakeet v3 (~640 MB)
                  </button>
                </>
              )}
            </div>
          )}

          {voice.status === "error" && (
            <div className="voice-setup-box">
              <span className="voice-status-text is-err">
                {voice.error || "Transcription failed"}
              </span>
              <button
                type="button"
                className="voice-inline-btn"
                onClick={() => void handleRetry()}
                disabled={retrying}
              >
                {retrying ? "Retrying…" : "Retry"}
              </button>
            </div>
          )}
        </div>

        <span className="msg-inline-meta tabular">
          {ev.offRecord ? "◌ " : ""}
          {formatClock(ev.createdAt)}
          <span
            className={`msg-ticks is-${tick}`}
            title={tick === "sent" ? "Sent" : tick === "delivered" ? "Delivered" : "Read & handled"}
          >
            {tick === "sent" ? "✓" : "✓✓"}
          </span>
        </span>
      </div>

      {voice.status === "ready" && transcript && (
        <button
          type="button"
          className="msg-user-copy-btn"
          onClick={() => void handleCopy()}
          title="Copy transcript"
        >
          {copied ? "✓" : "📋"}
        </button>
      )}
    </div>
  );
}
