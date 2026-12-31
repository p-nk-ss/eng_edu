// @vitest-environment node
import { describe, it, expect, vi } from "vitest";

vi.mock("../db", () => ({ prisma: {} }));

import { makeFakeDb } from "./fakeConversationDb";
import { getConversation, LessonNotFoundError, setConversationStatus, startConversation } from "./session";
import { chatMeta } from "./sessionMeta";

const INTRO = "Hi! Let us talk about your working day and what you enjoy about it.";
const lesson = { id: "L1", theme: "work", plan: { sections: { warmup: { intro: INTRO, questions: ["What do you do?"] } }, meta: { grammarTopicId: null, vocabIds: [] } } };

describe("conversation session", () => {
  it("getConversation on a lesson without a session -> empty state", async () => {
    const { db } = makeFakeDb({ lessons: [lesson] });
    expect(await getConversation("L1", "WARMUP", db)).toEqual({ status: null, turns: [], review: null });
  });

  it("start creates the session and the partner opening turn from the plan intro", async () => {
    const { db, state } = makeFakeDb({ lessons: [lesson] });
    const res = await startConversation("L1", "WARMUP", db);
    expect(res.status).toBe("ACTIVE");
    expect(res.review).toBeNull();
    expect(res.turns).toHaveLength(1);
    expect(res.turns[0]).toMatchObject({ role: "partner", text: INTRO, turnIndex: 0, corrections: null });
    expect(state.sessions).toHaveLength(1);
    expect(state.sessions[0]).toMatchObject({ lessonId: "L1", mode: "WARMUP", status: "ACTIVE" });
    expect(state.turns[0].sessionId).toBe(state.sessions[0].id);
  });

  it("second start returns the same turns without duplicating", async () => {
    const { db, state } = makeFakeDb({ lessons: [lesson] });
    const first = await startConversation("L1", "WARMUP", db);
    const second = await startConversation("L1", "WARMUP", db);
    expect(second).toEqual(first);
    expect(state.sessions).toHaveLength(1);
    expect(state.turns).toHaveLength(1);
  });

  it("start on a session created concurrently (unique violation) re-reads it", async () => {
    const { db, state } = makeFakeDb({ lessons: [lesson] });
    const origFind = db.conversationSession.findUnique;
    let calls = 0;
    // first lookup misses (as if the other request had not committed yet)
    (db.conversationSession as unknown as { findUnique: unknown }).findUnique = async (args: unknown) => {
      calls++;
      if (calls === 1) {
        await startConversation("L1", "WARMUP", { ...db, conversationSession: { ...db.conversationSession, findUnique: origFind } } as typeof db);
        return null;
      }
      return (origFind as (a: unknown) => Promise<unknown>)(args);
    };
    const res = await startConversation("L1", "WARMUP", db);
    expect(res.turns).toHaveLength(1);
    expect(state.sessions).toHaveLength(1);
  });

  it("start on a missing lesson -> LessonNotFoundError", async () => {
    const { db } = makeFakeDb();
    await expect(startConversation("nope", "WARMUP", db)).rejects.toBeInstanceOf(LessonNotFoundError);
  });

  it("getConversation returns turns ordered by turnIndex and the stored review", async () => {
    const review = { topIssues: ["tense"], counts: { minor: 1, moderate: 0, major: 0 }, errorsAdded: 0 };
    const { db, state } = makeFakeDb({ lessons: [lesson] });
    await startConversation("L1", "WARMUP", db);
    const sid = state.sessions[0].id;
    state.turns.push(
      { id: "x2", lessonId: "L1", sessionId: sid, role: "partner", text: "b", turnIndex: 2, corrections: null, createdAt: new Date() },
      { id: "x1", lessonId: "L1", sessionId: sid, role: "learner", text: "a", turnIndex: 1, corrections: [{ c: 1 }], quickFix: { original: "a", corrected: "b", note: "n" }, createdAt: new Date() },
    );
    state.sessions[0].status = "ANALYZED";
    state.sessions[0].review = review;
    const res = await getConversation("L1", "WARMUP", db);
    expect(res.status).toBe("ANALYZED");
    expect(res.review).toEqual(review);
    expect(res.turns.map((t) => t.turnIndex)).toEqual([0, 1, 2]);
    expect(res.turns[1]).toEqual({ id: "x1", role: "learner", text: "a", turnIndex: 1, corrections: [{ c: 1 }], quickFix: { original: "a", corrected: "b", note: "n" } });
    expect(res.turns[2].quickFix).toBeNull();
  });

  it("setConversationStatus SKIPPED creates the session if missing and sets endedAt", async () => {
    const { db, state } = makeFakeDb({ lessons: [lesson] });
    const res = await setConversationStatus("L1", "WARMUP", "SKIPPED", db);
    expect(res.status).toBe("SKIPPED");
    expect(state.sessions[0].endedAt).toBeInstanceOf(Date);
  });

  it("setConversationStatus SKIPPED on an active session sets status and endedAt", async () => {
    const { db, state } = makeFakeDb({ lessons: [lesson] });
    await startConversation("L1", "WARMUP", db);
    await setConversationStatus("L1", "WARMUP", "SKIPPED", db);
    expect(state.sessions[0].status).toBe("SKIPPED");
    expect(state.sessions[0].endedAt).toBeInstanceOf(Date);
  });

  it("setConversationStatus UNAVAILABLE marks an active session without ending it", async () => {
    const { db, state } = makeFakeDb({ lessons: [lesson] });
    await startConversation("L1", "WARMUP", db);
    await setConversationStatus("L1", "WARMUP", "UNAVAILABLE", db);
    expect(state.sessions[0].status).toBe("UNAVAILABLE");
    expect(state.sessions[0].endedAt).toBeNull();
  });

  it("setConversationStatus never overwrites ANALYZED", async () => {
    const { db, state } = makeFakeDb({ lessons: [lesson] });
    await startConversation("L1", "WARMUP", db);
    state.sessions[0].status = "ANALYZED";
    await setConversationStatus("L1", "WARMUP", "SKIPPED", db);
    await setConversationStatus("L1", "WARMUP", "UNAVAILABLE", db);
    expect(state.sessions[0].status).toBe("ANALYZED");
    expect(state.sessions[0].endedAt).toBeNull();
  });

  it("UNAVAILABLE does not reopen a SKIPPED session", async () => {
    const { db, state } = makeFakeDb({ lessons: [lesson] });
    await setConversationStatus("L1", "WARMUP", "SKIPPED", db);
    await setConversationStatus("L1", "WARMUP", "UNAVAILABLE", db);
    expect(state.sessions[0].status).toBe("SKIPPED");
  });

  it("setConversationStatus on a missing lesson -> LessonNotFoundError", async () => {
    const { db } = makeFakeDb();
    await expect(setConversationStatus("nope", "WARMUP", "SKIPPED", db)).rejects.toBeInstanceOf(LessonNotFoundError);
  });
});

describe("session metadata", () => {
  const lessons = [{ id: "L1", theme: null, plan: { sections: { warmup: { intro: "Hi! How is work?", questions: [] } } } }];

  it("a started conversation records the chat prompts and models, outside the state sent to the browser", async () => {
    const { db, state } = makeFakeDb({ lessons });
    await startConversation("L1", "WARMUP", db);
    expect(state.sessions[0].meta).toEqual(chatMeta("WARMUP"));
    expect(await getConversation("L1", "WARMUP", db)).not.toHaveProperty("meta");
  });

  it("a conversation skipped before it started has none", async () => {
    const { db, state } = makeFakeDb({ lessons });
    await setConversationStatus("L1", "WARMUP", "SKIPPED", db);
    expect(state.sessions[0].meta).toBeNull();
  });
});
