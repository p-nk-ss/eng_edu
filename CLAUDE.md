# CLAUDE.md — English Trainer

Personal, single-user, **fully local** web app for practicing English (daily adaptive lessons:
speaking + writing, mistake tracking, spaced repetition). Full behavior spec: `SPEC.md`. Design
system: `docs/DESIGN.md`. Local setup: `docs/LOCAL_SETUP.md`. Milestone plan: `docs/superpowers/`.

> Communicate with the owner in **Russian**.

## Stack

- **Next.js 15** (App Router) + TypeScript, Tailwind 3.
- **Prisma 7** over **local PostgreSQL** (via `@prisma/adapter-pg`).
- **LLM layer** (`src/lib/llm/`): role → provider routing. `LocalProvider` (LM Studio/Qwen3-14B,
  OpenAI-compatible, streaming) for the `conversation` role; `AgentSDKProvider` (Claude via
  `@anthropic-ai/claude-agent-sdk`, subscription/`CLAUDE_CODE_OAUTH_TOKEN`) for teaching roles;
  `DirectAPIProvider` (`@anthropic-ai/sdk`) as fallback.
- Tests: **Vitest** + Testing Library. **zod 4** (required — Agent SDK peer).
- **TypeSafe Jev** (`src/lib/typesafe/`, plain fetch, `TYPESAFE_API_KEY`): structured judgments
  (Choice/Score/Noul). Used offline for vocab topic classification (M3a) and, at lesson start, as
  a best-effort answer-key quality gate on generated exercises (M3b-2).

## Commands

```powershell
npm test                 # vitest (all suites)
npx tsc --noEmit         # TYPE-CHECK — vitest does NOT check types; run this before committing
npm run build            # production build (also type-checks app files)

npm run db:setup         # one-time: download portable PG17, init cluster, create DB
npm run db:start|stop|status|psql
npm run dev              # predev auto-starts the DB; serves http://localhost:3000

npx prisma migrate dev --name <name>   # migrations (DB must be up)
npx prisma db seed                     # idempotent curriculum seed (prisma/seed.ts)
npx prisma generate                    # after schema changes (works without a DB)

npm run vocab:classify    # offline vocab topic classification via TypeSafe Jev
npm run grammar:enrich    # offline grammar topic enrichment via Claude (title/description/example/teachable/importance)
npm run curriculum:preview # print the deterministic selection for the next 5 lessons
npm run lesson:generate    # generate ONE lesson live (Claude + Jev), print it; no DB writes
npm run lesson:generate -- --days-ahead N   # pretend "now" is N days ahead (due errors -> review block)
npm run answer:check       # grade one answer live (Jev + Claude) against a real/synthetic exercise; no DB writes
npm run lessons:backfill   # M4a one-off: score lessons completed before M4a and advance their topics
npm run conversation:try   # M5a: live terminal warm-up conversation (LM Studio) + one Claude analysis call; no DB writes
npm run conversation:try -- --scenario   # M6a: the same for a role-play, with the goal verdict
npm run voice:bench        # M5b: voice latency benchmark (LM Studio + Kokoro), 3 fixed lines; no DB writes
npm run stt:trial          # M5d: local Whisper trial over .whisper/trial/*.wav (does it keep mistakes, how fast)
```

## Database — portable, inside the project (no system install, no Docker)

PostgreSQL runs **portable** from the project: binaries in `.pgsql/`, data cluster in `.pgdata/`
(both git-ignored, on the D: drive; nothing written to `C:\`, no Windows service). Managed by
`scripts/db.ps1` (`npm run db:*`). Connection: `DATABASE_URL=postgresql://postgres:postgres@localhost:5432/english_trainer`
in `.env.local` (local trust auth; the password is accepted as-is). This was a deliberate choice
over cloud Neon (single-user, offline) and over Docker (needless WSL2 overhead here).

## Local services (needed from M5 only — voice)

- **LM Studio** + **Qwen3-14B** (Q6_K, ~12 GB — fits 16 GB VRAM; 30B does NOT) on `:1234`, Vulkan
  backend (works on RX 9070 XT / RDNA4). `conversation` role is **local-only** (Claude providers
  can't stream — no cloud fallback).
- **Kokoro-82M** TTS on `:8880`. STT is browser Web Speech (⚠ not local, needs internet),
  with an optional local Whisper fallback (`WHISPER_URL`, `docs/LOCAL_SETUP.md` 2b).

## Key decisions & gotchas

- **Prisma 7**: connection URL lives in `prisma.config.ts` (NOT `schema.prisma`); config needs
  `import "dotenv/config"`; enums must be one-value-per-line. Driver adapters are GA (no preview flag).
- **Mastery/SRS attribution is lesson-grained** — no `Exercise→GrammarTopic/VocabItem` FK. Topic
  accuracy = the lesson's written-block accuracy (one focus per lesson); vocab streaks update from
  `Exercise.content.vocab` ids and from target words used cleanly in the conversation (M5d). See `SPEC.md` §Spaced repetition.
- **`AgentSDKProvider`**: `query()` reads the final `result` (NOT `text`) and throws on error
  subtypes; tool lockdown is via `canUseTool` deny + `maxTurns:1` (not `allowedTools:[]`).
- **Curriculum data has NO thematic categories** (CEFR-J vocab v1.5) → `VocabItem.topic=null`.
  Resolved in M3a: curated theme list + Jev classification. See
  `docs/superpowers/specs/2026-09-18-m3a-curriculum-selection-design.md` and `data/README.md`.
- **Grammar topics are CEFR-J corpus labels, not teaching topics** — enriched once into
  `data/grammar-topics.json` via Claude (M3b-1); selection skips `teachable=false` and orders by
  `importance`. See `docs/superpowers/specs/2026-09-18-m3b1-grammar-enrichment-design.md`.
- **Prompt convention**: every prompt lives in `src/lib/prompts/<name>.ts` and exports (a) the zod
  response schema with its limit constants and (b) a function returning `CompleteArgs`; the prompt
  text is built from those same constants so it cannot drift from the schema. Call sites are
  `completeJson(role, xPrompt(input), xSchema)`. Changing the text of a conversation prompt (partner,
  quick fix, analysis) needs a bump of its `*_PROMPT_VERSION`; `versions.test.ts` fails otherwise.
- **Env loading**: `.env.local` holds `DATABASE_URL` (create it in **UTF-8** — PowerShell defaults to
  UTF-16, which dotenv can't parse). `prisma.config.ts` loads `.env` then `.env.local`. Scripts run
  **directly** via `tsx` (not `prisma db seed`) must load `.env.local` **before** importing
  `src/lib/db.ts`, or PrismaClient is built with an empty URL (`role "..." does not exist`). Prefer
  `prisma db seed` / `prisma migrate`, which inject env themselves.

## Milestone status (source of truth: git log)

- **M1 Skeleton** ✅ — scaffold, schema, LLM layer, design tokens, dashboard.
- **M2 Curriculum seed** ✅ — datasets + idempotent seed (266 grammar topics, 9780 vocab, run live
  against the local DB) + syllabus progress widget.
- **M3 Written exercises** — split into M3a–M3d (see
  `docs/superpowers/specs/2026-09-18-m3a-curriculum-selection-design.md`):
  - **M3a** ✅ — curated theme list (`src/lib/curriculum/themes.ts`); all 9780 vocab items
    classified into themes via TypeSafe Jev (`data/vocab-topics.csv`) and applied by the seed;
    `Profile` seeded from `data/profile.json`; deterministic selection (`selectLessonInputs`);
    `npm run curriculum:preview`.
  - **M3b-1** ✅ — all 266 `GrammarTopic`s enriched via Claude into `data/grammar-topics.json`
    (title, description, example, `teachable`, `importance`); grammar-focus selection skips
    non-teachable topics and orders by `importance`; syllabus progress widget counts teachable
    topics only; `npm run grammar:enrich`. See
    `docs/superpowers/specs/2026-09-18-m3b1-grammar-enrichment-design.md`.
  - **M3b-2** ✅ — one Claude call per lesson → 5–8 written exercises + warm-up/scenario framing;
    each exercise validated individually (zod → `checkExercise` → TypeSafe Jev answer-key gate,
    best effort) with one regeneration if fewer than 5 survive; transactional persistence with
    grammar/vocab status transitions; idempotent `POST /api/lesson/start`; `npm run
    lesson:generate`. See `docs/superpowers/specs/2026-09-18-m3b2-lesson-generation-design.md`.
  - **M3c** ✅ — `POST /api/exercise/check`: local graders for objective types, TypeSafe Jev as a
    best-effort second chance on typed mismatches (accept ≥ 0.8), `translation_check`/`writing_feedback`
    (Claude) for `TRANSLATION`/`OPEN_WRITING`; one attempt per exercise, transactional vocab-streak
    and `ErrorRecord` updates; `npm run answer:check`. See
    `docs/superpowers/specs/2026-09-25-m3c-answer-checking-design.md`.
  - **M3d** ✅ — lesson player (`/lesson/[id]`, `/lesson`): one written exercise card at a time,
    progress bar, Check → result panel → Next, results screen; key-free `ExerciseView` sent to the
    browser; reload resumes at the first unanswered exercise; dashboard streak widget. See
    `docs/superpowers/specs/2026-09-25-m3d-lesson-player-design.md`.
- **M4 Spaced repetition** - split into M4a-M4c:
  - **M4a** ✅ - written-block score (`Lesson.writtenScore`/`writtenCompletedAt`), topic status
    advancement (`INTRODUCED -> PRACTICING -> MASTERED`, below-level fast track, parking after 5
    lessons), resume rule updated, lesson-intro topic progress, `npm run lessons:backfill`. See
    `docs/superpowers/specs/2026-09-26-m4a-topic-advancement-design.md`.
  - **M4b** ✅ - review block: at most 3 reinforcement exercises per lesson (one per most-overdue due
    `ErrorRecord`), written by Claude in the same generation call as the written exercises and
    validated the same way, but a dropped review exercise never triggers regeneration
    (`src/lib/review/planReview.ts`); error intervals 1 -> 3 -> 7 -> 14 days, `MASTERED` at streak 3
    (`src/lib/review/schedule.ts`); a review answer updates its own `ErrorRecord` in place (no new
    one) and never counts towards `writtenScore`; review block shown first in the lesson player, with
    a section label and an intro review count. See
    `docs/superpowers/specs/2026-09-26-m4b-review-block-design.md`.
  - **M4c** ✅ - `/errors` read-only mistake log (filters in the URL, status/category counts, per-error
    progress/due/examples/review history); dashboard "Errors" card (due today, bars by category, link
    to `/errors`) and "Recently mastered" card (last 5 grammar topics/words/mistakes with dates);
    additive `masteredAt` on `GrammarTopic`/`VocabItem`/`ErrorRecord`, set on the transition to
    mastered and cleared on demotion. See
    `docs/superpowers/specs/2026-10-04-m4c-errors-page-design.md`.
  - **M4 complete.**
- **M5 Conversation** — split into M5a-M5b:
  - **M5a** ✅ - text warm-up conversation after the review block: additive migration adding
    `ConversationSession` (`lessonId`, `mode WARMUP|SCENARIO`, `status ACTIVE|ANALYZED|SKIPPED|UNAVAILABLE`,
    `review Json?`, `@@unique([lessonId, mode])`) and `ConversationTurn.sessionId`/`turnIndex`; the
    `conversation` role (LocalProvider/LM Studio) streams partner replies only - never corrects
    mid-flow; `conversation_analysis` role (Claude) runs once on finish, only with >= 2 learner turns,
    and only `major` findings become `ErrorRecord`s (source `CONVERSATION`, deduped per lesson +
    topic/category); routes `GET /api/conversation`, `POST /api/conversation/start|turn|finish`
    (replacing the `/api/conversation/analyze` sketch in `SPEC.md`); lesson player gains a warm-up
    phase (review -> warm-up -> written -> results; scenario/wrap-up stay M6) that is skippable and
    never blocks the lesson - LM Studio down marks the section `UNAVAILABLE` and the lesson continues
    (replaces the old "local services gate lesson start" rule; health indicators move to M5b);
    `npm run conversation:try`. See
    `docs/superpowers/specs/2026-10-04-m5a-text-conversation-design.md`.
  - **M5b** ✅ - voice for the warm-up: client-side sentence chunking (`src/lib/voice/sentences.ts`) +
    `POST /api/tts` proxy to Kokoro (`KOKORO_VOICE`/`KOKORO_SPEED`), browser TTS player with
    one-sentence prefetch, mute (persisted), Replay and fallback to `speechSynthesis` after the first
    Kokoro failure; Web Speech tap-to-talk whose transcript lands editable in the input and is never
    auto-sent; `GET /api/health` + Partner/Voice/Mic indicators; dictation through the same player;
    `npm run voice:bench`. Nothing blocks the lesson. See
    `docs/superpowers/specs/2026-10-04-m5b-voice-design.md`.
  - **M5c** ✅ - conversation quality: lesson order intro -> warm-up -> review -> written; app-side quick fix
    per learner turn (`conversation_check` role, local model, 4 s timeout; turn stream = JSON header line
    + partner text; the partner itself never corrects); partner prompt rewritten (react first, at most one
    question, streaming one-question guard); limits 10 target / 14 max turns; mic without silence
    auto-stop (30 s idle safety, transparent restarts, beep + "Mic stopped - tap to continue"); compact
    review with the full conversation collapsed; portable Kokoro in `.kokoro/`; `conversation:try` shows
    quick fixes. See `docs/superpowers/specs/2026-10-10-m5c-conversation-quality-design.md`.
  - **M5d** (in progress) - conversation learning loop, 8 independent items (spec
    `docs/superpowers/specs/2026-12-31-m5d-conversation-learning-loop-design.md`, one plan per item):
    (1) ✅ the conversation analysis files mistakes under any teachable topic up to the learner's level
    (`src/lib/conversation/analysisTopics.ts`), not only the lesson's focus;
    (2) ✅ "Say it" in the conversation review: optional, matches words only (`src/lib/voice/saidIt.ts`),
    nothing stored; like the rest of the review it is not shown again after a reload;
    (3) ✅ "What went well" (praise from the same analysis call, quotes verified by code in
    `src/lib/conversation/strengths.ts`) and "Target words you used" (`src/lib/conversation/usedWords.ts`),
    stored as optional fields of `ConversationSession.review`;
    (4) ✅ those words get one correct vocabulary credit when no mistake touches them
    (`ConversationSession.review.vocabCredit`); at most one correct credit per word per lesson across
    speech and exercises, a later wrong exercise answer still counts;
    (5) ✅ the partner keeps one due grammar mistake as an extra background target, by title only
    (`src/lib/conversation/dueTarget.ts`);
    (6) ✅ a Listening / Thinking / Speaking / Your turn badge (`src/lib/conversation/partnerState.ts`);
    (7) ✅ `ConversationSession.meta` (additive migration) records prompt versions and models
    (`src/lib/conversation/sessionMeta.ts`);
    (8) ✅ local Whisper as the mic fallback when Web Speech cannot work (`src/lib/voice/recordedStt.ts`,
    `POST /api/stt`), off unless `WHISPER_URL` is set; open: the owner's trial with 10 own recordings.
- **M6 Scenarios + wrap-up** - split into M6a-M6c:
  - **M6a** ✅ - role-play after the written exercises (order: warm-up -> review -> written -> scenario ->
    results): the conversation engine takes a `ConversationMode` (`WARMUP | SCENARIO`, required by every
    `/api/conversation` route); own partner prompt (`src/lib/prompts/scenarioPartner.ts`), no quick fixes;
    the analysis adds a goal verdict (`ConversationSession.review.goal`) that affects no score; briefing
    screen (`ScenarioBriefing.tsx`); no migration. Open: the owner's live check. See
    `docs/superpowers/specs/2026-12-31-m6a-scenario-design.md`.
  - **M6b** ✅ - wrap-up: "Finish lesson" on the results screen (`POST /api/lesson/complete`,
    `src/lib/lesson/wrapUp.ts`) marks the lesson `COMPLETED`, then one Claude call (role `lesson_summary`)
    writes the summary (`Lesson.summary`, JSON) and 1-3 notes for the next lesson (`Lesson.nextPlan`, JSON
    array); generation reads the last started lesson's notes and the last three summaries; theme and
    grammar stay with the code; Claude down = finished without a summary, "Try again"; a finished lesson lets
    Start create a new one the same day. No migration. A mistake repeated in a later lesson joins the open
    record of the same topic or word (`src/lib/review/logMistake.ts`). Open: the owner's live check. See
    `docs/superpowers/specs/2026-12-31-m6b-wrap-up-design.md`.
  - **M6c** ✅ - `/history`: read-only list of started lessons (`src/lib/history/queries.ts`), newest first,
    20 per page: date, theme, grammar, score, role-play outcome, summary, what is still open; every action
    happens on the linked lesson page. No migration. See
    `docs/superpowers/specs/2026-12-31-m6c-history-design.md`.
  - **M6 complete** (open: the owner's live checks of M6a and M6b).

## Dev guidelines

- **TDD** (write failing test → implement → pass). Frequent, logically-scoped commits.
- **Run `npx tsc --noEmit` before committing** — Vitest transpiles without type-checking, and
  `next build` only type-checks app files (not tests). Type bugs hide otherwise.
- Every commit message ends with:
  `Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>`
- Work happens on a feature branch per milestone, never on `main` (M5d: `feature/m5d-*`).
  `main` holds finished milestones.
- `ANTHROPIC_API_KEY` must stay **unset** (or Agent SDK bills pay-per-token instead of the Max credit).
