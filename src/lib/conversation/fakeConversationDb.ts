/**
 * Test-only in-memory stand-in for the Prisma methods the conversation service uses.
 * Not imported by app code.
 */
import type { PrismaClient } from "@prisma/client";
import type { ConversationDb } from "./session";

export type AnalyzeFakeDb = ConversationDb & Pick<PrismaClient, "errorRecord" | "exercise" | "$transaction">;

export interface FakeSession {
  id: string;
  lessonId: string;
  mode: "WARMUP" | "SCENARIO";
  status: "ACTIVE" | "ANALYZED" | "SKIPPED" | "UNAVAILABLE";
  review: unknown;
  meta?: unknown;
  createdAt: Date;
  endedAt: Date | null;
}
export interface FakeTurn {
  id: string;
  lessonId: string;
  sessionId: string | null;
  role: string;
  text: string;
  turnIndex: number;
  corrections: unknown;
  quickFix?: unknown;
  createdAt: Date;
}
export interface FakeLesson {
  id: string;
  theme: string | null;
  plan: unknown;
}

export interface FakeErrorRecord {
  id: string;
  lessonId: string;
  grammarTopicId: string | null;
  category: string;
  description: string;
  source: string;
  status: string;
  correctStreak: number;
  nextReviewAt: Date;
  createdAt: Date;
  masteredAt: Date | null;
}

export interface FakeGrammarTopic {
  id: string;
  title: string | null;
  name: string;
  description: string | null;
  /** Defaults: "B1", true, 0. */
  cefrLevel?: string;
  teachable?: boolean;
  sortOrder?: number;
}

type ExactErrorWhere = { lessonId: string; grammarTopicId: string | null; category: string };
type OpenErrorWhere = { status: { not: string }; grammarTopicId: string | null; category?: string };
type DueErrorWhere = { status: { not: string }; nextReviewAt: { lt: Date }; grammarTopicId: { not: null; notIn: string[] } };

export interface FakeState {
  lessons: FakeLesson[];
  sessions: FakeSession[];
  turns: FakeTurn[];
  profile: { level: string; interests: string } | null;
  grammarTopics: FakeGrammarTopic[];
  /** Defaults: pos "noun", cefrLevel "B1". */
  vocab: { id: string; headword: string; pos?: string; cefrLevel?: string; status?: string; correctStreak?: number; lastSeenAt?: Date | null; masteredAt?: Date | null }[];
  /** Answered exercises of a lesson (only what the credit rule reads). */
  exercises: { lessonId: string; result: unknown }[];
  errorRecords: FakeErrorRecord[];
  /** Records the order of write calls ("turn.create:learner", "turn.delete", "session.update:STATUS", ...). */
  log: string[];
}

function pick<T extends object>(row: T, select?: Record<string, boolean>): Partial<T> {
  if (!select) return { ...row };
  const out: Partial<T> = {};
  for (const k of Object.keys(select)) if (select[k]) (out as Record<string, unknown>)[k] = (row as Record<string, unknown>)[k];
  return out;
}

type StatusFilter = FakeSession["status"] | { in?: FakeSession["status"][]; not?: FakeSession["status"] };

function matchesStatus(status: FakeSession["status"], filter?: StatusFilter): boolean {
  if (filter === undefined) return true;
  if (typeof filter === "string") return status === filter;
  if (filter.in && !filter.in.includes(status)) return false;
  if (filter.not !== undefined && status === filter.not) return false;
  return true;
}

function uniqueViolation(): Error {
  return Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
}

export function makeFakeDb(init: Partial<FakeState> = {}): { db: AnalyzeFakeDb; state: FakeState } {
  const state: FakeState = {
    lessons: [],
    sessions: [],
    turns: [],
    profile: { level: "B1", interests: "hiking, films" },
    grammarTopics: [],
    vocab: [],
    exercises: [],
    errorRecords: [],
    log: [],
    ...init,
  };
  let seq = 0;
  const nextId = (p: string) => `${p}${++seq}`;

  const findSession = (where: { id?: string; lessonId_mode?: { lessonId: string; mode: string } }) =>
    where.id
      ? state.sessions.find((s) => s.id === where.id)
      : state.sessions.find((s) => s.lessonId === where.lessonId_mode?.lessonId && s.mode === where.lessonId_mode?.mode);

  const createTurn = (data: Omit<Partial<FakeTurn>, "id">): FakeTurn => {
    const row: FakeTurn = {
      id: nextId("t"),
      lessonId: data.lessonId!,
      sessionId: data.sessionId ?? null,
      role: data.role!,
      text: data.text!,
      turnIndex: data.turnIndex ?? 0,
      corrections: data.corrections ?? null,
      quickFix: data.quickFix ?? null,
      createdAt: new Date(),
    };
    state.turns.push(row);
    state.log.push(`turn.create:${row.role}`);
    return row;
  };

  const db = {
    lesson: {
      findUnique: async ({ where, select }: { where: { id: string }; select?: Record<string, boolean> }) => {
        const row = state.lessons.find((l) => l.id === where.id);
        return row ? pick(row, select) : null;
      },
    },
    conversationSession: {
      findUnique: async ({ where, select }: { where: Parameters<typeof findSession>[0]; select?: Record<string, boolean> }) => {
        const row = findSession(where);
        return row ? pick(row, select) : null;
      },
      create: async ({ data }: { data: Partial<FakeSession> & { turns?: { create: Omit<Partial<FakeTurn>, "id"> } } }) => {
        if (state.sessions.some((s) => s.lessonId === data.lessonId && s.mode === data.mode)) throw uniqueViolation();
        const row: FakeSession = {
          id: nextId("s"),
          lessonId: data.lessonId!,
          mode: data.mode!,
          status: data.status ?? "ACTIVE",
          review: data.review ?? null,
          meta: data.meta ?? null,
          createdAt: new Date(),
          endedAt: data.endedAt ?? null,
        };
        state.sessions.push(row);
        state.log.push(`session.create:${row.status}`);
        if (data.turns?.create) createTurn({ ...data.turns.create, sessionId: row.id });
        return { ...row };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<FakeSession> }) => {
        const row = state.sessions.find((s) => s.id === where.id);
        if (!row) throw new Error("Record to update not found");
        Object.assign(row, data);
        state.log.push(`session.update:${row.status}`);
        return { ...row };
      },
      findMany: async ({ where }: { where: { lessonId: string; status?: StatusFilter } }) =>
        state.sessions.filter((s) => s.lessonId === where.lessonId && matchesStatus(s.status, where.status)),
      updateMany: async ({ where, data }: { where: { id?: string; status?: StatusFilter }; data: Partial<FakeSession> }) => {
        const rows = state.sessions.filter((s) => (where.id === undefined || s.id === where.id) && matchesStatus(s.status, where.status));
        for (const row of rows) Object.assign(row, data);
        state.log.push(`session.updateMany:${data.status ?? "-"}:${rows.length}`);
        return { count: rows.length };
      },
    },
    conversationTurn: {
      findMany: async ({ where, select }: { where: { sessionId: string }; select?: Record<string, boolean> }) =>
        state.turns
          .filter((t) => t.sessionId === where.sessionId)
          .sort((a, b) => a.turnIndex - b.turnIndex)
          .map((t) => pick(t, select)),
      create: async ({ data }: { data: Omit<Partial<FakeTurn>, "id"> }) => ({ ...createTurn(data) }),
      update: async ({ where, data }: { where: { id: string }; data: Partial<FakeTurn> }) => {
        const row = state.turns.find((t) => t.id === where.id);
        if (!row) throw new Error("Record to update not found");
        Object.assign(row, data);
        state.log.push("turn.update");
        return { ...row };
      },
      delete: async ({ where }: { where: { id: string } }) => {
        const i = state.turns.findIndex((t) => t.id === where.id);
        if (i < 0) throw new Error("Record to delete does not exist");
        const [row] = state.turns.splice(i, 1);
        state.log.push("turn.delete");
        return row;
      },
    },
    profile: {
      findFirst: async () => (state.profile ? { ...state.profile } : null),
    },
    grammarTopic: {
      findUnique: async ({ where }: { where: { id: string } }) => state.grammarTopics.find((g) => g.id === where.id) ?? null,
      findMany: async ({ where }: { where: { teachable: boolean; cefrLevel: { in: string[] } } }) =>
        state.grammarTopics
          .filter((g) => (g.teachable ?? true) === where.teachable && where.cefrLevel.in.includes(g.cefrLevel ?? "B1"))
          .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id.localeCompare(b.id)),
    },
    vocabItem: {
      findMany: async ({ where }: { where: { id?: { in: string[] }; headword?: { in: string[] } } }) =>
        state.vocab
          .filter((v) => (!where.id || where.id.in.includes(v.id)) && (!where.headword || where.headword.in.includes(v.headword)))
          .map((v) => ({ pos: "noun", cefrLevel: "B1", ...v })),
      findUnique: async ({ where }: { where: { id: string } }) => {
        const row = state.vocab.find((v) => v.id === where.id);
        return row ? { status: "NEW", correctStreak: 0, ...row } : null;
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<FakeState["vocab"][number]> }) => {
        const row = state.vocab.find((v) => v.id === where.id);
        if (!row) throw new Error("Record to update not found");
        Object.assign(row, data);
        state.log.push("vocabItem.update");
        return { ...row };
      },
    },
    exercise: {
      findMany: async ({ where }: { where: { lessonId: string } }) => state.exercises.filter((e) => e.lessonId === where.lessonId),
    },
    errorRecord: {
      findFirst: async ({ where, select }: { where: ExactErrorWhere | OpenErrorWhere | DueErrorWhere; select?: Record<string, boolean> }) => {
        if ("nextReviewAt" in where) {
          // the query of dueTarget.ts, ordered as it asks
          const due = state.errorRecords
            .filter(
              (e) =>
                e.status !== where.status.not && e.nextReviewAt < where.nextReviewAt.lt &&
                e.grammarTopicId !== null && !where.grammarTopicId.notIn.includes(e.grammarTopicId),
            )
            .sort((a, b) => +a.nextReviewAt - +b.nextReviewAt || +a.createdAt - +b.createdAt || a.id.localeCompare(b.id))[0];
          return due ? { grammarTopic: state.grammarTopics.find((g) => g.id === due.grammarTopicId) ?? null } : null;
        }
        if ("status" in where) {
          // the open record of logMistake.ts, ordered as it asks
          const open = state.errorRecords
            .filter((e) => e.status !== where.status.not && e.grammarTopicId === where.grammarTopicId && (where.category === undefined || e.category === where.category))
            .sort((a, b) => +a.nextReviewAt - +b.nextReviewAt || +a.createdAt - +b.createdAt || a.id.localeCompare(b.id))[0];
          return open ? pick(open, select) : null;
        }
        const row = state.errorRecords.find(
          (e) => e.lessonId === where.lessonId && e.grammarTopicId === where.grammarTopicId && e.category === where.category,
        );
        return row ? pick(row, select) : null;
      },
      create: async ({ data }: { data: Omit<Partial<FakeErrorRecord>, "id"> }) => {
        const row: FakeErrorRecord = {
          id: nextId("e"),
          lessonId: data.lessonId!,
          grammarTopicId: data.grammarTopicId ?? null,
          category: data.category!,
          description: data.description ?? "",
          source: data.source!,
          status: data.status ?? "NEW",
          correctStreak: data.correctStreak ?? 0,
          nextReviewAt: data.nextReviewAt!,
          createdAt: new Date(),
          masteredAt: data.masteredAt ?? null,
        };
        state.errorRecords.push(row);
        state.log.push("errorRecord.create");
        return { ...row };
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<FakeErrorRecord> }) => {
        const row = state.errorRecords.find((e) => e.id === where.id);
        if (!row) throw new Error("Record to update not found");
        Object.assign(row, data);
        state.log.push("errorRecord.update");
        return { ...row };
      },
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(db),
  };

  return { db: db as unknown as AnalyzeFakeDb, state };
}
