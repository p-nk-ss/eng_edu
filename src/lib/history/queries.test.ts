// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("../db", () => ({ prisma: {} }));

import { VALID_EXERCISES as E } from "../lesson/fixtures";
import { listHistory, PAGE_SIZE, type HistoryDb } from "./queries";

const NOW = new Date(2026, 11, 31, 12);
const scenario = { title: "Refund", role: "You are a guest.", goal: "Get it.", opening: "Hi" };
const answered = (isCorrect: boolean) => ({ content: E.MULTIPLE_CHOICE, answeredAt: NOW, isCorrect });
const open = { content: E.MULTIPLE_CHOICE, answeredAt: null, isCorrect: null };
const lesson = (over: object = {}) => ({
  id: "L1", date: new Date(2026, 11, 30), status: "COMPLETED", theme: "work", summary: null as string | null,
  plan: { sections: { scenario }, meta: { grammarTopicId: "g1" } },
  exercises: [answered(true), answered(false)], conversations: [] as object[], ...over,
});

function fakeDb(rows: unknown[], count = rows.length) {
  const findMany = vi.fn(async (_args: unknown) => rows);
  const db = {
    lesson: { findMany, count: vi.fn(async () => count) },
    grammarTopic: { findMany: vi.fn(async () => [{ id: "g1", title: null, name: "PAST PERFECT" }]) },
  };
  return { db: db as unknown as HistoryDb, findMany };
}
const one = async (over: object) => (await listHistory(1, NOW, fakeDb([lesson(over)]).db)).lessons[0];

describe("listHistory", () => {
  it("gives date, theme, grammar, score and summary of a finished lesson", async () => {
    const summary = { version: 1, wentWell: ["Good."], keepWorking: ["goed -> went"] };
    expect(await one({ summary: JSON.stringify(summary) })).toEqual({
      id: "L1", date: "30 Dec", theme: "Work & careers", grammar: "PAST PERFECT", correct: 1, total: 2, left: 0,
      state: "done", summary, rolePlay: "not played",
    });
  });

  it("says what is still open", async () => {
    expect(await one({ status: "IN_PROGRESS", exercises: [answered(true), open] })).toMatchObject({ state: "exercises", left: 1, correct: 1, total: 2 });
    expect(await one({ status: "IN_PROGRESS" })).toMatchObject({ state: "unfinished", left: 0 });
    expect(await one({ summary: "old text" })).toMatchObject({ state: "no-summary", summary: null });
  });

  it.each([
    [{ status: "ANALYZED", review: { goal: { outcome: "reached" } } }, "goal reached"],
    [{ status: "ANALYZED", review: { goal: { outcome: "partly" } } }, "goal partly reached"],
    [{ status: "ANALYZED", review: { goal: { outcome: "missed" } } }, "goal not reached"],
    [{ status: "ANALYZED", review: { goal: null } }, "played"],
    [{ status: "SKIPPED", review: null }, "skipped"],
    [{ status: "ACTIVE", review: null }, "left in the middle"],
    [{ status: "UNAVAILABLE", review: null }, "left in the middle"],
  ])("role-play %j -> %s", async (session, text) => {
    expect((await one({ conversations: [session] })).rolePlay).toBe(text);
  });

  it("no role-play in the plan or exercises still open: nothing about it", async () => {
    expect((await one({ plan: {} })).rolePlay).toBeNull();
    expect((await one({ status: "IN_PROGRESS", exercises: [open] })).rolePlay).toBeNull();
  });

  it("survives an empty plan and an unreadable exercise; another year is shown in the date", async () => {
    expect(await one({ plan: null, theme: "gone", date: new Date(2025, 0, 5), exercises: [answered(true), { ...open, content: { type: "??" } }] })).toMatchObject({
      date: "5 Jan 2025", theme: null, grammar: null, correct: 1, total: 1, left: 0,
    });
  });

  it("reads only started lessons, newest first, page by page", async () => {
    const f = fakeDb([lesson()], PAGE_SIZE + 1);
    expect(await listHistory(2, NOW, f.db)).toMatchObject({ page: 2, pages: 2 });
    expect(f.findMany.mock.calls[0][0]).toMatchObject({
      where: { status: { in: ["IN_PROGRESS", "COMPLETED"] } }, orderBy: [{ date: "desc" }, { id: "desc" }], skip: PAGE_SIZE, take: PAGE_SIZE,
      select: { conversations: { where: { mode: "SCENARIO" } } }, // the warm-up is not the role-play
    });
  });

  it.each([0, -1, 1.5, NaN, 99])("page %d falls back to the first", async (page) => {
    const f = fakeDb([lesson()]);
    expect(await listHistory(page, NOW, f.db)).toMatchObject({ page: 1, pages: 1 });
    expect(f.findMany.mock.calls[0][0]).toMatchObject({ skip: 0 });
  });

  it("no lessons", async () => {
    expect(await listHistory(1, NOW, fakeDb([]).db)).toEqual({ lessons: [], page: 1, pages: 1 });
  });
});
