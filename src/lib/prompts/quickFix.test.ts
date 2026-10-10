// @vitest-environment node
import { describe, it, expect } from "vitest";
import { quickFixSchema, quickFixPrompt, QUICK_FIX_LIMITS } from "./quickFix";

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
  it("builds the rules, the learner text and /no_think", () => {
    const a = quickFixPrompt({ level: "B1", text: "I goed home", grammarFocus: null });
    const sys = a.system ?? "";
    for (const w of ["style", "punctuation", "capitalisation", "contractions", "filler", "informal"]) expect(sys).toContain(w);
    expect(sys).toContain("at most one");
    expect(sys).toContain("JSON");
    expect(sys).toContain("B1");
    expect(sys).not.toContain("null focus");
    expect(sys).not.toMatch(/focus[^\n]*null/);
    expect(a.messages).toHaveLength(1);
    expect(a.messages[0].role).toBe("user");
    expect(a.messages[0].content).toContain("I goed home");
    expect(a.maxTokens).toBe(120);
    expect(a.messages[0].content.trimEnd().endsWith("/no_think")).toBe(true);
  });
  it("has a concrete example, an unsure rule and a speech-recognition note", () => {
    const sys = quickFixPrompt({ level: "B1", text: "x", grammarFocus: null }).system ?? "";
    expect(sys).toContain('{"fix":{"original":"I goed","corrected":"I went","note":"Past simple of go is went"}}');
    expect(sys).not.toContain('"..."');
    expect(sys).toContain('If you are not sure it is a mistake, return {"fix":null}.');
    expect(sys).toContain("speech recognition");
  });
  it("mentions the grammar focus only when given", () => {
    expect(quickFixPrompt({ level: "B1", text: "x", grammarFocus: "Present perfect" }).system).toContain("Present perfect");
    expect(quickFixPrompt({ level: "B1", text: "x", grammarFocus: null }).system).not.toMatch(/undefined|focus/i);
  });
});
