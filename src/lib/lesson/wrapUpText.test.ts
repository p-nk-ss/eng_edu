// @vitest-environment node
import { describe, expect, it } from "vitest";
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
  const credit = (id: string, correct: boolean) => ({ vocabCredit: [{ id, correct }] });

  it("credited in an exercise or in speech is good, a wrong answer means again, the rest is unused", () => {
    expect(wordOutcomes(vocab, [credit("v1", true)], [])).toEqual([{ headword: "deadline", outcome: "good" }, { headword: "fee", outcome: "unused" }]);
    expect(wordOutcomes(vocab, [credit("v2", false)], [{ vocabCredit: ["v1"] }]).map((w) => w.outcome)).toEqual(["good", "again"]);
  });

  it("a wrong answer beats a credit from speech; a word used only next to a mistake is again", () => {
    expect(wordOutcomes(vocab, [credit("v1", false)], [{ vocabCredit: ["v1"] }])[0].outcome).toBe("again");
    expect(wordOutcomes(vocab, [], [{ usedWords: [{ id: "v1", headword: "deadline" }], vocabCredit: [] }])[0].outcome).toBe("again");
  });

  it("survives missing results and reviews", () => {
    expect(wordOutcomes(vocab, [null], [null, {}]).map((w) => w.outcome)).toEqual(["unused", "unused"]);
  });
});
