// @vitest-environment node
import { describe, expect, it } from "vitest";
import { VALID_EXERCISES as E } from "./fixtures";
import { parseNotes, parseSummary, summaryText, wordOutcomes } from "./wrapUpText";

const summary = { version: 1 as const, wentWell: ["You used deadline."], keepWorking: ["goed -> went"] };

describe("stored summary and notes", () => {
  it("reads back what was stored", () => {
    expect(parseSummary(JSON.stringify(summary))).toEqual(summary);
    expect(parseNotes(JSON.stringify(["More questions."]))).toEqual(["More questions."]);
  });

  it.each([null, "", "plain text", "null", "[]", '{"version":1}', '{"version":1,"wentWell":[1],"keepWorking":[]}'])("summary %j counts as absent", (raw) => {
    expect(parseSummary(raw)).toBeNull();
  });

  it.each([null, "", "plain text", "{}", "[1]"])("notes %j count as none", (raw) => {
    expect(parseNotes(raw)).toEqual([]);
  });

  it("summaryText is one line for the next generation and leaves out empty parts", () => {
    expect(summaryText(summary)).toBe("Went well: You used deadline. Keep working on: goed -> went");
    expect(summaryText({ ...summary, wentWell: [] })).toBe("Keep working on: goed -> went");
  });
});

describe("wordOutcomes", () => {
  const vocab = [{ id: "v1", headword: "deadline" }, { id: "v2", headword: "fee" }];
  const translation = (isCorrect: boolean) => ({ content: E.TRANSLATION, result: { isCorrect, parts: [{ correct: isCorrect, given: "I met the deadline.", expected: "x" }] } });
  const essay = (given: string) => ({ content: E.OPEN_WRITING, result: { isCorrect: false, parts: [{ correct: false, given, expected: "" }] } });
  const first = (...args: [Parameters<typeof wordOutcomes>[1], unknown[]]) => wordOutcomes(vocab, ...args)[0].outcome;

  it("right in an exercise or credited in speech is good, never met is unused", () => {
    expect(wordOutcomes(vocab, [translation(true)], [])).toEqual([{ headword: "deadline", outcome: "good" }, { headword: "fee", outcome: "unused" }]);
    expect(first([], [{ vocabCredit: ["v1"] }])).toBe("good");
  });

  it("any wrong answer means again, also after a right one and after a credit from speech", () => {
    expect(first([translation(true), translation(false)], [])).toBe("again");
    expect(first([translation(false)], [{ vocabCredit: ["v1"] }])).toBe("again");
  });

  it("used in speech without a credit, or in a written text, is only used", () => {
    expect(first([], [{ usedWords: [{ id: "v1", headword: "deadline" }], vocabCredit: [] }])).toBe("used");
    expect(first([essay("I missed two deadlines.")], [])).toBe("used");
    expect(first([essay("I was late.")], [])).toBe("unused");
  });

  it("a written text counts only the word's own part of speech", () => {
    const even = [{ id: "v3", headword: "even", pos: "adverb" }];
    expect(wordOutcomes(even, [essay("Good evening to you.")], [])[0].outcome).toBe("unused");
    expect(wordOutcomes(even, [essay("I was even late.")], [])[0].outcome).toBe("used");
  });

  it("survives missing results and reviews", () => {
    expect(wordOutcomes(vocab, [{ content: E.TRANSLATION, result: null }], [null, {}]).map((w) => w.outcome)).toEqual(["unused", "unused"]);
  });
});
