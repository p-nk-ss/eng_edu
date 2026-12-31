// @vitest-environment node
import { describe, it, expect } from "vitest";
import { LESSON_LIMITS, lessonEnvelopeSchema, lessonGenerationPrompt, type GenerationInputs } from "./lessonGeneration";
import { CHOICE_OPTIONS, CLOZE_GAPS, MATCH_PAIRS, MCQ_OPTIONS, OPEN_CLOZE_GAPS, OPEN_WRITING_WORDS } from "../lesson/exerciseSchemas";
import { MAX_REVIEW, type ReviewItem } from "../review/planReview";

const input: GenerationInputs = {
  profile: { level: "B1", goals: "conversational fluency", interests: "IT, QA", nativeLang: "ru" },
  theme: { key: "work", label: "Work & careers", description: "Jobs, professions, workplaces." },
  grammar: { id: "g1", title: "Past Perfect (had done)", description: "had + past participle for an earlier past action.", example: "She had left when I arrived." },
  vocab: [
    { id: "v1", headword: "deadline", pos: "noun", cefrLevel: "B1" },
    { id: "v2", headword: "colleague", pos: "noun", cefrLevel: "B1" },
  ],
  mix: ["MULTIPLE_CHOICE", "MATCH", "TRANSLATION"],
  summaries: ["Lesson 1: struggled with articles."],
  review: [],
  notes: [],
};

const reviewItems: ReviewItem[] = [
  { errorId: "r1", type: "FILL_BLANK", category: "Comparative with more", grammarTitle: "Comparative with more", examples: ["as -> than"] },
  { errorId: "r2", type: "TRANSLATION", category: "translation: meaning", grammarTitle: null, examples: ["then -> than"] },
];

describe("lessonGenerationPrompt", () => {
  it("returns CompleteArgs with one user message carrying the inputs as JSON", () => {
    const args = lessonGenerationPrompt(input);
    expect(args.messages).toHaveLength(1);
    expect(args.messages[0].role).toBe("user");
    const payload = JSON.parse(args.messages[0].content.slice(args.messages[0].content.indexOf("{")));
    expect(payload.grammar.title).toBe("Past Perfect (had done)");
    expect(payload.vocab.map((v: { id: string }) => v.id)).toEqual(["v1", "v2"]);
    expect(payload.exercises).toEqual(["mcq", "match", "translation"]);
    expect(payload.theme.label).toBe("Work & careers");
    expect(payload.recentSummaries).toEqual(["Lesson 1: struggled with articles."]);
  });

  it("mentions the notes from the last lesson only when there are any", () => {
    const without = lessonGenerationPrompt(input);
    expect(JSON.stringify(without)).not.toMatch(/notes/i);
    const { system, messages } = lessonGenerationPrompt({ ...input, notes: ["Ask more questions."] });
    expect(JSON.parse(messages[0].content.slice(messages[0].content.indexOf("{"))).notes).toEqual(["Ask more questions."]);
    expect(system).toMatch(/"notes".*never change the theme, the grammar focus/i);
  });

  it("describes ONLY the requested exercise shapes, in the system prompt", () => {
    const { system } = lessonGenerationPrompt(input);
    expect(system).toContain('"type":"mcq"');
    expect(system).toContain('"type":"match"');
    expect(system).toContain('"type":"translation"');
    expect(system).not.toContain('"type":"dictation"');
    expect(system).not.toContain('"type":"word_bank"');
  });

  it("states the contract: JSON only, order, single correct option, vocab ids, Russian only in translation source", () => {
    const { system } = lessonGenerationPrompt(input) as { system: string };
    expect(system).toMatch(/ONLY.*JSON/i);
    expect(system).toMatch(/exactly one correct/i);
    expect(system).toMatch(/"vocab"/);
    expect(system).toMatch(/Russian/);
    expect(system).toMatch(/no other grammar/i);
  });

  it("allows a distractor that is the natural malformed form the grammar focus itself produces (e.g. over-regularised comparatives), not just real-word misuse", () => {
    const { system } = lessonGenerationPrompt(input) as { system: string };
    expect(system).toContain("plausible learner errors");
    expect(system).toContain("unrelated to the grammar being taught");
  });

  it("asks for varied exercises around the grammar focus (frames, sentence types, subjects)", () => {
    const { system } = lessonGenerationPrompt(input) as { system: string };
    expect(system).toContain("same sentence frame");
    expect(system).toMatch(/questions/i);
  });

  it("builds the stated limits from LESSON_LIMITS", () => {
    const { system } = lessonGenerationPrompt(input) as { system: string };
    expect(system).toContain(`${LESSON_LIMITS.warmupIntro.min}-${LESSON_LIMITS.warmupIntro.max}`);
    expect(system).toContain(`${LESSON_LIMITS.questions.min}-${LESSON_LIMITS.questions.max}`);
    expect(system).toContain(`${LESSON_LIMITS.scenarioText.min}-${LESSON_LIMITS.scenarioText.max}`);
    expect(system).toContain(`${LESSON_LIMITS.explain.min}-${LESSON_LIMITS.explain.max}`);
  });

  it("handles a lesson without a grammar focus", () => {
    const args = lessonGenerationPrompt({ ...input, grammar: null });
    const payload = JSON.parse(args.messages[0].content.slice(args.messages[0].content.indexOf("{")));
    expect(payload.grammar).toBeNull();
    expect(args.system).toMatch(/vocabulary/i);
  });

  it("specifies the validator bounds in the exercise shape descriptions", () => {
    const mixWithBounds = ["FILL_BLANK", "MATCH", "OPEN_WRITING"];
    const args = lessonGenerationPrompt({ ...input, mix: mixWithBounds as any });
    const { system } = args;
    expect(system).toContain("1-3 gaps");
    expect(system).toMatch(/exactly once/i);
    expect(system).toContain(`${OPEN_WRITING_WORDS.min}`);
    expect(system).toContain(`${OPEN_WRITING_WORDS.max}`);
  });

  it("has no review section without review items", () => {
    const args = lessonGenerationPrompt(input);
    const payload = JSON.parse(args.messages[0].content.slice(args.messages[0].content.indexOf("{")));
    expect(payload.review).toBeUndefined();
    expect(args.system).not.toContain("review");
  });

  it("adds a review section to the payload and prompt when review items are given, with each review type's shape included exactly once even when outside the written mix", () => {
    const mixWithoutReviewTypes: GenerationInputs["mix"] = ["MULTIPLE_CHOICE", "MATCH"];
    const args = lessonGenerationPrompt({ ...input, mix: mixWithoutReviewTypes, review: reviewItems });
    const payload = JSON.parse(args.messages[0].content.slice(args.messages[0].content.indexOf("{")));
    expect(payload.review).toEqual([
      { index: 0, type: "open_cloze", category: "Comparative with more", grammar: "Comparative with more", examples: ["as -> than"] },
      { index: 1, type: "translation", category: "translation: meaning", grammar: null, examples: ["then -> than"] },
    ]);
    expect(payload).not.toHaveProperty("errorId");
    expect(JSON.stringify(payload)).not.toContain("errorId");
    const { system } = args as { system: string };
    expect(system).toContain("review");
    expect(system).toContain("never repeat the example sentences");
    expect(system).toContain("the one exception");
    expect(system).toContain('Review exercises have no "hint"');
    expect(system).toContain('no part of a review exercise (including an open-cloze "root") may state or contain the correction');
    // FILL_BLANK ("open_cloze") and TRANSLATION are review-only types here (neither is in mix) -
    // their shapes must still be sent, and de-duplicated exactly once each.
    const clozeCount = (system.match(/"type":"open_cloze"/g) ?? []).length;
    const translationCount = (system.match(/"type":"translation"/g) ?? []).length;
    expect(clozeCount).toBe(1);
    expect(translationCount).toBe(1);
  });

  it("drops the grammar-focus exception clause from the review paragraph in a vocab-only lesson", () => {
    const { system } = lessonGenerationPrompt({ ...input, grammar: null, review: reviewItems });
    expect(system).toContain("review");
    expect(system).toContain("never repeat the example sentences");
    expect(system).not.toContain("the one exception");
  });

  it("states each shared bound in the prompt only when that exercise type is requested", () => {
    const mixWithBounds = ["MULTIPLE_CHOICE", "CLOZE_DROPDOWN", "FILL_BLANK", "MATCH", "DIALOGUE_GAP"];
    const { system } = lessonGenerationPrompt({ ...input, mix: mixWithBounds as any }) as { system: string };
    expect(system).toContain(`${MCQ_OPTIONS.min}-${MCQ_OPTIONS.max} options`);
    expect(system).toContain(`${CLOZE_GAPS.min}-${CLOZE_GAPS.max} gaps`);
    expect(system).toContain(`${OPEN_CLOZE_GAPS.min}-${OPEN_CLOZE_GAPS.max} gaps`);
    expect(system).toContain(`${MATCH_PAIRS.min}-${MATCH_PAIRS.max} pairs`);
    // CHOICE_OPTIONS is shared by cloze_mc gaps and dialogue_gap options - both requested here.
    const choiceMentions = (system.match(new RegExp(`${CHOICE_OPTIONS.min}-${CHOICE_OPTIONS.max} options`, "g")) ?? []).length;
    expect(choiceMentions).toBeGreaterThanOrEqual(2);
  });
});

describe("lessonEnvelopeSchema", () => {
  const ok = {
    exercises: [{ anything: true }],
    warmup: { intro: "Let us talk about your working day and the people around you.", questions: ["What do you do at work?", "Who do you work with?", "What is hard about it?"] },
    scenario: { title: "A missed deadline", role: "You are a QA engineer talking to your manager.", goal: "Explain why the release slipped and agree on a new date.", opening: "Hi, do you have a minute to talk about the release?" },
  };
  it("accepts a valid envelope and keeps exercises untyped", () => {
    expect(lessonEnvelopeSchema.parse(ok).exercises).toEqual([{ anything: true }]);
  });
  it("rejects too few warm-up questions and an empty exercise list", () => {
    expect(lessonEnvelopeSchema.safeParse({ ...ok, warmup: { ...ok.warmup, questions: ["Only one question here?"] } }).success).toBe(false);
    expect(lessonEnvelopeSchema.safeParse({ ...ok, exercises: [] }).success).toBe(false);
  });
  it("defaults review to [] when absent, and keeps only the first MAX_REVIEW items when Claude returns more", () => {
    expect(lessonEnvelopeSchema.parse(ok).review).toEqual([]);
    const tooMany = { ...ok, review: Array.from({ length: MAX_REVIEW + 1 }, (_, i) => ({ i })) };
    const parsed = lessonEnvelopeSchema.safeParse(tooMany);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.review).toEqual(tooMany.review.slice(0, MAX_REVIEW));
    }
    const justRight = { ...ok, review: Array.from({ length: MAX_REVIEW }, () => ({})) };
    expect(lessonEnvelopeSchema.safeParse(justRight).success).toBe(true);
  });
});
