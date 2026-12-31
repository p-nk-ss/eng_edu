# M6a Scenario Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (Native). TDD for each task.

**Goal:** a role-play scene with a goal and a verdict after the written exercises.
**Architecture:** the warm-up engine takes a `ConversationMode`; the scene adds a partner prompt, a goal verdict in the analysis, a briefing screen and a results line.
**Spec:** `docs/superpowers/specs/2026-12-31-m6a-scenario-design.md`

## Global Constraints

- `npx tsc --noEmit` and `npm test` pass before each commit; never run `next build` in parallel with `tsc`.
- Warm-up behaviour and prompt hashes do not change. No migration. `mode` is required in the API.

## Review Focus

- Malformed or missing `goal` from Claude -> the review is still stored, "could not be judged".
- Old lesson, all answered, no scene session -> results, not a scene.
- Word credited in the warm-up and used again in the scene -> one credit.
- Plan without a (complete) scenario -> the lesson runs exactly as before.
- Skip on the briefing when the request fails -> message, can be retried.

### Task 1: One engine, two modes (no behaviour change)
- `rules.ts`: `ConversationMode = "WARMUP" | "SCENARIO"`.
- `session.ts`: `ConversationState`, `ConversationTurnView`, `ConversationReviewData` (were `Warmup*`);
  `getConversation(lessonId, mode, db?)`, `startConversation(lessonId, mode, db?)`, `setConversationStatus(lessonId, mode, status, db?)`, `loadSession(lessonId, mode, db)`.
- `turn.ts`: `runTurn(lessonId, mode, text, deps?)`; `analyze.ts`: `finishConversation(lessonId, mode, action, deps?)`.
- Routes, `useConversation`, `ConversationPanel` (`mode` prop), `LessonPlayer`, `loadLesson` pass the mode. Routes answer 400 without it.

### Task 2: The scene on the server
- `src/lib/conversation/scenario.ts`: `interface ScenarioBrief { title; role; goal }`, `scenarioOf(plan): (ScenarioBrief & { opening }) | null`.
- `src/lib/prompts/scenarioPartner.ts`: `scenarioPartnerPrompt({ level, scenario: {role, goal}, grammar, vocab, wrapUp, history }): CompleteArgs`, version 1.
- start uses `opening`; turn uses the prompt and never calls the quick-fix check; `chatMeta(mode)`.
- Tests: start / missing scenario -> `LessonNotFoundError`; separate from the warm-up of the same lesson; no check call; wrap-up on turn 10; meta.

### Task 3: Verdict and credit
- `conversationAnalysis.ts`: `AnalysisInput.scenario?`, `GOAL_OUTCOMES = ["reached","partly","missed"]`, `goal` in the schema (`null` when malformed).
- `analyze.ts`: `review.goal` for a scene (quote kept only when said by the learner); words credited by the lesson's other conversation are not credited again.

### Task 4: UI
- `ScenarioSection.tsx` (briefing -> panel), goal line in the panel, goal block in the review, results line and "Start role-play" card, intro line, `loadLesson` -> `PlayerLesson.scenario: { brief: ScenarioBrief | null; state: ConversationState }`.

### Task 5: Live tool and docs
- `conversation:try -- --scenario`; SPEC.md, CLAUDE.md, LOCAL_SETUP.md. Final checks, browser run on the local DB with a fake LM Studio, fresh review.
