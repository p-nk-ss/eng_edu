// @vitest-environment node
import { describe, expect, it } from "vitest";
import { lessonSummaryPrompt, lessonSummarySchema, SUMMARY_LIMITS, type LessonFacts } from "./lessonSummary";

const facts: LessonFacts = {
  level: "B1", theme: "Work & careers", grammar: "Past Simple",
  exercises: [{ type: "mcq", section: "written", correct: false, mistake: "goed -> went" }],
  conversations: [{ kind: "role-play", goal: { text: "Get a refund.", outcome: "partly", note: "Only half." }, mistakes: ["I goed -> I went (major)"], praise: ["I would rather wait"] }],
  words: [{ headword: "deadline", outcome: "good" }],
};
const good = { wentWell: ["You used deadline."], keepWorking: ["Past Simple: goed -> went"], notes: ["More questions."] };

describe("lessonSummaryPrompt", () => {
  it("sends the facts as JSON", () => {
    const { messages } = lessonSummaryPrompt(facts);
    expect(messages).toHaveLength(1);
    expect(JSON.parse(messages[0].content.slice(messages[0].content.indexOf("{")))).toEqual(facts);
  });

  it("states the limits, forbids inventions and another theme or grammar", () => {
    const { system } = lessonSummaryPrompt(facts);
    expect(system).toContain(`at most ${SUMMARY_LIMITS.wentWell}`);
    expect(system).toContain(`at most ${SUMMARY_LIMITS.keepWorking}`);
    expect(system).toContain(`1-${SUMMARY_LIMITS.notes}`);
    expect(system).toMatch(/only the facts/i);
    expect(system).toMatch(/never name another theme or grammar topic/i);
    expect(system).toMatch(/ONLY a JSON object/);
    expect(system).not.toMatch(/where they /); // the learner reads the notes too
  });
});

describe("lessonSummarySchema", () => {
  it("accepts a normal answer and empty lists, but wants at least one note", () => {
    expect(lessonSummarySchema.parse(good)).toEqual(good);
    expect(lessonSummarySchema.safeParse({ ...good, wentWell: [], keepWorking: [] }).success).toBe(true);
    expect(lessonSummarySchema.safeParse({ ...good, notes: [] }).success).toBe(false);
  });

  it("rejects too many items, blank and too long ones", () => {
    expect(lessonSummarySchema.safeParse({ ...good, notes: ["a", "b", "c", "d"] }).success).toBe(false);
    expect(lessonSummarySchema.safeParse({ ...good, wentWell: ["  "] }).success).toBe(false);
    expect(lessonSummarySchema.safeParse({ ...good, wentWell: ["x".repeat(SUMMARY_LIMITS.text + 1)] }).success).toBe(false);
  });
});
