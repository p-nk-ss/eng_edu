// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("../db", () => ({ prisma: {} }));

import { makeFakeDb, type FakeErrorRecord } from "../conversation/fakeConversationDb";
import { logMistake, type Mistake } from "./logMistake";

const NOW = new Date("2026-12-31T10:00:00.000Z");
const at = (days: number) => new Date(NOW.getTime() + days * 86_400_000);
const mistake: Mistake = { lessonId: "L2", grammarTopicId: "g1", category: "Past Simple", source: "CONVERSATION", example: "I goed -> I went" };
const row = (over: Partial<FakeErrorRecord> = {}): FakeErrorRecord => ({
  id: "e0", lessonId: "L1", grammarTopicId: "g1", category: "Past Simple", description: "- a -> b", source: "EXERCISE", status: "REVIEWING",
  correctStreak: 2, nextReviewAt: at(6), createdAt: at(-10), masteredAt: null, ...over,
});
async function log(rows: FakeErrorRecord[], over: Partial<Mistake> = {}) {
  const fake = makeFakeDb({ errorRecords: rows });
  const out = await logMistake(fake.db, { ...mistake, ...over }, NOW);
  return { out, rows: fake.state.errorRecords };
}

describe("logMistake", () => {
  it("creates a record due in a day when nothing matches", async () => {
    const { out, rows } = await log([]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ lessonId: "L2", grammarTopicId: "g1", category: "Past Simple", source: "CONVERSATION", status: "NEW", description: "- I goed -> I went", nextReviewAt: at(1) });
    expect(out).toEqual({ id: rows[0].id, added: true });
  });

  it("adds the example to an open record of the same topic from an earlier lesson: streak lost, back in a day", async () => {
    const { out, rows } = await log([row()]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ lessonId: "L1", status: "REVIEWING", correctStreak: 0, nextReviewAt: at(1), description: "- a -> b\n- I goed -> I went" });
    expect(out).toEqual({ id: "e0", added: false });
  });

  it("never postpones a record that is due sooner", async () => {
    expect((await log([row({ status: "NEW", correctStreak: 0, nextReviewAt: at(-3) })])).rows[0]).toMatchObject({ status: "NEW", nextReviewAt: at(-3) });
  });

  it("of several open records takes the one due first", async () => {
    const { out } = await log([row(), row({ id: "e1", nextReviewAt: at(2) })]);
    expect(out.id).toBe("e1");
  });

  it("matches the topic, whatever the record's category says", async () => {
    expect((await log([row({ category: "Old topic title" })])).out).toEqual({ id: "e0", added: false });
  });

  it("the same word joins its record; another word, topic or a catch-all category does not", async () => {
    const word = { grammarTopicId: null, category: "vocab: deadline" };
    expect((await log([row(word)], word)).out.added).toBe(false);
    expect((await log([row(word)], { ...word, category: "vocab: fee" })).out.added).toBe(true);
    expect((await log([row({ grammarTopicId: "g2" })])).out.added).toBe(true);
    for (const category of ["general", "listening/spelling", "writing: tense"]) {
      const loose = { grammarTopicId: null, category };
      expect((await log([row(loose)], loose)).out.added).toBe(true);
    }
  });

  it("a mastered record of an earlier lesson stays mastered; a new one is created", async () => {
    const { out, rows } = await log([row({ status: "MASTERED", correctStreak: 3, masteredAt: at(-1) })]);
    expect(out.added).toBe(true);
    expect(rows[0]).toMatchObject({ status: "MASTERED", description: "- a -> b" });
  });

  it("a record of the same lesson comes first and keeps its schedule", async () => {
    const { out, rows } = await log([row({ nextReviewAt: at(-1) }), row({ id: "e1", lessonId: "L2", correctStreak: 1 })]);
    expect(out).toEqual({ id: "e1", added: false });
    expect(rows[1]).toMatchObject({ correctStreak: 1, nextReviewAt: at(6) });
  });

  it("a mastered record of the same lesson goes back to review", async () => {
    const { rows } = await log([row({ lessonId: "L2", status: "MASTERED", correctStreak: 3, masteredAt: at(-1) })]);
    expect(rows[0]).toMatchObject({ status: "REVIEWING", correctStreak: 0, masteredAt: null, nextReviewAt: at(1) });
  });
});
