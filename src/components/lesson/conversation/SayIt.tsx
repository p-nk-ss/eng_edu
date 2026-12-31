"use client";

import { Check, Mic, Square } from "lucide-react";
import type { SttState } from "./useVoice";
import { HearingLine, MicHint, TranscribingLine } from "./VoiceControls";

/** The last try on one phrase: its words were heard, or what was heard instead ("" = nothing). */
export type SayItResult = "ok" | { heard: string };

const BTN =
  "flex min-h-11 items-center gap-2 rounded-xl border border-border bg-surface px-3 text-sm font-semibold enabled:hover:bg-surface-2 disabled:opacity-40";

/** Say one corrected phrase aloud. Checks the words only, never pronunciation. */
export function SayIt({ phrase, current, listening, transcribing = false, recorded = false, hearing, sttState, result, onStart, onStop }: {
  phrase: string;
  /** This row was the last one to use the mic. */
  current: boolean;
  /** The mic is on (for any row). */
  listening: boolean;
  transcribing?: boolean;
  recorded?: boolean;
  hearing: string;
  sttState: SttState;
  result?: SayItResult;
  onStart: () => void;
  onStop: () => void;
}) {
  const active = current && listening;
  const micProblem = current && sttState !== "ready";
  return (
    <div className="mt-1 flex flex-col items-start gap-1">
      {active ? (
        <button type="button" onClick={onStop} className={`${BTN} text-primary`}>
          <Square size={16} aria-hidden />
          Stop
        </button>
      ) : (
        <button type="button" aria-label={`Say it: ${phrase}`} disabled={listening || transcribing} onClick={onStart} className={BTN}>
          <Mic size={16} aria-hidden />
          Say it
        </button>
      )}
      {active && !result && <HearingLine text={hearing} recorded={recorded} />}
      {current && transcribing && <TranscribingLine />}
      <div role="status" className="text-sm">
        {result === "ok" ? (
          <p className="flex items-center gap-1 font-semibold text-success">
            <Check size={16} aria-hidden />
            Got it
          </p>
        ) : result?.heard ? (
          <p>{`Heard: "${result.heard}" - try again`}</p>
        ) : result && !micProblem ? (
          <p>Didn&apos;t catch that - try again</p>
        ) : null}
      </div>
      {micProblem && <MicHint listening={false} stopped={false} sttState={sttState} />}
    </div>
  );
}
