// @vitest-environment node
import { describe, it, expect, vi } from "vitest";

vi.mock("../db", () => ({ prisma: {} }));

import type { ConversationAnalysis, ConversationFinding } from "../prompts/conversationAnalysis";
import { makeFakeDb, type FakeState } from "./fakeConversationDb";
import { analysisMeta, chatMeta } from "./sessionMeta";
import { AnalysisUnavailableError, creditableWords, finishConversation } from "./analyze";

const INTRO = "Hi! Let us talk about your working day and what you enjoy about it.";
const NOW = new Date("2026-10-04T10:00:00.000Z");
const DAY_MS = 86_400_000;

const lessonWithTopic = {
  id: "L1",
  theme: "work",
  plan: { sections: { warmup: { intro: INTRO, questions: [] } }, meta: { grammarTopicId: "g1", vocabIds: [] } },
};

function setupActiveSession(extra: Partial<FakeState> = {}) {
  const fake = makeFakeDb({
    lessons: [lessonWithTopic],
    grammarTopics: [{ id: "g1", title: "Present Perfect", name: "RAW_PRESENT_PERFECT", description: null }],
    ...extra,
  });
  const sid = "s1";
  fake.state.sessions.push({ id: sid, lessonId: "L1", mode: "WARMUP", status: "ACTIVE", review: null, createdAt: NOW, endedAt: null });
  fake.state.turns.push(
    { id: "p0", lessonId: "L1", sessionId: sid, role: "partner", text: INTRO, turnIndex: 0, corrections: null, createdAt: NOW },
    { id: "l1", lessonId: "L1", sessionId: sid, role: "learner", text: "I are happy", turnIndex: 1, corrections: null, createdAt: NOW },
    { id: "p1", lessonId: "L1", sessionId: sid, role: "partner", text: "reply 1", turnIndex: 2, corrections: null, createdAt: NOW },
    { id: "l2", lessonId: "L1", sessionId: sid, role: "learner", text: "all good, no mistakes here", turnIndex: 3, corrections: null, createdAt: NOW },
    { id: "p2", lessonId: "L1", sessionId: sid, role: "partner", text: "reply 2", turnIndex: 4, corrections: null, createdAt: NOW },
    { id: "l3", lessonId: "L1", sessionId: sid, role: "learner", text: "I have a deadline tommorow", turnIndex: 5, corrections: null, createdAt: NOW },
  );
  return fake;
}

const happyAnalysis: ConversationAnalysis = {
  findings: [
    { turnId: "l1", original: "I are", corrected: "I am", explanation: "subject-verb agreement", category: "ignored", severity: "major", grammarTopicId: "g1" },
    { turnId: "l3", original: "tommorow", corrected: "tomorrow", explanation: "spelling", category: "spelling", severity: "moderate", grammarTopicId: null },
    { turnId: "l3", original: "deadline", corrected: "due date", explanation: "wrong word", category: "vocab: deadline", severity: "major", grammarTopicId: null },
  ],
  topIssues: ["subject-verb agreement", "spelling"],
  strengths: [],
};

describe("finishConversation - skip paths", () => {
  it("skip -> SKIPPED, endedAt set, analyse not called", async () => {
    const fake = setupActiveSession();
    const analyse = vi.fn();
    const res = await finishConversation("L1", "WARMUP", "skip", { db: fake.db, analyse, now: NOW });
    expect(res.status).toBe("SKIPPED");
    expect(fake.state.sessions[0].endedAt).toBeInstanceOf(Date);
    expect(analyse).not.toHaveBeenCalled();
    expect(fake.state.errorRecords).toHaveLength(0);
  });

  it("review with 1 learner turn -> SKIPPED, analyse not called, no errors", async () => {
    const fake = makeFakeDb({ lessons: [lessonWithTopic] });
    fake.state.sessions.push({ id: "s1", lessonId: "L1", mode: "WARMUP", status: "ACTIVE", review: null, createdAt: NOW, endedAt: null });
    fake.state.turns.push(
      { id: "p0", lessonId: "L1", sessionId: "s1", role: "partner", text: INTRO, turnIndex: 0, corrections: null, createdAt: NOW },
      { id: "l1", lessonId: "L1", sessionId: "s1", role: "learner", text: "hi", turnIndex: 1, corrections: null, createdAt: NOW },
    );
    const analyse = vi.fn();
    const res = await finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse, now: NOW });
    expect(res.status).toBe("SKIPPED");
    expect(analyse).not.toHaveBeenCalled();
    expect(fake.state.errorRecords).toHaveLength(0);
  });
});

describe("finishConversation - happy path", () => {
  it("analyses, writes corrections, creates major ErrorRecords, stores review", async () => {
    const fake = setupActiveSession();
    const analyse = vi.fn().mockResolvedValue(happyAnalysis);
    const res = await finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse, now: NOW });

    expect(analyse).toHaveBeenCalledTimes(1);
    expect(res.status).toBe("ANALYZED");
    expect(res.review).toEqual({ topIssues: happyAnalysis.topIssues, counts: { minor: 0, moderate: 1, major: 2 }, errorsAdded: 2, strengths: [], usedWords: [], vocabCredit: [] });

    const l1 = res.turns.find((t) => t.id === "l1")!;
    const l2 = res.turns.find((t) => t.id === "l2")!;
    const l3 = res.turns.find((t) => t.id === "l3")!;
    expect(l1.corrections).toEqual([
      { turnId: "l1", original: "I are", corrected: "I am", explanation: "subject-verb agreement", category: "Present Perfect", severity: "major", grammarTopicId: "g1" },
    ]);
    expect(l2.corrections).toEqual([]);
    expect(l3.corrections).toEqual([
      { turnId: "l3", original: "tommorow", corrected: "tomorrow", explanation: "spelling", category: "spelling", severity: "moderate", grammarTopicId: null },
      { turnId: "l3", original: "deadline", corrected: "due date", explanation: "wrong word", category: "vocab: deadline", severity: "major", grammarTopicId: null },
    ]);

    expect(fake.state.errorRecords).toHaveLength(2);
    const grammarErr = fake.state.errorRecords.find((e) => e.grammarTopicId === "g1")!;
    expect(grammarErr).toMatchObject({ lessonId: "L1", category: "Present Perfect", source: "CONVERSATION", status: "NEW", correctStreak: 0, description: "- I are -> I am" });
    expect(grammarErr.nextReviewAt).toEqual(new Date(NOW.getTime() + DAY_MS));

    const vocabErr = fake.state.errorRecords.find((e) => e.grammarTopicId === null)!;
    expect(vocabErr).toMatchObject({ lessonId: "L1", category: "vocab: deadline", source: "CONVERSATION", status: "NEW", description: "- deadline -> due date" });

    expect(fake.state.sessions[0].status).toBe("ANALYZED");
    expect(fake.state.sessions[0].review).toEqual(res.review);
    expect(fake.state.sessions[0].endedAt).toEqual(NOW);
  });
});

describe("finishConversation - error dedup", () => {
  it("two major findings with the same key -> one record with both examples", async () => {
    const fake = setupActiveSession();
    const analysis: ConversationAnalysis = {
      findings: [
        { turnId: "l1", original: "I are", corrected: "I am", explanation: "e1", category: "x", severity: "major", grammarTopicId: "g1" },
        { turnId: "l3", original: "I has", corrected: "I have", explanation: "e2", category: "x", severity: "major", grammarTopicId: "g1" },
      ],
      topIssues: [],
      strengths: [],
    };
    const analyse = vi.fn().mockResolvedValue(analysis);
    const res = await finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse, now: NOW });

    expect(fake.state.errorRecords).toHaveLength(1);
    expect(fake.state.errorRecords[0].description).toBe("- I are -> I am\n- I has -> I have");
    expect(res.review?.errorsAdded).toBe(1);
  });

  it("an existing record for this lesson + key is appended to, not duplicated", async () => {
    const fake = setupActiveSession();
    fake.state.errorRecords.push({
      id: "e0", lessonId: "L1", grammarTopicId: "g1", category: "Present Perfect",
      description: "- from the written block -> fixed", source: "EXERCISE", status: "NEW",
      correctStreak: 0, nextReviewAt: NOW, createdAt: NOW, masteredAt: null,
    });
    const analysis: ConversationAnalysis = {
      findings: [{ turnId: "l1", original: "I are", corrected: "I am", explanation: "e1", category: "x", severity: "major", grammarTopicId: "g1" }],
      topIssues: [],
      strengths: [],
    };
    const analyse = vi.fn().mockResolvedValue(analysis);
    const res = await finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse, now: NOW });

    expect(fake.state.errorRecords).toHaveLength(1);
    expect(fake.state.errorRecords[0].description).toBe("- from the written block -> fixed\n- I are -> I am");
    expect(res.review?.errorsAdded).toBe(0);
  });
});

describe("finishConversation - repeated mistakes", () => {
  const record = (over: Partial<FakeState["errorRecords"][number]>) => ({
    id: "e0", lessonId: "L1", grammarTopicId: "g1", category: "Present Perfect", description: "- a -> b", source: "EXERCISE", status: "REVIEWING",
    correctStreak: 1, nextReviewAt: NOW, createdAt: NOW, masteredAt: null, ...over,
  });
  const finish = async (over: Partial<FakeState["errorRecords"][number]>) => {
    const fake = setupActiveSession({ errorRecords: [record(over)] });
    const res = await finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse: vi.fn().mockResolvedValue(happyAnalysis), now: NOW });
    return { review: res.review, row: fake.state.errorRecords[0] };
  };

  it("counts it apart from the new ones and keeps an open record's schedule", async () => {
    const { review, row } = await finish({});
    expect(review).toMatchObject({ errorsAdded: 1, errorsRepeated: 1 });
    expect(row).toMatchObject({ status: "REVIEWING", correctStreak: 1, nextReviewAt: NOW, description: "- a -> b\n- I are -> I am" });
  });

  it("a mastered one comes back to the review list", async () => {
    const { row } = await finish({ status: "MASTERED", correctStreak: 3, nextReviewAt: new Date("2026-09-01"), masteredAt: NOW });
    expect(row).toMatchObject({ status: "REVIEWING", correctStreak: 0, masteredAt: null, nextReviewAt: new Date(NOW.getTime() + DAY_MS) });
  });
});

describe("finishConversation - grammar topics beyond the lesson focus", () => {
  const grammarTopics = [
    { id: "g1", title: "Present Perfect", name: "RAW_G1", description: null, cefrLevel: "A2" },
    { id: "g2", title: "Past Simple", name: "RAW_G2", description: null, cefrLevel: "A2" },
    { id: "g3", title: "Articles", name: "RAW_G3", description: null, cefrLevel: "A2" },
  ];

  it("files major mistakes under their own topics, one record each", async () => {
    const fake = setupActiveSession({ grammarTopics });
    const analysis: ConversationAnalysis = {
      findings: [
        { turnId: "l1", original: "I are", corrected: "I was", explanation: "e1", category: "x", severity: "major", grammarTopicId: "g2" },
        { turnId: "l3", original: "a deadline", corrected: "the deadline", explanation: "e2", category: "x", severity: "major", grammarTopicId: "g3" },
      ],
      topIssues: [],
      strengths: [],
    };
    const res = await finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse: vi.fn().mockResolvedValue(analysis), now: NOW });

    expect(fake.state.errorRecords.map((e) => [e.grammarTopicId, e.category])).toEqual([["g2", "Past Simple"], ["g3", "Articles"]]);
    expect(res.review?.errorsAdded).toBe(2);
    expect((res.turns.find((t) => t.id === "l1")!.corrections as { category: string }[])[0].category).toBe("Past Simple");
  });

  it("offers the level's topics when the lesson has no grammar focus", async () => {
    const lesson = { ...lessonWithTopic, plan: { ...lessonWithTopic.plan, meta: { grammarTopicId: null, vocabIds: [] } } };
    const fake = setupActiveSession({ grammarTopics, lessons: [lesson] });
    const analyse = vi.fn().mockResolvedValue({ findings: [], topIssues: [], strengths: [] });
    await finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse, now: NOW });

    expect(analyse.mock.calls[0][0].system).toContain("[g2] Past Simple");
  });
});

describe("finishConversation - what went well", () => {
  const lesson = { ...lessonWithTopic, plan: { ...lessonWithTopic.plan, meta: { grammarTopicId: "g1", vocabIds: ["v2", "v1"] } } };
  const vocab: FakeState["vocab"] = [{ id: "v1", headword: "deadline" }, { id: "v2", headword: "reply" }];
  const finish = async (over: Partial<ConversationAnalysis>, words = vocab) => {
    const fake = setupActiveSession({ lessons: [lesson], vocab: words });
    const analyse = vi.fn().mockResolvedValue({ findings: [], topIssues: [], strengths: [], ...over });
    return finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse, now: NOW });
  };

  it("keeps only praise for words the learner really wrote, without a reported mistake in them", async () => {
    const finding = { turnId: "l1", original: "I are", corrected: "I am", explanation: "e", category: "x", severity: "minor" as const, grammarTopicId: null };
    const res = await finish({
      findings: [finding],
      strengths: [
        { turnId: "l2", quote: "No  mistakes here", note: "clear" }, // other case and spacing
        { turnId: "l2", quote: "a brilliant sentence", note: "invented" },
        { turnId: "p1", quote: "reply 1", note: "the partner's words" },
        { turnId: "l1", quote: "I are happy", note: "contains the mistake" },
        { turnId: "l1", quote: "are happy", note: "overlaps the mistake" },
        { turnId: "l2", quote: "akes here", note: "cut inside a word" },
        { turnId: "l2", quote: "here", note: "one word" },
        { turnId: "l2", quote: "no mistakes here.", note: "the same again" },
        { turnId: "nope", quote: "all good", note: "unknown turn" },
      ],
    });
    expect(res.review?.strengths).toEqual([{ turnId: "l2", quote: "No  mistakes here", note: "clear" }]);
  });

  it("a one-letter mistake does not hide praise for words that merely contain the letter", async () => {
    const finding = { turnId: "l3", original: "a", corrected: "the", explanation: "e", category: "x", severity: "minor" as const, grammarTopicId: null };
    const res = await finish({ findings: [finding], strengths: [{ turnId: "l3", quote: "I have", note: "ok" }] });
    expect(res.review?.strengths).toHaveLength(1);
  });

  it("keeps the first 3", async () => {
    const res = await finish({ strengths: ["all good", "good, no", "no mistakes", "mistakes here"].map((quote) => ({ turnId: "l2", quote, note: "n" })) });
    expect(res.review?.strengths?.map((s) => s.quote)).toEqual(["all good", "good, no", "no mistakes"]);
  });

  it("lists target words the learner used; the partner's use does not count", async () => {
    const res = await finish({});
    expect(res.review?.usedWords).toEqual([{ id: "v1", headword: "deadline" }]);
  });

  it("does not list a word that is also an easier word of another kind", async () => {
    const res = await finish({}, [...vocab, { id: "x", headword: "deadline", pos: "verb", cefrLevel: "A1" }]);
    expect(res.review?.usedWords).toEqual([]);
  });

  it("accepts a quote that differs only in punctuation", async () => {
    const res = await finish({ strengths: [{ turnId: "l2", quote: "\u201cAll good no mistakes here.\u201d", note: "n" }] });
    expect(res.review?.strengths).toHaveLength(1);
  });
});

describe("creditableWords", () => {
  const word = (headword: string) => ({ id: headword, headword, pos: "noun", cefrLevel: "B1" });
  const finding = (original: string, over: Partial<ConversationAnalysis["findings"][number]> = {}) =>
    ({ turnId: "l1", original, corrected: "zzz", explanation: "e", category: "general", severity: "minor" as const, grammarTopicId: null, ...over });
  const credited = (headword: string, text: string, ...findings: ReturnType<typeof finding>[]) =>
    creditableWords([word(headword)], [{ id: "l1", text }], findings).length === 1;

  it("credits a clean use", () => {
    expect(credited("deadline", "My deadline is Friday")).toBe(true);
    expect(credited("deadline", "I are late because my new boss moved the deadline", finding("I are"))).toBe(true);
  });
  it.each([
    ["the mistake's own words", "deadline", "I have two deadline today", finding("two deadline")],
    ["an unknown turn id", "deadline", "I have two deadline today", finding("two deadline", { turnId: "[l1]" })],
    ["its vocab label", "colour/color", "a nice color", finding("elsewhere", { turnId: "l9", category: "Vocab: Color" })],
    ["its corrected text", "deadline", "my deadline and one dedline", finding("dedline", { turnId: "l9", corrected: "deadline" })],
    ["a wrong word next to it", "decision", "I did a decision", finding("did", { corrected: "made" })],
    ["a mistake that is not found in its turn", "deadline", "My deadline is Friday", finding("not literal")],
  ])("no credit because of %s", (_why, headword, text, f) => expect(credited(headword, text, f)).toBe(false));

  it("one clean use is enough", () => {
    const turns = [{ id: "l1", text: "I did a decision" }, { id: "l2", text: "It was a hard decision" }];
    expect(creditableWords([word("decision")], turns, [finding("did")])).toHaveLength(1);
  });
});

describe("creditableWords - which mistakes count as near", () => {
  const customer = { id: "v", headword: "customer", pos: "noun", cefrLevel: "B1" };
  const f = (original: string, turnId = "l1") => ({
    turnId, original, corrected: "x", explanation: "x", category: "general", severity: "major" as const, grammarTopicId: null,
  });
  const credit = (text: string, ...findings: ConversationFinding[]) => creditableWords([customer], [{ id: "l1", text }], findings).length === 1;

  it("a mistake in the sentence before or after does not count", () => {
    expect(credit("I went to there. The customer was angry.", f("went to there"))).toBe(true);
    expect(credit("I like my customer. It give me energy.", f("It give"))).toBe(true);
    expect(credit("I went to there the customer was angry.", f("went to there"))).toBe(false);
  });

  it("a mistake that fits no turn at all blocks the credit", () => {
    expect(credit("I did a customer.", f("I done", "[l1]"))).toBe(false);
  });
});

describe("finishConversation - vocabulary credit", () => {
  const lesson = { ...lessonWithTopic, plan: { ...lessonWithTopic.plan, meta: { grammarTopicId: "g1", vocabIds: ["v1", "v2"] } } };
  // the learner says "all good, no mistakes here" and "I have a deadline tommorow"
  const setup = (over: Partial<FakeState> = {}) =>
    setupActiveSession({ lessons: [lesson], vocab: [{ id: "v1", headword: "deadline" }, { id: "v2", headword: "mistake" }], ...over });
  const withFinding: ConversationAnalysis = {
    findings: [{ turnId: "l3", original: "a deadline", corrected: "the deadline", explanation: "e", category: "x", severity: "minor", grammarTopicId: null }],
    topIssues: [],
    strengths: [],
  };
  const word = (fake: ReturnType<typeof setup>, id: string) => fake.state.vocab.find((v) => v.id === id);

  it("credits a word used cleanly, once; a word inside a mistake stays as it was", async () => {
    const fake = setup();
    const analyse = vi.fn().mockResolvedValue(withFinding);
    const res = await finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse, now: NOW });
    expect(res.review?.vocabCredit).toEqual(["v2"]);
    expect(res.review?.usedWords?.map((w) => w.id)).toEqual(["v1", "v2"]);
    expect(word(fake, "v2")).toMatchObject({ status: "LEARNING", correctStreak: 1, lastSeenAt: NOW });
    expect(word(fake, "v1")?.correctStreak).toBeUndefined();

    await finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse, now: NOW });
    expect(word(fake, "v2")?.correctStreak).toBe(1);
  });

  it("a mistake filed under a grammar topic still blocks the word its label names", async () => {
    const fake = setup();
    const finding = { turnId: "l1", original: "I are", corrected: "I am", explanation: "e", category: "vocab: mistake", severity: "minor" as const, grammarTopicId: "g1" };
    const analyse = vi.fn().mockResolvedValue({ findings: [finding], topIssues: [], strengths: [] });
    const res = await finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse, now: NOW });
    expect(res.review?.vocabCredit).toEqual(["v1"]);
  });

  it("two finishes at once credit once", async () => {
    const fake = setup();
    const analyse = vi.fn().mockResolvedValue(withFinding);
    await Promise.all([1, 2].map(() => finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse, now: NOW })));
    expect(word(fake, "v2")?.correctStreak).toBe(1);
  });

  it("keeps masteredAt of a word already KNOWN", async () => {
    const before = new Date("2026-01-01T00:00:00Z");
    const fake = setup({ vocab: [{ id: "v2", headword: "mistake", status: "KNOWN", correctStreak: 3, masteredAt: before }] });
    await finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse: vi.fn().mockResolvedValue(withFinding), now: NOW });
    expect(word(fake, "v2")).toMatchObject({ status: "KNOWN", correctStreak: 4, masteredAt: before });
  });

  it("does not credit a word an exercise of this lesson has already decided", async () => {
    const fake = setup({ exercises: [{ lessonId: "L1", result: { vocabCredit: [{ id: "v2", correct: false }] } }, { lessonId: "L1", result: null }] });
    const res = await finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse: vi.fn().mockResolvedValue(withFinding), now: NOW });
    expect(res.review?.vocabCredit).toEqual([]);
    expect(word(fake, "v2")?.correctStreak).toBeUndefined();
  });
});

describe("finishConversation - session metadata", () => {
  const empty: ConversationAnalysis = { findings: [], topIssues: [], strengths: [] };

  it("adds the analysis to what the start recorded", async () => {
    const fake = setupActiveSession();
    fake.state.sessions[0].meta = chatMeta("WARMUP");
    await finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse: vi.fn().mockResolvedValue(empty), now: NOW });
    expect(fake.state.sessions[0].meta).toEqual({ ...chatMeta("WARMUP"), ...analysisMeta() });
  });

  it("a session from before the column gets only the analysis part", async () => {
    const fake = setupActiveSession();
    await finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse: vi.fn().mockResolvedValue(empty), now: NOW });
    expect(fake.state.sessions[0].meta).toEqual(analysisMeta());
  });
});

describe("finishConversation - unknown ids", () => {
  it("drops findings on a partner turn id or an unknown id; nulls an unknown grammarTopicId", async () => {
    const fake = setupActiveSession();
    const analysis: ConversationAnalysis = {
      findings: [
        { turnId: "p0", original: "x", corrected: "y", explanation: "e", category: "general", severity: "major", grammarTopicId: null },
        { turnId: "nope", original: "x", corrected: "y", explanation: "e", category: "general", severity: "major", grammarTopicId: null },
        { turnId: "l1", original: "a", corrected: "b", explanation: "e", category: "Articles", severity: "major", grammarTopicId: "unknown-topic" },
        { turnId: "l2", original: "c", corrected: "d", explanation: "e", category: "", severity: "minor", grammarTopicId: "unknown-topic" },
      ],
      topIssues: [],
      strengths: [],
    };
    const analyse = vi.fn().mockResolvedValue(analysis);
    const res = await finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse, now: NOW });

    expect(res.review?.counts).toEqual({ minor: 1, moderate: 0, major: 1 });
    const l1 = res.turns.find((t) => t.id === "l1")!;
    const l2 = res.turns.find((t) => t.id === "l2")!;
    // the review keeps the model's label; the ErrorRecord of a non-topic, non-vocab finding is "general"
    expect(l1.corrections).toEqual([{ turnId: "l1", original: "a", corrected: "b", explanation: "e", category: "Articles", severity: "major", grammarTopicId: null }]);
    expect(l2.corrections).toEqual([{ turnId: "l2", original: "c", corrected: "d", explanation: "e", category: "general", severity: "minor", grammarTopicId: null }]);
    expect(fake.state.errorRecords).toHaveLength(1);
    expect(fake.state.errorRecords[0]).toMatchObject({ grammarTopicId: null, category: "general", description: "- a -> b" });
  });
});

describe("finishConversation - ErrorRecord categories", () => {
  it('"Articles" and "article usage" with null topics collapse into ONE general record with two examples', async () => {
    const fake = setupActiveSession();
    const analysis: ConversationAnalysis = {
      findings: [
        { turnId: "l1", original: "a apple", corrected: "an apple", explanation: "e1", category: "Articles", severity: "major", grammarTopicId: null },
        { turnId: "l3", original: "the work", corrected: "work", explanation: "e2", category: "article usage", severity: "major", grammarTopicId: null },
      ],
      topIssues: [],
      strengths: [],
    };
    const res = await finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse: vi.fn().mockResolvedValue(analysis), now: NOW });

    expect(fake.state.errorRecords).toHaveLength(1);
    expect(fake.state.errorRecords[0]).toMatchObject({ grammarTopicId: null, category: "general", description: "- a apple -> an apple\n- the work -> work" });
    expect(res.review?.errorsAdded).toBe(1);
    expect((res.turns.find((t) => t.id === "l1")!.corrections as { category: string }[])[0].category).toBe("Articles");
    expect((res.turns.find((t) => t.id === "l3")!.corrections as { category: string }[])[0].category).toBe("article usage");
  });

  it("normalises a vocab category to a lower-case 'vocab: ' prefix and the trimmed word", async () => {
    const fake = setupActiveSession();
    const analysis: ConversationAnalysis = {
      findings: [
        { turnId: "l1", original: "x", corrected: "y", explanation: "e", category: "  Vocab:   deadline ", severity: "major", grammarTopicId: null },
        { turnId: "l3", original: "z", corrected: "w", explanation: "e", category: "VOCAB:deadline", severity: "major", grammarTopicId: "unknown" },
      ],
      topIssues: [],
      strengths: [],
    };
    const res = await finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse: vi.fn().mockResolvedValue(analysis), now: NOW });

    expect(fake.state.errorRecords).toHaveLength(1);
    expect(fake.state.errorRecords[0]).toMatchObject({ grammarTopicId: null, category: "vocab: deadline", description: "- x -> y\n- z -> w" });
    expect((res.turns.find((t) => t.id === "l1")!.corrections as { category: string }[])[0].category).toBe("  Vocab:   deadline ");
  });
});

describe("finishConversation - failures and idempotency", () => {
  it("analyse throws -> AnalysisUnavailableError, nothing written, status stays ACTIVE", async () => {
    const fake = setupActiveSession();
    const analyse = vi.fn().mockRejectedValue(new Error("boom"));
    await expect(finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse, now: NOW })).rejects.toBeInstanceOf(AnalysisUnavailableError);
    expect(fake.state.sessions[0].status).toBe("ACTIVE");
    expect(fake.state.errorRecords).toHaveLength(0);
    expect(fake.state.turns.find((t) => t.id === "l1")!.corrections).toBeNull();
  });

  it("already ANALYZED -> returns the stored review, analyse not called", async () => {
    const fake = setupActiveSession();
    const storedReview = { topIssues: ["x"], counts: { minor: 1, moderate: 0, major: 0 }, errorsAdded: 0 };
    fake.state.sessions[0].status = "ANALYZED";
    fake.state.sessions[0].review = storedReview;
    const analyse = vi.fn();
    const res = await finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse, now: NOW });
    expect(res.status).toBe("ANALYZED");
    expect(res.review).toEqual(storedReview);
    expect(analyse).not.toHaveBeenCalled();
  });

  it("a second review that finds the session already ANALYZED inside the transaction writes nothing and keeps the first review", async () => {
    const fake = setupActiveSession();
    const first: ConversationAnalysis = {
      findings: [{ turnId: "l1", original: "I are", corrected: "I am", explanation: "e", category: "x", severity: "major", grammarTopicId: "g1" }],
      topIssues: ["first"],
      strengths: [],
    };
    const second: ConversationAnalysis = {
      findings: [
        { turnId: "l1", original: "I are", corrected: "I am", explanation: "e", category: "x", severity: "major", grammarTopicId: "g1" },
        { turnId: "l3", original: "deadline", corrected: "due date", explanation: "e", category: "vocab: deadline", severity: "major", grammarTopicId: null },
      ],
      topIssues: ["second"],
      strengths: [],
    };
    let releaseFirst: (() => void) | undefined;
    let releaseSecond: (() => void) | undefined;
    const a = finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse: () => new Promise((r) => (releaseFirst = () => r(first))), now: NOW });
    const b = finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse: () => new Promise((r) => (releaseSecond = () => r(second))), now: NOW });
    await vi.waitFor(() => expect(releaseFirst && releaseSecond).toBeTruthy());
    releaseFirst!();
    const resA = await a;
    releaseSecond!();
    const resB = await b;

    expect(resA.review?.topIssues).toEqual(["first"]);
    expect(resB.status).toBe("ANALYZED");
    expect(resB.review).toEqual(resA.review);
    expect(fake.state.sessions[0].review).toEqual(resA.review);
    expect(fake.state.errorRecords).toHaveLength(1);
    expect(fake.state.errorRecords[0].description).toBe("- I are -> I am");
    expect(fake.state.turns.find((t) => t.id === "l3")!.corrections).toEqual([]);
  });

  it("already SKIPPED stays terminal -> returns the stored state, analyse not called", async () => {
    const fake = setupActiveSession();
    fake.state.sessions[0].status = "SKIPPED";
    fake.state.sessions[0].endedAt = NOW;
    const analyse = vi.fn();
    const res = await finishConversation("L1", "WARMUP", "review", { db: fake.db, analyse, now: NOW });
    expect(res.status).toBe("SKIPPED");
    expect(analyse).not.toHaveBeenCalled();
    expect(fake.state.sessions[0].status).toBe("SKIPPED");
    expect(fake.state.errorRecords).toHaveLength(0);
  });
});
