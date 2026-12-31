// @vitest-environment node
import { describe, expect, it } from "vitest";
import { usedTargetWords, usesHeadword, withoutEasierReadings, spellingsToCheck } from "./usedWords";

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
  it.each([
    "What does deadline mean?", "I don't know the word deadline.", "What is a deadline?", "what's the meaning of deadline",
    "Sorry, what is a deadline?", "Can you explain deadline?", "Deadline? What is it?", "What does it mean? Deadline?",
    "I don't understand deadline", "sorry what is a deadline I don't know it", "I don\u2019t know what a deadline is", "what's deadline",
    "What do you mean by deadline?", "Deadline what does it mean?", "What does the deadline mean?", "What does this deadline mean?",
    "What does it mean deadline?", "What is it deadline?", "what does mean deadline", "What means deadline?",
    "Can you tell me what deadline means?", "Can you tell me what a deadline is?", "Could you explain what a deadline is?",
    "I'm not sure what deadline means", "I forgot what deadline means", "How do you say deadline?", "Sorry, deadline?", "A deadline?",
  ])(
    "asking about a word is not using it: %s",
    (text) => expect(usedTargetWords([{ id: "v", headword: "deadline", pos: "noun", cefrLevel: "B1" }], [text])).toEqual([]),
  );
  it.each(["What is the deadline for this?", "what do you mean I think the deadline is on Friday", "What is your deadline?", "I don't know the deadline yet", "I forgot what the deadline is", "And the deadline?", "What do deadlines do to people?"])(
    "a real use inside a question counts: %s",
    (text) => expect(usedTargetWords([{ id: "v", headword: "deadline", pos: "noun", cefrLevel: "B1" }], [text])).toHaveLength(1),
  );
  it("a normal sentence next to such a question still counts", () => {
    const v = { id: "v", headword: "deadline", pos: "noun", cefrLevel: "B1" };
    expect(usedTargetWords([v], ["What is it? My deadline is Friday."])).toEqual([v]);
  });


  it("returns each used word once, in target order", () => {
    const vocab = ["deadline", "colleague", "report"].map((headword, i) => ({ id: `v${i}`, headword, pos: "noun", cefrLevel: "B1" }));
    expect(usedTargetWords(vocab, ["my reports", "a deadline and a report"])).toEqual([vocab[0], vocab[2]]);
  });
});

describe("withoutEasierReadings", () => {
  const word = (id: string, headword: string, pos: string, cefrLevel: string) => ({ id, headword, pos, cefrLevel });
  it("drops a word that is also a lower-level word of another part of speech", () => {
    const will = word("n", "will", "noun", "B2");
    const deadline = word("d", "deadline", "noun", "B1");
    expect(withoutEasierReadings([will, deadline], [will, deadline, word("m", "will", "modal auxiliary", "A1")])).toEqual([deadline]);
  });
  it("keeps the lower-level word itself and words sharing a level", () => {
    const noun = word("n", "report", "noun", "A2");
    const verb = word("v", "report", "verb", "A2");
    expect(withoutEasierReadings([noun], [noun, verb, word("x", "report", "adjective", "B2")])).toEqual([noun]);
  });
});

describe("words that are forms of easier words", () => {
  const word = (headword: string, pos: string, cefrLevel: string) => ({ id: `${headword}-${pos}`, headword, pos, cefrLevel });
  it.each([
    [word("found", "verb", "B2"), word("find", "verb", "A1")],
    [word("working", "adjective", "B1"), word("work", "verb", "A1")],
    [word("moving", "adjective", "B2"), word("move", "verb", "A1")],
    [word("means", "noun", "B2"), word("mean", "verb", "A1")],
    [word("times", "preposition", "B2"), word("time", "noun", "A1")],
    [word("known", "adjective", "B2"), word("know", "verb", "A1")],
    [word("planning", "noun", "B1"), word("plan", "verb", "A2")],
    [word("worried", "adjective", "B1"), word("worry", "verb", "A2")],
  ])("$headword is dropped", (target, easier) => {
    expect(spellingsToCheck([target])).toEqual(expect.arrayContaining([target.headword, easier.headword]));
    expect(withoutEasierReadings([target], [target, easier])).toEqual([]);
  });
  it("keeps a word whose base is not easier or cannot take that form", () => {
    const evening = word("evening", "noun", "B1");
    expect(withoutEasierReadings([evening], [evening, word("even", "adverb", "A1")])).toEqual([evening]);
    const meeting = word("meeting", "noun", "A2");
    expect(withoutEasierReadings([meeting], [meeting, word("meet", "verb", "B1")])).toEqual([meeting]);
  });
});
