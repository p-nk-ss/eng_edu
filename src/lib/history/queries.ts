import type { PrismaClient } from "@prisma/client";
import { GOAL_TEXT, scenarioOf } from "../conversation/scenario";
import type { ConversationReviewData } from "../conversation/session";
import { THEMES } from "../curriculum/themes";
import { prisma } from "../db";
import { formatDay } from "../errors/due";
import type { LessonPlan } from "../lesson/createLesson";
import { parseExercise } from "../lesson/exerciseSchemas";
import { parseSummary, type LessonSummary } from "../lesson/wrapUpText";

export type HistoryDb = Pick<PrismaClient, "lesson" | "grammarTopic">;

export const PAGE_SIZE = 20;

/** What is still open: unanswered exercises, "Finish lesson" not pressed, or the summary that failed. */
export type LessonState = "exercises" | "unfinished" | "no-summary" | "done";

export interface HistoryLesson {
  id: string;
  date: string;
  theme: string | null;
  grammar: string | null;
  correct: number;
  total: number;
  /** Unanswered exercises. */
  left: number;
  state: LessonState;
  summary: LessonSummary | null;
  /** null: the lesson has none, or it has not come to it yet. */
  rolePlay: string | null;
}

function rolePlayText(session: { status: string; review: unknown } | undefined): string {
  if (!session) return "not played";
  if (session.status === "SKIPPED") return "skipped";
  if (session.status !== "ANALYZED") return "left in the middle"; // LessonCard: the lesson page opens on it
  const outcome = (session.review as ConversationReviewData | null)?.goal?.outcome;
  return outcome ? GOAL_TEXT[outcome] : "played";
}

/** Started lessons, newest first. A page out of range falls back to the first. Sequential queries. */
export async function listHistory(
  page: number,
  now: Date,
  db: HistoryDb = prisma as unknown as HistoryDb,
): Promise<{ lessons: HistoryLesson[]; page: number; pages: number }> {
  const where = { status: { in: ["IN_PROGRESS" as const, "COMPLETED" as const] } }; // PLANNED = not one answer yet
  const pages = Math.max(1, Math.ceil((await db.lesson.count({ where })) / PAGE_SIZE));
  const current = Number.isInteger(page) && page >= 1 && page <= pages ? page : 1;

  const rows = await db.lesson.findMany({
    where,
    orderBy: [{ date: "desc" }, { id: "desc" }],
    skip: (current - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
    select: {
      id: true, date: true, status: true, theme: true, plan: true, summary: true,
      exercises: { select: { content: true, answeredAt: true, isCorrect: true } },
      conversations: { where: { mode: "SCENARIO" }, select: { status: true, review: true } },
    },
  });

  const topicOf = (plan: unknown) => (plan as Partial<LessonPlan> | null)?.meta?.grammarTopicId ?? null;
  const topicIds = [...new Set(rows.flatMap((r) => topicOf(r.plan) ?? []))];
  const topics = topicIds.length ? await db.grammarTopic.findMany({ where: { id: { in: topicIds } }, select: { id: true, title: true, name: true } }) : [];
  const titles = new Map(topics.map((t) => [t.id, t.title ?? t.name]));

  const lessons = rows.map((r): HistoryLesson => {
    const playable = r.exercises.filter((e) => parseExercise(e.content).ok);
    const left = playable.filter((e) => e.answeredAt === null).length;
    const summary = parseSummary(r.summary);
    const day = formatDay(r.date);
    return {
      id: r.id,
      date: r.date.getFullYear() === now.getFullYear() ? day : `${day} ${r.date.getFullYear()}`,
      theme: THEMES.find((t) => t.key === r.theme)?.label ?? null,
      grammar: titles.get(topicOf(r.plan) ?? "") ?? null,
      correct: playable.filter((e) => e.isCorrect).length,
      total: playable.length,
      left,
      state: left > 0 ? "exercises" : r.status !== "COMPLETED" ? "unfinished" : summary ? "done" : "no-summary",
      summary,
      rolePlay: left === 0 && scenarioOf(r.plan) ? rolePlayText(r.conversations[0]) : null,
    };
  });
  return { lessons, page: current, pages };
}
