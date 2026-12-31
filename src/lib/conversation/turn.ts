import type { PrismaClient } from "@prisma/client";
import { THEMES } from "../curriculum/themes";
import type { LessonPlan } from "../lesson/createLesson";
import { stream as llmStream } from "@/lib/llm";
import type { CompleteArgs } from "../llm/types";
import { conversationPartnerPrompt } from "../prompts/conversationPartner";
import type { QuickFix } from "../prompts/quickFix";
import { scenarioPartnerPrompt } from "../prompts/scenarioPartner";
import { loadDueTarget } from "./dueTarget";
import { createOneQuestionGuard, type OneQuestionGuard } from "./oneQuestion";
import { checkTurn } from "./quickFix";
import {
  canSend,
  CONNECTION_LOST_MARKER,
  lastTwoPartnerTurnsAsked,
  learnerTurnCount,
  MAX_TURN_CHARS,
  sceneStage,
  shouldWrapUp,
  type ConversationMode,
  type ConversationStatusName,
} from "./rules";
import { scenarioOf } from "./scenario";
import {
  defaultDb,
  LessonNotFoundError,
  loadTurns,
  loadSession,
  PartnerUnavailableError,
  TurnAbortedError,
  TurnRejectedError,
  type ConversationDb,
} from "./session";

/** A turn also reads the due mistakes. */
export type TurnDb = ConversationDb & Pick<PrismaClient, "errorRecord">;

export interface TurnDeps {
  db?: TurnDb;
  stream?: (args: CompleteArgs) => AsyncIterable<string>;
  /** Quick-fix check of the learner text (default: checkTurn, local model, 4 s timeout). */
  check?: (text: string, ctx: { level: string }) => Promise<QuickFix | null>;
  /** The request's abort signal: aborted after the check (e.g. Skip) -> no partner call, TurnAbortedError. */
  signal?: AbortSignal;
  now?: Date;
}

/** A role-play reply is never cut: "Friday? Hmm, that room is full." carries its point after the question. */
const NO_GUARD: OneQuestionGuard = { push: (text) => ({ text, done: false }), flush: () => "" };

/** Single-flight guard: lessons with a turn in progress (from validation until the stream finishes). */
const inFlight = new Set<string>();

/** Test seam: clear the single-flight guard. */
export function __resetInFlight(): void {
  inFlight.clear();
}

/**
 * One learner turn of a conversation. Persists the learner turn, runs the quick-fix check
 * (warm-up only, stored on the learner turn), then streams `JSON.stringify({ fix }) + "\n"` followed by the partner
 * reply (UTF-8 text deltas passed through the one-question guard in a warm-up) and persists the guarded reply when
 * the stream ends (stored text == streamed text, minus header and any connection-lost marker).
 * Throws TurnRejectedError (invalid/busy/closed/limit), LessonNotFoundError, or PartnerUnavailableError
 * when the provider fails before its first delta (the learner turn is then removed).
 */
export async function runTurn(lessonId: string, mode: ConversationMode, text: string, deps: TurnDeps = {}): Promise<ReadableStream<Uint8Array>> {
  const db = deps.db ?? (defaultDb() as TurnDb);
  const provider = deps.stream ?? ((args: CompleteArgs) => llmStream("conversation", args));
  const check = deps.check ?? ((t: string, ctx: { level: string }) => checkTurn(t, ctx));

  const learnerText = text.trim();
  if (!learnerText || learnerText.length > MAX_TURN_CHARS) throw new TurnRejectedError("invalid");
  // Taken synchronously, before any await, so concurrent requests cannot both pass.
  if (inFlight.has(lessonId)) throw new TurnRejectedError("busy");
  inFlight.add(lessonId);

  let handedOff = false;
  try {
    const lesson = await db.lesson.findUnique({ where: { id: lessonId }, select: { id: true, theme: true, plan: true } });
    if (!lesson) throw new LessonNotFoundError(lessonId);
    const session = await loadSession(lessonId, mode, db);
    const status = (session?.status as ConversationStatusName | undefined) ?? null;
    const turns = session ? await loadTurns(session.id, db) : [];
    const verdict = canSend(status, learnerTurnCount(turns));
    if (verdict !== "ok" || !session) throw new TurnRejectedError(verdict === "ok" ? "closed" : verdict);

    // Prompt context first: a DB error here must not leave an orphaned learner row.
    const history = [...turns.map((t) => ({ role: t.role, text: t.text })), { role: "learner" as const, text: learnerText }];
    const learnerTurns = learnerTurnCount(history);
    const lessonCtx = await lessonContext(lesson.plan, db);
    let args: CompleteArgs;
    if (mode === "SCENARIO") {
      const scenario = scenarioOf(lesson.plan);
      if (!scenario) throw new LessonNotFoundError(lessonId, "no role-play in the lesson plan");
      const { level, grammar, vocab } = lessonCtx;
      args = scenarioPartnerPrompt({ level, grammar, vocab, scenario, stage: sceneStage(learnerTurns), history });
    } else {
      const warmup = await warmupContext(lesson.theme, lesson.plan, db, deps.now ?? new Date());
      args = conversationPartnerPrompt({ ...lessonCtx, ...warmup, noQuestion: lastTwoPartnerTurnsAsked(history), wrapUp: shouldWrapUp(learnerTurns), history });
    }

    const nextIndex = (turns.length ? turns[turns.length - 1].turnIndex : -1) + 1;
    const learner = await db.conversationTurn.create({
      data: { lessonId, sessionId: session.id, role: "learner", text: learnerText, turnIndex: nextIndex },
      select: { id: true },
    });

    // Quick fix (best effort, bounded by its own timeout): never fails the turn. None in a role-play:
    // corrections wait for the review.
    let fix: QuickFix | null = null;
    try {
      if (mode === "WARMUP") fix = await check(learnerText, { level: lessonCtx.level });
    } catch (e) {
      console.warn("conversation/turn: quick-fix check failed:", reason(e));
      fix = null;
    }
    if (fix) {
      try {
        await db.conversationTurn.update({ where: { id: learner.id }, data: { quickFix: { ...fix } } });
      } catch (e) {
        console.warn("conversation/turn: storing the quick fix failed:", reason(e));
        fix = null;
      }
    }

    // The learner left (Skip) while the check ran: keep the learner turn as is and never start the
    // partner (LM Studio runs one request at a time). The guard is released in the outer finally.
    if (deps.signal?.aborted) throw new TurnAbortedError();

    // Pull the first delta before answering, so an unreachable partner is a clean error (no header sent).
    let iterator: AsyncIterator<string>;
    let first: IteratorResult<string>;
    try {
      iterator = provider(args)[Symbol.asyncIterator]();
      first = await iterator.next();
      if (first.done) throw new Error("Partner returned an empty reply");
    } catch (e) {
      await db.conversationTurn.delete({ where: { id: learner.id } });
      await setOpenStatus(db, session.id, "UNAVAILABLE");
      throw new PartnerUnavailableError(e);
    }

    const encoder = new TextEncoder();
    const guard = mode === "SCENARIO" ? NO_GUARD : createOneQuestionGuard();
    let header: string | null = JSON.stringify({ fix }) + "\n";
    let pending: string | null = first.value;
    let reply = "";
    let finished = false;

    const persistReply = async () => {
      if (!reply) return;
      await db.conversationTurn.create({ data: { lessonId, sessionId: session.id, role: "partner", text: reply, turnIndex: nextIndex + 1 } });
      if (status !== "ACTIVE") await setOpenStatus(db, session.id, "ACTIVE");
    };

    /** Enqueues partner text (and records it as the reply); false when there was nothing to send. */
    const emit = (controller: ReadableStreamDefaultController<Uint8Array>, text: string): boolean => {
      if (!text) return false;
      reply += text;
      controller.enqueue(encoder.encode(text));
      return true;
    };

    const result = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (finished) return;
        try {
          if (header !== null) {
            controller.enqueue(encoder.encode(header));
            header = null;
          }
          // Keep reading until partner text is enqueued or the stream ends: a pull that enqueues nothing is
          // never followed by another pull, so returning early (held "?", empty delta) would stall the reader.
          for (;;) {
            let chunk: string;
            if (pending !== null) {
              chunk = pending;
              pending = null;
            } else {
              let next: IteratorResult<string>;
              try {
                next = await iterator.next();
              } catch {
                if (finished) return;
                finished = true;
                emit(controller, guard.flush());
                controller.enqueue(encoder.encode(CONNECTION_LOST_MARKER));
                await persistReply();
                controller.close();
                return;
              }
              if (finished) return;
              if (next.done) {
                finished = true;
                emit(controller, guard.flush());
                await persistReply();
                controller.close();
                return;
              }
              chunk = next.value;
            }
            const out = guard.push(chunk);
            const emitted = emit(controller, out.text);
            if (out.done) {
              // Second question started: drop the rest and cancel the generation.
              finished = true;
              try {
                await iterator.return?.();
              } catch {
                // cancellation is best effort
              }
              await persistReply();
              controller.close();
              return;
            }
            if (emitted) return;
          }
        } catch (e) {
          finished = true;
          controller.error(e);
        } finally {
          if (finished) inFlight.delete(lessonId);
        }
      },
      async cancel() {
        if (finished) return;
        finished = true;
        try {
          await iterator.return?.();
          await persistReply();
        } finally {
          inFlight.delete(lessonId);
        }
      },
    });
    handedOff = true;
    return result;
  } finally {
    if (!handedOff) inFlight.delete(lessonId);
  }
}

/**
 * Conditional status write: only an open (ACTIVE/UNAVAILABLE) session changes, so a session that was
 * SKIPPED or ANALYZED while the turn ran is never reopened.
 */
async function setOpenStatus(db: ConversationDb, id: string, status: "ACTIVE" | "UNAVAILABLE"): Promise<void> {
  await db.conversationSession.updateMany({ where: { id, status: { in: ["ACTIVE", "UNAVAILABLE"] } }, data: { status } });
}

/** What only the warm-up prompt needs. */
async function warmupContext(theme: string | null, rawPlan: unknown, db: TurnDb, now: Date) {
  const plan = rawPlan as Partial<LessonPlan> | null;
  return {
    theme: THEMES.find((t) => t.key === theme)?.label ?? null,
    intro: plan?.sections?.warmup?.intro ?? "",
    reviewGrammar: await loadDueTarget(db, plan?.meta?.grammarTopicId ?? null, now),
  };
}

async function lessonContext(rawPlan: unknown, db: TurnDb) {
  const plan = rawPlan as Partial<LessonPlan> | null;
  const profile = await db.profile.findFirst({ orderBy: { updatedAt: "desc" }, select: { level: true, interests: true } });

  const topicId = plan?.meta?.grammarTopicId ?? null;
  const topic = topicId
    ? await db.grammarTopic.findUnique({ where: { id: topicId }, select: { title: true, name: true } })
    : null;

  const vocabIds = plan?.meta?.vocabIds ?? [];
  const vocabRows = vocabIds.length ? await db.vocabItem.findMany({ where: { id: { in: vocabIds } }, select: { id: true, headword: true } }) : [];
  const headwordById = new Map(vocabRows.map((v) => [v.id, v.headword]));

  return {
    level: profile?.level ?? "B1",
    interests: profile?.interests ?? "",
    grammar: topic ? { title: topic.title ?? topic.name } : null,
    vocab: vocabIds.flatMap((id) => (headwordById.has(id) ? [headwordById.get(id)!] : [])),
  };
}

/** Short, log-safe failure reason (error name/message only - never the learner text or request data). */
function reason(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 200) : "unknown error";
}
