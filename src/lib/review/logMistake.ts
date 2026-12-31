import type { Prisma } from "@prisma/client";
import type { ErrorEntry } from "../grading/types";
import { nextErrorState } from "./schedule";

export const MAX_EXAMPLES = 5;

export function appendExample(description: string, example: string): string {
  const lines = description.split("\n").filter(Boolean);
  lines.push(`- ${example}`);
  return lines.slice(-MAX_EXAMPLES).join("\n");
}

export interface Mistake extends Omit<ErrorEntry, "source"> {
  lessonId: string;
  source: Prisma.ErrorRecordUncheckedCreateInput["source"];
}

/**
 * Files one mistake (call it inside the caller's transaction; sequential queries):
 * - a record of this lesson with the same cause gets the example; its schedule stays, unless it was
 *   already mastered: then it goes back to review;
 * - otherwise an open record of the same grammar topic or word from an earlier lesson gets it: the
 *   mistake is not learnt, so the streak is lost and it is due within a day. The catch-all categories
 *   ("general", "writing: ...") are too loose for that;
 * - otherwise a new record, due in a day.
 */
export async function logMistake(tx: Pick<Prisma.TransactionClient, "errorRecord">, m: Mistake, now: Date): Promise<{ id: string; added: boolean }> {
  const reset = nextErrorState({ correctStreak: 0 }, false, now);
  const select = { id: true, description: true, status: true, nextReviewAt: true } as const;

  const own = await tx.errorRecord.findFirst({ where: { lessonId: m.lessonId, grammarTopicId: m.grammarTopicId, category: m.category }, select });
  if (own) {
    const relapse = own.status === "MASTERED" ? { ...reset, masteredAt: null } : {};
    await tx.errorRecord.update({ where: { id: own.id }, data: { description: appendExample(own.description, m.example), ...relapse } });
    return { id: own.id, added: false };
  }

  const cause = m.grammarTopicId !== null ? { grammarTopicId: m.grammarTopicId } : m.category.startsWith("vocab: ") ? { grammarTopicId: null, category: m.category } : null;
  const earlier = cause && (await tx.errorRecord.findFirst({
    where: { ...cause, status: { not: "MASTERED" } },
    orderBy: [{ nextReviewAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    select,
  }));
  if (earlier) {
    const nextReviewAt = earlier.nextReviewAt < reset.nextReviewAt ? earlier.nextReviewAt : reset.nextReviewAt;
    await tx.errorRecord.update({ where: { id: earlier.id }, data: { description: appendExample(earlier.description, m.example), correctStreak: 0, nextReviewAt } });
    return { id: earlier.id, added: false };
  }

  const created = await tx.errorRecord.create({
    data: {
      lessonId: m.lessonId, grammarTopicId: m.grammarTopicId, category: m.category,
      description: appendExample("", m.example), source: m.source, status: "NEW", nextReviewAt: reset.nextReviewAt,
    },
  });
  return { id: created.id, added: true };
}
