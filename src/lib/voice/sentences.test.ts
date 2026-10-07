// @vitest-environment node
import { describe, expect, it } from "vitest";
import { MAX_TTS_CHARS, createSentenceSplitter, splitForTts } from "./sentences";

describe("createSentenceSplitter", () => {
  it("emits complete sentences as they arrive and the rest on flush", () => {
    const s = createSentenceSplitter();
    expect(s.push("Hello there, my friend. How are")).toEqual(["Hello there, my friend."]);
    expect(s.push(" you doing today? Fine")).toEqual(["How are you doing today?"]);
    expect(s.flush()).toEqual(["Fine"]);
  });

  it("holds a piece shorter than 20 chars and joins it with the next", () => {
    const s = createSentenceSplitter();
    expect(s.push("Hello there, my friend. How are")).toEqual(["Hello there, my friend."]);
    expect(s.push(" you today? Fine")).toEqual([]);
    expect(s.flush()).toEqual(["How are you today? Fine"]);
  });

  it("does not split after abbreviations", () => {
    const cases: Array<[string, string]> = [
      ["I met Mr. Smith yesterday at the cafe. He was nice to everyone.", "Mr. Smith"],
      ["We like fruit, e.g. apples and pears, a lot. It is healthy for us.", "e.g. apples"],
      ["We like fruit, i.e. apples and pears, a lot. It is healthy for us.", "i.e. apples"],
      ["We bought milk, eggs, etc. and went home soon. It was a long day.", "etc. and"],
      ["I saw Dr. Brown at the clinic today. She was very kind to me.", "Dr. Brown"],
      ["It was cats vs. dogs all evening long. Nobody won in the end.", "vs. dogs"],
    ];
    for (const [text, fragment] of cases) {
      const out = splitForTts(text);
      expect(out).toHaveLength(2);
      expect(out[0]).toContain(fragment);
    }
  });

  it("does not split an abbreviation or decimal across chunks", () => {
    const s = createSentenceSplitter();
    expect(s.push("I met Mr")).toEqual([]);
    expect(s.push(". Smith at 3")).toEqual([]);
    expect(s.push(".5 km from the station. Okay then, see you.")).toEqual([
      "I met Mr. Smith at 3.5 km from the station.",
    ]);
    expect(s.flush()).toEqual(["Okay then, see you."]);
  });

  it("splits after a closing quote only when the sentence is complete", () => {
    const s = createSentenceSplitter();
    expect(s.push('She said "Great idea!" and left the room quickly.')).toEqual([]);
    expect(s.push(" Then it was quiet.")).toEqual(['She said "Great idea!" and left the room quickly.']);
    expect(s.flush()).toEqual(["Then it was quiet."]);
    const t = createSentenceSplitter({ minChars: 5 });
    expect(t.push('He shouted "Stop right there!" Everyone froze.')).toEqual([
      'He shouted "Stop right there!"',
    ]);
  });

  it("merges short pieces into the next one", () => {
    expect(
      splitForTts("Oh! That sounds like a lot of fun. Tell me more about it, please.", { minChars: 20 }),
    ).toEqual(["Oh! That sounds like a lot of fun.", "Tell me more about it, please."]);
  });

  it("cuts a long sentence at a comma or space within the limit without losing text", () => {
    const sentence =
      Array.from({ length: 70 }, (_, i) => `word${i},`).join(" ").replace(/,$/, ".");
    expect(sentence.length).toBeGreaterThan(MAX_TTS_CHARS);
    const out = splitForTts(sentence);
    expect(out.length).toBeGreaterThan(1);
    for (const piece of out) expect(piece.length).toBeLessThanOrEqual(MAX_TTS_CHARS);
    expect(out[0].endsWith(",")).toBe(true);
    expect(out.join(" ").replace(/\s+/g, " ")).toBe(sentence);
  });

  it("hard-cuts text with no spaces at the limit", () => {
    const out = splitForTts("a".repeat(MAX_TTS_CHARS * 2 + 10));
    for (const piece of out) expect(piece.length).toBeLessThanOrEqual(MAX_TTS_CHARS);
    expect(out.join("")).toBe("a".repeat(MAX_TTS_CHARS * 2 + 10));
  });

  it("returns nothing for empty input and on a second flush", () => {
    expect(splitForTts("")).toEqual([]);
    expect(splitForTts("   \n ")).toEqual([]);
    const s = createSentenceSplitter();
    s.push("Just one thing");
    expect(s.flush()).toEqual(["Just one thing"]);
    expect(s.flush()).toEqual([]);
  });
});
