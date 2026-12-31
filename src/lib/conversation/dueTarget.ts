import type { PrismaClient } from "@prisma/client";
import { startOfTomorrow } from "../errors/due";

/**
 * One grammar topic for the partner to keep in the background: the most overdue open mistake that is
 * not on the lesson's own topic. The order is stable, so every turn gets the same one. Best effort:
 * a failed lookup means no target, never a failed turn.
 */
export async function loadDueTarget(db: Pick<PrismaClient, "errorRecord">, lessonTopicId: string | null, now: Date): Promise<{ title: string } | null> {
  try {
    const row = await db.errorRecord.findFirst({
      where: {
        status: { not: "MASTERED" },
        nextReviewAt: { lt: startOfTomorrow(now) },
        grammarTopicId: { not: null, notIn: lessonTopicId ? [lessonTopicId] : [] },
      },
      orderBy: [{ nextReviewAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      select: { grammarTopic: { select: { title: true, name: true } } },
    });
    const topic = row?.grammarTopic;
    return topic ? { title: topic.title ?? topic.name } : null;
  } catch (e) {
    console.warn("conversation/turn: loading the due target failed:", e instanceof Error ? e.name : "unknown error");
    return null;
  }
}
