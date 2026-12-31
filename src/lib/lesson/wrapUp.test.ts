// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("../db", () => ({ prisma: {} }));

import { LessonNotFoundError } from "../conversation/session";
import type { CompleteArgs } from "../llm/types";
import { VALID_EXERCISES as E } from "./fixtures";
import { finishLesson, LessonNotDoneError, SummaryUnavailableError, type WrapUpDb } from "./wrapUp";

const answer = { wentWell: ["Good."], keepWorking: ["goed -> went"], notes: ["More questions."] };
const result = (over: object = {}) => ({
  version: 1, exerciseId: "e1", isCorrect: false, parts: [{ correct: false, given: "goed", expected: "went" }],
  correctAnswer: "went", explain: "x", feedback: null, gradedBy: "local", vocabCredit: [], ...over,
});
type Row = Record<string, unknown>;

function setup(over: { lesson?: Row | null; exercises?: Row[]; sessions?: Row[] } = {}) {
  const lesson: Row | null = over.lesson === null ? null : {
    id: "L1", status: "IN_PROGRESS", theme: "work", summary: null, nextPlan: null,
    plan: {
      sections: { review: { exerciseIds: ["r1"] }, written: { exerciseIds: ["e1"] }, scenario: { title: "t", role: "r", goal: "Get a refund.", opening: "Hi" } },
      meta: { grammarTopicId: "g1", vocabIds: ["v1", "v2"] },
    },
    ...over.lesson,
  };
  const exercises = over.exercises ?? [
    { id: "e1", content: E.MULTIPLE_CHOICE, result: result(), answeredAt: new Date() },
    { id: "r1", content: E.TRANSLATION, result: result({ isCorrect: true, parts: [{ correct: true, given: "I met the deadline.", expected: "x" }] }), answeredAt: new Date() },
  ];
  const db = {
    lesson: {
      findUnique: vi.fn(async () => (lesson ? { ...lesson } : null)),
      updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
        if (!lesson || ("summary" in where && lesson.summary !== where.summary)) return { count: 0 };
        Object.assign(lesson, data);
        return { count: 1 };
      }),
    },
    exercise: { findMany: vi.fn(async () => exercises) },
    conversationSession: { findMany: vi.fn(async () => over.sessions ?? []) },
    profile: { findFirst: vi.fn(async () => ({ level: "B1" })) },
    grammarTopic: { findUnique: vi.fn(async () => ({ title: "Past Simple", name: "RAW" })) },
    vocabItem: { findMany: vi.fn(async () => [{ id: "v2", headword: "fee" }, { id: "v1", headword: "deadline" }]) },
  };
  const write = vi.fn(async (_args: CompleteArgs) => answer);
  return { lesson, db: db as unknown as WrapUpDb, write };
}
const factsOf = (write: ReturnType<typeof setup>["write"]) => {
  const { content } = write.mock.calls[0][0].messages[0];
  return JSON.parse(content.slice(content.indexOf("{")));
};
const wrapUp = {
  summary: { version: 1, wentWell: ["Good."], keepWorking: ["goed -> went"] },
  notes: ["More questions."],
  words: [{ headword: "deadline", outcome: "good" }, { headword: "fee", outcome: "unused" }],
};

describe("finishLesson", () => {
  it("completes the lesson, stores the summary and the notes, returns them with the words", async () => {
    const s = setup();
    expect(await finishLesson("L1", s)).toEqual(wrapUp);
    expect(s.lesson).toMatchObject({ status: "COMPLETED", summary: JSON.stringify(wrapUp.summary), nextPlan: JSON.stringify(wrapUp.notes) });
  });

  it("gives the model the facts of the exercises and both conversations", async () => {
    const finding = { original: "I goed", corrected: "I went", severity: "major", category: "Past Simple" };
    const s = setup({
      sessions: [
        { mode: "WARMUP", review: { strengths: [{ quote: "I would rather wait", note: "n", turnId: "t" }] }, turns: [{ corrections: [finding] }, { corrections: null }] },
        { mode: "SCENARIO", review: { goal: { outcome: "partly", note: "Half.", quote: null } }, turns: [] },
      ],
    });
    await finishLesson("L1", s);
    expect(factsOf(s.write)).toEqual({
      level: "B1", theme: "Work & careers", grammar: "Past Simple",
      exercises: [{ type: "translation", section: "review", correct: true }, { type: "mcq", section: "written", correct: false, mistake: "goed -> went" }],
      conversations: [
        { kind: "warm-up", mistakes: ["I goed -> I went (major)"], praise: ["I would rather wait"] },
        { kind: "role-play", goal: { text: "Get a refund.", outcome: "partly", note: "Half." }, mistakes: [], praise: [] },
      ],
      words: wrapUp.words,
    });
  });

  it("adds the corrections of a written text", async () => {
    const corrections = [{ original: "He go", corrected: "He goes", explanation: "x", category: "grammar", severity: "major", relatesToFocus: false }];
    const parts = [{ correct: false, given: "He go home.", expected: "" }]; // as judgeWriting stores it
    const s = setup({ exercises: [{ id: "e1", content: E.OPEN_WRITING, result: result({ parts, feedback: { corrections, wordCount: 40 } }), answeredAt: new Date() }] });
    await finishLesson("L1", s);
    expect(factsOf(s.write).exercises).toEqual([{ type: "open_writing", section: "written", correct: false, corrections: ["He go -> He goes (major)"], tooShort: "40 of 60 words" }]);
  });

  it("a wrong translation is compared with the learner's own corrected sentence, not with the reference", async () => {
    const parts = [{ correct: false, given: "I finished report on time.", expected: "I finished the report before the deadline." }];
    const s = setup({ exercises: [{ id: "e1", content: E.TRANSLATION, result: result({ parts, feedback: { corrected: "I finished the report on time." } }), answeredAt: new Date() }] });
    await finishLesson("L1", s);
    expect(factsOf(s.write).exercises[0].mistake).toBe("I finished report on time. -> I finished the report on time.");
  });

  it.each([
    ["don't -> dosn't", "dosn't -> doesn't"], // the right word, a wrong fix
    ["tea -> teas", "tea -> teas instead of don't -> doesn't"], // the wrong word picked
  ])("error correction: %s is told as %s", async (given, mistake) => {
    const parts = [{ correct: false, given, expected: "don't -> doesn't" }];
    const s = setup({ exercises: [{ id: "e1", content: E.ERROR_CORRECTION, result: result({ parts }), answeredAt: new Date() }] });
    await finishLesson("L1", s);
    expect(factsOf(s.write).exercises[0].mistake).toBe(mistake);
  });

  it("reads the part of speech of the words", async () => {
    const s = setup();
    await finishLesson("L1", s);
    expect(vi.mocked(s.db.vocabItem.findMany).mock.calls[0][0]).toMatchObject({ select: { pos: true } });
  });

  it("of many mistakes keeps the worst", async () => {
    const f = (severity: string, i: number) => ({ original: `w${i}`, corrected: `r${i}`, severity, category: "general" });
    const corrections = [...Array.from({ length: 8 }, (_, i) => f("minor", i)), f("major", 9)];
    const s = setup({ sessions: [{ mode: "WARMUP", review: null, turns: [{ corrections }] }] });
    await finishLesson("L1", s);
    const { mistakes } = factsOf(s.write).conversations[0];
    expect(mistakes).toHaveLength(8);
    expect(mistakes[0]).toBe("w9 -> r9 (major)");
  });

  it("a finished lesson returns the stored summary without a call", async () => {
    const s = setup();
    await finishLesson("L1", s);
    expect(await finishLesson("L1", s)).toEqual(wrapUp);
    expect(s.write).toHaveBeenCalledTimes(1);
  });

  it("two clicks at once share one call", async () => {
    const s = setup();
    expect(await Promise.all([finishLesson("L1", s), finishLesson("L1", s)])).toEqual([wrapUp, wrapUp]);
    expect(s.write).toHaveBeenCalledTimes(1);
  });

  it("the model fails: the lesson is finished without a summary, and a retry writes it", async () => {
    const s = setup();
    s.write.mockRejectedValueOnce(new Error("down"));
    await expect(finishLesson("L1", s)).rejects.toBeInstanceOf(SummaryUnavailableError);
    expect(s.lesson).toMatchObject({ status: "COMPLETED", summary: null });
    expect(await finishLesson("L1", s)).toEqual(wrapUp);
  });

  it("another process stored a summary meanwhile: that one stays", async () => {
    const s = setup();
    const other = { version: 1, wentWell: ["Other."], keepWorking: [] };
    s.write.mockImplementationOnce(async () => {
      Object.assign(s.lesson!, { summary: JSON.stringify(other), nextPlan: '["Other note."]' });
      return answer;
    });
    expect(await finishLesson("L1", s)).toMatchObject({ summary: other, notes: ["Other note."] });
  });

  it("an unreadable stored summary is written again", async () => {
    const s = setup({ lesson: { status: "COMPLETED", summary: "old text" } });
    expect(await finishLesson("L1", s)).toEqual(wrapUp);
  });

  it("refuses an unknown lesson, one with an open exercise and one without exercises; unreadable exercises do not block", async () => {
    await expect(finishLesson("L1", setup({ lesson: null }))).rejects.toBeInstanceOf(LessonNotFoundError);
    const open = setup({ exercises: [{ id: "e1", content: E.MULTIPLE_CHOICE, result: null, answeredAt: null }] });
    await expect(finishLesson("L1", open)).rejects.toBeInstanceOf(LessonNotDoneError);
    expect(open.lesson).toMatchObject({ status: "IN_PROGRESS" });
    await expect(finishLesson("L1", setup({ exercises: [] }))).rejects.toBeInstanceOf(LessonNotDoneError);
    const broken = { id: "x", content: { type: "??" }, result: null, answeredAt: null };
    const s = setup({ exercises: [{ id: "e1", content: E.MULTIPLE_CHOICE, result: result(), answeredAt: new Date() }, broken] });
    expect(await finishLesson("L1", s)).toMatchObject({ notes: wrapUp.notes });
  });
});
