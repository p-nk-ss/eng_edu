// @vitest-environment node
import { describe, it, expect, vi } from "vitest";

vi.mock("../db", () => ({ prisma: {} }));

import { VALID_EXERCISES as E } from "./fixtures";
import { loadLessonForPlayer, type PlayerLessonDb } from "./loadLesson";

const stored = { version: 1, exerciseId: "e2", isCorrect: true };
const lessonDate = new Date("2026-09-20T00:00:00.000Z");
const grammarTopic = {
  title: "Past Perfect (had done)",
  name: "RAW",
  cefrLevel: "B2",
  description: "An earlier past action.",
  example: "She had finished.",
  status: "PRACTICING",
  goodLessons: 1,
  importance: 2,
};

function fakeDb(opts: {
  lesson?: unknown;
  exercises?: unknown[];
  topic?: unknown;
  profile?: unknown;
  vocab?: unknown[];
  count?: number;
  previous?: unknown;
  session?: unknown;
  turns?: unknown[];
} = {}) {
  const { lesson = null, exercises = [], topic = grammarTopic, profile = { level: "B1" }, vocab = [], count = 1, previous = null, session = null, turns = [] } = opts;
  return {
    lesson: {
      findUnique: vi.fn().mockResolvedValue(lesson),
      count: vi.fn().mockResolvedValue(count),
      findFirst: vi.fn().mockResolvedValue(previous),
    },
    exercise: { findMany: vi.fn().mockResolvedValue(exercises) },
    grammarTopic: { findUnique: vi.fn().mockResolvedValue(topic) },
    profile: { findFirst: vi.fn().mockResolvedValue(profile) },
    vocabItem: { findMany: vi.fn().mockResolvedValue(vocab) },
    conversationSession: { findUnique: vi.fn().mockResolvedValue(session) },
    conversationTurn: { findMany: vi.fn().mockResolvedValue(turns) },
  } as unknown as PlayerLessonDb;
}
const plan = (ids: string[], grammarTopicId: string | null = "g1", vocabIds: string[] = []) => ({
  sections: { written: { exerciseIds: ids } },
  meta: { grammarTopicId, vocabIds },
});

describe("loadLessonForPlayer", () => {
  it("returns null for an unknown lesson", async () => {
    expect(await loadLessonForPlayer("nope", fakeDb())).toBeNull();
  });

  it("wrapUp: open lesson, finished without a summary, finished with one", async () => {
    const load = async (over: object) =>
      (await loadLessonForPlayer("L1", fakeDb({
        lesson: { id: "L1", theme: null, plan: plan(["e1"], null, ["v1"]), date: lessonDate, status: "IN_PROGRESS", summary: null, nextPlan: null, ...over },
        exercises: [{ id: "e1", content: E.TRANSLATION, result: { isCorrect: true, parts: [{ correct: true, given: "The deadline.", expected: "x" }] }, answeredAt: new Date() }],
        vocab: [{ id: "v1", headword: "deadline" }],
      })))?.wrapUp;
    const summary = { version: 1, wentWell: ["Good."], keepWorking: [] };
    expect(await load({})).toEqual({ finished: false, data: null });
    expect(await load({ status: "COMPLETED", summary: "old text" })).toEqual({ finished: true, data: null });
    expect(await load({ status: "COMPLETED", summary: JSON.stringify(summary), nextPlan: '["More."]' })).toEqual({
      finished: true, data: { summary, notes: ["More."], words: [{ headword: "deadline", outcome: "good" }] },
    });
  });

  it("orders items by the plan, attaches stored results, appends unplanned rows and skips missing ones", async () => {
    const db = fakeDb({
      lesson: { id: "L1", theme: "work", plan: plan(["e2", "ghost", "e1"]), date: lessonDate },
      exercises: [
        { id: "e1", content: E.MULTIPLE_CHOICE, result: null, answeredAt: null },
        { id: "e2", content: E.TRANSLATION, result: stored, answeredAt: new Date() },
        { id: "e3", content: E.DICTATION, result: null, answeredAt: null },
      ],
    });
    const out = await loadLessonForPlayer("L1", db);
    expect(out?.items.map((i) => i.view.id)).toEqual(["e2", "e1", "e3"]);
    expect(out?.items.map((i) => i.result)).toEqual([stored, null, null]);
    expect(out).toMatchObject({ lessonId: "L1", themeLabel: "Work & careers", grammarTitle: "Past Perfect (had done)" });
  });

  it("orders review items first, then written, tags sections, and appends unplanned rows as written", async () => {
    const db = fakeDb({
      lesson: {
        id: "L1",
        theme: null,
        plan: { sections: { review: { exerciseIds: ["r1"] }, written: { exerciseIds: ["e1", "e2"] } }, meta: { grammarTopicId: null, vocabIds: [] } },
        date: lessonDate,
      },
      exercises: [
        { id: "e1", content: E.MULTIPLE_CHOICE, result: null, answeredAt: null },
        { id: "e2", content: E.DICTATION, result: null, answeredAt: null },
        { id: "r1", content: E.TRANSLATION, result: null, answeredAt: null },
        { id: "e3", content: E.CLOZE_DROPDOWN, result: null, answeredAt: null },
      ],
    });
    const out = await loadLessonForPlayer("L1", db);
    expect(out?.items.map((i) => i.view.id)).toEqual(["r1", "e1", "e2", "e3"]);
    expect(out?.items.map((i) => i.section)).toEqual(["review", "written", "written", "written"]);
  });

  it("skips exercises whose content does not parse", async () => {
    const db = fakeDb({
      lesson: { id: "L1", theme: null, plan: plan(["e1", "bad"], null), date: lessonDate },
      exercises: [
        { id: "e1", content: E.MULTIPLE_CHOICE, result: null, answeredAt: null },
        { id: "bad", content: { type: "mcq", prompt: "?" }, result: null, answeredAt: null },
      ],
    });
    const out = await loadLessonForPlayer("L1", db);
    expect(out?.items.map((i) => i.view.id)).toEqual(["e1"]);
    expect(out).toMatchObject({ themeLabel: null, grammarTitle: null });
  });

  it("ignores a stored result when answeredAt is not set", async () => {
    const db = fakeDb({ lesson: { id: "L1", theme: null, plan: plan(["e1"]), date: lessonDate }, exercises: [{ id: "e1", content: E.MULTIPLE_CHOICE, result: stored, answeredAt: null }] });
    expect((await loadLessonForPlayer("L1", db))?.items[0].result).toBeNull();
  });

  it("falls back to the raw topic name when the topic is not enriched", async () => {
    const db = fakeDb({ lesson: { id: "L1", theme: null, plan: plan([]), date: lessonDate }, topic: { title: null, name: "RAW NAME", cefrLevel: "B2" } });
    expect((await loadLessonForPlayer("L1", db))?.grammarTitle).toBe("RAW NAME");
  });

  it("returns intro fields for a grammar lesson: level, grammar block, topic lesson number and vocab in plan order (unknown ids skipped)", async () => {
    const db = fakeDb({
      lesson: { id: "L1", theme: "work", plan: plan([], "g1", ["v2", "v1", "v3"]), date: lessonDate },
      profile: { level: "B1" },
      vocab: [{ id: "v1", headword: "apple" }, { id: "v3", headword: "cherry" }],
      count: 3,
    });
    const out = await loadLessonForPlayer("L1", db);
    expect(out?.intro).toEqual({
      learnerLevel: "B1",
      grammar: {
        title: "Past Perfect (had done)",
        level: "B2",
        description: "An earlier past action.",
        example: "She had finished.",
        status: "PRACTICING",
        goodLessons: 1,
        lessonsToMaster: 3,
        lastScore: null,
      },
      topicLessonNumber: 3,
      vocab: ["apple", "cherry"],
    });
  });

  it("returns grammar: null and topicLessonNumber: null for a vocab-only lesson, still resolving vocab", async () => {
    const db = fakeDb({
      lesson: { id: "L1", theme: "work", plan: plan([], null, ["v1"]), date: lessonDate },
      vocab: [{ id: "v1", headword: "apple" }],
    });
    const out = await loadLessonForPlayer("L1", db);
    expect(out?.intro).toMatchObject({ grammar: null, topicLessonNumber: null, vocab: ["apple"] });
  });

  it("returns learnerLevel: null when there is no profile", async () => {
    const db = fakeDb({ lesson: { id: "L1", theme: null, plan: plan([]), date: lessonDate }, profile: null });
    expect((await loadLessonForPlayer("L1", db))?.intro.learnerLevel).toBeNull();
  });

  it("counts topic lessons with a JSON path filter on plan.meta.grammarTopicId, up to this lesson's date", async () => {
    const db = fakeDb({ lesson: { id: "L1", theme: null, plan: plan([], "g1"), date: lessonDate } });
    await loadLessonForPlayer("L1", db);
    expect(db.lesson.count).toHaveBeenCalledWith({
      where: { plan: { path: ["meta", "grammarTopicId"], equals: "g1" }, date: { lte: lessonDate } },
    });
  });

  it("computes status, goodLessons, lessonsToMaster (below-level core: 1) and lastScore from the previous completed lesson", async () => {
    const db = fakeDb({
      lesson: { id: "L1", theme: null, plan: plan([], "g1"), date: lessonDate },
      topic: { title: "Present Simple", name: "RAW", cefrLevel: "A2", description: null, example: null, status: "PRACTICING", goodLessons: 0, importance: 1 },
      profile: { level: "B1" },
      previous: { writtenScore: 0.714 },
    });
    const out = await loadLessonForPlayer("L1", db);
    expect(out?.intro.grammar).toMatchObject({ status: "PRACTICING", goodLessons: 0, lessonsToMaster: 1, lastScore: 0.714 });
    expect(db.lesson.findFirst).toHaveBeenCalledWith({
      where: {
        id: { not: "L1" }, writtenCompletedAt: { not: null }, plan: { path: ["meta", "grammarTopicId"], equals: "g1" },
        date: { lte: lessonDate },
      },
      orderBy: [{ date: "desc" }, { id: "desc" }],
      select: { writtenScore: true },
    });
  });

  it("gives lessonsToMaster: 3 for a B1 topic with importance 2 (not a below-level core topic)", async () => {
    const db = fakeDb({
      lesson: { id: "L1", theme: null, plan: plan([], "g1"), date: lessonDate },
      topic: { title: "Present Perfect", name: "RAW", cefrLevel: "B1", description: null, example: null, status: "INTRODUCED", goodLessons: 0, importance: 2 },
      profile: { level: "B1" },
    });
    const out = await loadLessonForPlayer("L1", db);
    expect(out?.intro.grammar).toMatchObject({ lessonsToMaster: 3 });
  });

  it("gives lastScore: null when there is no previous completed lesson for this topic", async () => {
    const db = fakeDb({ lesson: { id: "L1", theme: null, plan: plan([], "g1"), date: lessonDate } });
    const out = await loadLessonForPlayer("L1", db);
    expect(out?.intro.grammar?.lastScore).toBeNull();
  });

  it("returns warmup.available false (and no session query) for a plan without a warm-up", async () => {
    const db = fakeDb({ lesson: { id: "L1", theme: "work", plan: plan([], null), date: lessonDate } });
    const out = await loadLessonForPlayer("L1", db);
    expect(out?.warmup).toEqual({ available: false, theme: "Work & careers", state: { status: null, turns: [], review: null } });
    expect(db.conversationSession.findUnique).not.toHaveBeenCalled();
  });

  it("returns warmup.available true with the state of the warm-up session", async () => {
    const review = { topIssues: ["Past tense"], counts: { minor: 1, moderate: 0, major: 1 }, errorsAdded: 1 };
    const turns = [
      { id: "p0", role: "partner", text: "Hi! Tell me about your job.", turnIndex: 0, quickFix: null, corrections: null },
      { id: "l1", role: "learner", text: "I goed to work.", turnIndex: 1, quickFix: null, corrections: [{ original: "goed" }] },
    ];
    const db = fakeDb({
      lesson: {
        id: "L1",
        theme: "work",
        plan: {
          sections: { written: { exerciseIds: [] }, warmup: { intro: "Hi! Tell me about your job.", questions: ["What do you do?"] } },
          meta: { grammarTopicId: null, vocabIds: [] },
        },
        date: lessonDate,
      },
      session: { id: "s1", status: "ANALYZED", review },
      turns,
    });
    const out = await loadLessonForPlayer("L1", db);
    expect(out?.warmup).toEqual({ available: true, theme: "Work & careers", state: { status: "ANALYZED", turns, review } });
    expect(db.conversationSession.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { lessonId_mode: { lessonId: "L1", mode: "WARMUP" } } }),
    );
  });

  it("returns an empty warm-up state when the warm-up has not been started", async () => {
    const db = fakeDb({
      lesson: {
        id: "L1",
        theme: null,
        plan: { sections: { written: { exerciseIds: [] }, warmup: { intro: "Hi there, let us talk.", questions: [] } }, meta: { grammarTopicId: null, vocabIds: [] } },
        date: lessonDate,
      },
    });
    const out = await loadLessonForPlayer("L1", db);
    expect(out?.warmup).toEqual({ available: true, theme: null, state: { status: null, turns: [], review: null } });
  });
});

describe("loadLessonForPlayer - role-play", () => {
  const scenario = { title: "Change your booking", role: "You are a guest.", goal: "Move it to Friday.", opening: "Good evening!" };
  const row = (sections: object) => ({ id: "L1", theme: null, plan: { sections: { written: { exerciseIds: [] }, ...sections }, meta: { grammarTopicId: null, vocabIds: [] } }, date: lessonDate });

  it("gives the brief without the partner's opening line, and the scene's own state", async () => {
    const db = fakeDb({ lesson: row({ scenario }), session: { id: "s1", status: "ACTIVE", review: null } });
    const out = await loadLessonForPlayer("L1", db);
    expect(out?.scenario).toEqual({ brief: { title: scenario.title, role: scenario.role, goal: scenario.goal }, state: { status: "ACTIVE", turns: [], review: null } });
    expect(db.conversationSession.findUnique).toHaveBeenCalledTimes(1);
    expect(db.conversationSession.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { lessonId_mode: { lessonId: "L1", mode: "SCENARIO" } } }));
  });

  it("an incomplete scene is none", async () => {
    const db = fakeDb({ lesson: row({ scenario: { ...scenario, goal: "" } }) });
    expect((await loadLessonForPlayer("L1", db))?.scenario).toEqual({ brief: null, state: { status: null, turns: [], review: null } });
    expect(db.conversationSession.findUnique).not.toHaveBeenCalled();
  });
});
