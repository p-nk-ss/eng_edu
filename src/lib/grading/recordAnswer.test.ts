// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import { appendExample } from "../review/logMistake";
import { feedbackText, recordAnswer, type RecordAnswerDb, type RecordInput } from "./recordAnswer";
import type { GradeResult } from "./types";

const now = new Date("2026-09-25T10:00:00Z");
const DAY_MS = 86_400_000;
const result: GradeResult = {
  version: 1, exerciseId: "e1", isCorrect: false, parts: [{ correct: false, given: "finishing", expected: "had finished" }],
  correctAnswer: "had finished", explain: "Past perfect for an earlier past action.", feedback: null, gradedBy: "local", vocabCredit: [],
};
const input = (over: Partial<RecordInput> = {}): RecordInput => ({
  exerciseId: "e1", lessonId: "L1", answer: { type: "mcq", selected: 2 }, result,
  vocab: [{ id: "v1", correct: false }],
  errors: [{ grammarTopicId: "g1", category: "Past Perfect (had done)", source: "EXERCISE", example: "finishing -> had finished" }],
  now, ...over,
});

function fakeDb(over: { others?: unknown[]; sessions?: unknown[]; count?: number; vocabRow?: unknown; existingError?: unknown; reviewedError?: unknown } = {}) {
  const log: string[] = [];
  const calls: Record<string, unknown[]> = {};
  const rec = (name: string, value: unknown) =>
    vi.fn(async (args: unknown) => {
      log.push(name);
      (calls[name] ??= []).push(args);
      return value;
    });
  const tx = {
    $queryRaw: vi.fn(async (..._args: unknown[]) => {
      log.push("$queryRaw");
      (calls["$queryRaw"] ??= []).push(_args);
      return [];
    }),
    exercise: { findMany: rec("exercise.findMany", over.others ?? []), updateMany: rec("exercise.updateMany", { count: over.count ?? 1 }) },
    conversationSession: { findMany: rec("conversationSession.findMany", over.sessions ?? []) },
    lesson: { updateMany: rec("lesson.updateMany", { count: 1 }), findUnique: rec("lesson.findUnique", null) },
    vocabItem: { findUnique: rec("vocabItem.findUnique", over.vocabRow ?? { status: "KNOWN", correctStreak: 4 }), update: rec("vocabItem.update", {}) },
    errorRecord: {
      findFirst: rec("errorRecord.findFirst", over.existingError ?? null),
      findUnique: rec("errorRecord.findUnique", over.reviewedError ?? null),
      create: rec("errorRecord.create", { id: "new" }),
      update: rec("errorRecord.update", {}),
    },
  };
  const db = { $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)) } as unknown as RecordAnswerDb;
  return { db, log, calls };
}

describe("recordAnswer", () => {
  it("writes answer, lesson status, vocab and error in one transaction, in order", async () => {
    const f = fakeDb();
    const out = await recordAnswer(f.db, input());
    expect(out).toMatchObject({ recorded: true });
    expect(f.log).toEqual([
      "exercise.findMany", "conversationSession.findMany", "exercise.updateMany", "lesson.updateMany",
      "vocabItem.findUnique", "vocabItem.update", "errorRecord.findFirst", "errorRecord.findFirst", "errorRecord.create",
      "$queryRaw", "lesson.findUnique",
    ]);
    expect(f.calls["exercise.updateMany"][0]).toMatchObject({
      where: { id: "e1", answeredAt: null },
      data: { userAnswer: JSON.stringify({ selected: 2 }), isCorrect: false, feedback: "Past perfect for an earlier past action.", answeredAt: now },
    });
    expect(f.calls["lesson.updateMany"][0]).toEqual({ where: { id: "L1", status: "PLANNED" }, data: { status: "IN_PROGRESS" } });
    expect(f.calls["vocabItem.update"][0]).toEqual({ where: { id: "v1" }, data: { status: "LEARNING", correctStreak: 0, lastSeenAt: now, masteredAt: null } });
    expect(f.calls["errorRecord.create"][0]).toEqual({
      data: {
        lessonId: "L1", grammarTopicId: "g1", category: "Past Perfect (had done)", description: "- finishing -> had finished",
        source: "EXERCISE", status: "NEW", nextReviewAt: new Date("2026-09-26T10:00:00Z"),
      },
    });
  });

  it("does not credit a word already credited in this lesson", async () => {
    const f = fakeDb({ others: [{ result: { vocabCredit: [{ id: "v1", correct: true }] } }] });
    const out = await recordAnswer(f.db, input());
    expect(f.calls["vocabItem.update"]).toBeUndefined();
    expect(out.recorded && out.result.vocabCredit).toEqual([]);
  });

  it("appends to an existing error record of the same cause", async () => {
    const f = fakeDb({ existingError: { id: "r1", description: "- a -> b" } });
    await recordAnswer(f.db, input());
    expect(f.calls["errorRecord.update"][0]).toEqual({ where: { id: "r1" }, data: { description: "- a -> b\n- finishing -> had finished" } });
    expect(f.calls["errorRecord.create"]).toBeUndefined();
  });

  it("does nothing when the exercise was answered meanwhile", async () => {
    const f = fakeDb({ count: 0 });
    expect(await recordAnswer(f.db, input())).toEqual({ recorded: false });
    expect(f.log).toEqual(["exercise.findMany", "conversationSession.findMany", "exercise.updateMany"]);
  });

  it("checks the written block after recording, inside the transaction (lock, then read)", async () => {
    const f = fakeDb();
    await recordAnswer(f.db, input());
    expect(f.log.slice(-2)).toEqual(["$queryRaw", "lesson.findUnique"]);
    expect(f.calls["lesson.findUnique"][0]).toMatchObject({ where: { id: "L1" } });
  });

  it("does not check the written block when the answer was not recorded", async () => {
    const f = fakeDb({ count: 0 });
    await recordAnswer(f.db, input());
    expect(f.log).not.toContain("lesson.findUnique");
  });
});

describe("recordAnswer / vocab mastery", () => {
  it("KNOWN transition sets masteredAt", async () => {
    const f = fakeDb({ vocabRow: { status: "LEARNING", correctStreak: 2 } });
    await recordAnswer(f.db, input({ vocab: [{ id: "v1", correct: true }] }));
    expect(f.calls["vocabItem.update"][0]).toEqual({ where: { id: "v1" }, data: { status: "KNOWN", correctStreak: 3, lastSeenAt: now, masteredAt: now } });
  });

  it("staying KNOWN keeps masteredAt", async () => {
    const f = fakeDb({ vocabRow: { status: "KNOWN", correctStreak: 3 } });
    await recordAnswer(f.db, input({ vocab: [{ id: "v1", correct: true }] }));
    expect((f.calls["vocabItem.update"][0] as { data: object }).data).not.toHaveProperty("masteredAt");
  });

  it("demotion clears masteredAt", async () => {
    const f = fakeDb({ vocabRow: { status: "KNOWN", correctStreak: 4 } });
    await recordAnswer(f.db, input({ vocab: [{ id: "v1", correct: false }] }));
    expect(f.calls["vocabItem.update"][0]).toEqual({ where: { id: "v1" }, data: { status: "LEARNING", correctStreak: 0, lastSeenAt: now, masteredAt: null } });
  });
});

describe("recordAnswer / words credited from the conversation", () => {
  const spoken = { sessions: [{ review: { vocabCredit: ["v1"] } }], vocabRow: { status: "LEARNING", correctStreak: 1 } };

  it("a correct answer does not count twice", async () => {
    const f = fakeDb(spoken);
    const out = await recordAnswer(f.db, input({ vocab: [{ id: "v1", correct: true }, { id: "v2", correct: true }] }));
    expect(f.calls["vocabItem.update"]).toHaveLength(1);
    expect(f.calls["vocabItem.update"][0]).toMatchObject({ where: { id: "v2" } });
    expect(out.recorded && out.result.vocabCredit).toEqual([{ id: "v2", correct: true }]);
    expect(f.calls["conversationSession.findMany"][0]).toEqual({ where: { lessonId: "L1", status: "ANALYZED" }, select: { review: true } });
  });

  it("a wrong answer still counts", async () => {
    const f = fakeDb(spoken);
    await recordAnswer(f.db, input({ vocab: [{ id: "v1", correct: false }] }));
    expect(f.calls["vocabItem.update"][0]).toMatchObject({ data: { status: "LEARNING", correctStreak: 0 } });
  });

  it.each([[null], [{ topIssues: [] }], [{ vocabCredit: "v1" }]])("review %j gives no spoken credit", async (review) => {
    const f = fakeDb({ ...spoken, sessions: [{ review }] });
    await recordAnswer(f.db, input({ vocab: [{ id: "v1", correct: true }] }));
    expect(f.calls["vocabItem.update"][0]).toMatchObject({ data: { correctStreak: 2 } });
  });
});

describe("recordAnswer / review", () => {
  it("correct review answer schedules its error", async () => {
    const f = fakeDb({ reviewedError: { correctStreak: 0, description: "- as -> than" } });
    const out = await recordAnswer(f.db, input({ errors: [], review: { errorId: "r1", correct: true, example: "" } }));
    expect(out).toMatchObject({ recorded: true });
    expect(f.calls["errorRecord.findUnique"][0]).toEqual({ where: { id: "r1" }, select: { correctStreak: true, description: true, status: true } });
    expect(f.calls["errorRecord.update"][0]).toEqual({
      where: { id: "r1" },
      data: { status: "REVIEWING", correctStreak: 1, nextReviewAt: new Date(now.getTime() + 3 * DAY_MS), masteredAt: null },
    });
    expect(f.calls["errorRecord.create"]).toBeUndefined();
  });

  it("wrong review answer resets and appends the example", async () => {
    const f = fakeDb({ reviewedError: { correctStreak: 0, description: "- as -> than" } });
    await recordAnswer(f.db, input({ errors: [], review: { errorId: "r1", correct: false, example: "as -> than" } }));
    expect(f.calls["errorRecord.update"][0]).toEqual({
      where: { id: "r1" },
      data: { status: "REVIEWING", correctStreak: 0, nextReviewAt: new Date(now.getTime() + 1 * DAY_MS), description: "- as -> than\n- as -> than", masteredAt: null },
    });
    expect(f.calls["errorRecord.create"]).toBeUndefined();
  });

  it("correct review answer that reaches MASTERED sets masteredAt", async () => {
    const f = fakeDb({ reviewedError: { correctStreak: 2, description: "", status: "REVIEWING" } });
    await recordAnswer(f.db, input({ errors: [], review: { errorId: "r1", correct: true, example: "" } }));
    expect(f.calls["errorRecord.update"][0]).toMatchObject({ data: { status: "MASTERED", masteredAt: now } });
  });

  it("wrong answer on a REVIEWING error clears masteredAt", async () => {
    const f = fakeDb({ reviewedError: { correctStreak: 2, description: "", status: "REVIEWING" } });
    await recordAnswer(f.db, input({ errors: [], review: { errorId: "r1", correct: false, example: "" } }));
    expect(f.calls["errorRecord.update"][0]).toMatchObject({ data: { masteredAt: null } });
  });

  it("correct answer on an already MASTERED error keeps masteredAt untouched", async () => {
    const f = fakeDb({ reviewedError: { correctStreak: 3, description: "", status: "MASTERED" } });
    await recordAnswer(f.db, input({ errors: [], review: { errorId: "r1", correct: true, example: "" } }));
    expect((f.calls["errorRecord.update"][0] as { data: object }).data).not.toHaveProperty("masteredAt");
  });

  it("missing reviewed error: no update, the answer is still recorded", async () => {
    const f = fakeDb({ reviewedError: null });
    const out = await recordAnswer(f.db, input({ errors: [], review: { errorId: "r-gone", correct: true, example: "" } }));
    expect(out).toMatchObject({ recorded: true });
    expect(f.calls["errorRecord.update"]).toBeUndefined();
  });

  it("review answer does not touch completion: answer write, review update, then completion lock/read", async () => {
    const f = fakeDb({ reviewedError: { correctStreak: 0, description: "- as -> than" } });
    await recordAnswer(f.db, input({ errors: [], review: { errorId: "r1", correct: true, example: "" } }));
    const idx = (name: string) => f.log.indexOf(name);
    expect(idx("exercise.updateMany")).toBeLessThan(idx("errorRecord.update"));
    expect(idx("errorRecord.update")).toBeLessThan(idx("$queryRaw"));
    expect(idx("$queryRaw")).toBeLessThan(idx("lesson.findUnique"));
  });
});

describe("appendExample / feedbackText", () => {
  it("keeps the last five examples", () => {
    let d = "";
    for (let i = 1; i <= 7; i++) d = appendExample(d, `e${i}`);
    expect(d.split("\n")).toEqual(["- e3", "- e4", "- e5", "- e6", "- e7"]);
  });
  it("prefers the judge explanation, then the writing summary, then the exercise explain", () => {
    expect(feedbackText(result)).toBe(result.explain);
    expect(feedbackText({ ...result, feedback: { explanation: "Use the article." } })).toBe("Use the article.");
    expect(feedbackText({ ...result, feedback: { summary: "Nice text overall." } })).toBe("Nice text overall.");
  });
});
