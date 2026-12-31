// @vitest-environment node
import { describe, it, expect } from "vitest";
import { PARTNER_MAX_TOKENS, conversationPartnerPrompt, type PartnerInput } from "./conversationPartner";

const baseHistory: PartnerInput["history"] = [
  { role: "partner", text: "Hi! Ready to chat about your weekend?" },
  { role: "learner", text: "Yes, I went hiking." },
  { role: "partner", text: "Nice! Where did you go?" },
  { role: "learner", text: "I went to the mountains near my city." },
];

const input: PartnerInput = {
  level: "B1",
  interests: "hiking, photography",
  theme: "weekend activities",
  intro: "The learner just got back from a trip.",
  grammar: { title: "past simple" },
  noQuestion: false,
  vocab: ["trail", "scenery"],
  wrapUp: false,
  history: baseHistory,
};

describe("conversationPartnerPrompt", () => {
  it("maps history to assistant/user messages in order, ending on the latest learner turn", () => {
    const args = conversationPartnerPrompt(input);
    expect(args.messages).toEqual([
      { role: "assistant", content: baseHistory[0].text },
      { role: "user", content: baseHistory[1].text },
      { role: "assistant", content: baseHistory[2].text },
      { role: "user", content: baseHistory[3].text },
    ]);
    expect(args.messages[args.messages.length - 1]).toEqual({ role: "user", content: baseHistory[3].text });
  });

  it("sets maxTokens to PARTNER_MAX_TOKENS", () => {
    expect(conversationPartnerPrompt(input).maxTokens).toBe(PARTNER_MAX_TOKENS);
  });

  it("includes the core rules, theme, grammar title, every vocab word and the level", () => {
    const system = conversationPartnerPrompt(input).system ?? "";
    expect(system).toContain("Never correct");
    expect(system).toContain("no grammar explanations");
    expect(system).toContain("2-4 short sentences");
    expect(system).toContain("weekend activities");
    expect(system).toContain("past simple");
    expect(system).toContain("trail");
    expect(system).toContain("scenery");
    expect(system).toContain("B1");
  });

  it("has background targets, a two-part reply, one question at most, and no questions list", () => {
    const system = conversationPartnerPrompt(input).system ?? "";
    expect(system).toContain("friendly colleague");
    expect(system).toContain(
      'Lesson targets (background only): the structure "past simple" and the words trail, scenery. Use at most ONE of them per reply, and only where it fits what you would say anyway - most replies use none. Never change the topic or stack several examples of the structure to fit them in. Now and then, if it fits the thread, ask the kind of question whose natural answer would use them.',
    );
    expect(system).toContain(
      "Each reply has two parts. First, react to what the learner just said: agree or disagree, give your own opinion, or share a short experience of your own - you are a colleague with your own life, not an interviewer.",
    );
    expect(system).toContain(
      "Then EITHER ask ONE short question about something the learner just mentioned, OR end with a statement about yourself that the learner can answer. Use the question mark at most once.",
    );
    expect(system).toContain("Stay on the thread the learner opened; do not jump to a new topic.");
    expect(system).toContain(
      'Example with a question (do not copy it): "Oh no, a whole weekend on bugs! I had a week like that last month. Which one took the longest?"',
    );
    expect(system).toContain(
      'Example without a question (do not copy it): "That sounds exhausting. After a release like that I always need a quiet evening and a long walk."',
    );
    expect(system).not.toContain("Gently create chances");
    expect(system).not.toContain("React first");
    expect(system).not.toContain("roughly every third reply");
    expect(system).toContain("The learner just got back from a trip.");
    expect(system).toContain("quick fix");
    expect(system).not.toContain("Ideas you may ask about");
    expect(system).not.toContain("end with one follow-up question");
  });

  it("adds a due structure as one more background target, by title only", () => {
    const system = conversationPartnerPrompt({ ...input, reviewGrammar: { title: "articles" } }).system ?? "";
    expect(system).toContain('the structure "past simple" and the structure "articles" and the words trail, scenery. Use at most ONE of them per reply');
    expect(conversationPartnerPrompt({ ...input, reviewGrammar: null })).toEqual(conversationPartnerPrompt(input));
  });

  it("keeps the no-drilling rule when the due structure is the only target", () => {
    const system = conversationPartnerPrompt({ ...input, grammar: null, vocab: [], reviewGrammar: { title: "articles" } }).system ?? "";
    expect(system).toContain('(background only): the structure "articles". Use at most ONE');
    expect(system).toContain("or stack several examples of the structure");
  });

  it("adds wrap-up instructions only when wrapUp is true", () => {
    const withWrapUp = conversationPartnerPrompt({ ...input, wrapUp: true }).system ?? "";
    expect(withWrapUp).toContain("wrap up");
    expect(withWrapUp).toContain("Do not ask a new question");

    const withoutWrapUp = conversationPartnerPrompt({ ...input, wrapUp: false }).system ?? "";
    expect(withoutWrapUp).not.toContain("wrap up");
    expect(withoutWrapUp).not.toContain("Do not ask a new question");
  });

  it("produces no null/undefined text when theme and grammar are absent", () => {
    const system = conversationPartnerPrompt({ ...input, theme: null, grammar: null, vocab: [] }).system ?? "";
    expect(system).not.toMatch(/null/i);
    expect(system).not.toMatch(/undefined/i);
  });

  it("ends the system text with the Qwen3 /no_think soft switch on its own line", () => {
    for (const wrapUp of [false, true]) {
      const system = conversationPartnerPrompt({ ...input, wrapUp }).system ?? "";
      const lines = system.split("\n");
      expect(lines[lines.length - 1]).toBe("/no_think");
    }
  });

  it("omits the empty target parts: grammar only, vocab only, neither", () => {
    const grammarOnly = conversationPartnerPrompt({ ...input, vocab: [] }).system ?? "";
    expect(grammarOnly).toContain('Lesson targets (background only): the structure "past simple". Use at most ONE of them per reply');
    expect(grammarOnly).not.toContain("the words");

    const vocabOnly = conversationPartnerPrompt({ ...input, grammar: null }).system ?? "";
    expect(vocabOnly).toContain("Lesson targets (background only): the words trail, scenery. Use at most ONE of them per reply");
    expect(vocabOnly).not.toContain("structure");
    expect(vocabOnly).toContain("Never change the topic to fit them in.");

    const neither = conversationPartnerPrompt({ ...input, grammar: null, vocab: [] }).system ?? "";
    expect(neither).not.toContain("Lesson targets");
    expect(neither).toContain("Each reply has two parts.");
  });

  it("never sends a grammar description (title only)", () => {
    const withExtra = { ...input, grammar: { title: "past simple", description: "SECRET DESCRIPTION" } as PartnerInput["grammar"] };
    const system = conversationPartnerPrompt(withExtra).system ?? "";
    expect(system).not.toContain("SECRET DESCRIPTION");
  });

  it("forbids any question in this reply only when noQuestion is true", () => {
    const NO_Q = "In THIS reply ask NO question at all: end with a statement about yourself.";
    expect(conversationPartnerPrompt({ ...input, noQuestion: true }).system).toContain(NO_Q);
    expect(conversationPartnerPrompt({ ...input, noQuestion: false }).system).not.toContain(NO_Q);
  });
});
