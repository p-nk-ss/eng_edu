import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "../db";
import type { LessonPlan } from "../lesson/createLesson";
import type { ConversationStrength, GoalVerdict } from "../prompts/conversationAnalysis";
import type { QuickFix } from "../prompts/quickFix";
import { scenarioOf } from "./scenario";
import { chatMeta } from "./sessionMeta";
import type { TargetWord } from "./usedWords";
import type { ConversationMode, ConversationStatusName } from "./rules";

export type ConversationDb = Pick<PrismaClient, "lesson" | "conversationSession" | "conversationTurn" | "profile" | "grammarTopic" | "vocabItem">;

export const defaultDb = (): ConversationDb => prisma as unknown as ConversationDb;

export class LessonNotFoundError extends Error {
  constructor(lessonId: string, detail = "not found") {
    super(`Lesson ${lessonId}: ${detail}`);
    this.name = "LessonNotFoundError";
  }
}

export class TurnRejectedError extends Error {
  constructor(public readonly reason: "closed" | "limit" | "busy" | "invalid") {
    super(`Turn rejected: ${reason}`);
    this.name = "TurnRejectedError";
  }
}

export class PartnerUnavailableError extends Error {
  constructor(cause?: unknown) {
    super("Conversation partner unavailable", { cause });
    this.name = "PartnerUnavailableError";
  }
}

/** The client went away (e.g. Skip) after the quick-fix check and before the partner call started. */
export class TurnAbortedError extends Error {
  constructor() {
    super("Turn aborted by the client");
    this.name = "TurnAbortedError";
  }
}

export interface ConversationReviewData {
  topIssues: string[];
  counts: { minor: number; moderate: number; major: number };
  errorsAdded: number;
  /** M6a: mistakes that joined a record already on the review list; absent when none. */
  errorsRepeated?: number;
  /** M5d; absent in reviews stored before it. */
  strengths?: ConversationStrength[];
  /** M5d: the lesson's target words the learner used. */
  usedWords?: TargetWord[];
  /** M5d: ids of the used words that got a correct vocabulary credit. */
  vocabCredit?: string[];
  /** M6a: whether the role-play goal was achieved; null when it could not be judged, absent for a warm-up. */
  goal?: GoalVerdict | null;
}

export interface ConversationTurnView {
  id: string;
  role: "partner" | "learner";
  text: string;
  turnIndex: number;
  corrections: unknown;
  /** M5c quick fix on a learner turn (null when none / partner turns). */
  quickFix: QuickFix | null;
}

export interface ConversationState {
  status: ConversationStatusName | null;
  turns: ConversationTurnView[];
  review: ConversationReviewData | null;
}

const isUniqueViolation = (e: unknown) => typeof e === "object" && e !== null && (e as { code?: unknown }).code === "P2002";

export async function loadSession(lessonId: string, mode: ConversationMode, db: ConversationDb) {
  return db.conversationSession.findUnique({ where: { lessonId_mode: { lessonId, mode } }, select: { id: true, status: true, review: true, meta: true } });
}

export async function loadTurns(sessionId: string, db: ConversationDb): Promise<ConversationTurnView[]> {
  const rows = await db.conversationTurn.findMany({
    where: { sessionId },
    orderBy: { turnIndex: "asc" },
    select: { id: true, role: true, text: true, turnIndex: true, corrections: true, quickFix: true },
  });
  return rows.map((r) => ({
    id: r.id,
    role: r.role as ConversationTurnView["role"],
    text: r.text,
    turnIndex: r.turnIndex,
    corrections: r.corrections ?? null,
    quickFix: (r.quickFix as unknown as QuickFix | null) ?? null,
  }));
}

/** Current state of one conversation of a lesson; `{ status: null, turns: [], review: null }` before it is started. */
export async function getConversation(lessonId: string, mode: ConversationMode, db: ConversationDb = defaultDb()): Promise<ConversationState> {
  const session = await loadSession(lessonId, mode, db);
  if (!session) return { status: null, turns: [], review: null };
  return {
    status: session.status as ConversationStatusName,
    turns: await loadTurns(session.id, db),
    review: (session.review as unknown as ConversationReviewData | null) ?? null,
  };
}

/**
 * Creates the session with the partner opening turn (turnIndex 0: the plan's warm-up intro, or the
 * first line of its scene).
 * Idempotent: an existing session is returned untouched; a concurrent create is caught and re-read.
 * No LLM call.
 */
export async function startConversation(lessonId: string, mode: ConversationMode, db: ConversationDb = defaultDb()): Promise<ConversationState> {
  const existing = await getConversation(lessonId, mode, db);
  if (existing.status) return existing;

  const lesson = await db.lesson.findUnique({ where: { id: lessonId }, select: { id: true, plan: true } });
  if (!lesson) throw new LessonNotFoundError(lessonId);
  const opening =
    mode === "SCENARIO" ? scenarioOf(lesson.plan)?.opening : (lesson.plan as unknown as Partial<LessonPlan> | null)?.sections?.warmup?.intro;
  if (!opening) throw new LessonNotFoundError(lessonId, `no ${mode === "SCENARIO" ? "role-play" : "warm-up"} in the lesson plan`);

  try {
    // One nested create - the session and its opening turn are written atomically.
    await db.conversationSession.create({
      data: {
        lessonId,
        mode,
        status: "ACTIVE",
        meta: chatMeta(mode) as unknown as Prisma.InputJsonValue,
        turns: { create: { lessonId, role: "partner", text: opening, turnIndex: 0 } },
      },
    });
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
  }
  return getConversation(lessonId, mode, db);
}

/**
 * Sets SKIPPED (also endedAt) or UNAVAILABLE, creating the session if missing.
 * Never overwrites ANALYZED; UNAVAILABLE never reopens a SKIPPED session.
 */
export async function setConversationStatus(lessonId: string, mode: ConversationMode, status: "SKIPPED" | "UNAVAILABLE", db: ConversationDb = defaultDb()): Promise<ConversationState> {
  const lesson = await db.lesson.findUnique({ where: { id: lessonId }, select: { id: true } });
  if (!lesson) throw new LessonNotFoundError(lessonId);
  const endedAt = status === "SKIPPED" ? new Date() : undefined;

  let session = await loadSession(lessonId, mode, db);
  if (!session) {
    try {
      await db.conversationSession.create({ data: { lessonId, mode, status, ...(endedAt ? { endedAt } : {}) } });
      return getConversation(lessonId, mode, db);
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      session = await loadSession(lessonId, mode, db);
      if (!session) throw e;
    }
  }

  const current = session.status as ConversationStatusName;
  const keep = current === "ANALYZED" || (status === "UNAVAILABLE" && current === "SKIPPED");
  if (!keep && current !== status) {
    await db.conversationSession.update({ where: { id: session.id }, data: { status, ...(endedAt ? { endedAt } : {}) } });
  }
  return getConversation(lessonId, mode, db);
}
