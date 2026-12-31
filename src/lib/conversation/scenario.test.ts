// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../db", () => ({ prisma: {} }));
vi.mock("@/lib/llm", () => ({ stream: vi.fn(), complete: vi.fn() }));

import type { CompleteArgs } from "../llm/types";
import type { ConversationAnalysis } from "../prompts/conversationAnalysis";
import { SCENARIO_PARTNER_PROMPT_VERSION } from "../prompts/scenarioPartner";
import { finishConversation } from "./analyze";
import { makeFakeDb, type FakeState } from "./fakeConversationDb";
import { scenarioOf } from "./scenario";
import { getConversation, LessonNotFoundError, startConversation } from "./session";
import { chatMeta } from "./sessionMeta";
import { __resetInFlight, runTurn } from "./turn";

const NOW = new Date("2026-12-31T10:00:00.000Z");
const scenario = {
  title: "Change your booking",
  role: "You are a hotel guest talking to a receptionist.",
  goal: "Move your booking to Friday without paying a fee.",
  opening: "Good evening, Hotel Aurora, how can I help you?",
};
const lesson = {
  id: "L1",
  theme: "travel",
  plan: {
    sections: { warmup: { intro: "Hi! Do you travel a lot these days?", questions: [] }, scenario },
    meta: { grammarTopicId: "g1", vocabIds: ["v1", "v2"] },
  },
};
const make = (over: Partial<FakeState> = {}) =>
  makeFakeDb({
    lessons: [lesson],
    grammarTopics: [{ id: "g1", title: "Polite requests", name: "RAW", description: null }],
    vocab: [{ id: "v1", headword: "booking" }, { id: "v2", headword: "fee" }],
    ...over,
  });
const reply = (...chunks: string[]) =>
  vi.fn(async function* (_args: CompleteArgs): AsyncGenerator<string> {
    yield* chunks;
  });
const read = async (s: ReadableStream<Uint8Array>) => new Response(s).text();

beforeEach(() => __resetInFlight());

describe("scenarioOf", () => {
  it("returns the scene of a plan", () => {
    expect(scenarioOf(lesson.plan)).toEqual(scenario);
  });

  it.each([
    [null],
    [{}],
    [{ sections: { warmup: {} } }],
    [{ sections: { scenario: { ...scenario, opening: "" } } }],
    [{ sections: { scenario: { ...scenario, goal: undefined } } }],
    [{ sections: { scenario: { ...scenario, title: "  " } } }],
  ])("an absent or incomplete scene %j is no scene", (plan) => {
    expect(scenarioOf(plan)).toBeNull();
  });
});

describe("startConversation - scenario", () => {
  it("opens with the partner's first line, next to the lesson's warm-up", async () => {
    const { db, state } = make();
    await startConversation("L1", "WARMUP", db);
    const res = await startConversation("L1", "SCENARIO", db);
    expect(res.turns.map((t) => t.text)).toEqual([scenario.opening]);
    expect(state.sessions.map((s) => s.mode)).toEqual(["WARMUP", "SCENARIO"]);
    expect((await getConversation("L1", "WARMUP", db)).turns.map((t) => t.text)).toEqual(["Hi! Do you travel a lot these days?"]);
  });

  it("records the scene's own prompt version and no quick fix", async () => {
    const { db, state } = make();
    await startConversation("L1", "SCENARIO", db);
    expect(state.sessions[0].meta).toEqual({ partner: { prompt: SCENARIO_PARTNER_PROMPT_VERSION, model: chatMeta("WARMUP").partner?.model } });
  });

  it("a plan without a scene -> LessonNotFoundError, no session", async () => {
    const { db, state } = make({ lessons: [{ ...lesson, plan: { sections: { warmup: { intro: "Hi there, my friend!" } } } }] });
    await expect(startConversation("L1", "SCENARIO", db)).rejects.toBeInstanceOf(LessonNotFoundError);
    expect(state.sessions).toEqual([]);
  });
});

describe("runTurn - scenario", () => {
  it("plays the scene: role, goal and transcript in the prompt, no quick-fix check, an empty header", async () => {
    const { db, state } = make();
    await startConversation("L1", "SCENARIO", db);
    const stream = reply("I see. ", "Why do you need Friday?");
    const check = vi.fn();
    const text = await read(await runTurn("L1", "SCENARIO", "I goed to change my booking", { db, stream, check }));
    expect(text).toBe('{"fix":null}\nI see. Why do you need Friday?');
    expect(check).not.toHaveBeenCalled();
    const args = stream.mock.calls[0][0];
    expect(args.system).toContain(scenario.role);
    expect(args.system).toContain(scenario.goal);
    expect(args.messages.map((m) => m.content)).toEqual([scenario.opening, "I goed to change my booking"]);
    expect(state.turns.map((t) => t.text)).toEqual([scenario.opening, "I goed to change my booking", "I see. Why do you need Friday?"]);
  });

  it.each([["Two days? All right, I agree. Good luck! Is that all?"], ["Friday? Hmm, that room is full."]])("keeps everything the partner says after a question: %s", async (line) => {
    const { db, state } = make();
    await startConversation("L1", "SCENARIO", db);
    expect(await read(await runTurn("L1", "SCENARIO", "hello", { db, stream: reply(line) }))).toBe(`{"fix":null}\n${line}`);
    expect(state.turns.at(-1)?.text).toBe(line);
  });

  it("asks for the decision on the 10th learner turn and for no new objections after it", async () => {
    const { db, state } = make();
    await startConversation("L1", "SCENARIO", db);
    const seen: string[] = [];
    for (let i = 1; i <= 11; i++) {
      const stream = reply("Hm.");
      await read(await runTurn("L1", "SCENARIO", `line ${i}`, { db, stream }));
      const system = stream.mock.calls[0][0].system!;
      seen.push(["Do not give in at once", "decide now", "You have already decided"].filter((s) => system.includes(s)).join("+"));
    }
    expect(seen).toEqual([...Array(9).fill("Do not give in at once"), "decide now", "You have already decided"]);
    expect(state.turns).toHaveLength(23);
  });

  it("is closed until the scene starts, even while the warm-up is open", async () => {
    const { db } = make();
    await startConversation("L1", "WARMUP", db);
    await expect(runTurn("L1", "SCENARIO", "hello", { db, stream: reply("x") })).rejects.toMatchObject({ reason: "closed" });
  });
});

describe("finishConversation - scenario", () => {
  const goal = { outcome: "reached" as const, note: "The receptionist agreed to Friday for free.", quote: "I am a regular guest" };
  const empty: ConversationAnalysis = { findings: [], topIssues: [], strengths: [] };

  async function played(over: Partial<FakeState> = {}) {
    const fake = make(over);
    await startConversation("L1", "SCENARIO", fake.db);
    for (const line of ["I want to move my booking.", "I am a regular guest, so please no fee."]) {
      await read(await runTurn("L1", "SCENARIO", line, { db: fake.db, stream: reply("All right.") }));
    }
    return fake;
  }

  it("tells the analysis the role and the goal, and stores the verdict", async () => {
    const { db, state } = await played();
    const analyse = vi.fn(async (_args: CompleteArgs) => ({ ...empty, goal }));
    const res = await finishConversation("L1", "SCENARIO", "review", { db, analyse, now: NOW });
    expect(analyse.mock.calls[0][0].system).toContain(scenario.goal);
    expect(res.review?.goal).toEqual(goal);
    expect((state.sessions[0].review as { goal: unknown }).goal).toEqual(goal);
  });

  it.each(["I am the owner of this hotel", "All right.", "guest"])("keeps the verdict but not a phrase the learner did not say or a single word: %s", async (quote) => {
    const { db } = await played();
    const res = await finishConversation("L1", "SCENARIO", "review", { db, analyse: async () => ({ ...empty, goal: { ...goal, quote } }), now: NOW });
    expect(res.review?.goal).toEqual({ ...goal, quote: null });
  });

  it("a missing verdict is null and does not cost the review", async () => {
    const { db } = await played();
    const res = await finishConversation("L1", "SCENARIO", "review", { db, analyse: async () => empty, now: NOW });
    expect(res).toMatchObject({ status: "ANALYZED", review: { goal: null } });
  });

  it("a warm-up review has no goal and its analysis is not told one", async () => {
    const { db } = make();
    await startConversation("L1", "WARMUP", db);
    for (const line of ["I love it.", "Every summer."]) await read(await runTurn("L1", "WARMUP", line, { db, stream: reply("Nice."), check: async () => null }));
    const analyse = vi.fn(async (_args: CompleteArgs) => ({ ...empty, goal }));
    const res = await finishConversation("L1", "WARMUP", "review", { db, analyse, now: NOW });
    expect(res.review).not.toHaveProperty("goal");
    expect(analyse.mock.calls[0][0].system).not.toContain(scenario.goal);
  });

  it("a word the warm-up credited gets no second credit; a new one does", async () => {
    const { db, state } = await played();
    state.sessions.push({ id: "w", lessonId: "L1", mode: "WARMUP", status: "ANALYZED", review: { vocabCredit: ["v1"] }, createdAt: NOW, endedAt: NOW });
    const res = await finishConversation("L1", "SCENARIO", "review", { db, analyse: async () => ({ ...empty, goal }), now: NOW });
    expect(res.review?.usedWords?.map((w) => w.id)).toEqual(["v1", "v2"]);
    expect(res.review?.vocabCredit).toEqual(["v2"]);
    expect(state.vocab.find((v) => v.id === "v1")?.correctStreak).toBeUndefined();
  });

  it("skipping before the start closes only the scene", async () => {
    const { db } = make();
    await startConversation("L1", "WARMUP", db);
    expect((await finishConversation("L1", "SCENARIO", "skip", { db })).status).toBe("SKIPPED");
    expect((await getConversation("L1", "WARMUP", db)).status).toBe("ACTIVE");
  });
});
