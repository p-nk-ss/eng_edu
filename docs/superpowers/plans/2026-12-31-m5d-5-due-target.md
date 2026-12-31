# M5d-5 Due Mistake as a Background Target Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the partner naturally create a chance to use one grammar structure that is due for review.

**Architecture:** A best-effort loader picks one due topic. `runTurn` passes its title to the partner prompt as one more background target, under the rules already there.

**Tech Stack:** TypeScript, Prisma 7, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-31-m5d-conversation-learning-loop-design.md` §5

## Global Constraints

- Run `npm ci` once; `npm test` and `npx tsc --noEmit` must pass before every commit.
- Branch `feature/m5d-conversation-learning-loop`, never `main`. Commit trailer: as `CLAUDE.md` requires.
- Title only, never the description or past examples (M5c: descriptions made the partner drill).
- The partner never corrects. Nothing here writes to `ErrorRecord`.

## Review Focus

- The error query fails: the turn continues without the target. (Task 1)
- Nothing due: the prompt is identical to today's. (Task 2)
- The most overdue error is on the lesson's own topic: the next one is used. (Task 1)
- Due later today: counts as due, as in lesson selection. (Task 1)
- Several turns: the same target every time, no topic hopping. (Task 1, stable order)

---

### Task 1: Loader

**Files:**
- Create: `src/lib/conversation/dueTarget.ts`
- Modify: `src/lib/conversation/session.ts` (`ConversationDb` also picks `errorRecord`), `src/lib/conversation/fakeConversationDb.ts`
- Test: `src/lib/conversation/dueTarget.test.ts`

**Interfaces:**
- Produces: `loadDueTarget(db: ConversationDb, lessonTopicId: string | null, now: Date): Promise<{ title: string } | null>`. Never throws.

- [ ] **Step 1: Extend the fake.** `errorRecord.findFirst` keeps its current `where` (used by `analyze.ts`) and also supports the query in Step 4, joining `state.grammarTopics`.

- [ ] **Step 2: Write the failing tests**, with `now` = 2026-12-31 10:00 local:

```ts
it("picks the most overdue open error with another grammar topic", ...)
// records: g1 (lesson topic) due 1 Dec; g2 due 10 Dec; g3 due 5 Dec but MASTERED; null topic due 2 Dec -> { title: "Past Simple" } (g2)
it("breaks ties by createdAt, then id", ...)
it("due at 23:00 today counts, tomorrow does not", ...)
it("uses name when title is null", ...)
it("returns null when the query throws", ...)
```

- [ ] **Step 3: Run** `npx vitest run src/lib/conversation/dueTarget.test.ts`. Expected: FAIL, module not found.

- [ ] **Step 4: Implement** with one `findFirst`: `status: { not: "MASTERED" }`, `nextReviewAt: { lt: startOfTomorrow(now) }` (existing helper in `src/lib/errors/due.ts`), `grammarTopicId: { not: null, notIn: lessonTopicId ? [lessonTopicId] : [] }`, `orderBy: [{ nextReviewAt: "asc" }, { createdAt: "asc" }, { id: "asc" }]`, `select: { grammarTopic: { select: { title: true, name: true } } }`. On error, `console.warn` the error name only and return null.

- [ ] **Step 5: Run** the same command. Expected: PASS.

- [ ] **Step 6: Commit** `feat(m5d): pick one due grammar topic for the conversation`

### Task 2: Give it to the partner

**Files:**
- Modify: `src/lib/prompts/conversationPartner.ts`, `src/lib/conversation/turn.ts` (`promptContext`, `TurnDeps`), `scripts/conversation-try.ts` (synthetic review topic), `SPEC.md`, `CLAUDE.md`
- Test: `src/lib/prompts/conversationPartner.test.ts`, `src/lib/conversation/turn.test.ts`

**Interfaces:**
- Consumes: `loadDueTarget` (Task 1).
- Produces: `PartnerInput.reviewGrammar?: { title: string } | null`; `TurnDeps.now?: Date`.

- [ ] **Step 1: Write the failing tests**

```ts
const withDue = conversationPartnerPrompt({ ...input, reviewGrammar: { title: "articles" } }).system ?? "";
expect(withDue).toContain('the structure "past simple" and the structure "articles" and the words trail, scenery');
expect(withDue).toContain("Use at most ONE of them per reply");
expect(conversationPartnerPrompt({ ...input, reviewGrammar: null })).toEqual(conversationPartnerPrompt(input));
const dueOnly = conversationPartnerPrompt({ ...input, grammar: null, vocab: [], reviewGrammar: { title: "articles" } }).system ?? "";
expect(dueOnly).toContain("stack several examples of the structure");
```

In `turn.test.ts`: with a due record on `g2`, the captured `CompleteArgs.system` contains its title; when `errorRecord.findFirst` rejects, the turn still streams its reply.

- [ ] **Step 2: Run** both test files. Expected: the new tests FAIL.

- [ ] **Step 3: Implement.** Insert the target between the lesson structure and the words.

- [ ] **Step 4: Run** `npm test` and `npx tsc --noEmit`. Expected: PASS.

- [ ] **Step 5: Live check (owner, LM Studio).** Three `npm run conversation:try` runs with the synthetic topic. The partner must not drill it or change subject for it. If it does in 2 of 3 runs, do not merge this item.

- [ ] **Step 6: Update docs and commit** `feat(m5d): partner keeps one due structure in the background`
