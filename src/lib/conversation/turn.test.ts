// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../db", () => ({ prisma: {} }));
vi.mock("@/lib/llm", () => ({ stream: vi.fn(), complete: vi.fn(async () => "{\"fix\":null}") }));

import type { CompleteArgs } from "../llm/types";
import { makeFakeDb, type FakeState } from "./fakeConversationDb";
import { MAX_TURN_CHARS } from "./rules";
import { LessonNotFoundError, PartnerUnavailableError, startConversation, TurnAbortedError, TurnRejectedError } from "./session";
import { __resetInFlight, runTurn } from "./turn";
import { checkTurn } from "./quickFix";
import type { QuickFix } from "../prompts/quickFix";

const INTRO = "Hi! Let us talk about your working day and what you enjoy about it.";
const WRAP = "This is the last reply";
const NO_Q = "In THIS reply ask NO question at all";
const H = '{"fix":null}\n';
const lesson = {
  id: "L1",
  theme: "work",
  plan: {
    sections: { warmup: { intro: INTRO, questions: ["What do you do at work?", "Who do you work with?"] } },
    meta: { grammarTopicId: "g1", vocabIds: ["v1", "v2"] },
  },
};

async function readAll(s: ReadableStream<Uint8Array>): Promise<string> {
  const reader = s.getReader();
  const dec = new TextDecoder();
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out += dec.decode(value, { stream: true });
  }
  return out + dec.decode();
}

function gen(chunks: string[], failAfter?: number) {
  return async function* (): AsyncGenerator<string> {
    for (let i = 0; i < chunks.length; i++) {
      if (failAfter !== undefined && i === failAfter) throw new Error("socket closed");
      yield chunks[i];
    }
    if (failAfter !== undefined && failAfter >= chunks.length) throw new Error("socket closed");
  };
}

async function setup(extra: Partial<FakeState> = {}) {
  const fake = makeFakeDb({
    lessons: [lesson],
    grammarTopics: [{ id: "g1", title: "Present Perfect", name: "RAW", description: "Past with present result." }],
    vocab: [
      { id: "v1", headword: "deadline" },
      { id: "v2", headword: "colleague" },
    ],
    ...extra,
  });
  await startConversation("L1", "WARMUP", fake.db);
  fake.state.log.length = 0;
  return fake;
}

function addLearnerTurns(state: FakeState, n: number) {
  const sid = state.sessions[0].id;
  let idx = Math.max(...state.turns.map((t) => t.turnIndex));
  for (let i = 0; i < n; i++) {
    state.turns.push({ id: `l${i}`, lessonId: "L1", sessionId: sid, role: "learner", text: `answer ${i}`, turnIndex: ++idx, corrections: null, createdAt: new Date() });
    state.turns.push({ id: `p${i}`, lessonId: "L1", sessionId: sid, role: "partner", text: `reply ${i}`, turnIndex: ++idx, corrections: null, createdAt: new Date() });
  }
}

beforeEach(() => __resetInFlight());

describe("runTurn - due mistake as a background target", () => {
  const due = {
    id: "e1", lessonId: "L0", grammarTopicId: "g2", category: "Past Simple", description: "- I goed -> I went", source: "EXERCISE", status: "REVIEWING",
    correctStreak: 0, nextReviewAt: new Date(2026, 11, 1), createdAt: new Date(2026, 10, 1), masteredAt: null,
  };
  const topics = [
    { id: "g1", title: "Present Perfect", name: "RAW", description: null },
    { id: "g2", title: "Past Simple", name: "RAW2", description: null },
  ];
  const now = new Date(2026, 11, 31, 10);

  it("gives the partner the topic title, never the example", async () => {
    const { db } = await setup({ grammarTopics: topics, errorRecords: [due] });
    const stream = vi.fn((_args: CompleteArgs) => gen(["Nice."])());
    await readAll(await runTurn("L1", "WARMUP", "hello", { db, stream, now }));
    const system = stream.mock.calls[0][0].system;
    expect(system).toContain('the structure "Present Perfect" and the structure "Past Simple"');
    expect(system).not.toContain("goed");
  });

  it("a failing lookup never breaks the turn", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { db } = await setup({ grammarTopics: topics, errorRecords: [due] });
    vi.spyOn(db.errorRecord, "findFirst").mockRejectedValue(new Error("db down") as never);
    expect(await readAll(await runTurn("L1", "WARMUP", "hello", { db, stream: gen(["Nice."]), now }))).toBe(`${H}Nice.`);
    vi.restoreAllMocks();
  });
});

describe("runTurn - validation", () => {
  it("rejects empty and whitespace-only text as invalid", async () => {
    const { db } = await setup();
    for (const text of ["", "   \n "]) {
      const err = await runTurn("L1", "WARMUP", text, { db, stream: gen(["x"]) }).catch((e) => e);
      expect(err).toBeInstanceOf(TurnRejectedError);
      expect(err.reason).toBe("invalid");
    }
  });

  it(`rejects text longer than ${MAX_TURN_CHARS} chars as invalid`, async () => {
    const { db } = await setup();
    const err = await runTurn("L1", "WARMUP", "a".repeat(MAX_TURN_CHARS + 1), { db, stream: gen(["x"]) }).catch((e) => e);
    expect(err).toBeInstanceOf(TurnRejectedError);
    expect(err.reason).toBe("invalid");
  });

  it("missing lesson -> LessonNotFoundError", async () => {
    const { db } = await setup();
    await expect(runTurn("nope", "WARMUP", "hello", { db, stream: gen(["x"]) })).rejects.toBeInstanceOf(LessonNotFoundError);
  });

  it("SKIPPED session -> closed", async () => {
    const { db, state } = await setup();
    state.sessions[0].status = "SKIPPED";
    const err = await runTurn("L1", "WARMUP", "hello", { db, stream: gen(["x"]) }).catch((e) => e);
    expect(err).toBeInstanceOf(TurnRejectedError);
    expect(err.reason).toBe("closed");
  });

  it("no session yet -> closed", async () => {
    const { db } = makeFakeDb({ lessons: [lesson] });
    const err = await runTurn("L1", "WARMUP", "hello", { db, stream: gen(["x"]) }).catch((e) => e);
    expect(err.reason).toBe("closed");
  });

  it("14 learner turns -> limit", async () => {
    const { db, state } = await setup();
    addLearnerTurns(state, 14);
    const err = await runTurn("L1", "WARMUP", "hello", { db, stream: gen(["x"]) }).catch((e) => e);
    expect(err).toBeInstanceOf(TurnRejectedError);
    expect(err.reason).toBe("limit");
  });
});

describe("runTurn - streaming", () => {
  it("persists the learner turn before calling the provider, streams deltas unchanged, then persists the partner turn", async () => {
    const { db, state } = await setup();
    let seenAtCall: { role: string; text: string; turnIndex: number }[] = [];
    let args: CompleteArgs | null = null;
    const stream = (a: CompleteArgs) => {
      args = a;
      seenAtCall = state.turns.map((t) => ({ role: t.role, text: t.text, turnIndex: t.turnIndex }));
      return gen(["Oh nice", ", tell me", " more!"])();
    };
    const s = await runTurn("L1", "WARMUP", "  I work as a nurse.  ", { db, stream });
    expect(seenAtCall).toEqual([
      { role: "partner", text: INTRO, turnIndex: 0 },
      { role: "learner", text: "I work as a nurse.", turnIndex: 1 },
    ]);
    expect(await readAll(s)).toBe(H + "Oh nice, tell me more!");
    const turns = state.turns.sort((a, b) => a.turnIndex - b.turnIndex);
    expect(turns.map((t) => [t.role, t.text, t.turnIndex])).toEqual([
      ["partner", INTRO, 0],
      ["learner", "I work as a nurse.", 1],
      ["partner", "Oh nice, tell me more!", 2],
    ]);
    expect(turns.every((t) => t.sessionId === state.sessions[0].id && t.lessonId === "L1")).toBe(true);
    // prompt built from lesson data and full history
    const a = args as unknown as CompleteArgs;
    expect(a.messages).toEqual([
      { role: "assistant", content: INTRO },
      { role: "user", content: "I work as a nurse." },
    ]);
    expect(a.system).toContain("Work & careers");
    expect(a.system).toContain("B1");
    expect(a.system).toContain("hiking, films");
    expect(a.system).toContain('the structure "Present Perfect"');
    expect(a.system).not.toContain("Past with present result."); // M5c final: title only, no description
    expect(a.system).not.toContain(NO_Q); // only one partner turn so far
    expect(a.system).toContain("deadline, colleague");
    expect(a.system).not.toContain("Who do you work with?"); // M5c: no questions list
    expect(a.system).not.toContain(WRAP);
  });

  it("asks the partner to wrap up exactly on the 10th learner turn", async () => {
    for (const [prior, expected] of [[8, false], [9, true], [10, false]] as const) {
      __resetInFlight();
      const { db, state } = await setup();
      addLearnerTurns(state, prior);
      const spy = vi.fn((a: CompleteArgs) => gen(["ok"])());
      await readAll(await runTurn("L1", "WARMUP", "hello", { db, stream: spy }));
      expect(spy.mock.calls[0][0].system?.includes(WRAP)).toBe(expected);
    }
  });

  it("forbids a question when the last two partner turns (the opening counts) both asked one", async () => {
    const cases: [string, string, boolean][] = [
      ["What do you do?", "Nice! Do you like it?", true],
      ["What do you do.", "Nice! Do you like it?", false],
      ["What do you do?", "Nice, I like my job too.", false],
    ];
    for (const [opening, reply, expected] of cases) {
      __resetInFlight();
      const { db, state } = await setup();
      const sid = state.sessions[0].id;
      state.turns[0].text = opening;
      state.turns.push({ id: "lx", lessonId: "L1", sessionId: sid, role: "learner", text: "I test apps", turnIndex: 1, corrections: null, createdAt: new Date() });
      state.turns.push({ id: "px", lessonId: "L1", sessionId: sid, role: "partner", text: reply, turnIndex: 2, corrections: null, createdAt: new Date() });
      const spy = vi.fn((a: CompleteArgs) => gen(["ok"])());
      await readAll(await runTurn("L1", "WARMUP", "yes I do", { db, stream: spy, check: async () => null }));
      expect(spy.mock.calls[0][0].system?.includes(NO_Q)).toBe(expected);
    }
  });

  it("only the LAST two partner turns count: an older question does not forbid one", async () => {
    const { db, state } = await setup();
    const sid = state.sessions[0].id;
    state.turns[0].text = "What do you do?";
    const add = (id: string, role: "learner" | "partner", text: string, turnIndex: number) =>
      state.turns.push({ id, lessonId: "L1", sessionId: sid, role, text, turnIndex, corrections: null, createdAt: new Date() });
    add("l1", "learner", "I test apps", 1);
    add("p1", "partner", "Nice, I like testing too.", 2);
    add("l2", "learner", "cool", 3);
    add("p2", "partner", "Which apps?", 4);
    const spy = vi.fn((a: CompleteArgs) => gen(["ok"])());
    await readAll(await runTurn("L1", "WARMUP", "mobile ones", { db, stream: spy, check: async () => null }));
    expect(spy.mock.calls[0][0].system).not.toContain(NO_Q);
  });

  it("early failure removes the learner turn and marks the session UNAVAILABLE", async () => {
    const { db, state } = await setup();
    const err = await runTurn("L1", "WARMUP", "hello", { db, stream: gen(["never"], 0) }).catch((e) => e);
    expect(err).toBeInstanceOf(PartnerUnavailableError);
    expect(state.turns).toHaveLength(1);
    expect(state.turns[0].role).toBe("partner");
    expect(state.sessions[0].status).toBe("UNAVAILABLE");
    expect(state.log).toEqual(["turn.create:learner", "turn.delete", "session.updateMany:UNAVAILABLE:1"]);
  });

  it("early failure never reopens a session that was skipped meanwhile", async () => {
    const { db, state } = await setup();
    const stream = () => {
      state.sessions[0].status = "SKIPPED"; // skip lands while the provider is being contacted
      return gen([], 0)();
    };
    await expect(runTurn("L1", "WARMUP", "hello", { db, stream })).rejects.toBeInstanceOf(PartnerUnavailableError);
    expect(state.sessions[0].status).toBe("SKIPPED");
  });

  it("a skip that lands while a turn streams is kept after the stream ends (UNAVAILABLE session)", async () => {
    const { db, state } = await setup();
    state.sessions[0].status = "UNAVAILABLE";
    const s = await runTurn("L1", "WARMUP", "hello", { db, stream: gen(["Hi", " there"]) });
    state.sessions[0].status = "SKIPPED";
    expect(await readAll(s)).toBe(H + "Hi there");
    expect(state.sessions[0].status).toBe("SKIPPED");
  });

  it("a prompt-context failure leaves no learner row and releases the guard", async () => {
    const { db, state } = await setup();
    const realFindFirst = db.profile.findFirst;
    (db.profile as { findFirst: unknown }).findFirst = async () => {
      throw new Error("db down");
    };
    const stream = vi.fn(() => gen(["x"])());
    await expect(runTurn("L1", "WARMUP", "hello", { db, stream })).rejects.toThrow("db down");
    expect(stream).not.toHaveBeenCalled();
    expect(state.turns.filter((t) => t.role === "learner")).toHaveLength(0);
    (db.profile as { findFirst: unknown }).findFirst = realFindFirst;
    expect(await readAll(await runTurn("L1", "WARMUP", "again", { db, stream: gen(["ok"]) }))).toBe(H + "ok");
  });

  it("early failure when the provider throws synchronously is also PartnerUnavailableError", async () => {
    const { db, state } = await setup();
    const stream = () => {
      throw new Error("ECONNREFUSED");
    };
    await expect(runTurn("L1", "WARMUP", "hello", { db, stream })).rejects.toBeInstanceOf(PartnerUnavailableError);
    expect(state.turns).toHaveLength(1);
  });

  it("failure after one delta ends the stream with the marker and keeps the partial text (no marker) as the partner turn", async () => {
    const { db, state } = await setup();
    const s = await runTurn("L1", "WARMUP", "hello", { db, stream: gen(["Partial reply", " more"], 1) });
    expect(await readAll(s)).toBe(H + "Partial reply\n[connection lost]");
    const partner = state.turns.filter((t) => t.role === "partner" && t.turnIndex === 2);
    expect(partner).toHaveLength(1);
    expect(partner[0].text).toBe("Partial reply");
    expect(state.turns.find((t) => t.role === "learner")?.text).toBe("hello");
  });

  it("single-flight: a second turn while the first is unread is busy; after it completes a new turn is accepted", async () => {
    const { db, state } = await setup();
    const first = await runTurn("L1", "WARMUP", "one", { db, stream: gen(["a", "b"]) });
    const err = await runTurn("L1", "WARMUP", "two", { db, stream: gen(["x"]) }).catch((e) => e);
    expect(err).toBeInstanceOf(TurnRejectedError);
    expect(err.reason).toBe("busy");
    expect(state.turns.filter((t) => t.role === "learner")).toHaveLength(1);
    expect(await readAll(first)).toBe(H + "ab");
    const second = await runTurn("L1", "WARMUP", "two", { db, stream: gen(["c"]) });
    expect(await readAll(second)).toBe(H + "c");
    expect(state.turns.sort((a, b) => a.turnIndex - b.turnIndex).map((t) => t.text)).toEqual([INTRO, "one", "ab", "two", "c"]);
  });

  it("releases the guard after an early failure and after a consumer cancel", async () => {
    const { db } = await setup();
    await runTurn("L1", "WARMUP", "one", { db, stream: gen([], 0) }).catch(() => undefined);
    const s = await runTurn("L1", "WARMUP", "two", { db, stream: gen(["a", "b", "c"]) });
    await s.cancel();
    const again = await runTurn("L1", "WARMUP", "three", { db, stream: gen(["ok"]) });
    expect(await readAll(again)).toBe(H + "ok");
  });

  it("releases the guard when the turn is rejected", async () => {
    const { db, state } = await setup();
    state.sessions[0].status = "SKIPPED";
    await runTurn("L1", "WARMUP", "one", { db, stream: gen(["a"]) }).catch(() => undefined);
    state.sessions[0].status = "ACTIVE";
    expect(await readAll(await runTurn("L1", "WARMUP", "two", { db, stream: gen(["a"]) }))).toBe(H + "a");
  });

  it("an UNAVAILABLE session becomes ACTIVE again on a successful turn", async () => {
    const { db, state } = await setup();
    state.sessions[0].status = "UNAVAILABLE";
    await readAll(await runTurn("L1", "WARMUP", "hello", { db, stream: gen(["hi"]) }));
    expect(state.sessions[0].status).toBe("ACTIVE");
  });
});

const FIX: QuickFix = { original: "I work as nurse", corrected: "I work as a nurse", note: "Use 'a' before a job." };

/** Async iterable over chunks whose iterator records return() calls (generation cancelled). */
function trackedStream(chunks: string[]) {
  const returned = vi.fn();
  const make = () => {
    let i = 0;
    const it: AsyncIterator<string> = {
      next: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true, value: undefined }),
      return: async () => {
        returned();
        i = chunks.length;
        return { done: true, value: undefined };
      },
    };
    return { [Symbol.asyncIterator]: () => it };
  };
  return { stream: make, returned };
}

describe("runTurn - quick fix header", () => {
  it("persists the learner turn, then checks it, then starts the partner; header first; fix stored on the learner turn", async () => {
    const { db, state } = await setup();
    const order: string[] = [];
    const check = vi.fn(async (text: string, ctx: { level: string }) => {
      order.push(`check:${state.turns.some((t) => t.role === "learner" && t.text === text)}`);
      void ctx;
      return FIX;
    });
    const stream = () => {
      order.push(`stream:${JSON.stringify(state.turns.find((t) => t.role === "learner")?.quickFix)}`);
      return gen(["Oh", " nice."])();
    };
    const s = await runTurn("L1", "WARMUP", " I work as nurse ", { db, stream, check });
    expect(check).toHaveBeenCalledWith("I work as nurse", { level: "B1" });
    expect(order).toEqual(["check:true", `stream:${JSON.stringify(FIX)}`]);
    const body = await readAll(s);
    const nl = body.indexOf("\n");
    expect(JSON.parse(body.slice(0, nl))).toEqual({ fix: FIX });
    expect(body.slice(nl + 1)).toBe("Oh nice.");
    expect(state.turns.find((t) => t.role === "learner")?.quickFix).toEqual(FIX);
    expect(state.turns.find((t) => t.role === "partner" && t.turnIndex === 2)?.text).toBe("Oh nice.");
  });

  it("a failing or timed-out check sends {fix:null} and the partner text is unaffected", async () => {
    const checks = [
      async () => {
        throw new Error("boom");
      },
      (text: string, ctx: { level: string }) =>
        checkTurn(text, ctx, { complete: () => new Promise<string>(() => {}), timeoutMs: 5 }),
      async () => null,
    ];
    for (const check of checks) {
      __resetInFlight();
      const { db, state } = await setup();
      expect(await readAll(await runTurn("L1", "WARMUP", "hello", { db, stream: gen(["Hi", " there."]), check }))).toBe(H + "Hi there.");
      expect(state.turns.find((t) => t.role === "learner")?.quickFix ?? null).toBeNull();
      expect(state.turns.find((t) => t.role === "partner" && t.turnIndex === 2)?.text).toBe("Hi there.");
    }
  });

  it("the turn is busy while the check runs", async () => {
    const { db } = await setup();
    let release: (v: QuickFix | null) => void = () => {};
    const check = () => new Promise<QuickFix | null>((r) => (release = r));
    const pending = runTurn("L1", "WARMUP", "one", { db, stream: gen(["a"]), check });
    await new Promise((r) => setTimeout(r, 0));
    const err = await runTurn("L1", "WARMUP", "two", { db, stream: gen(["x"]) }).catch((e) => e);
    expect(err).toBeInstanceOf(TurnRejectedError);
    expect(err.reason).toBe("busy");
    release(null);
    expect(await readAll(await pending)).toBe(H + "a");
  });

  it("a request aborted during the check never calls the partner, keeps the learner turn and releases the guard", async () => {
    const { db, state } = await setup();
    const ac = new AbortController();
    const stream = vi.fn(() => gen(["never"])());
    const check = async () => {
      ac.abort();
      return FIX;
    };
    const err = await runTurn("L1", "WARMUP", "I goed home", { db, stream, check, signal: ac.signal }).catch((e) => e);
    expect(err).toBeInstanceOf(TurnAbortedError);
    expect(stream).not.toHaveBeenCalled();
    expect(state.turns.filter((t) => t.role === "learner").map((t) => t.text)).toEqual(["I goed home"]);
    expect(state.turns.some((t) => t.role === "partner" && t.turnIndex > 0)).toBe(false);
    expect(state.sessions[0].status).toBe("ACTIVE");
    // guard released: the next turn is accepted
    expect(await readAll(await runTurn("L1", "WARMUP", "again", { db, stream: gen(["ok"]), check: async () => null }))).toBe(H + "ok");
  });

  it("a signal that is not aborted changes nothing", async () => {
    const { db } = await setup();
    const ac = new AbortController();
    expect(await readAll(await runTurn("L1", "WARMUP", "hello", { db, stream: gen(["Hi."]), check: async () => null, signal: ac.signal }))).toBe(H + "Hi.");
  });

  it("early partner failure removes the learner turn with its quick fix; nothing is streamed", async () => {
    const { db, state } = await setup();
    const err = await runTurn("L1", "WARMUP", "hello", { db, stream: gen([], 0), check: async () => FIX }).catch((e) => e);
    expect(err).toBeInstanceOf(PartnerUnavailableError);
    expect(state.turns.filter((t) => t.role === "learner")).toHaveLength(0);
    expect(state.log).toEqual(["turn.create:learner", "turn.update", "turn.delete", "session.updateMany:UNAVAILABLE:1"]);
  });
});

describe("runTurn - one-question guard", () => {
  it("drops text after the first question, cancels generation, and stores exactly the streamed text", async () => {
    const { db, state } = await setup();
    const { stream, returned } = trackedStream(["Nice! I love hiking too. Do you go", " often? And where", " do you go?"]);
    const s = await runTurn("L1", "WARMUP", "hello", { db, stream, check: async () => null });
    const body = await readAll(s);
    expect(body).toBe(H + "Nice! I love hiking too. Do you go often?");
    expect(returned).toHaveBeenCalledTimes(1);
    expect(state.turns.find((t) => t.role === "partner" && t.turnIndex === 2)?.text).toBe("Nice! I love hiking too. Do you go often?");
  });

  it("the first delta also passes the guard", async () => {
    const { db, state } = await setup();
    const { stream, returned } = trackedStream(["Really? Why? Tell me.", " More"]);
    const body = await readAll(await runTurn("L1", "WARMUP", "hello", { db, stream, check: async () => null }));
    expect(body).toBe(H + "Really?");
    expect(returned).toHaveBeenCalledTimes(1);
    expect(state.turns.find((t) => t.role === "partner" && t.turnIndex === 2)?.text).toBe("Really?");
  });

  it("a trailing question at the end of the stream is kept (flushed)", async () => {
    const { db, state } = await setup();
    const { stream, returned } = trackedStream(["That sounds fun. How was", " it?"]);
    const body = await readAll(await runTurn("L1", "WARMUP", "hello", { db, stream, check: async () => null }));
    expect(body).toBe(H + "That sounds fun. How was it?");
    expect(returned).not.toHaveBeenCalled();
    expect(state.turns.find((t) => t.role === "partner" && t.turnIndex === 2)?.text).toBe("That sounds fun. How was it?");
  });

  it("a held question mark before a connection loss is streamed before the marker and stored", async () => {
    const { db, state } = await setup();
    const body = await readAll(await runTurn("L1", "WARMUP", "hello", { db, stream: gen(["How are you?", " x"], 1), check: async () => null }));
    expect(body).toBe(H + "How are you?\n[connection lost]");
    expect(state.turns.find((t) => t.role === "partner" && t.turnIndex === 2)?.text).toBe("How are you?");
  });
});

/** readAll capped by a timeout so a stalled stream fails the test instead of freezing the suite. */
async function readCapped(s: ReadableStream<Uint8Array>, ms = 500): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      readAll(s),
      new Promise<string>((_, reject) => {
        timer = setTimeout(() => reject(new Error("STALLED")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

describe("runTurn - stream never stalls on held or empty text", () => {
  const cases: [string, string[], string][] = [
    ["a lone '?' delta then a new sentence", ["How are you", "?", " Fine."], "How are you?"],
    ["'?' then whitespace-only then a question", ["Hi", "?", " ", "And you?"], "Hi?"],
    ["an empty delta in the middle", ["Hello", "", " there."], "Hello there."],
    ["a lone '?' as the very last delta", ["How are you", "?"], "How are you?"],
  ];
  for (const [name, chunks, expected] of cases) {
    it(name, async () => {
      const { db, state } = await setup();
      const body = await readCapped(await runTurn("L1", "WARMUP", "hello", { db, stream: gen(chunks), check: async () => null }));
      expect(body).toBe(H + expected);
      expect(state.turns.find((t) => t.role === "partner" && t.turnIndex === 2)?.text).toBe(expected);
      // guard released
      expect(await readCapped(await runTurn("L1", "WARMUP", "again", { db, stream: gen(["ok"]), check: async () => null }))).toBe(H + "ok");
    });
  }
});

describe("runTurn - quick fix robustness", () => {
  it("a fix with quotes and a newline still yields a single-line, parseable header", async () => {
    const { db } = await setup();
    const tricky: QuickFix = { original: 'he said "hi"\nthen', corrected: 'he said "hello"', note: 'Use "hello".' };
    const body = await readCapped(await runTurn("L1", "WARMUP", "hello", { db, stream: gen(["Ok."]), check: async () => tricky }));
    const nl = body.indexOf("\n");
    expect(JSON.parse(body.slice(0, nl))).toEqual({ fix: tricky });
    expect(body.slice(nl + 1)).toBe("Ok.");
  });

  it("warns (without the learner text) when the check or the quickFix update fails, and the turn goes on", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { db } = await setup();
      const body = await readCapped(
        await runTurn("L1", "WARMUP", "my secret sentence", {
          db,
          stream: gen(["Ok."]),
          check: async () => {
            throw new Error("boom");
          },
        }),
      );
      expect(body).toBe(H + "Ok.");
      expect(warn).toHaveBeenCalledTimes(1);

      __resetInFlight();
      const second = await setup();
      (second.db.conversationTurn as { update: unknown }).update = async () => {
        throw new Error("db down");
      };
      const body2 = await readCapped(await runTurn("L1", "WARMUP", "my secret sentence", { db: second.db, stream: gen(["Ok."]), check: async () => FIX }));
      expect(body2).toBe(H + "Ok.");
      expect(warn).toHaveBeenCalledTimes(2);
      for (const call of warn.mock.calls) expect(call.join(" ")).not.toContain("my secret sentence");
    } finally {
      warn.mockRestore();
    }
  });
});
