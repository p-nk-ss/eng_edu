"use client";

import { Target } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ScenarioBrief } from "@/lib/conversation/scenario";

/** The screen before the role-play: who you are, what you have to achieve, start or skip. */
export function ScenarioBriefing({ lessonId, brief, onStart, onSkipped, onBack }: {
  lessonId: string;
  brief: ScenarioBrief;
  onStart: () => void;
  onSkipped: () => void;
  /** Leaves the scene for later (opened from the results screen). */
  onBack?: () => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [skipping, setSkipping] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => headingRef.current?.focus(), []);

  async function skip() {
    setSkipping(true);
    setFailed(false);
    try {
      const res = await fetch("/api/conversation/finish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lessonId, mode: "SCENARIO", action: "skip" }),
      });
      if (!res.ok) throw new Error(String(res.status));
      onSkipped();
    } catch {
      setFailed(true);
      setSkipping(false);
    }
  }

  return (
    <section className="flex flex-col gap-5 rounded-card border border-border bg-surface p-5 shadow-sm">
      <header className="flex flex-col gap-1">
        <p className="text-sm text-muted-foreground">Role-play</p>
        <h2 ref={headingRef} tabIndex={-1} className="font-display text-xl font-bold outline-none">{brief.title}</h2>
      </header>
      <div className="flex flex-col gap-1">
        <h3 className="font-display font-bold">The scene</h3>
        <p>{brief.role}</p>
      </div>
      <div className="flex flex-col gap-1 rounded-xl bg-surface-2 p-4">
        <h3 className="flex items-center gap-2 font-display font-bold">
          <Target size={18} className="shrink-0 text-primary" aria-hidden />
          Your goal
        </h3>
        <p>{brief.goal}</p>
      </div>
      <p className="text-sm text-muted-foreground">
        Your partner stays in their role and may not agree at once. Nobody corrects you during the scene - the review comes after it.
      </p>
      {failed && <p role="alert" className="text-danger">Couldn&apos;t skip right now - try again.</p>}
      <div className="flex flex-wrap justify-end gap-3">
        {onBack && (
          <button type="button" onClick={onBack} disabled={skipping}
            className="min-h-11 rounded-xl border border-border bg-surface px-5 py-3 font-display font-bold text-foreground enabled:hover:bg-surface-2 disabled:opacity-40">
            Back to results
          </button>
        )}
        <button type="button" onClick={() => void skip()} disabled={skipping}
          className="min-h-11 rounded-xl px-4 py-3 font-display font-bold text-muted-foreground enabled:hover:text-foreground disabled:opacity-40">
          Skip role-play
        </button>
        <button type="button" onClick={onStart} disabled={skipping}
          className="min-h-11 rounded-xl bg-primary px-6 py-3 font-display font-bold text-on-primary enabled:hover:opacity-90 disabled:opacity-40">
          Start role-play
        </button>
      </div>
    </section>
  );
}
