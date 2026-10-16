// @vitest-environment node
import { describe, it, expect } from "vitest";
import { quickFixSchema, quickFixPrompt, QUICK_FIX_EXAMPLES, QUICK_FIX_LIMITS } from "./quickFix";

const ok = { original: "I goed", corrected: "I went", note: "Past simple of go" };

describe("quickFixSchema", () => {
  it("accepts null and a valid fix", () => {
    expect(quickFixSchema.safeParse({ fix: null }).success).toBe(true);
    expect(quickFixSchema.safeParse({ fix: ok }).success).toBe(true);
  });
  it("rejects a missing fix key", () => {
    expect(quickFixSchema.safeParse({}).success).toBe(false);
  });
  it("rejects empty strings", () => {
    for (const k of ["original", "corrected", "note"] as const) {
      expect(quickFixSchema.safeParse({ fix: { ...ok, [k]: "" } }).success).toBe(false);
    }
  });
  it("rejects a note over 12 words or 80 chars", () => {
    expect(quickFixSchema.safeParse({ fix: { ...ok, note: "a b c d e f g h i j k l m" } }).success).toBe(false);
    expect(quickFixSchema.safeParse({ fix: { ...ok, note: "x".repeat(81) } }).success).toBe(false);
    expect(quickFixSchema.safeParse({ fix: { ...ok, note: "a b c d e f g h i j k l" } }).success).toBe(true);
  });
  it("rejects over-long original/corrected", () => {
    expect(quickFixSchema.safeParse({ fix: { ...ok, original: "x".repeat(QUICK_FIX_LIMITS.text + 1) } }).success).toBe(false);
  });
});

describe("quickFixPrompt", () => {
  it("has the minimal-fix rules and no grammar-focus bias", () => {
    const sys = quickFixPrompt({ level: "B1", text: "I goed home" }).system ?? "";
    expect(sys).toContain("You check what a B1 English learner just said in a casual spoken conversation");
    expect(sys).not.toMatch(/focus/i);
    expect(sys).not.toMatch(/undefined/);
    expect(sys).toContain("Find at most ONE clear grammar or word-choice mistake - the one that matters most.");
    expect(sys).toContain("The fix is the SMALLEST change that makes the learner's own words correct");
    expect(sys).toContain("Never rewrite, never improve style, never switch to a more advanced tense.");
    expect(sys).toContain('Time words decide the tense: yesterday, last week, ago, in 2019 -> past simple ("I went"), never "have gone" or "had gone".');
    expect(sys).toContain("A sentence that is already correct in any tense is correct.");
    expect(sys).toContain(
      "IGNORE punctuation, capital letters, contractions, filler words (um, like, you know), informal spoken style and sound-alike spellings (there/their, to/too) - the text comes from speech recognition.",
    );
    expect(sys).toContain('If the message is correct, or you are not completely sure, answer {"fix":null}.');
    expect(sys).toContain(`"note" = the rule in at most ${QUICK_FIX_LIMITS.noteWords} simple words.`);
    expect(sys).toContain("Answer with ONE line of JSON only, exactly like the examples. No prose, no markdown.");
    expect(sys.split("\n")).toHaveLength(8);
  });

  it("sends 12 few-shot messages then the real learner text, each user turn ending with /no_think", () => {
    const a = quickFixPrompt({ level: "B1", text: "I goed home" });
    expect(a.maxTokens).toBe(160);
    expect(a.messages).toHaveLength(13);
    QUICK_FIX_EXAMPLES.forEach(([said, json], i) => {
      expect(a.messages[i * 2]).toEqual({ role: "user", content: `Learner said:\n${said}\n/no_think` });
      expect(a.messages[i * 2 + 1]).toEqual({ role: "assistant", content: json });
    });
    expect(a.messages[12]).toEqual({ role: "user", content: "Learner said:\nI goed home\n/no_think" });
  });

  it("has six one-line examples, each valid against quickFixSchema", () => {
    expect(QUICK_FIX_EXAMPLES).toHaveLength(6);
    for (const [, json] of QUICK_FIX_EXAMPLES) {
      expect(json).not.toContain("\n");
      expect(quickFixSchema.safeParse(JSON.parse(json)).success).toBe(true);
    }
    expect(QUICK_FIX_EXAMPLES.filter(([, j]) => j === '{"fix":null}')).toHaveLength(3);
    expect(QUICK_FIX_EXAMPLES[0]).toEqual([
      "yesterday I have went to the office",
      '{"fix":{"original":"yesterday I have went","corrected":"yesterday I went","note":"With yesterday use past simple: went"}}',
    ]);
    expect(QUICK_FIX_EXAMPLES[5][0]).toBe("yeah I'm gonna try it next week I guess");
  });
});
