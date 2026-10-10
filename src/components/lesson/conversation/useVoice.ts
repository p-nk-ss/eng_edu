"use client";

// Voice for the warm-up conversation: the partner's streamed reply is split into sentences and
// spoken by the TTS player; the mic fills the learner's input via Web Speech (never auto-sent).
// Browser-only: the player and speech input are created in an effect (SSR-safe), once per mount.

import { useCallback, useEffect, useRef, useState } from "react";
import { createSentenceSplitter, type SentenceSplitter } from "@/lib/voice/sentences";
import { createWebSpeechInput, type SpeechInput } from "@/lib/voice/stt";
import { createTtsPlayer, type TtsPlayer, type VoiceMode } from "@/lib/voice/ttsPlayer";

export type ServiceStatus = "up" | "down";
export interface Health {
  partner: ServiceStatus;
  tts: ServiceStatus;
}
export type SttState = "ready" | "unsupported" | "insecure" | "blocked" | "network" | "failed";

/** The mic can never work on this page (no Web Speech API, or not a secure context). */
export const sttUnavailable = (s: SttState) => s === "unsupported" || s === "insecure";

function unsupportedState(speech: SpeechInput): SttState {
  return speech.unsupportedReason === "insecure" ? "insecure" : "unsupported";
}

export interface VoiceDeps {
  player?: TtsPlayer;
  speech?: SpeechInput;
  fetchHealth?: () => Promise<Health | null>;
}

export const MUTED_KEY = "voice.muted";

const isStatus = (v: unknown): v is ServiceStatus => v === "up" || v === "down";

/** GET /api/health; null when the request fails or the body is not a health object. */
export async function fetchHealthFromApi(): Promise<Health | null> {
  try {
    const res = await fetch("/api/health", { cache: "no-store" });
    if (!res.ok) return null;
    const body = (await res.json()) as Partial<Health> | null;
    return body && isStatus(body.partner) && isStatus(body.tts) ? { partner: body.partner, tts: body.tts } : null;
  } catch {
    return null;
  }
}

function readMuted(): boolean {
  try {
    return window.localStorage.getItem(MUTED_KEY) === "true";
  } catch {
    return false;
  }
}

function writeMuted(muted: boolean): void {
  try {
    window.localStorage.setItem(MUTED_KEY, String(muted));
  } catch {
    // storage unavailable: the toggle still works for this page
  }
}

export interface ListenHandlers {
  onInterim(text: string): void;
  onFinal(text: string): void;
}

/**
 * `enabled` is false when the conversation can no longer be used (analysed / skipped / unavailable
 * on mount): then nothing is created and /api/health is not fetched.
 */
export function useVoice(deps: VoiceDeps = {}, enabled = true) {
  const depsRef = useRef(deps); // fixed for the life of the mount
  const playerRef = useRef<TtsPlayer | null>(null);
  const speechRef = useRef<SpeechInput | null>(null);
  const splitterRef = useRef<SentenceSplitter>(createSentenceSplitter());
  /** Bumped on every start/stop so late callbacks from an old session are ignored. */
  const listenSession = useRef(0);

  const [mode, setMode] = useState<VoiceMode>(deps.player?.mode ?? "kokoro");
  const [muted, setMutedState] = useState(false);
  const mutedRef = useRef(false);
  const [speaking, setSpeaking] = useState(false);
  const [listening, setListening] = useState(false);
  const [sttState, setSttState] = useState<SttState>(deps.speech && !deps.speech.supported ? unsupportedState(deps.speech) : "ready");
  const [health, setHealth] = useState<Health | null | undefined>(undefined); // undefined = checking

  useEffect(() => {
    if (!enabled) return;
    const d = depsRef.current;
    const player = d.player ?? createTtsPlayer({ initialMode: "kokoro" });
    const speech = d.speech ?? createWebSpeechInput();
    playerRef.current = player;
    speechRef.current = speech;
    setMode(player.mode);
    if (!speech.supported) setSttState(unsupportedState(speech));
    const storedMuted = readMuted();
    player.setMuted(storedMuted);
    mutedRef.current = storedMuted;
    setMutedState(storedMuted);
    const offMode = player.onModeChange(setMode);
    const offSpeaking = player.onSpeakingChange(setSpeaking);

    let cancelled = false;
    (d.fetchHealth ?? fetchHealthFromApi)().then(
      (h) => {
        if (!cancelled) setHealth(h ?? null);
      },
      () => {
        if (!cancelled) setHealth(null);
      },
    );

    const onPageHide = () => {
      player.stop();
      speech.stop();
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      cancelled = true;
      window.removeEventListener("pagehide", onPageHide);
      offMode();
      offSpeaking();
      listenSession.current++;
      player.stop();
      speech.stop();
      playerRef.current = null;
      speechRef.current = null;
    };
  }, [enabled]);

  const feedDelta = useCallback((text: string) => {
    const player = playerRef.current;
    for (const sentence of splitterRef.current.push(text)) player?.enqueue(sentence);
  }, []);

  const endReply = useCallback(() => {
    const player = playerRef.current;
    for (const sentence of splitterRef.current.flush()) player?.enqueue(sentence);
  }, []);

  const stopListening = useCallback(() => {
    speechRef.current?.stop();
  }, []);

  /** Ends the mic session and ignores anything it still reports (sent message, Skip, Finish). */
  const abandonListening = useCallback(() => {
    listenSession.current++;
    setListening(false);
    speechRef.current?.stop();
  }, []);

  /** Skip / Finish / leave: silence the partner, drop any half-split reply, stop the mic. */
  const stopAudio = useCallback(() => {
    playerRef.current?.stop();
    splitterRef.current = createSentenceSplitter();
    abandonListening();
  }, [abandonListening]);

  /** speakAll stops current audio itself; the mic goes off first so the partner is not transcribed. */
  const replay = useCallback((text: string) => {
    abandonListening();
    playerRef.current?.speakAll(text);
  }, [abandonListening]);

  const startListening = useCallback((h: ListenHandlers) => {
    const speech = speechRef.current;
    if (!speech?.supported) return;
    playerRef.current?.stop(); // the learner is about to speak: the partner goes quiet first
    const session = ++listenSession.current;
    const live = () => session === listenSession.current;
    setSttState("ready");
    setListening(true);
    speech.start({
      onInterim: (t) => {
        if (live()) h.onInterim(t);
      },
      onFinal: (t) => {
        if (live()) h.onFinal(t);
      },
      onEnd: () => {
        if (live()) setListening(false);
      },
      onError: (kind) => {
        if (live()) setSttState(kind);
      },
    });
  }, []);

  const toggleMuted = useCallback(() => {
    const next = !mutedRef.current;
    mutedRef.current = next;
    playerRef.current?.setMuted(next);
    writeMuted(next);
    setMutedState(next);
  }, []);

  const partnerHealth: ServiceStatus | "unknown" = health ? health.partner : "unknown";

  return {
    mode,
    muted,
    toggleMuted,
    speaking,
    listening,
    sttState,
    startListening,
    stopListening,
    abandonListening,
    partnerHealth,
    health,
    feedDelta,
    endReply,
    replay,
    stopAudio,
  };
}

export type Voice = ReturnType<typeof useVoice>;
