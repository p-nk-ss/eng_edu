"use client";

// Voice for the warm-up conversation: the partner's streamed reply is split into sentences and
// spoken by the TTS player; the mic fills the learner's input via Web Speech (never auto-sent), or
// through the local Whisper server when Web Speech cannot work and that server is running.
// Browser-only: the player and speech input are created in an effect (SSR-safe), once per mount.

import { useCallback, useEffect, useRef, useState } from "react";
import type { QuickFix } from "@/lib/prompts/quickFix";
import { playBeep } from "@/lib/voice/beep";
import { createSentenceSplitter, type SentenceSplitter } from "@/lib/voice/sentences";
import { createRecordedSpeechInput } from "@/lib/voice/recordedStt";
import { createWebSpeechInput, type SpeechInput } from "@/lib/voice/stt";
import { createTtsPlayer, type TtsPlayer, type VoiceMode } from "@/lib/voice/ttsPlayer";

export type ServiceStatus = "up" | "down";
export interface Health {
  partner: ServiceStatus;
  tts: ServiceStatus;
  /** Local Whisper; "off" when not configured. */
  stt?: ServiceStatus | "off";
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
  /** Replaces `speech` when that cannot work and the local server is up. */
  fallbackSpeech?: SpeechInput;
  fetchHealth?: () => Promise<Health | null>;
  /** The soft "mic stopped" beep; defaults to the WebAudio one. */
  beep?: () => void;
}

/** What the player says for a quick fix, before the partner's reply. */
export const quickFixSpeech = (fix: QuickFix): string => {
  const corrected = fix.corrected.trim();
  return `Quick fix: ${corrected}${/[.!?]$/.test(corrected) ? "" : "."}`;
};

export const MUTED_KEY = "voice.muted";

const isStatus = (v: unknown): v is ServiceStatus => v === "up" || v === "down";

/** GET /api/health; null when the request fails or the body is not a health object. */
export async function fetchHealthFromApi(): Promise<Health | null> {
  try {
    const res = await fetch("/api/health", { cache: "no-store" });
    if (!res.ok) return null;
    const body = (await res.json()) as Partial<Health> | null;
    if (!body || !isStatus(body.partner) || !isStatus(body.tts)) return null;
    return { partner: body.partner, tts: body.tts, ...(isStatus(body.stt) || body.stt === "off" ? { stt: body.stt } : {}) };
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

const cancelSpeech = (s: SpeechInput) => (s.cancel ? s.cancel() : s.stop());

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
  const fallbackRef = useRef<SpeechInput | null>(null);
  const splitterRef = useRef<SentenceSplitter>(createSentenceSplitter());
  /** Bumped on every start/stop so late callbacks from an old session are ignored. */
  const listenSession = useRef(0);

  const [mode, setMode] = useState<VoiceMode>(deps.player?.mode ?? "kokoro");
  const [muted, setMutedState] = useState(false);
  const mutedRef = useRef(false);
  const [speaking, setSpeaking] = useState(false);
  const [listening, setListening] = useState(false);
  /** Recorded mic only: it is off and the text is on its way. */
  const [transcribing, setTranscribing] = useState(false);
  const [micSource, setMicSource] = useState<"browser" | "local">("browser");
  /** Recognised text of the current mic session ("Hearing: ..."), cleared when it ends. */
  const [hearing, setHearing] = useState("");
  /** The mic stopped by itself (not by the learner): "Mic stopped - tap to continue". */
  const [micStopped, setMicStopped] = useState(false);
  /** A recording ended normally but had no words in it. */
  const [nothingHeard, setNothingHeard] = useState(false);
  const [sttState, setSttState] = useState<SttState>(deps.speech && !deps.speech.supported ? unsupportedState(deps.speech) : "ready");
  const [health, setHealth] = useState<Health | null | undefined>(undefined); // undefined = checking

  useEffect(() => {
    if (!enabled) return;
    const d = depsRef.current;
    const player = d.player ?? createTtsPlayer({ initialMode: "kokoro" });
    const speech = d.speech ?? createWebSpeechInput();
    playerRef.current = player;
    const fallbackSpeech = d.fallbackSpeech ?? createRecordedSpeechInput();
    speechRef.current = speech;
    fallbackRef.current = fallbackSpeech;
    setMicSource("browser");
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
      cancelSpeech(fallbackSpeech);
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
      cancelSpeech(fallbackSpeech);
      playerRef.current = null;
      speechRef.current = null;
      fallbackRef.current = null;
    };
  }, [enabled]);

  // Web Speech cannot work here: record and transcribe locally for the rest of this mount.
  useEffect(() => {
    const fallback = fallbackRef.current;
    if (micSource === "local" || health?.stt !== "up" || !fallback?.supported) return;
    if (sttState !== "unsupported" && sttState !== "network") return;
    speechRef.current = fallback;
    setMicSource("local");
    setSttState("ready");
  }, [health, sttState, micSource]);

  const feedDelta = useCallback((text: string) => {
    const player = playerRef.current;
    for (const sentence of splitterRef.current.push(text)) player?.enqueue(sentence);
  }, []);

  const endReply = useCallback(() => {
    const player = playerRef.current;
    for (const sentence of splitterRef.current.flush()) player?.enqueue(sentence);
  }, []);

  /** Auto-played like a partner sentence (so muted -> silent); the header arrives before any delta. */
  const speakQuickFix = useCallback((fix: QuickFix) => {
    playerRef.current?.enqueue(quickFixSpeech(fix));
  }, []);

  const dismissMicStopped = useCallback(() => {
    setMicStopped(false);
    setNothingHeard(false);
  }, []);

  const stopListening = useCallback(() => {
    speechRef.current?.stop();
  }, []);

  /** Ends the mic session and ignores anything it still reports (sent message, Skip, Finish). */
  const abandonListening = useCallback(() => {
    listenSession.current++;
    setListening(false);
    setTranscribing(false);
    setHearing("");
    if (speechRef.current) cancelSpeech(speechRef.current);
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
    dismissMicStopped();
    setHearing("");
    setTranscribing(false);
    const stoppedByItself = () => {
      (depsRef.current.beep ?? playBeep)();
      setMicStopped(true);
    };
    let recorded = false;
    let heard = false;
    setListening(true);
    speech.start({
      onInterim: (t) => {
        if (!live()) return;
        setHearing(t);
        h.onInterim(t);
      },
      onTranscribing: (reason) => {
        if (!live()) return;
        recorded = true;
        if (reason !== "user") stoppedByItself(); // now, while the mic closes, not when the text arrives
        setListening(false);
        setTranscribing(true);
      },
      onFinal: (t) => {
        if (!live()) return;
        heard = t !== "";
        h.onFinal(t);
      },
      onEnd: (reason) => {
        if (!live()) return;
        setListening(false);
        setTranscribing(false);
        setHearing("");
        if (recorded) setNothingHeard(!heard && reason !== "error");
        else if (reason !== "user") stoppedByItself();
      },
      onError: (kind) => {
        if (live()) setSttState(kind);
      },
    });
  }, [dismissMicStopped]);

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
    transcribing,
    micSource,
    hearing,
    micStopped,
    nothingHeard,
    dismissMicStopped,
    sttState,
    startListening,
    stopListening,
    abandonListening,
    partnerHealth,
    health,
    feedDelta,
    endReply,
    speakQuickFix,
    replay,
    stopAudio,
  };
}

export type Voice = ReturnType<typeof useVoice>;
