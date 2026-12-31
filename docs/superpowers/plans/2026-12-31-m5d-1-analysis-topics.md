# M5d-1 Analysis Grammar Topics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Attach each conversation mistake to the right grammar topic instead of only the lesson's own.

**Architecture:** A new loader returns the candidate topics. `finishWarmup` passes them to the existing prompt and validates returned ids against the same list. Storage and dedup do not change.

**Tech Stack:** TypeScript, Prisma 7, zod 4, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-31-m5d-conversation-learning-loop-design.md` §1

## Global Constraints

- Run `npm ci` once; `npm test` and `npx tsc --noEmit` must pass before every commit.
- Branch `feature/m5d-conversation-learning-loop`, never `main`. Commit trailer: as `CLAUDE.md` requires.
- One Claude call per review. No live services in tests. No migration.
- Await Prisma queries one by one (the adapter holds a single connection).

## Review Focus

- Profile level cannot be parsed: use the lesson topic only; the review still works. (Task 1)
- Lesson topic above the learner's level or `teachable: false`: still a candidate. (Task 1)
- Model returns an id outside the list: null, category rule as today. (Task 2)
- Two major mistakes on two non-lesson topics: two records, not one. (Task 2)
- Lesson with no grammar topic: level topics are still offered. (Task 2)

---

### Task 1: Candidate loader

**Files:**
- Create: `src/lib/conversation/analysisTopics.ts`
- Modify: `src/lib/conversation/fakeConversationDb.ts` (`FakeState.grammarTopics`, `grammarTopic.findMany`)
- Test: `src/lib/conversation/analysisTopics.test.ts`

**Interfaces:**
- Consumes: `parseLevel` (`src/lib/curriculum/select.ts`), `CEFR_BANDS` (`src/lib/curriculum/parse.ts`), `ConversationDb`.
- Produces: `loadAnalysisTopics(db: ConversationDb, level: string, lessonTopicId: string | null): Promise<{ id: string; title: string }[]>`

- [ ] **Step 1: Extend the fake.** Add optional `cefrLevel?: string; teachable?: boolean; sortOrder?: number` to fake grammar topics (defaults `"B1"`, `true`, `0`). `findMany` supports exactly the `where` used in Step 4.

- [ ] **Step 2: Write the failing tests**

```ts
const topics = [
  { id: "a2", title: "Past Simple", name: "RAW_A2", description: null, cefrLevel: "A2", sortOrder: 1 },
  { id: "b1", title: null, name: "RAW_B1", description: null, cefrLevel: "B1", sortOrder: 2 },
  { id: "b2", title: "Third Conditional", name: "RAW_B2", description: null, cefrLevel: "B2", sortOrder: 3 },
  { id: "no", title: "Corpus label", name: "RAW_NO", description: null, cefrLevel: "A1", teachable: false, sortOrder: 0 },
];
const { db } = makeFakeDb({ grammarTopics: topics });

it("offers teachable topics up to the level, title falling back to name", async () => {
  expect(await loadAnalysisTopics(db, "B1+", null)).toEqual([{ id: "a2", title: "Past Simple" }, { id: "b1", title: "RAW_B1" }]);
});
it("always includes the lesson topic, once", async () => {
  expect((await loadAnalysisTopics(db, "B1", "b2")).map((t) => t.id)).toEqual(["b2", "a2", "b1"]);
  expect((await loadAnalysisTopics(db, "B1", "no")).map((t) => t.id)).toEqual(["no", "a2", "b1"]);
  expect((await loadAnalysisTopics(db, "B1", "a2")).map((t) => t.id)).toEqual(["a2", "b1"]);
});
it("falls back to the lesson topic when the level is unreadable", async () => {
  expect((await loadAnalysisTopics(db, "intermediate", "b2")).map((t) => t.id)).toEqual(["b2"]);
});
```

- [ ] **Step 3: Run** `npx vitest run src/lib/conversation/analysisTopics.test.ts`. Expected: FAIL, module not found.

- [ ] **Step 4: Implement `loadAnalysisTopics`.** Lesson topic first (`findUnique`), then `findMany({ where: { teachable: true, cefrLevel: { in: bands } }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }], select: { id, title, name } })`, without the lesson topic. `bands` = `CEFR_BANDS` up to and including the parsed level.

- [ ] **Step 5: Run** the same command. Expected: PASS.

- [ ] **Step 6: Commit** `feat(m5d): load grammar topic candidates for the conversation analysis`

### Task 2: Use the candidates in the analysis

**Files:**
- Modify: `src/lib/conversation/analyze.ts` (topic lookup, prompt input, normalisation in `finishWarmup`)
- Modify: `src/lib/prompts/conversationAnalysis.ts` (`grammarTopicId` rule in `buildSystem`)
- Modify: `SPEC.md` (§Conversation Review), `CLAUDE.md` (milestone status)
- Test: `src/lib/conversation/analyze.test.ts`, `src/lib/prompts/conversationAnalysis.test.ts`

**Interfaces:**
- Consumes: `loadAnalysisTopics` (Task 1).
- Produces: no new exports. `ConversationFinding.grammarTopicId` may now be any candidate id.

- [ ] **Step 1: Write the failing tests.** In `analyze.test.ts`, use `setupActiveSession` with topics `g1` (lesson) and `g2` "Past Simple", `g3` "Articles", all level A2:

```ts
it("files major mistakes under their own topics", async () => {
  // findings: l1 major grammarTopicId "g2", l3 major grammarTopicId "g3"
  expect(fake.state.errorRecords.map((e) => [e.grammarTopicId, e.category])).toEqual([["g2", "Past Simple"], ["g3", "Articles"]]);
});
it("an id outside the candidates becomes general", async () => {
  // finding: major, grammarTopicId "nope", category "Word order"
  expect(fake.state.errorRecords[0]).toMatchObject({ grammarTopicId: null, category: "general" });
});
it("offers level topics when the lesson has no focus", async () => {
  // plan.meta.grammarTopicId = null
  expect(analyse.mock.calls[0][0].system).toContain("[g2] Past Simple");
});
```

In the prompt test: `expect(system).toContain("Choose the most specific topic; use null rather than a loose match.")`

- [ ] **Step 2: Run** `npx vitest run src/lib/conversation/analyze.test.ts src/lib/prompts/conversationAnalysis.test.ts`. Expected: the new tests FAIL.

- [ ] **Step 3: Implement.** Replace the single-topic lookup with `loadAnalysisTopics(db, profile?.level ?? "B1", topicId)`; validate through a `Map<id, title>`; `category` is the mapped title for a valid id. Append the sentence above to the `grammarTopicId` rule.

- [ ] **Step 4: Run** `npm test` and `npx tsc --noEmit`. Expected: PASS, no type errors.

- [ ] **Step 5: Update docs.** SPEC: the call receives all teachable topics up to the learner's level plus the lesson topic. CLAUDE.md: add M5d with item 1 done.

- [ ] **Step 6: Commit** `feat(m5d): attach conversation mistakes to any topic at the learner's level`

- [ ] **Step 7: Live check (owner, needs Claude auth and the DB).** Finish one conversation with a deliberate mistake outside the lesson topic; `/errors` shows it under its own topic.
