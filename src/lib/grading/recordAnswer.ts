import type { Prisma, PrismaClient } from "@prisma/client";
import { completeWrittenBlockIfDone } from "../curriculum/completeLesson";
import { appendExample, logMistake } from "../review/logMistake";
import { nextErrorState } from "../review/schedule";
import { creditedByExercises, creditedBySpeech, vocabUpdate, withoutCredited, withoutSpoken, type VocabStatusName } from "./answerZone";
import type { Answer, ErrorEntry, GradeResult, VocabOutcome } from "./types";

export type RecordAnswerDb = Pick<PrismaClient, "$transaction">;

export function feedbackText(r: GradeResult): string {
  return r.feedback?.explanation ?? r.feedback?.summary ?? r.explain;
}

export interface RecordInput {
  exerciseId: string;
  lessonId: string;
  answer: Answer;
  result: GradeResult;
  vocab: VocabOutcome[];
  errors: ErrorEntry[];
  review?: { errorId: string; correct: boolean; example: string };
  now: Date;
}

export type RecordOutcome = { recorded: true; result: GradeResult } | { recorded: false };

/** One transaction, sequential queries, no network. Writes the exercise only if it is still unanswered. */
export async function recordAnswer(db: RecordAnswerDb, input: RecordInput): Promise<RecordOutcome> {
  return db.$transaction(async (tx) => {
    const others = await tx.exercise.findMany({
      where: { lessonId: input.lessonId, answeredAt: { not: null }, NOT: { id: input.exerciseId } },
      select: { result: true },
    });
    const sessions = await tx.conversationSession.findMany({
      where: { lessonId: input.lessonId, status: "ANALYZED" },
      select: { review: true },
    });
    const vocabCredit = withoutSpoken(withoutCredited(input.vocab, creditedByExercises(others)), creditedBySpeech(sessions));
    const result: GradeResult = { ...input.result, vocabCredit };
    const { type: _type, ...raw } = input.answer;

    const updated = await tx.exercise.updateMany({
      where: { id: input.exerciseId, answeredAt: null },
      data: {
        userAnswer: JSON.stringify(raw),
        isCorrect: result.isCorrect,
        feedback: feedbackText(result),
        result: result as unknown as Prisma.InputJsonValue,
        answeredAt: input.now,
      },
    });
    if (updated.count === 0) return { recorded: false } as const;

    await tx.lesson.updateMany({ where: { id: input.lessonId, status: "PLANNED" }, data: { status: "IN_PROGRESS" } });

    for (const v of result.vocabCredit) {
      const row = await tx.vocabItem.findUnique({ where: { id: v.id }, select: { status: true, correctStreak: true } });
      if (!row) continue;
      const cur = { status: row.status as VocabStatusName, correctStreak: row.correctStreak };
      await tx.vocabItem.update({ where: { id: v.id }, data: vocabUpdate(cur, v.correct, input.now) });
    }

    if (input.review) {
      const reviewed = await tx.errorRecord.findUnique({
        where: { id: input.review.errorId },
        select: { correctStreak: true, description: true, status: true },
      });
      if (reviewed) {
        const next = nextErrorState(reviewed, input.review.correct, input.now);
        const masteredAt = next.status === "MASTERED" ? (reviewed.status === "MASTERED" ? undefined : input.now) : null;
        await tx.errorRecord.update({
          where: { id: input.review.errorId },
          data: {
            ...next,
            ...(masteredAt !== undefined ? { masteredAt } : {}),
            ...(!input.review.correct && input.review.example ? { description: appendExample(reviewed.description, input.review.example) } : {}),
          },
        });
      }
    }

    for (const e of input.errors) await logMistake(tx, { ...e, lessonId: input.lessonId }, input.now);
    await completeWrittenBlockIfDone(tx, input.lessonId, input.now);
    return { recorded: true, result } as const;
  });
}
