import { Check, CheckCircle2, Circle, Loader2, RotateCcw } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import type { WrapUp as WrapUpData } from "@/lib/lesson/wrapUpText";
import type { WordOutcome } from "@/lib/prompts/lessonSummary";
import type { WrapUpState } from "./useWrapUp";

const WORD: Record<WordOutcome["outcome"], { text: string; Icon: typeof Circle; color: string }> = {
  good: { text: "used well", Icon: CheckCircle2, color: "text-success" },
  again: { text: "practise again", Icon: RotateCcw, color: "text-warning" },
  used: { text: "used", Icon: Check, color: "text-muted-foreground" },
  unused: { text: "not used yet", Icon: Circle, color: "text-muted-foreground" },
};

function Lines({ title, items }: { title: string; items: string[] }) {
  const id = useId();
  if (items.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <h4 id={id} className="font-display font-bold">{title}</h4>
      <ul aria-labelledby={id} className="flex list-disc flex-col gap-1 pl-5">
        {items.map((text, i) => <li key={i}>{text}</li>)}
      </ul>
    </div>
  );
}

function Words({ words }: { words: WrapUpData["words"] }) {
  const id = useId();
  if (words.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <h4 id={id} className="font-display font-bold">Words</h4>
      <ul aria-labelledby={id} className="flex flex-wrap gap-2">
        {words.map(({ headword, outcome }) => {
          const { text, Icon, color } = WORD[outcome];
          return (
            <li key={headword} className="flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-1 text-sm">
              <Icon size={16} className={`shrink-0 ${color}`} aria-hidden />
              <span className="font-semibold">{headword}</span>
              <span className="text-muted-foreground">{text}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const box = "flex flex-col gap-4 rounded-card border border-border bg-surface p-5";

/** The end of a lesson: the Finish button, then the summary with the notes for the next lesson. */
export function WrapUp({ state, scenePending = false }: {
  state: WrapUpState;
  /** The lesson's role-play has not been played: it would be missing from the summary. */
  scenePending?: boolean;
}) {
  const { finished, data, status, finish } = state;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const waited = useRef(false);

  // The pressed button is gone while waiting: give the focus to what replaced it, unless the learner moved on.
  useEffect(() => {
    if (status === "loading") waited.current = true;
    else if (waited.current && (document.activeElement ?? document.body) === document.body) (headingRef.current ?? retryRef.current)?.focus();
  }, [status, data]);

  if (data) {
    return (
      <div className={box}>
        <h3 ref={headingRef} tabIndex={-1} className="font-display text-xl font-bold outline-none">Your summary</h3>
        <Lines title="What went well" items={data.summary.wentWell} />
        <Lines title="Keep working on" items={data.summary.keepWorking} />
        <Words words={data.words} />
        <Lines title="For the next lesson" items={data.notes} />
      </div>
    );
  }

  if (status === "loading") {
    return (
      <div className={box}>
        <p role="status" className="flex items-center gap-2 text-muted-foreground">
          <Loader2 size={18} className="shrink-0 motion-safe:animate-spin" aria-hidden /> Writing your summary...
        </p>
      </div>
    );
  }

  const failed = finished || status === "error";
  const message = !finished
    ? "Couldn't finish the lesson right now."
    : `The lesson is finished, but the summary ${status === "error" ? "could not be written" : "is not written yet"}.`;
  return (
    <div className={box}>
      {failed ? (
        <p role={status === "error" ? "alert" : undefined} className={status === "error" ? "text-danger" : "text-muted-foreground"}>{message}</p>
      ) : (
        <p className="text-muted-foreground">
          Get a short summary and notes for your next lesson.
          {scenePending && " Play the role-play first if you want it in the summary."}
        </p>
      )}
      <button ref={retryRef} type="button" onClick={finish}
        className="min-h-11 self-start rounded-xl bg-primary px-5 py-3 font-display font-bold text-on-primary hover:opacity-90">
        {failed ? "Try again" : "Finish lesson"}
      </button>
    </div>
  );
}
