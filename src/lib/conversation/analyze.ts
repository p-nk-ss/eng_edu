import type { Prisma, PrismaClient } from "@prisma/client";
import { completeJson } from "@/lib/llm";
import type { CompleteArgs } from "../llm/types";
import { appendExample } from "../grading/recordAnswer";
import { creditedByExercises, creditedBySpeech, vocabUpdate, type VocabStatusName } from "../grading/answerZone";
import { clip } from "../grading/errorEntries";
import { nextErrorState } from "../review/schedule";
import type { LessonPlan } from "../lesson/createLesson";
import {
  conversationAnalysisPrompt,
  conversationAnalysisSchema,
  type ConversationAnalysis,
  type ConversationFinding,
  type GoalVerdict,
} from "../prompts/conversationAnalysis";
import { loadAnalysisTopics } from "./analysisTopics";
import { finishOutcome, learnerTurnCount, type ConversationMode } from "./rules";
import { scenarioOf } from "./scenario";
import {
  defaultDb,
  getConversation,
  LessonNotFoundError,
  loadSession,
  setConversationStatus,
  type ConversationDb,
  type ConversationReviewData,
  type ConversationState,
  type ConversationTurnView,
} from "./session";
import { analysisMeta, type SessionMeta } from "./sessionMeta";
import { saidByLearner, verifiedStrengths } from "./strengths";
import {
  spellingsToCheck,
  textWords,
  usedTargetWords,
  usesHeadword,
  usesOf,
  withoutEasierReadings,
  type VocabWord,
  type WordRange,
  wordSentences,
} from "./usedWords";

const DAY_MS = 86_400_000;

export type AnalyzeDb = ConversationDb & Pick<PrismaClient, "errorRecord" | "exercise" | "$transaction">;

const defaultAnalyzeDb = (): AnalyzeDb => defaultDb() as AnalyzeDb;

export class AnalysisUnavailableError extends Error {
  constructor(cause?: unknown) {
    super("Conversation analysis unavailable", { cause });
    this.name = "AnalysisUnavailableError";
  }
}

/**
 * ErrorRecord category of a finding without a valid grammar topic: `vocab: <word>` when the model's
 * category starts with "vocab:" (any case), otherwise exactly `general`. The correction shown in the
 * review keeps the model's own label.
 */
export function errorCategoryOf(category: string): string {
  const m = /^vocab:(.*)$/i.exec(category.trim());
  const word = m?.[1].trim();
  return word ? `vocab: ${word}` : "general";
}

/** A use this close to a reported mistake (in words, same sentence) may be part of it: "did" -> "made" a decision. */
const NEAR_WORDS = 3;

/**
 * The used words that earn credit: no mistake names the word (its text, its correction or its
 * `vocab: <word>` label), and at least one use is not next to a mistake. Takes the model's own
 * findings, before unknown turn ids are dropped: a doubtful finding costs a credit, never grants one
 * (one that fits no turn could be about any of them, so nothing is credited).
 */
export function creditableWords(used: VocabWord[], learnerTurns: { id: string; text: string }[], findings: ConversationFinding[]): VocabWord[] {
  const turnIds = new Set(learnerTurns.map((t) => t.id));
  const turns = learnerTurns.map((t) => {
    const words = textWords(t.text).map((w) => w.toLowerCase());
    const mistakes: WordRange[] = [];
    let unlocated = false;
    for (const f of findings) {
      if (f.turnId !== t.id && turnIds.has(f.turnId)) continue;
      const wrong = textWords(f.original).map((w) => w.toLowerCase());
      if (wrong.length === 0) continue; // punctuation only
      const at = words.flatMap((_, i) => (wrong.every((w, j) => words[i + j] === w) ? [{ start: i, end: i + wrong.length }] : []));
      mistakes.push(...at);
      if (at.length === 0 && f.turnId === t.id) unlocated = true;
    }
    return { text: t.text, mistakes, unlocated, sentence: wordSentences(t.text) };
  });
  const fitsSomeTurn = (f: ConversationFinding) => {
    const wrong = textWords(f.original).map((w) => w.toLowerCase());
    return learnerTurns.some((t) => {
      const words = textWords(t.text).map((w) => w.toLowerCase());
      return words.some((_, i) => wrong.every((w, j) => words[i + j] === w));
    });
  };
  if (findings.some((f) => !turnIds.has(f.turnId) && textWords(f.original).length > 0 && !fitsSomeTurn(f))) return [];
  const named = (w: VocabWord) =>
    findings.some((f) => [f.original, f.corrected, /^\s*vocab:(.*)$/i.exec(f.category)?.[1] ?? ""].some((text) => usesHeadword(w.headword, text)));
  const usedCleanly = (w: VocabWord) =>
    turns.some((t) => !t.unlocated && usesOf(w, t.text).some((u) =>
      t.mistakes.every((m) => {
        const apart = u.start - m.end >= NEAR_WORDS || m.start - u.end >= NEAR_WORDS;
        const otherSentence = t.sentence[m.end - 1] < t.sentence[u.start] || t.sentence[m.start] > t.sentence[u.end - 1];
        return apart || otherSentence;
      }),
    ));
  return used.filter((w) => !named(w) && usedCleanly(w));
}

/** The verdict with its deciding phrase only when the learner really said it. */
function verifiedGoal(goal: GoalVerdict | null | undefined, learnerTurns: { text: string }[]): GoalVerdict | null {
  if (!goal) return null;
  return { ...goal, quote: goal.quote !== null && saidByLearner(goal.quote, learnerTurns) ? goal.quote : null };
}

export interface FinishDeps {
  db?: AnalyzeDb;
  analyse?: (args: CompleteArgs) => Promise<ConversationAnalysis>;
  now?: Date;
}

/**
 * Skip or analyse a finished conversation.
 * - `skip`, or `review` with fewer than MIN_TURNS_FOR_REVIEW learner turns -> SKIPPED, no LLM call.
 * - Already ANALYZED or SKIPPED -> returns the stored state (idempotent, terminal), no LLM call.
 * - Otherwise: one LLM call outside any transaction; on failure throws AnalysisUnavailableError and
 *   writes nothing. On success, one transaction first claims the session (conditional update to
 *   ANALYZED; if another finish already analysed it, nothing is written and the stored state is
 *   returned), then writes each learner turn's `corrections`, upserts an ErrorRecord per `major`
 *   finding (find-then-update/create, same as recordAnswer.ts; category = topic title, `vocab: <word>`
 *   or `general`), gives each target word used without a mistake one correct vocabulary credit
 *   (unless an exercise or the other conversation of this lesson already decided it), and stores the
 *   review (with the goal verdict for a role-play) and endedAt.
 */
export async function finishConversation(lessonId: string, mode: ConversationMode, action: "review" | "skip", deps: FinishDeps = {}): Promise<ConversationState> {
  const db = deps.db ?? defaultAnalyzeDb();
  const analyse = deps.analyse ?? ((args: CompleteArgs) => completeJson("conversation_analysis", args, conversationAnalysisSchema));
  const now = deps.now ?? new Date();

  const state = await getConversation(lessonId, mode, db);
  if (state.status === "ANALYZED" || state.status === "SKIPPED") return state;

  if (action === "skip" || finishOutcome(learnerTurnCount(state.turns)) === "skip") {
    return setConversationStatus(lessonId, mode, "SKIPPED", db);
  }

  const session = await loadSession(lessonId, mode, db);
  const lesson = await db.lesson.findUnique({ where: { id: lessonId }, select: { id: true, plan: true } });
  if (!session || !lesson) throw new LessonNotFoundError(lessonId);

  const plan = lesson.plan as unknown as Partial<LessonPlan> | null;
  const profile = await db.profile.findFirst({ select: { level: true } });
  const level = profile?.level ?? "B1";
  const topics = await loadAnalysisTopics(db, level, plan?.meta?.grammarTopicId ?? null);
  const topicTitles = new Map(topics.map((t) => [t.id, t.title]));
  const vocabIds = plan?.meta?.vocabIds ?? [];
  const vocabSelect = { id: true, headword: true, pos: true, cefrLevel: true } as const;
  const vocabRows = vocabIds.length ? await db.vocabItem.findMany({ where: { id: { in: vocabIds } }, select: vocabSelect }) : [];
  const vocab = vocabIds.flatMap((id) => vocabRows.find((v) => v.id === id) ?? []);

  const learnerTurns = state.turns.filter((t) => t.role === "learner");
  const found = usedTargetWords(vocab, learnerTurns.map((t) => t.text));
  const entries = found.length ? await db.vocabItem.findMany({ where: { headword: { in: spellingsToCheck(found) } }, select: vocabSelect }) : [];
  const usedWords = withoutEasierReadings(found, entries);

  const scenario = mode === "SCENARIO" ? scenarioOf(plan) : null;
  const args = conversationAnalysisPrompt({
    level,
    turns: state.turns.map((t) => ({ id: t.id, role: t.role, text: t.text })),
    grammarTopics: topics,
    scenario,
  });

  let analysis: ConversationAnalysis;
  try {
    analysis = await analyse(args);
  } catch (e) {
    throw new AnalysisUnavailableError(e);
  }

  const learnerIds = new Set(learnerTurns.map((t) => t.id));

  const normalized: ConversationFinding[] = analysis.findings
    .filter((f) => learnerIds.has(f.turnId))
    .map((f) => {
      const topicTitle = f.grammarTopicId === null ? undefined : topicTitles.get(f.grammarTopicId);
      return {
        ...f,
        grammarTopicId: topicTitle === undefined ? null : f.grammarTopicId,
        category: topicTitle ?? (f.category || "general"),
      };
    });

  const counts = { minor: 0, moderate: 0, major: 0 };
  for (const f of normalized) counts[f.severity]++;

  const byTurn = new Map<string, ConversationFinding[]>();
  for (const f of normalized) {
    const arr = byTurn.get(f.turnId) ?? [];
    arr.push(f);
    byTurn.set(f.turnId, arr);
  }

  const majors = normalized
    .filter((f) => f.severity === "major")
    .map((f) => ({ ...f, recordCategory: f.grammarTopicId !== null ? f.category : errorCategoryOf(f.category) }));

  const reviewBase: Omit<ConversationReviewData, "errorsAdded" | "vocabCredit"> = {
    topIssues: analysis.topIssues,
    counts,
    strengths: verifiedStrengths(analysis.strengths, learnerTurns, normalized),
    usedWords: usedWords.map(({ id, headword }) => ({ id, headword })),
    ...(mode === "SCENARIO" ? { goal: verifiedGoal(analysis.goal, learnerTurns) } : {}),
  };

  const review = await db.$transaction(async (tx) => {
    const errorDb = tx as unknown as AnalyzeDb;
    // Claim the session first: a concurrent finish that already analysed it wins, and this one writes nothing.
    const claimed = await errorDb.conversationSession.updateMany({
      where: { id: session.id, status: { not: "ANALYZED" } },
      data: { status: "ANALYZED" },
    });
    if (claimed.count === 0) return null;

    for (const t of learnerTurns) {
      await errorDb.conversationTurn.update({
        where: { id: t.id },
        data: { corrections: (byTurn.get(t.id) ?? []) as unknown as Prisma.InputJsonValue },
      });
    }

    let errorsAdded = 0;
    const added = new Set<string>();
    const repeated = new Set<string>();
    for (const f of majors) {
      const example = clip(`${f.original} -> ${f.corrected}`);
      const existing = await errorDb.errorRecord.findFirst({
        where: { lessonId, grammarTopicId: f.grammarTopicId, category: f.recordCategory },
        select: { id: true, description: true, status: true, correctStreak: true },
      });
      if (existing) {
        // a mastered mistake made again goes back to the review list; an open one keeps its schedule
        const relapse = existing.status === "MASTERED" ? { ...nextErrorState(existing, false, now), masteredAt: null } : {};
        await errorDb.errorRecord.update({ where: { id: existing.id }, data: { description: appendExample(existing.description, example), ...relapse } });
        if (!added.has(existing.id)) repeated.add(existing.id);
      } else {
        const created = await errorDb.errorRecord.create({
          data: {
            lessonId,
            grammarTopicId: f.grammarTopicId,
            category: f.recordCategory,
            description: appendExample("", example),
            source: "CONVERSATION",
            status: "NEW",
            nextReviewAt: new Date(now.getTime() + DAY_MS),
          },
        });
        added.add(created.id);
        errorsAdded++;
      }
    }

    const answered = await errorDb.exercise.findMany({ where: { lessonId, answeredAt: { not: null } }, select: { result: true } });
    const sessions = await errorDb.conversationSession.findMany({ where: { lessonId, status: "ANALYZED" }, select: { review: true } });
    const decided = new Set([...creditedByExercises(answered), ...creditedBySpeech(sessions)]);
    const vocabCredit: string[] = [];
    for (const w of creditableWords(usedWords, learnerTurns, analysis.findings)) {
      if (decided.has(w.id)) continue;
      const row = await errorDb.vocabItem.findUnique({ where: { id: w.id }, select: { status: true, correctStreak: true } });
      if (!row) continue;
      const cur = { status: row.status as VocabStatusName, correctStreak: row.correctStreak };
      await errorDb.vocabItem.update({ where: { id: w.id }, data: vocabUpdate(cur, true, now) });
      vocabCredit.push(w.id);
    }

    const meta: SessionMeta = { ...(session.meta as SessionMeta | null), ...analysisMeta() };
    const finalReview: ConversationReviewData = { ...reviewBase, errorsAdded, ...(repeated.size ? { errorsRepeated: repeated.size } : {}), vocabCredit };
    await errorDb.conversationSession.update({
      where: { id: session.id },
      data: { status: "ANALYZED", review: finalReview as unknown as Prisma.InputJsonValue, meta: meta as unknown as Prisma.InputJsonValue, endedAt: now },
    });
    return finalReview;
  });
  if (review === null) return getConversation(lessonId, mode, db);

  const turns: ConversationTurnView[] = state.turns.map((t) => (t.role === "learner" ? { ...t, corrections: byTurn.get(t.id) ?? [] } : t));
  return { status: "ANALYZED", review, turns };
}
