// @vitest-environment node
import { describe, expect, it } from "vitest";
import { usedTargetWords, usesHeadword, withoutLowerHomographs } from "./usedWords";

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
    ["part-time", "I work part time", true],
    ["part time", "a part-time job", true],
    ["look up", "Look. Up there!", false],
    ["caf\u00e9", "two caf\u00e9s", true],
    ["IT", "I like it", false],
    ["IT", "I work in IT.", true],
    ["May", "you may go", false],
  ])("%s in %s -> %s", (headword, text, ok) => expect(usesHeadword(headword, text)).toBe(ok));

  // real dataset entries whose loose forms are other words
  it.each([
    ["even", "adjective", "this evening", false],
    ["hatch", "noun", "the eggs are hatching", false],
    ["tight", "adverb", "she wears tights", false],
    ["report", "noun", "two reports", true],
    ["report", "noun", "I reported it", false],
    ["report", "verb", "I reported it", true],
    ["look up", "verb", "he looks up words", true],
    ["car park", "noun", "two car parks", true],
    ["car park", "noun", "two cars park", false],
    ["quickly", "adverb", "come quickly", true],
  ])("%s/%s in %s -> %s", (headword, pos, text, ok) => expect(usesHeadword(headword, text, pos)).toBe(ok));
});

describe("usedTargetWords", () => {
  it("returns each used word once, in target order", () => {
    const vocab = ["deadline", "colleague", "report"].map((headword, i) => ({ id: `v${i}`, headword, pos: "noun", cefrLevel: "B1" }));
    expect(usedTargetWords(vocab, ["my reports", "a deadline and a report"])).toEqual([vocab[0], vocab[2]]);
  });
});

describe("withoutLowerHomographs", () => {
  const word = (id: string, headword: string, pos: string, cefrLevel: string) => ({ id, headword, pos, cefrLevel });
  it("drops a word that is also a lower-level word of another part of speech", () => {
    const will = word("n", "will", "noun", "B2");
    const deadline = word("d", "deadline", "noun", "B1");
    expect(withoutLowerHomographs([will, deadline], [will, deadline, word("m", "will", "modal auxiliary", "A1")])).toEqual([deadline]);
  });
  it("keeps the lower-level word itself and words sharing a level", () => {
    const noun = word("n", "report", "noun", "A2");
    const verb = word("v", "report", "verb", "A2");
    expect(withoutLowerHomographs([noun], [noun, verb, word("x", "report", "adjective", "B2")])).toEqual([noun]);
  });
});
