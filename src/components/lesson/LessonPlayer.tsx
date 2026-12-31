"use client";

import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { isOpen, type ConversationMode } from "@/lib/conversation/rules";
import type { ConversationState } from "@/lib/conversation/session";
import type { GradeResult } from "@/lib/grading/types";
import type { PlayerItem, PlayerLesson } from "@/lib/lesson/loadLesson";
import { TYPE_LABELS } from "@/lib/lesson/lessonView";
import { ExerciseBody } from "./cards/ExerciseBody";
import type { AnswerPayload } from "./cards/types";
import { ConversationPanel } from "./conversation/ConversationPanel";
import { LessonIntro } from "./LessonIntro";
import { LessonResults } from "./LessonResults";
import { ResultPanel } from "./ResultPanel";
import { ScenarioBriefing } from "./ScenarioBriefing";
import { useWrapUp } from "./useWrapUp";

type Phase = "answering" | "checking" | "graded" | "error";

const firstOpen = (items: PlayerItem[]) => {
  const i = items.findIndex((it) => it.result === null);
  return i === -1 ? items.length : i;
};

/** The warm-up still has to run: the plan has one, it is not finished, and no exercise (review or written) is answered (old lessons resume as before). */
const warmupPending = (lesson: PlayerLesson) =>
  lesson.warmup.available &&
  (lesson.warmup.state.status === null || lesson.warmup.state.status === "ACTIVE") &&
  !lesson.items.some((it) => it.result !== null);

/** The stored state of a finished conversation, for the results line; null when it cannot be read. */
async function fetchConversation(lessonId: string, mode: ConversationMode): Promise<ConversationState | null> {
  try {
    const res = await fetch(`/api/conversation?lessonId=${encodeURIComponent(lessonId)}&mode=${mode}`);
    const body: unknown = res.ok ? await res.json() : null;
    return isConversationState(body) ? body : null;
  } catch {
    return null; // best effort: the results line keeps the state the page was loaded with
  }
}

const isConversationState = (v: unknown): v is ConversationState =>
  typeof v === "object" && v !== null && "status" in v && Array.isArray((v as { turns?: unknown }).turns);

export function LessonPlayer({ lesson }: { lesson: PlayerLesson }) {
  const [items, setItems] = useState(lesson.items);
  const [index, setIndex] = useState(() => firstOpen(lesson.items));
  const [started, setStarted] = useState(() => lesson.items.some((it) => it.result !== null));
  const [phase, setPhase] = useState<Phase>("answering");
  const [answer, setAnswer] = useState<AnswerPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showWarmup, setShowWarmup] = useState(() => warmupPending(lesson));
  const [warmupState, setWarmupState] = useState(lesson.warmup.state);
  const checking = useRef(false);
  const warmupClosed = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const current = items[index];
  const answered = items.filter((i) => i.result !== null).length;
  // The conversation comes first (right after the intro), then review items, then the written ones.
  const stage = showWarmup ? "warmup" : "exercises";

  useEffect(() => headingRef.current?.focus(), [index, started, stage]);

  // Called by the panel on continue/skip - possibly twice (StrictMode effect), so idempotent.
  const onWarmupDone = useCallback(() => {
    if (warmupClosed.current) return;
    warmupClosed.current = true;
    setShowWarmup(false);
    void fetchConversation(lesson.lessonId, "WARMUP").then((s) => s && setWarmupState(s));
  }, [lesson.lessonId]);

  // The role-play comes last. It opens by itself only right after the last exercise or when it was left
  // in progress; a finished lesson without one opens on the results, which offer it.
  const { brief } = lesson.scenario;
  const [scenarioState, setScenarioState] = useState(lesson.scenario.state);
  const [scene, setScene] = useState<"closed" | "briefing" | "playing">(() =>
    brief && isOpen("SCENARIO", lesson.scenario.state.status) && firstOpen(lesson.items) === lesson.items.length ? "playing" : "closed",
  );
  const [fromResults, setFromResults] = useState(false);
  const wrapUp = useWrapUp(lesson.lessonId, lesson.wrapUp);
  const [sceneDone, setSceneDone] = useState(false);
  const sceneClosed = useRef(false);
  const sceneOpen = brief !== null && !sceneDone && (scenarioState.status === null || isOpen("SCENARIO", scenarioState.status));

  function openFromResults() {
    setFromResults(true);
    setScene("briefing");
  }

  const onSceneDone = useCallback(() => {
    if (sceneClosed.current) return;
    sceneClosed.current = true;
    setSceneDone(true);
    setScene("closed");
    void fetchConversation(lesson.lessonId, "SCENARIO").then((s) => s && setScenarioState(s));
  }, [lesson.lessonId]);

  const check = useCallback(async () => {
    if (!current || !answer || checking.current || phase === "graded") return;
    checking.current = true;
    setPhase("checking");
    setError(null);
    try {
      const res = await fetch("/api/exercise/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ exerciseId: current.view.id, answer }),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<GradeResult> & { error?: string };
      if (!res.ok) {
        setError(res.status === 502 ? "Couldn't check right now - your answer is kept." : body.error ?? `Request failed (${res.status})`);
        setPhase("error");
        return;
      }
      if (typeof body.isCorrect !== "boolean") {
        setError("Couldn't check right now - your answer is kept.");
        setPhase("error");
        return;
      }
      setItems((prev) => prev.map((it, i) => (i === index ? { ...it, result: body as GradeResult } : it)));
      setPhase("graded");
    } catch {
      setError("Couldn't check right now - your answer is kept.");
      setPhase("error");
    } finally {
      checking.current = false;
    }
  }, [answer, current, index, phase]);

  // Enter = Check when the answer is complete. Single-line inputs already submit the <form> on
  // Enter, so INPUT (and TEXTAREA, which wants a literal newline) are left to that default / their
  // own Ctrl+Enter handling; SELECT also uses Enter itself (opens/confirms the native picker).
  // Non-radio buttons (tiles, pairs, tokens) keep Enter=click. An unselected radio option is left
  // to its own native click-on-Enter activation (no preventDefault - calling it here would swallow
  // that click and Check would fire against the stale, previous answer instead of selecting this
  // option). Only the already-chosen radio, or focus elsewhere (body/heading), falls through to Check.
  useEffect(() => {
    if ((phase !== "answering" && phase !== "error") || answer === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.repeat) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT") return;
      if (tag === "BUTTON" || tag === "A") {
        const isCheckedRadio = target?.getAttribute("role") === "radio" && target?.getAttribute("aria-checked") === "true";
        if (!isCheckedRadio) return;
      }
      e.preventDefault();
      void check();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [phase, answer, check]);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void check();
  }

  function next() {
    const after = items.findIndex((it, i) => i > index && it.result === null);
    setIndex(after === -1 ? items.length : after);
    if (after === -1 && sceneOpen) setScene(scenarioState.status === null ? "briefing" : "playing");
    setAnswer(null);
    setPhase("answering");
    setError(null);
  }

  if (items.length === 0) {
    return (
      <div className="flex flex-col items-start gap-4">
        <p className="text-muted-foreground">This lesson has no exercises.</p>
        <Link href="/" className="flex min-h-11 items-center justify-center rounded-xl bg-primary px-5 py-3 font-display font-bold text-on-primary hover:opacity-90">
          Back to dashboard
        </Link>
      </div>
    );
  }

  if (!started) {
    return <LessonIntro lesson={lesson} onStart={() => setStarted(true)} />;
  }

  const header = (
    <header className="flex flex-col gap-2">
      <p className="text-sm text-muted-foreground">
        {[lesson.themeLabel, lesson.grammarTitle].filter(Boolean).join(` ${String.fromCharCode(0xb7)} `)}
      </p>
      <div role="progressbar" aria-label="Lesson progress" aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={answered}
        className="h-2 w-full overflow-hidden rounded-full bg-surface-2">
        <div className="h-full w-full origin-left rounded-full bg-success motion-safe:transition-transform"
          style={{ transform: `scaleX(${answered / items.length})` }} />
      </div>
    </header>
  );

  if (stage === "warmup") {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <ConversationPanel mode="WARMUP" lessonId={lesson.lessonId} initial={lesson.warmup.state} onDone={onWarmupDone} />
      </div>
    );
  }

  if (!current && brief && scene !== "closed") {
    return (
      <div className="flex flex-col gap-6">
        {header}
        {scene === "briefing" ? (
          <ScenarioBriefing lessonId={lesson.lessonId} brief={brief} onStart={() => setScene("playing")} onSkipped={onSceneDone}
            onBack={fromResults ? () => setScene("closed") : undefined} />
        ) : (
          <ConversationPanel mode="SCENARIO" scenario={brief} lessonId={lesson.lessonId} initial={scenarioState} onDone={onSceneDone} />
        )}
      </div>
    );
  }

  if (!current) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <LessonResults items={items} warmup={{ ...lesson.warmup, state: warmupState }}
          scenario={{ brief, state: scenarioState }} onOpenScenario={sceneOpen ? openFromResults : undefined}
          wrapUp={wrapUp} />
      </div>
    );
  }

  const graded = phase === "graded" && current.result;
  const isLast = items.findIndex((it, i) => i > index && it.result === null) === -1;
  const hasReview = items.some((it) => it.section === "review");

  return (
    <div className="flex flex-col gap-6">
      {header}
      {hasReview && (
        <p className="text-sm font-semibold text-muted-foreground">
          {current.section === "review" ? "Review - a mistake from an earlier lesson" : "New material"}
        </p>
      )}
      <form onSubmit={onSubmit} className="flex flex-col gap-4 rounded-card border border-border bg-surface p-5 shadow-sm">
        <p className="text-sm tabular-nums text-muted-foreground">Exercise {index + 1} of {items.length}</p>
        <h2 ref={headingRef} tabIndex={-1} className="font-display text-xl font-bold outline-none">{TYPE_LABELS[current.view.type]}</h2>
        <ExerciseBody
          key={current.view.id}
          view={current.view}
          disabled={phase === "checking" || phase === "graded"}
          result={graded ? current.result : null}
          onChange={setAnswer}
          onSubmit={() => void check()}
        />
        {graded && <ResultPanel result={current.result!} type={current.view.type} />}
        {phase === "error" && error && (
          <p role="alert" className="text-danger">{error}</p>
        )}
        {graded ? (
          <button type="button" autoFocus onClick={next}
            className="min-h-11 self-end rounded-xl bg-primary px-6 py-3 font-display font-bold text-on-primary hover:opacity-90">
            {!isLast ? "Next" : sceneOpen ? "Next: role-play" : "See results"}
          </button>
        ) : (
          <button type="submit" disabled={!answer || phase === "checking"}
            className="flex min-h-11 items-center gap-2 self-end rounded-xl bg-primary px-6 py-3 font-display font-bold text-on-primary enabled:hover:opacity-90 disabled:opacity-40">
            {phase === "checking" && <Loader2 size={18} className="motion-safe:animate-spin" aria-hidden />}
            {phase === "checking" ? "Checking..." : phase === "error" ? "Try again" : "Check"}
          </button>
        )}
      </form>
    </div>
  );
}
