"use client";

import { AudioLines, CircleHelp, Ear, Loader2, MessageCircle, Mic, MicOff, Square, Volume2, VolumeX, Wifi, WifiOff, type LucideIcon } from "lucide-react";
import type { PartnerState } from "@/lib/conversation/partnerState";
import type { VoiceMode } from "@/lib/voice/ttsPlayer";
import type { Health, SttState } from "./useVoice";

const ICON_BTN =
  "flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-border bg-surface px-3 text-foreground enabled:hover:bg-surface-2 disabled:opacity-40";

export const LISTENING_LABEL = "Listening... tap to stop";
export const MIC_STOPPED_HINT = "Mic stopped - tap to continue";

/**
 * Tap to start, tap again to stop. Pressed while listening: a solid ring (visible with reduced
 * motion too) plus a pulse only under motion-safe.
 */
export function MicButton({ listening, disabled, onClick }: { listening: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={listening ? LISTENING_LABEL : "Start speaking"}
      aria-pressed={listening}
      disabled={disabled}
      onClick={onClick}
      className={`${ICON_BTN} ${listening ? "border-primary text-primary ring-2 ring-primary ring-offset-2 ring-offset-surface motion-safe:animate-pulse" : ""}`}
    >
      {listening ? <Square size={18} aria-hidden /> : <Mic size={18} aria-hidden />}
    </button>
  );
}

const STT_HINTS: Partial<Record<SttState, string>> = {
  unsupported: "Voice input needs Chrome",
  insecure: "Voice input needs HTTPS or localhost",
  blocked: "Microphone blocked - allow it in the browser",
  network: "Speech recognition unavailable (needs internet)",
  failed: "Speech recognition failed - try again or type",
};

/** The recognised text so far, shown above the input while the mic is on; a recorded mic has none yet. */
export function HearingLine({ text, recorded = false }: { text: string; recorded?: boolean }) {
  return (
    <p aria-live="polite" className="text-sm text-muted-foreground">
      {recorded ? "Recording (up to 1 minute) - the text appears when you stop" : `Hearing: ${text || "..."}`}
    </p>
  );
}

/** The recording is being turned into text. */
export function TranscribingLine() {
  return (
    <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <Loader2 size={16} className="motion-safe:animate-spin" aria-hidden />
      Transcribing...
    </p>
  );
}

/**
 * The listening label while the mic is on; otherwise "Mic stopped" when it stopped by itself, and
 * the reason the mic can't be used, if any.
 */
export function MicHint({ listening, stopped, nothingHeard = false, sttState }: { listening: boolean; stopped: boolean; nothingHeard?: boolean; sttState: SttState }) {
  if (listening) {
    return (
      <p className="flex items-center gap-2 text-sm font-semibold text-primary">
        <Mic size={16} className="motion-safe:animate-pulse" aria-hidden />
        {LISTENING_LABEL}
      </p>
    );
  }
  const hint = STT_HINTS[sttState];
  if (!hint && !stopped && !nothingHeard) return null;
  return (
    <>
      {stopped && (
        <p role="status" className="flex items-center gap-2 text-sm font-semibold text-warning">
          <MicOff size={16} aria-hidden />
          {MIC_STOPPED_HINT}
        </p>
      )}
      {nothingHeard && <p role="status" className="text-sm text-warning">Didn&apos;t catch that - try again</p>}
      {hint && (
        <p className="flex items-center gap-2 text-sm text-warning">
          <MicOff size={16} aria-hidden />
          {hint}
        </p>
      )}
    </>
  );
}

const PARTNER_STATE: Record<PartnerState, { icon: LucideIcon; text: string; motion?: string }> = {
  listening: { icon: Ear, text: "Listening", motion: "motion-safe:animate-pulse" },
  thinking: { icon: Loader2, text: "Thinking", motion: "motion-safe:animate-spin" },
  speaking: { icon: AudioLines, text: "Speaking", motion: "motion-safe:animate-pulse" },
  yourTurn: { icon: MessageCircle, text: "Your turn" },
};

/** Whose turn it is. Not a live region: the transcript already announces the replies. */
export function PartnerStateBadge({ state }: { state: PartnerState }) {
  const { icon: Icon, text, motion } = PARTNER_STATE[state];
  return (
    <p data-partner-state={state} className="flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-1 text-sm font-semibold">
      <Icon size={16} className={motion} aria-hidden />
      {text}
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

const MIC_LINE: Record<SttState, string> = {
  ready: "ready",
  unsupported: "needs Chrome",
  insecure: "needs HTTPS",
  blocked: "blocked",
  network: "no internet",
  failed: "error",
};

/** health (partner line only): undefined while the check runs, null when it failed. */
export function ServiceIndicators({ health, mode, sttState, micSource = "browser" }: {
  health: Health | null | undefined;
  mode: VoiceMode;
  sttState: SttState;
  micSource?: "browser" | "local";
}) {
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
  // From the player's mode only: it starts on Kokoro and switches to the browser voice on the first
  // Kokoro failure, so the line never claims "browser voice" before that switch has happened.
  else voice = { icon: AudioLines, text: "Kokoro" };

  const mic = { icon: sttState === "ready" ? Mic : MicOff, text: sttState === "ready" && micSource === "local" ? "local" : MIC_LINE[sttState] };

  return (
    <div role="status" aria-label="Services" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
      <Indicator icon={partner.icon} text={`Partner: ${partner.text}`} />
      <Indicator icon={voice.icon} text={`Voice: ${voice.text}`} />
      <Indicator icon={mic.icon} text={`Mic: ${mic.text}`} />
    </div>
  );
}
