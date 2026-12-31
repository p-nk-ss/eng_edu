import type { PrismaClient } from "@prisma/client";
import { completeJson } from "@/lib/llm";
import { scenarioOf } from "../conversation/scenario";
import { LessonNotFoundError, type ConversationReviewData } from "../conversation/session";
import { THEMES } from "../curriculum/themes";
import { prisma } from "../db";
import { answerExample, clip } from "../grading/errorEntries";
import type { GradeResult } from "../grading/types";
import type { CompleteArgs } from "../llm/types";
import type { ConversationFinding } from "../prompts/conversationAnalysis";
import { lessonSummaryPrompt, lessonSummarySchema, type LessonFacts, type LessonSummaryAnswer, type WordOutcome } from "../prompts/lessonSummary";
import type { LessonPlan } from "./createLesson";
import { parseExercise, type ExerciseContent } from "./exerciseSchemas";
import { parseNotes, parseSummary, wordOutcomes, type LessonSummary, type WrapUp } from "./wrapUpText";

export type WrapUpDb = Pick<PrismaClient, "lesson" | "exercise" | "conversationSession" | "profile" | "grammarTopic" | "vocabItem">;

export class LessonNotDoneError extends Error {
  constructor(lessonId: string) {
    super(`Lesson ${lessonId} still has unanswered exercises`);
    this.name = "LessonNotDoneError";
  }
}

/** The lesson is finished; only its summary is missing. */
export class SummaryUnavailableError extends Error {
  constructor(cause?: unknown) {
    super("Lesson summary unavailable", { cause });
    this.name = "SummaryUnavailableError";
  }
}

export interface WrapUpDeps {
  db?: WrapUpDb;
  write?: (args: CompleteArgs) => Promise<LessonSummaryAnswer>;
}

const MAX_MISTAKES = 8; // per text or conversation

const RANK = { major: 0, moderate: 1, minor: 2 };

/** The worst first, so that the limit cuts the slips. */
const mistakeLines = (found: Pick<ConversationFinding, "original" | "corrected" | "severity">[]): string[] =>
  [...found].sort((a, b) => RANK[a.severity] - RANK[b.severity]).slice(0, MAX_MISTAKES).map((f) => `${clip(`${f.original} -> ${f.corrected}`)} (${f.severity})`);

function loadLesson(db: WrapUpDb, id: string) {
  return db.lesson.findUnique({ where: { id }, select: { id: true, theme: true, plan: true, summary: true, nextPlan: true } });
}

// A double click or a second tab joins the running call instead of paying for another one.
const inFlight = new Map<string, Promise<WrapUp>>();

/**
 * Finishes a lesson whose exercises are all answered: marks it COMPLETED, then writes its summary and
 * the notes for the next lesson with one LLM call. A finished lesson returns what is stored; when the
 * call failed (SummaryUnavailableError) the lesson stays COMPLETED and calling again writes the summary.
 */
export function finishLesson(lessonId: string, deps: WrapUpDeps = {}): Promise<WrapUp> {
  const running = inFlight.get(lessonId);
  if (running) return running;
  const p = run(lessonId, deps).finally(() => inFlight.delete(lessonId));
  inFlight.set(lessonId, p);
  return p;
}

async function run(lessonId: string, deps: WrapUpDeps): Promise<WrapUp> {
  const db = deps.db ?? (prisma as unknown as WrapUpDb);
  const write = deps.write ?? ((args: CompleteArgs) => completeJson("lesson_summary", args, lessonSummarySchema));

  const lesson = await loadLesson(db, lessonId);
  if (!lesson) throw new LessonNotFoundError(lessonId);
  const facts = await lessonFacts(db, lesson);

  const stored = parseSummary(lesson.summary);
  if (stored) return { summary: stored, notes: parseNotes(lesson.nextPlan), words: facts.words };

  await db.lesson.updateMany({ where: { id: lessonId, status: { not: "COMPLETED" } }, data: { status: "COMPLETED" } });

  let answer: LessonSummaryAnswer;
  try {
    answer = await write(lessonSummaryPrompt(facts));
  } catch (e) {
    throw new SummaryUnavailableError(e);
  }

  const { notes, ...rest } = answer;
  const summary: LessonSummary = { version: 1, ...rest };
  // Only over the value read above: a summary stored meanwhile (another process) stays.
  const saved = await db.lesson.updateMany({
    where: { id: lessonId, summary: lesson.summary },
    data: { summary: JSON.stringify(summary), nextPlan: JSON.stringify(notes) },
  });
  if (saved.count > 0) return { summary, notes, words: facts.words };
  const now = await loadLesson(db, lessonId);
  const theirs = parseSummary(now?.summary ?? null);
  if (!now || !theirs) throw new SummaryUnavailableError();
  return { summary: theirs, notes: parseNotes(now.nextPlan), words: facts.words };
}

type LessonRow = NonNullable<Awaited<ReturnType<typeof loadLesson>>>;

/** What went wrong in one answered exercise, for the model. */
function mistakeFacts(content: ExerciseContent, result: GradeResult | null): Partial<LessonFacts["exercises"][number]> {
  if (!result) return {};
  if (content.type === "open_writing") {
    const corrections = mistakeLines(result.feedback?.corrections ?? []);
    const count = result.feedback?.wordCount;
    return {
      ...(corrections.length ? { corrections } : {}),
      ...(count !== undefined && count < content.minWords ? { tooShort: `${count} of ${content.minWords} words` } : {}),
    };
  }
  if (result.isCorrect) return {};
  const corrected = content.type === "translation" ? result.feedback?.corrected : undefined;
  const mistake = corrected ? clip(`${result.parts[0]?.given ?? ""} -> ${corrected}`) : answerExample(result, content.type);
  return mistake ? { mistake } : {};
}

/** Sequential queries (single pg connection). Throws LessonNotDoneError while a playable exercise is open. */
async function lessonFacts(db: WrapUpDb, lesson: LessonRow): Promise<LessonFacts & { words: WordOutcome[] }> {
  const plan = lesson.plan as unknown as Partial<LessonPlan> | null;
  const rows = await db.exercise.findMany({ where: { lessonId: lesson.id }, orderBy: { id: "asc" }, select: { id: true, content: true, result: true, answeredAt: true } });
  const playable = rows.flatMap((r) => {
    const parsed = parseExercise(r.content);
    return parsed.ok ? [{ ...r, content: parsed.content, result: r.result as unknown as GradeResult | null }] : [];
  });
  if (playable.length === 0 || playable.some((r) => r.answeredAt === null)) throw new LessonNotDoneError(lesson.id);

  const reviewIds = plan?.sections?.review?.exerciseIds ?? [];
  const isReview = (r: { id: string }) => reviewIds.includes(r.id);
  const exercises = [...playable.filter(isReview), ...playable.filter((r) => !isReview(r))].map((r) => ({
    type: r.content.type,
    section: isReview(r) ? ("review" as const) : ("written" as const),
    correct: r.result?.isCorrect === true,
    ...mistakeFacts(r.content, r.result),
  }));

  const sessions = await db.conversationSession.findMany({
    where: { lessonId: lesson.id, status: "ANALYZED" },
    orderBy: { mode: "asc" },
    select: { mode: true, review: true, turns: { orderBy: { turnIndex: "asc" }, select: { corrections: true } } },
  });
  const goalText = scenarioOf(plan)?.goal ?? "";
  const conversations = sessions.map((s) => {
    const review = s.review as unknown as ConversationReviewData | null;
    const findings = s.turns.flatMap((t) => (Array.isArray(t.corrections) ? (t.corrections as unknown as ConversationFinding[]) : []));
    return {
      kind: s.mode === "SCENARIO" ? ("role-play" as const) : ("warm-up" as const),
      ...(review?.goal ? { goal: { text: goalText, outcome: review.goal.outcome, note: review.goal.note } } : {}),
      mistakes: mistakeLines(findings),
      praise: (review?.strengths ?? []).map((p) => p.quote),
    };
  });

  const profile = await db.profile.findFirst({ orderBy: { updatedAt: "desc" }, select: { level: true } });
  const topicId = plan?.meta?.grammarTopicId ?? null;
  const topic = topicId ? await db.grammarTopic.findUnique({ where: { id: topicId }, select: { title: true, name: true } }) : null;
  const vocabIds = plan?.meta?.vocabIds ?? [];
  const vocabRows = vocabIds.length ? await db.vocabItem.findMany({ where: { id: { in: vocabIds } }, select: { id: true, headword: true, pos: true } }) : [];
  const vocab = vocabIds.flatMap((id) => vocabRows.find((v) => v.id === id) ?? []);

  return {
    level: profile?.level ?? "B1",
    theme: THEMES.find((t) => t.key === lesson.theme)?.label ?? null,
    grammar: topic ? (topic.title ?? topic.name) : null,
    exercises,
    conversations,
    words: wordOutcomes(vocab, playable, sessions.map((s) => s.review)),
  };
}
