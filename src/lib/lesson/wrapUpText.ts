import { z } from "zod";
import { usesHeadword } from "../conversation/usedWords";
import { creditedBySpeech, vocabOutcomes } from "../grading/answerZone";
import type { GradeResult } from "../grading/types";
import type { WordOutcome } from "../prompts/lessonSummary";
import type { ExerciseContent } from "./exerciseSchemas";

const summarySchema = z.object({ version: z.literal(1), wentWell: z.array(z.string()), keepWorking: z.array(z.string()) });
/** `Lesson.summary`, stored as JSON. `Lesson.nextPlan` is a JSON array of notes. */
export type LessonSummary = z.infer<typeof summarySchema>;

export interface WrapUp {
  summary: LessonSummary;
  notes: string[];
  words: WordOutcome[];
}

function parseStored<T>(schema: z.ZodType<T>, raw: string | null): T | null {
  if (!raw) return null;
  try {
    return schema.safeParse(JSON.parse(raw)).data ?? null;
  } catch {
    return null;
  }
}

/** Unreadable values count as absent. */
export const parseSummary = (raw: string | null): LessonSummary | null => parseStored(summarySchema, raw);
export const parseNotes = (raw: string | null): string[] => parseStored(z.array(z.string()), raw) ?? [];

/** The summary as the next lesson's generation reads it. */
export function summaryText(s: LessonSummary): string {
  const part = (label: string, items: string[]) => (items.length ? [`${label}: ${items.join(" ")}`] : []);
  return [...part("Went well", s.wentWell), ...part("Keep working on", s.keepWorking)].join(" ");
}

export interface LessonWord {
  id: string;
  headword: string;
  pos?: string | null;
}

export interface GradedExercise {
  content: ExerciseContent;
  result: Pick<GradeResult, "isCorrect" | "parts"> | null;
}

/**
 * How each target word of the lesson went; `reviews` = ConversationSession.review. Reads the answers,
 * not the stored `vocabCredit`: that keeps one credit per word and lesson and hides a later mistake.
 */
export function wordOutcomes(vocab: LessonWord[], exercises: GradedExercise[], reviews: unknown[]): WordOutcome[] {
  const graded = exercises.flatMap(({ content, result }) => (result ? vocabOutcomes(content, result, vocab) : []));
  const written = exercises.flatMap(({ content, result }) => (content.type === "open_writing" && result ? result.parts.map((p) => p.given) : []));
  const spoken = creditedBySpeech(reviews.map((review) => ({ review })));
  const used = new Set(reviews.flatMap((r) => (r as { usedWords?: { id: string }[] } | null)?.usedWords ?? []).map((w) => w.id));
  const outcome = ({ id, headword, pos }: LessonWord): WordOutcome["outcome"] => {
    const mine = graded.filter((v) => v.id === id);
    if (mine.some((v) => !v.correct)) return "again";
    if (mine.length > 0 || spoken.has(id)) return "good";
    return used.has(id) || written.some((text) => usesHeadword(headword, text, pos)) ? "used" : "unused";
  };
  return vocab.map((v) => ({ headword: v.headword, outcome: outcome(v) }));
}
