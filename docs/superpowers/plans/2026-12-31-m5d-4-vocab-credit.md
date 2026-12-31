# M5d-4 Conversation Vocabulary Credit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Count target words used correctly in the conversation towards vocabulary progress.

**Architecture:** `finishWarmup` credits words inside its existing transaction and stores their ids in the review JSON. `recordAnswer` reads those ids so one lesson gives at most one correct credit per word.

**Tech Stack:** TypeScript, Prisma 7, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-31-m5d-conversation-learning-loop-design.md` §4

**Requires:** M5d-3 (`usedWords`, `usesHeadword`).

## Global Constraints

- Run `npm ci` once; `npm test` and `npx tsc --noEmit` must pass before every commit.
- Branch `feature/m5d-conversation-learning-loop`, never `main`. Commit trailer: as `CLAUDE.md` requires.
- No migration. Queries inside transactions run one by one.
- The conversation never produces a wrong vocabulary outcome.

## Review Focus

- Finish pressed twice or in two tabs: credited once. (Task 1)
- Spoken correctly, then wrong in an exercise: the word drops to `LEARNING`, streak 0. (Task 2)
- Spoken correctly, then right in an exercise: streak grows by 1 for the lesson, not 2. (Task 2)
- Word already `KNOWN`: its original `masteredAt` stays. (Task 1)
- Older reviews without `vocabCredit`, or a skipped conversation: exercises credit as today. (Task 2)

---

### Task 1: Credit on finish

**Files:**
- Modify: `src/lib/grading/answerZone.ts` (new helper), `src/lib/grading/recordAnswer.ts` (use it, no behaviour change)
- Modify: `src/lib/conversation/analyze.ts`, `src/lib/conversation/session.ts` (`WarmupReview.vocabCredit?: string[]`), `src/lib/conversation/fakeConversationDb.ts` (`vocabItem.findUnique`, `vocabItem.update`, optional `status`, `correctStreak`, `masteredAt`, `lastSeenAt` on fake vocab)
- Test: `src/lib/grading/answerZone.test.ts`, `src/lib/conversation/analyze.test.ts`

**Interfaces:**
- Consumes: `usesHeadword`, `TargetWord` (`src/lib/conversation/usedWords.ts`).
- Produces:

```ts
// answerZone.ts - the data recordAnswer.ts builds inline today
export function vocabUpdate(cur: { status: VocabStatusName; correctStreak: number }, correct: boolean, now: Date):
  { status: VocabStatusName; correctStreak: number; lastSeenAt: Date; masteredAt?: Date | null };
// analyze.ts
export function creditableWords(used: TargetWord[], findings: ConversationFinding[]): TargetWord[];
```

- [ ] **Step 1: Write the failing tests**

```ts
expect(vocabUpdate({ status: "LEARNING", correctStreak: 2 }, true, now)).toEqual({ status: "KNOWN", correctStreak: 3, lastSeenAt: now, masteredAt: now });
expect(vocabUpdate({ status: "KNOWN", correctStreak: 3 }, true, now)).not.toHaveProperty("masteredAt");
expect(vocabUpdate({ status: "KNOWN", correctStreak: 3 }, false, now)).toEqual({ status: "LEARNING", correctStreak: 0, lastSeenAt: now, masteredAt: null });
```

`creditableWords` drops a word when a finding's category is `vocab: <headword>` (any case) or its `original` uses the headword; it keeps the others.

`finishWarmup`, with `colleague` used cleanly and `deadline` used in a finding:

```ts
expect(res.review?.vocabCredit).toEqual(["v2"]);
expect(fake.state.vocab.find((v) => v.id === "v2")).toMatchObject({ status: "LEARNING", correctStreak: 1 });
expect(fake.state.vocab.find((v) => v.id === "v1")?.correctStreak ?? 0).toBe(0);
// a second finishWarmup leaves v2 at streak 1; when the claim returns count 0, no vocab write happens
```

- [ ] **Step 2: Run** `npx vitest run src/lib/grading src/lib/conversation`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement.** The credit loop runs after the claim, in the same transaction; a missing vocabulary row is skipped and not listed. Always write `vocabCredit` on new reviews.

- [ ] **Step 4: Run** the same command. Expected: PASS, with the existing `recordAnswer` tests unchanged.

- [ ] **Step 5: Commit** `feat(m5d): credit target words used correctly in the conversation`

### Task 2: One correct credit per lesson

**Files:**
- Modify: `src/lib/grading/answerZone.ts`, `src/lib/grading/recordAnswer.ts`, `SPEC.md` (§Spaced repetition), `CLAUDE.md` (attribution note and status)
- Test: `src/lib/grading/answerZone.test.ts`, `src/lib/grading/recordAnswer.test.ts`

**Interfaces:**
- Produces: `withoutSpoken(outcomes: VocabOutcome[], spoken: ReadonlySet<string>): VocabOutcome[]`, which drops only outcomes that are correct and already spoken.

- [ ] **Step 1: Write the failing tests.** Add `conversationSession.findMany` to the test's fake transaction (option `sessions`, default `[]`) and to the expected call order, right after `exercise.findMany`.

```ts
it("a correct answer after a spoken credit does not count twice", async () => {
  const f = fakeDb({ sessions: [{ review: { vocabCredit: ["v1"] } }] });
  await recordAnswer(f.db, input({ vocab: [{ id: "v1", correct: true }] }));
  expect(f.calls["vocabItem.update"]).toBeUndefined();
});
it("a wrong answer after a spoken credit still counts", async () => {
  const f = fakeDb({ sessions: [{ review: { vocabCredit: ["v1"] } }] });
  await recordAnswer(f.db, input({ vocab: [{ id: "v1", correct: false }] }));
  expect(f.calls["vocabItem.update"][0]).toMatchObject({ data: { status: "LEARNING", correctStreak: 0 } });
});
it.each([[null], [{ topIssues: [] }], [{ vocabCredit: "v1" }]])("review %j gives no spoken credit", ...) // the correct answer is credited
```

- [ ] **Step 2: Run** `npx vitest run src/lib/grading`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement.** Query `where: { lessonId, status: "ANALYZED" }, select: { review: true }`; apply `withoutSpoken` after `withoutCredited`.

- [ ] **Step 4: Run** `npm test` and `npx tsc --noEmit`. Expected: PASS. Fakes of the transaction in other suites may need the new method.

- [ ] **Step 5: Update docs and commit** `feat(m5d): one correct vocabulary credit per word per lesson across speech and exercises`
