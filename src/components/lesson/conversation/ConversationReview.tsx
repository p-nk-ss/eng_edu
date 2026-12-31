"use client";

import { ArrowRight, ChevronRight, Target, Volume2 } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import type { ScenarioBrief } from "@/lib/conversation/scenario";
import type { ConversationState } from "@/lib/conversation/session";
import type { ConversationFinding, GoalOutcome, GoalVerdict, Severity } from "@/lib/prompts/conversationAnalysis";
import { saidIt } from "@/lib/voice/saidIt";
import { SayIt, type SayItResult } from "./SayIt";
import type { ListenHandlers, SttState } from "./useVoice";

/** The panel's mic, for saying the corrected phrases aloud. */
export interface ReviewMic {
  listening: boolean;
  /** The recording is being turned into text (local speech-to-text only). */
  transcribing?: boolean;
  /** The mic records first: no live text. */
  recorded?: boolean;
  hearing: string;
  sttState: SttState;
  start(h: ListenHandlers): void;
  stop(): void;
}

const SEVERITY_TEXT: Record<Severity, string> = {
  major: "text-danger",
  moderate: "text-warning",
  minor: "text-muted-foreground",
};

const isSeverity = (v: unknown): v is Severity => v === "minor" || v === "moderate" || v === "major";

/** The findings stored on a learner turn (`corrections`), defensively narrowed. */
export function findingsOf(corrections: unknown): ConversationFinding[] {
  if (!Array.isArray(corrections)) return [];
  return corrections.filter(
    (f): f is ConversationFinding =>
      typeof f === "object" && f !== null &&
      typeof (f as ConversationFinding).original === "string" &&
      typeof (f as ConversationFinding).corrected === "string" &&
      typeof (f as ConversationFinding).explanation === "string" &&
      isSeverity((f as ConversationFinding).severity),
  );
}

function SeverityLabel({ severity }: { severity: Severity }) {
  return <span className={`text-xs font-bold uppercase tracking-wide ${SEVERITY_TEXT[severity]}`}>{severity}</span>;
}

/** The turn text with each finding's `original` (first non-overlapping occurrence) wrapped in <mark>. */
function highlight(text: string, findings: ConversationFinding[]): ReactNode[] {
  const ranges: { start: number; end: number; f: ConversationFinding }[] = [];
  for (const f of findings) {
    if (!f.original) continue;
    let from = 0;
    while (from <= text.length) {
      const start = text.indexOf(f.original, from);
      if (start === -1) break;
      const end = start + f.original.length;
      if (ranges.every((r) => end <= r.start || start >= r.end)) {
        ranges.push({ start, end, f });
        break;
      }
      from = start + 1;
    }
  }
  ranges.sort((a, b) => a.start - b.start);
  const out: ReactNode[] = [];
  let pos = 0;
  ranges.forEach((r, i) => {
    if (r.start > pos) out.push(text.slice(pos, r.start));
    out.push(
      <mark key={`m${i}`} className={`rounded bg-surface-2 px-0.5 font-semibold underline decoration-2 underline-offset-2 ${SEVERITY_TEXT[r.f.severity]}`}>
        {text.slice(r.start, r.end)}
      </mark>,
      <sup key={`s${i}`} className="ml-0.5">
        <SeverityLabel severity={r.f.severity} />
      </sup>,
    );
    pos = r.end;
  });
  if (pos < text.length) out.push(text.slice(pos));
  return out;
}

function addedLine(added: number, repeated: number): string {
  const count = (n: number) => `${n} ${n === 1 ? "mistake" : "mistakes"}`;
  const were = repeated === 1 ? "was" : "were";
  if (added > 0) return `${count(added)} added to your review list${repeated > 0 ? `, ${repeated} ${were} already there` : ""}`;
  if (repeated > 0) return `${count(repeated)} ${were} already on your review list`;
  return "No mistakes added to your review list";
}

const GOAL_TITLE: Record<GoalOutcome, string> = { reached: "Goal reached", partly: "Goal partly reached", missed: "Goal not reached" };

function GoalBlock({ goal, verdict }: { goal: string; verdict: GoalVerdict | null }) {
  return (
    <div className="flex flex-col gap-1 rounded-xl bg-surface-2 p-4">
      <h3 className="flex items-center gap-2 font-display font-bold">
        <Target size={18} className={`shrink-0 ${verdict?.outcome === "reached" ? "text-success" : "text-muted-foreground"}`} aria-hidden />
        {verdict ? GOAL_TITLE[verdict.outcome] : "Your goal"}
      </h3>
      <p className="text-sm text-muted-foreground">{goal}</p>
      <p>{verdict ? verdict.note : "The goal could not be judged this time."}</p>
      {verdict?.quote && (
        <p className="text-sm">
          What decided it: <q className="font-semibold">{verdict.quote}</q>
        </p>
      )}
    </div>
  );
}

export function ConversationReview({ state, scenario, onContinue, speak, mic }: {
  state: ConversationState;
  /** The scene when this was a role-play: its goal is reviewed first. */
  scenario?: ScenarioBrief;
  onContinue: () => void;
  /** Plays text aloud even when the partner is muted (the panel passes its voice replay). */
  speak?: (text: string) => void;
  /** Absent when speech input cannot work on this page: then there is no "Say it". */
  mic?: ReviewMic;
}) {
  const review = state.review;
  const wellId = useId();
  const wordsId = useId();
  const issuesId = useId();
  const fixedId = useId();
  const findingsByTurn = new Map(state.turns.map((t) => [t.id, t.role === "learner" ? findingsOf(t.corrections) : []]));
  const strengths = review?.strengths ?? []; // absent in reviews stored before M5d
  const usedWords = review?.usedWords ?? [];
  const fixes = state.turns.flatMap((t) => findingsByTurn.get(t.id) ?? []);
  const [micRow, setMicRow] = useState<number | null>(null);
  const [results, setResults] = useState<Record<number, SayItResult | undefined>>({});

  function sayIt(row: number, phrase: string) {
    if (!mic) return;
    const setResult = (r: SayItResult | undefined) => setResults((all) => ({ ...all, [row]: r }));
    let said = false; // once heard, later text of the same session changes nothing
    const check = (heard: string): boolean => {
      if (said || !saidIt(phrase, heard)) return said;
      said = true;
      setResult("ok");
      return true;
    };
    setMicRow(row);
    setResult(undefined);
    mic.start({
      onInterim: (heard) => {
        if (!said && check(heard)) mic.stop();
      },
      onFinal: (heard) => {
        if (!check(heard)) setResult({ heard });
      },
    });
  }

  return (
    <section className="flex flex-col gap-5 rounded-card border border-border bg-surface p-5 shadow-sm">
      <header className="flex flex-col gap-1">
        <p className="text-sm text-muted-foreground">{scenario ? scenario.title : "Warm-up conversation"}</p>
        <h2 className="font-display text-xl font-bold">{scenario ? "Role-play review" : "Conversation review"}</h2>
      </header>

      {scenario && <GoalBlock goal={scenario.goal} verdict={review?.goal ?? null} />}

      {strengths.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 id={wellId} className="font-display font-bold">What went well</h3>
          <ul aria-labelledby={wellId} className="flex flex-col gap-2">
            {strengths.map((s, i) => (
              <li key={i} className="flex flex-col gap-0.5 text-sm">
                <q className="font-semibold">{s.quote}</q>
                <span className="text-muted-foreground">{s.note}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {usedWords.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 id={wordsId} className="font-display font-bold">Target words you used</h3>
          <ul aria-labelledby={wordsId} className="flex flex-wrap gap-2">
            {usedWords.map((w) => (
              <li key={w.id} className="rounded-xl bg-surface-2 px-3 py-1 text-sm font-semibold">{w.headword}</li>
            ))}
          </ul>
        </div>
      )}

      {review && review.topIssues.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 id={issuesId} className="font-display font-bold">What to review</h3>
          <ul aria-labelledby={issuesId} className="list-disc pl-5">
            {review.topIssues.map((issue, i) => (
              <li key={i}>{issue}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <h3 id={fixedId} className="font-display font-bold">Your sentences, fixed</h3>
        {fixes.length > 0 ? (
          <ul aria-labelledby={fixedId} className="flex flex-col gap-2">
            {fixes.map((f, i) => (
              <li key={i} className="flex items-start gap-2 rounded-xl border border-border bg-background p-3">
                <div className="flex flex-1 flex-col gap-0.5 text-sm">
                  <span className="flex flex-wrap items-center gap-x-2">
                    <SeverityLabel severity={f.severity} />
                    <s className="text-muted-foreground">{f.original}</s>
                    <ArrowRight size={14} className="shrink-0 text-muted-foreground" role="img" aria-label="corrected to" />
                    <span className="font-semibold">{f.corrected}</span>
                  </span>
                  <span className="text-muted-foreground">{f.explanation}</span>
                  {mic && saidIt(f.corrected, f.corrected) && ( // not for a correction without words, like "?"
                    <SayIt phrase={f.corrected} current={micRow === i} listening={mic.listening} transcribing={mic.transcribing} recorded={mic.recorded} hearing={mic.hearing} sttState={mic.sttState}
                      result={results[i]} onStart={() => sayIt(i, f.corrected)} onStop={mic.stop} />
                  )}
                </div>
                {speak && (
                  <button type="button" aria-label={`Hear the corrected version: ${f.corrected}`} onClick={() => speak(f.corrected)}
                    className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl text-muted-foreground hover:text-foreground">
                    <Volume2 size={18} aria-hidden />
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">No mistakes to fix - nice work.</p>
        )}
      </div>

      {review && fixes.length > 0 && <p className="font-semibold">{addedLine(review.errorsAdded, review.errorsRepeated ?? 0)}</p>}

      <details className="group rounded-xl border border-border p-3">
        <summary className="flex min-h-11 cursor-pointer items-center gap-2 font-semibold">
          <ChevronRight size={16} aria-hidden className="shrink-0 motion-safe:transition-transform group-open:rotate-90" />
          Show full conversation
        </summary>
        <ol aria-label="Your conversation" className="mt-3 flex flex-col gap-3">
          {state.turns.map((t) => {
            if (t.role === "partner") {
              return (
                <li key={t.id} className="text-sm text-muted-foreground">
                  <span className="font-semibold">Partner: </span>
                  {t.text}
                </li>
              );
            }
            const findings = findingsByTurn.get(t.id) ?? [];
            return (
              <li key={t.id} className="rounded-xl border border-border bg-background p-3">
                <p>
                  <span className="text-sm font-semibold text-muted-foreground">You: </span>
                  {findings.length > 0 ? highlight(t.text, findings) : t.text}
                </p>
              </li>
            );
          })}
        </ol>
      </details>

      <button type="button" autoFocus onClick={onContinue}
        className="min-h-11 self-end rounded-xl bg-primary px-6 py-3 font-display font-bold text-on-primary hover:opacity-90">
        {scenario ? "See results" : "Continue to exercises"}
      </button>
    </section>
  );
}
