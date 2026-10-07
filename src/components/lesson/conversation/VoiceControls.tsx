"use client";

import { AudioLines, CircleHelp, Mic, MicOff, Square, Volume2, VolumeX, Wifi, WifiOff, type LucideIcon } from "lucide-react";
import type { VoiceMode } from "@/lib/voice/ttsPlayer";
import type { Health, SttState } from "./useVoice";

const ICON_BTN =
  "flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-border bg-surface px-3 text-foreground enabled:hover:bg-surface-2 disabled:opacity-40";

/** Tap to start, tap again to stop. Pressed while listening. */
export function MicButton({ listening, disabled, onClick }: { listening: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={listening ? "Stop speaking" : "Start speaking"}
      aria-pressed={listening}
      disabled={disabled}
      onClick={onClick}
      className={`${ICON_BTN} ${listening ? "border-primary text-primary" : ""}`}
    >
      {listening ? <Square size={18} aria-hidden /> : <Mic size={18} aria-hidden />}
    </button>
  );
}

const STT_HINTS: Partial<Record<SttState, string>> = {
  unsupported: "Voice input needs Chrome",
  blocked: "Microphone blocked - allow it in the browser",
  network: "Speech recognition unavailable (needs internet)",
  failed: "Speech recognition failed - try again or type",
};

/** "Listening..." while the mic is on; otherwise the reason the mic can't be used, if any. */
export function MicHint({ listening, sttState }: { listening: boolean; sttState: SttState }) {
  if (listening) {
    return (
      <p className="flex items-center gap-2 text-sm font-semibold text-primary">
        <Mic size={16} className="motion-safe:animate-pulse" aria-hidden />
        Listening...
      </p>
    );
  }
  const hint = STT_HINTS[sttState];
  if (!hint) return null;
  return (
    <p className="flex items-center gap-2 text-sm text-warning">
      <MicOff size={16} aria-hidden />
      {hint}
    </p>
  );
}

/** Partner voice on/off; pressed = sound on. */
export function SoundToggle({ muted, onToggle }: { muted: boolean; onToggle: () => void }) {
  const Icon = muted ? VolumeX : Volume2;
  return (
    <button
      type="button"
      aria-pressed={!muted}
      onClick={onToggle}
      className="flex min-h-11 items-center gap-2 rounded-xl px-3 text-sm font-semibold text-muted-foreground hover:text-foreground"
    >
      <Icon size={18} aria-hidden />
      {muted ? "Sound off" : "Sound on"}
    </button>
  );
}

function Indicator({ icon: Icon, text }: { icon: LucideIcon; text: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <Icon size={14} aria-hidden />
      {text}
    </span>
  );
}

/** health: undefined while the check runs, null when it failed. */
export function ServiceIndicators({ health, mode, sttState }: { health: Health | null | undefined; mode: VoiceMode; sttState: SttState }) {
  const partner =
    health === undefined
      ? { icon: CircleHelp, text: "checking..." }
      : health === null
        ? { icon: CircleHelp, text: "unknown" }
        : health.partner === "up"
          ? { icon: Wifi, text: "online" }
          : { icon: WifiOff, text: "offline" };

  let voice: { icon: LucideIcon; text: string };
  if (mode === "off") voice = { icon: VolumeX, text: "off" };
  else if (mode === "browser") voice = { icon: Volume2, text: "browser voice" };
  // Kokoro mode: trust the health check - a down Kokoro falls back to the browser voice on first use
  else if (health === undefined) voice = { icon: CircleHelp, text: "checking..." };
  else if (health === null) voice = { icon: CircleHelp, text: "unknown" };
  else voice = health.tts === "up" ? { icon: AudioLines, text: "Kokoro" } : { icon: Volume2, text: "browser voice" };

  const mic =
    sttState === "ready"
      ? { icon: Mic, text: "ready" }
      : sttState === "unsupported"
        ? { icon: MicOff, text: "needs Chrome" }
        : sttState === "blocked"
          ? { icon: MicOff, text: "blocked" }
          : sttState === "network"
            ? { icon: MicOff, text: "no internet" }
            : { icon: MicOff, text: "error" };

  return (
    <div role="status" aria-label="Services" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
      <Indicator icon={partner.icon} text={`Partner: ${partner.text}`} />
      <Indicator icon={voice.icon} text={`Voice: ${voice.text}`} />
      <Indicator icon={mic.icon} text={`Mic: ${mic.text}`} />
    </div>
  );
}
