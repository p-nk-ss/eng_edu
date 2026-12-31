// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../db", () => ({ prisma: {} }));

import { loadDueTarget } from "./dueTarget";
import { makeFakeDb, type FakeErrorRecord } from "./fakeConversationDb";

const NOW = new Date(2026, 11, 31, 10, 0); // local time, like the due rule
const at = (day: number, hour = 9) => new Date(2026, 11, day, hour);
const error = (id: string, grammarTopicId: string | null, nextReviewAt: Date, over: Partial<FakeErrorRecord> = {}): FakeErrorRecord => ({
  id, lessonId: "L0", grammarTopicId, category: "x", description: "", source: "EXERCISE", status: "REVIEWING",
  correctStreak: 0, nextReviewAt, createdAt: at(1), masteredAt: null, ...over,
});
const grammarTopics = [
  { id: "g1", title: "Present Perfect", name: "RAW_1", description: null },
  { id: "g2", title: "Past Simple", name: "RAW_2", description: null },
  { id: "g3", title: null, name: "RAW_3", description: null },
];
const target = (...errorRecords: FakeErrorRecord[]) => loadDueTarget(makeFakeDb({ grammarTopics, errorRecords }).db, "g1", NOW);

afterEach(() => vi.restoreAllMocks());

describe("loadDueTarget", () => {
  it("picks the most overdue open mistake on another grammar topic", async () => {
    expect(
      await target(
        error("a", "g1", at(1)), // the lesson's own topic
        error("b", null, at(2)), // vocabulary / general
        error("c", "g3", at(5), { status: "MASTERED" }),
        error("d", "g3", at(12)),
        error("e", "g2", at(10)),
      ),
    ).toEqual({ title: "Past Simple" });
  });

  it("breaks ties by createdAt, then id", async () => {
    expect(await target(error("a", "g3", at(5), { createdAt: at(3) }), error("b", "g2", at(5), { createdAt: at(2) }))).toEqual({ title: "Past Simple" });
    expect(await target(error("b", "g3", at(5)), error("a", "g2", at(5)))).toEqual({ title: "Past Simple" });
  });

  it("due later today counts, tomorrow does not", async () => {
    expect(await target(error("a", "g2", at(31, 23)))).toEqual({ title: "Past Simple" });
    expect(await target(error("a", "g2", new Date(2027, 0, 1, 0, 0)))).toBeNull();
  });

  it("uses the raw name when the topic has no title", async () => {
    expect(await target(error("a", "g3", at(5)))).toEqual({ title: "RAW_3" });
  });

  it("works for a lesson without a grammar topic", async () => {
    const { db } = makeFakeDb({ grammarTopics, errorRecords: [error("a", "g1", at(5))] });
    expect(await loadDueTarget(db, null, NOW)).toEqual({ title: "Present Perfect" });
  });

  it("asks the database for that order and never for a mistake without a topic", async () => {
    const { db } = makeFakeDb();
    const find = vi.spyOn(db.errorRecord, "findFirst");
    await loadDueTarget(db, "g1", NOW);
    expect(find.mock.calls[0][0]).toMatchObject({
      where: { status: { not: "MASTERED" }, grammarTopicId: { not: null, notIn: ["g1"] } },
      orderBy: [{ nextReviewAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });
  });

  it("returns null when the query fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { db } = makeFakeDb();
    vi.spyOn(db.errorRecord, "findFirst").mockRejectedValue(new Error("db down") as never);
    expect(await loadDueTarget(db, "g1", NOW)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
