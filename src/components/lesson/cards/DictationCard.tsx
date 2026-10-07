"use client";

import { Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getSharedPlayer } from "@/lib/voice/sharedPlayer";
import type { TtsPlayer } from "@/lib/voice/ttsPlayer";
import type { CardProps } from "./types";

export function DictationCard({ view, disabled, onChange, player }: CardProps<"dictation"> & { player?: TtsPlayer }) {
  const [text, setText] = useState("");
  const [played, setPlayed] = useState(false);
  const [off, setOff] = useState(player?.mode === "off");
  const playerRef = useRef<TtsPlayer | null>(player ?? null);

  // The shared player is resolved in the browser only (never during render/SSR).
  useEffect(() => {
    const p = player ?? getSharedPlayer();
    playerRef.current = p;
    setOff(p.mode === "off");
    const unsubscribe = p.onModeChange((m) => setOff(m === "off"));
    return () => {
      unsubscribe();
      p.stop();
    };
  }, [player]);

  function play() {
    const p = playerRef.current ?? getSharedPlayer();
    p.speakAll(view.tts);
    setPlayed(true);
    setOff(p.mode === "off");
  }

  return (
    <div className="flex flex-col gap-4">
      {!off ? (
        <button
          type="button"
          onClick={play}
          className="flex min-h-11 items-center gap-2 self-start rounded-xl border border-primary px-4 py-2 font-semibold text-primary hover:bg-surface-2"
        >
          <Volume2 size={20} aria-hidden /> {played ? "Play again" : "Play"}
        </button>
      ) : (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <VolumeX size={18} className="shrink-0 text-warning" aria-hidden /> Audio isn&apos;t available in this browser.
        </p>
      )}
      <label className="flex flex-col gap-1">
        <span className="text-sm text-muted-foreground">Type what you hear</span>
        <input
          type="text"
          autoComplete="off"
          spellCheck={false}
          value={text}
          disabled={disabled}
          onChange={(e) => {
            setText(e.target.value);
            onChange(e.target.value.trim() ? { text: e.target.value } : null);
          }}
          className="min-h-11 rounded-xl border border-border bg-surface px-3 py-2"
        />
      </label>
    </div>
  );
}
