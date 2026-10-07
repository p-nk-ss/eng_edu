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
  it("keeps an ellipsis followed by a lower-case word inside the sentence", () => {
    expect(splitForTts("I was thinking about it for a long time... maybe tomorrow. Then we can go.")).toEqual([
      "I was thinking about it for a long time... maybe tomorrow.",
      "Then we can go.",
    ]);
    const s = createSentenceSplitter();
    expect(s.push("I was thinking about it for a long time... ")).toEqual([]);
    expect(s.push("maybe tomorrow. Then we can go.")).toEqual([
      "I was thinking about it for a long time... maybe tomorrow.",
    ]);
    expect(s.flush()).toEqual(["Then we can go."]);
  });

  it("splits after an ellipsis followed by a capital letter", () => {
    expect(splitForTts("I was thinking about it for a long time... Maybe tomorrow works for you.")).toEqual([
      "I was thinking about it for a long time...",
      "Maybe tomorrow works for you.",
    ]);
  });

  it("caps an unterminated sentence while streaming", () => {
    const sentence = Array.from({ length: 100 }, (_, i) => `word${i},`).join(" ").replace(/,$/, ".");
    expect(sentence.length).toBeGreaterThan(600);
    const s = createSentenceSplitter();
    const out: string[] = [];
    let firstBeforeFlush = false;
    for (let i = 0; i < sentence.length; i += 10) {
      out.push(...s.push(sentence.slice(i, i + 10)));
    }
    firstBeforeFlush = out.length > 0;
    out.push(...s.flush());
    expect(firstBeforeFlush).toBe(true);
    for (const piece of out) expect(piece.length).toBeLessThanOrEqual(MAX_TTS_CHARS);
    expect(out.join(" ").replace(/\s+/g, " ")).toBe(sentence);
  });

  it("does not cut inside a surrogate pair on a hard cut", () => {
    const text = "a".repeat(MAX_TTS_CHARS - 1) + "\u{1F600}" + "b".repeat(20);
    const out = splitForTts(text);
    expect(out.join("")).toBe(text);
    for (const piece of out) expect(piece).not.toMatch(/[\ud800-\udbff]$/);
  });

  it("handles chunk-edge cases", () => {
    const a = createSentenceSplitter();
    expect(a.push("We like fruit, e.g")).toEqual([]);
    expect(a.push(". apples and pears a lot. Yes indeed.")).toEqual(["We like fruit, e.g. apples and pears a lot."]);

    const b = createSentenceSplitter();
    expect(b.push("Do you really want to go there?")).toEqual([]);
    expect(b.push(" Yes I do, let us go now.")).toEqual(["Do you really want to go there?"]);

    const c = createSentenceSplitter();
    expect(c.push('He shouted "Stop right there!')).toEqual([]);
    expect(c.push('" Everyone froze.')).toEqual(['He shouted "Stop right there!"']);

    const d = createSentenceSplitter();
    expect(d.push("I met MR. Smith at the big cafe. He was nice.")).toEqual(["I met MR. Smith at the big cafe."]);

    expect(splitForTts("He was the last comer. She was the first. Then they left together.", { minChars: 5 })).toEqual([
      "He was the last comer.",
      "She was the first.",
      "Then they left together.",
    ]);
  });
  it("loses no characters when streamed pieces start with the letter s", () => {
    const text = Array.from({ length: 250 }, () => "so").join(" ");
    const s = createSentenceSplitter();
    const out: string[] = [];
    for (let i = 0; i < text.length; i += 10) out.push(...s.push(text.slice(i, i + 10)));
    out.push(...s.flush());
    expect(out.length).toBeGreaterThan(1);
    for (const piece of out) expect(piece.length).toBeLessThanOrEqual(MAX_TTS_CHARS);
    expect(out.join(" ").replace(/\s+/g, " ")).toBe(text);
    expect(out.join("").replace(/\s/g, "")).toBe(text.replace(/\s/g, ""));
  });

  it("loses no characters when one push starts with s and overflows", () => {
    const text = "saaaaaaaaaa " + "b".repeat(600);
    const s = createSentenceSplitter();
    const out = [...s.push(text), ...s.flush()];
    for (const piece of out) expect(piece.length).toBeLessThanOrEqual(MAX_TTS_CHARS);
    expect(out.join("").replace(/\s/g, "")).toBe(text.replace(/\s/g, ""));
    expect(out[0].startsWith("saaaaaaaaaa")).toBe(true);
  });

  it("streams whitespace-fallback and hard cuts without loss", () => {
    const spaced = Array.from({ length: 150 }, (_, i) => `w${i}`).join(" ");
    const hard = "x".repeat(1300);
    for (const text of [spaced, hard]) {
      const s = createSentenceSplitter();
      const out: string[] = [];
      for (let i = 0; i < text.length; i += 37) out.push(...s.push(text.slice(i, i + 37)));
      expect(out.length).toBeGreaterThan(0);
      out.push(...s.flush());
      for (const piece of out) expect(piece.length).toBeLessThanOrEqual(MAX_TTS_CHARS);
      expect(out.join("").replace(/\s/g, "")).toBe(text.replace(/\s/g, ""));
    }
  });
});
