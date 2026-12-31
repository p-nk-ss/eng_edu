import { CEFR_BANDS } from "../curriculum/parse";
import { parseLevel } from "../curriculum/select";
import type { ConversationDb } from "./session";

export interface AnalysisTopic {
  id: string;
  title: string;
}

/** CEFR bands from A1 up to the learner's level; none when the profile level is unreadable. */
function bandsUpTo(level: string): string[] {
  try {
    return CEFR_BANDS.slice(0, CEFR_BANDS.indexOf(parseLevel(level)) + 1);
  } catch {
    return [];
  }
}

/**
 * Grammar topics the conversation analysis may file a mistake under: the lesson's topic first
 * (whatever its level or `teachable` flag), then every teachable topic up to the learner's level.
 * Mastered topics are included - a relapse is a real mistake.
 */
export async function loadAnalysisTopics(db: ConversationDb, level: string, lessonTopicId: string | null): Promise<AnalysisTopic[]> {
  const select = { id: true, title: true, name: true } as const;
  const lessonTopic = lessonTopicId ? await db.grammarTopic.findUnique({ where: { id: lessonTopicId }, select }) : null;
  const bands = bandsUpTo(level);
  const levelTopics = bands.length
    ? await db.grammarTopic.findMany({
        where: { teachable: true, cefrLevel: { in: bands } },
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
        select,
      })
    : [];
  const rows = lessonTopic ? [lessonTopic, ...levelTopics.filter((t) => t.id !== lessonTopic.id)] : levelTopics;
  return rows.map((t) => ({ id: t.id, title: t.title ?? t.name }));
}
