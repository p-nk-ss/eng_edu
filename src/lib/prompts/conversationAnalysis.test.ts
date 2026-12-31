// @vitest-environment node
import { describe, it, expect } from "vitest";
import { ANALYSIS_LIMITS as L, conversationAnalysisPrompt, conversationAnalysisSchema, type AnalysisInput } from "./conversationAnalysis";

const turns: AnalysisInput["turns"] = [
  { id: "t1", role: "partner", text: "What did you do yesterday?" },
  { id: "t2", role: "learner", text: "I go to the cinema with my friend." },
  { id: "t3", role: "partner", text: "Sounds fun! What did you watch?" },
  { id: "t4", role: "learner", text: "We watched a new action movie." },
];

const grammarTopics = [
  { id: "g1", title: "past simple" },
  { id: "g2", title: "present perfect" },
];

const input: AnalysisInput = { level: "B1", turns, grammarTopics };

describe("conversationAnalysisPrompt", () => {
  it("lists learner turns with ids and partner turns as context in the user message", () => {
    const args = conversationAnalysisPrompt(input);
    const transcript = args.messages[0].content;
    expect(transcript).toContain("[t2] I go to the cinema with my friend.");
    expect(transcript).toContain("[t4] We watched a new action movie.");
    expect(transcript).toContain("What did you do yesterday?");
    expect(transcript).toContain("Sounds fun! What did you watch?");
    expect(transcript).not.toContain("[t1]");
    expect(transcript).not.toContain("[t3]");
  });

  it("lists the grammar topics with ids and states only learner turns are judged", () => {
    const system = conversationAnalysisPrompt(input).system ?? "";
    expect(system).toContain("[g1] past simple");
    expect(system).toContain("[g2] present perfect");
    expect(system).toMatch(/only.*learner/i);
  });

  it("states the grammarTopicId constraint, category rules and severity definitions", () => {
    const system = conversationAnalysisPrompt(input).system ?? "";
    expect(system).toMatch(/grammarTopicId/);
    expect(system).toMatch(/one of these ids, or null/i);
    expect(system).toContain("Choose the most specific topic; use null rather than a loose match.");
    expect(system).toContain('"vocab: <word>"');
    expect(system).toContain("general");
    expect(system).toContain('"major"');
    expect(system).toContain('"moderate"');
    expect(system).toContain('"minor"');
  });

  it("asks for strict JSON with findings, topIssues and strengths, empty arrays when no mistakes", () => {
    const system = conversationAnalysisPrompt(input).system ?? "";
    expect(system).toContain('{"findings":[...],"topIssues":[...],"strengths":[...]}');
    expect(system).toContain("Only real strengths; return an empty array rather than polite praise.");
    expect(system).toContain("(findings and topIssues are empty arrays when the learner made no mistakes)");
    expect(system).toContain("one continuous phrase");
  });
});

describe("conversationAnalysisPrompt - scenario", () => {
  const scenario = { role: "You are a guest talking to a receptionist.", goal: "Move the booking to Friday." };

  it("describes the scene and asks for a verdict on the goal", () => {
    const system = conversationAnalysisPrompt({ ...input, scenario }).system ?? "";
    expect(system).toContain(scenario.role);
    expect(system).toContain(scenario.goal);
    expect(system).toContain('"reached"');
    expect(system).toContain('{"findings":[...],"topIssues":[...],"strengths":[...],"goal":{"outcome":"...","note":"...","quote":"..."}}');
  });

  it("asks nothing about a goal without a scene", () => {
    expect(conversationAnalysisPrompt(input).system).not.toContain("goal");
  });
});

describe("conversationAnalysisSchema", () => {
  const goal = { outcome: "partly", note: "They agreed to Saturday.", quote: "what about Saturday" };

  it("reads the verdict; a phrase is optional", () => {
    expect(conversationAnalysisSchema.parse({ goal }).goal).toEqual(goal);
    expect(conversationAnalysisSchema.parse({ goal: { ...goal, quote: undefined } }).goal).toEqual({ ...goal, quote: null });
    expect(conversationAnalysisSchema.parse({ goal: { ...goal, quote: 5 } }).goal).toEqual({ ...goal, quote: null });
    expect(conversationAnalysisSchema.parse({ goal: { ...goal, note: "x".repeat(L.text + 50) } }).goal?.note).toHaveLength(L.text);
  });

  it.each([["yes"], [{ outcome: "won", note: "n" }], [{ outcome: "reached" }], [null]])("a malformed verdict %j is null, the review survives", (bad) => {
    const parsed = conversationAnalysisSchema.parse({ findings: [finding], goal: bad });
    expect(parsed.goal).toBeNull();
    expect(parsed.findings).toHaveLength(1);
  });

  const finding = {
    turnId: "t2",
    original: "I go to the cinema",
    corrected: "I went to the cinema",
    explanation: "Past simple for a finished action.",
    category: "past simple",
    severity: "major",
    grammarTopicId: "g1",
  };

  it("accepts a valid payload", () => {
    const parsed = conversationAnalysisSchema.parse({ findings: [finding], topIssues: ["Mixes present and past tense"] });
    expect(parsed.findings).toHaveLength(1);
    expect(parsed.topIssues).toHaveLength(1);
  });

  it("defaults every list to [] when missing", () => {
    expect(conversationAnalysisSchema.parse({})).toEqual({ findings: [], topIssues: [], strengths: [] });
  });

  it.each([["great"], [null], [[{ turnId: "t2" }]]])("malformed strengths %j are dropped, the review survives", (strengths) => {
    const parsed = conversationAnalysisSchema.parse({ findings: [finding], strengths });
    expect(parsed.strengths).toEqual([]);
    expect(parsed.findings).toHaveLength(1);
  });

  it("rejects an unknown severity", () => {
    expect(conversationAnalysisSchema.safeParse({ findings: [{ ...finding, severity: "critical" }] }).success).toBe(false);
  });

  it("rejects more than 3 topIssues", () => {
    expect(conversationAnalysisSchema.safeParse({ topIssues: ["a", "b", "c", "d"] }).success).toBe(false);
  });

  it("one malformed strength does not cost the good ones", () => {
    const good = { turnId: "t2", quote: "I have lived here", note: "Good tense" };
    expect(conversationAnalysisSchema.parse({ strengths: [{ turnId: "t2" }, good, "x"] }).strengths).toEqual([good]);
  });

  it("leaves room for a long review on providers that need a limit", () => {
    expect(conversationAnalysisPrompt({ level: "B1", turns: [], grammarTopics: [] }).maxTokens).toBe(4096);
  });

  it("rejects a corrected longer than 300 characters", () => {
    expect(conversationAnalysisSchema.safeParse({ findings: [{ ...finding, corrected: "x".repeat(L.text + 1) }] }).success).toBe(false);
  });
});
