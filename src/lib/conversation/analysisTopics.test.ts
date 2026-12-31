// @vitest-environment node
import { describe, it, expect, vi } from "vitest";

vi.mock("../db", () => ({ prisma: {} }));

import { loadAnalysisTopics } from "./analysisTopics";
import { makeFakeDb } from "./fakeConversationDb";

const topics = [
  { id: "b2", title: "Third Conditional", name: "RAW_B2", description: null, cefrLevel: "B2", sortOrder: 3 },
  { id: "b1", title: null, name: "RAW_B1", description: null, cefrLevel: "B1", sortOrder: 2 },
  { id: "a2", title: "Past Simple", name: "RAW_A2", description: null, cefrLevel: "A2", sortOrder: 1 },
  { id: "no", title: "Corpus label", name: "RAW_NO", description: null, cefrLevel: "A1", teachable: false, sortOrder: 0 },
];
const { db } = makeFakeDb({ grammarTopics: topics });
const ids = async (level: string, lessonTopicId: string | null) => (await loadAnalysisTopics(db, level, lessonTopicId)).map((t) => t.id);

describe("loadAnalysisTopics", () => {
  it("offers teachable topics up to the level, title falling back to name", async () => {
    expect(await loadAnalysisTopics(db, "B1+", null)).toEqual([
      { id: "a2", title: "Past Simple" },
      { id: "b1", title: "RAW_B1" },
    ]);
  });

  it("puts the lesson topic first, once, whatever its level or teachable flag", async () => {
    expect(await ids("B1", "b2")).toEqual(["b2", "a2", "b1"]);
    expect(await ids("B1", "no")).toEqual(["no", "a2", "b1"]);
    expect(await ids("B1", "a2")).toEqual(["a2", "b1"]);
  });

  it("offers only the lesson topic when the level is unreadable", async () => {
    expect(await ids("intermediate", "b2")).toEqual(["b2"]);
    expect(await ids("intermediate", null)).toEqual([]);
  });

  it("ignores a lesson topic that no longer exists", async () => {
    expect(await ids("A2", "gone")).toEqual(["a2"]);
  });
});
