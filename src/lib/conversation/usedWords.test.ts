// @vitest-environment node
import { describe, expect, it } from "vitest";
import { usedTargetWords, usesHeadword } from "./usedWords";

describe("usesHeadword", () => {
  it.each([
    ["car", "two cars", true],
    ["car", "be careful", false],
    ["car", "nobody cared", false],
    ["make", "making coffee", true],
    ["study", "I studied", true],
    ["study", "she studies", true],
    ["plan", "we planned it", true],
    ["visit", "I visited them", true],
    ["watch", "he watches films", true],
    ["deadline", "The DEADLINE's close", true],
    ["deadline", "the deadline\u2019s close", true],
    ["look up", "I looked up the word", true],
    ["look up", "look it up", false],
    ["colour/color", "nice color", true],
    ["go", "good", false],
    ["go", "I go home", true],
    ["", "anything", false],
  ])("%s in %s -> %s", (headword, text, ok) => expect(usesHeadword(headword, text)).toBe(ok));
});

describe("usedTargetWords", () => {
  it("returns each used word once, in target order", () => {
    const vocab = [{ id: "v1", headword: "deadline" }, { id: "v2", headword: "colleague" }, { id: "v3", headword: "report" }];
    expect(usedTargetWords(vocab, ["my reports", "a deadline and a report"])).toEqual([vocab[0], vocab[2]]);
  });
});
