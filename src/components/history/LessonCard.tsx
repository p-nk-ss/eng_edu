import Link from "next/link";
import { CircleAlert, Drama } from "lucide-react";
import type { HistoryLesson, LessonState } from "@/lib/history/queries";

const LINK: Record<LessonState, string> = {
  exercises: "Continue lesson",
  unfinished: "Finish lesson",
  "no-summary": "Write the summary",
  done: "Open lesson",
};

function openText({ state, left }: HistoryLesson): string | null {
  if (state === "exercises") return `${left} ${left === 1 ? "exercise" : "exercises"} left`;
  if (state === "unfinished") return "Not finished yet";
  return state === "no-summary" ? "The summary is not written yet" : null;
}

function Points({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="text-sm">
      <h3 className="font-semibold">{title}</h3>
      <ul className="mt-1 flex list-disc flex-col gap-1 pl-5 text-muted-foreground">
        {items.map((text, i) => <li key={i}>{text}</li>)}
      </ul>
    </div>
  );
}

/** One past lesson, read-only; its link leads to the lesson page, where whatever is open can be done. */
export function LessonCard({ lesson }: { lesson: HistoryLesson }) {
  const title = lesson.theme ?? "Lesson";
  const open = openText(lesson);
  const link = lesson.rolePlay === "left in the middle" ? "Continue role-play" : LINK[lesson.state];
  return (
    <article className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
      <div className="flex flex-col">
        <p className="text-sm text-muted-foreground">{lesson.date}</p>
        <h2 className="font-display text-lg font-bold">{title}</h2>
        {lesson.grammar && <p className="text-sm text-muted-foreground">{lesson.grammar}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className="font-semibold tabular-nums">{lesson.correct} of {lesson.total} correct</span>
        {lesson.rolePlay && (
          <span className="flex items-center gap-1 text-muted-foreground">
            <Drama size={16} className="shrink-0" aria-hidden />
            <span>{`Role-play: ${lesson.rolePlay}`}</span>
          </span>
        )}
        {open && (
          <span className="flex items-center gap-1 font-semibold">
            <CircleAlert size={16} className="shrink-0 text-warning" aria-hidden />
            <span>{open}</span>
          </span>
        )}
      </div>
      <Points title="What went well" items={lesson.summary?.wentWell ?? []} />
      <Points title="Keep working on" items={lesson.summary?.keepWorking ?? []} />
      <Link href={`/lesson/${lesson.id}`} aria-label={`${link}: ${title}, ${lesson.date}`}
        className="flex min-h-11 items-center self-start rounded-xl border border-border bg-surface px-5 py-2 font-display font-bold hover:bg-surface-2">
        {link}
      </Link>
    </article>
  );
}
