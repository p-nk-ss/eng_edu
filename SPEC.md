# SPEC: English Trainer — Adaptive Daily Lessons

## Overview

A personal single-user web app for improving spoken and written English (target: conversational fluency). The app runs a **daily lesson loop**: each lesson combines a speaking session and written exercises, tracks every mistake, schedules reinforcement exercises via spaced repetition, and at the end of each session saves state and generates a plan for the next lesson.

Lessons are **curriculum-grounded**: the grammar syllabus and vocabulary pool are seeded from real open CEFR datasets (CEFR-J Grammar Profile, Oxford 3000/5000, OPAL spoken phrases). Claude generates only the *content* of exercises and conversations; *what* to teach next is selected deterministically from the seeded syllabus based on progress. This prevents the LLM from inventing an ad-hoc curriculum.

Single user (owner), no public registration. Runs **locally on the owner's Windows desktop** (see [Deployment](#deployment)) in a **hybrid setup**: a local LLM handles real-time voice conversation, while Claude (Agent SDK, Max subscription) handles all teaching-quality tasks.

## Tech Stack

- **Next.js 15 (App Router)**, TypeScript
- **Postgres (local)** + **Prisma 7** (`@prisma/adapter-pg`, `prisma.config.ts` for CLI, `DATABASE_URL` at runtime) — a PostgreSQL server on the owner's desktop; no cloud DB
- **LLM access** via a provider abstraction in `lib/llm.ts` with **per-role routing** (see [LLM Access Layer](#llm-access-layer)). **Claude** (Agent SDK, model `sonnet`, subscription auth) handles teaching-quality roles: lesson generation, conversation analysis, writing feedback, translation checking, session summaries. A **local LLM** (LM Studio, Qwen3-14B) handles the real-time conversation partner role. Direct-API Claude fallback remains. All calls server-side only (API routes / server actions)
- **Voice stack** (see [Voice Stack](#voice-stack)): local **Kokoro-82M** TTS (sentence-chunked) with browser `speechSynthesis` fallback; **Web Speech API** STT (Chrome) behind a swappable `src/lib/voice/stt.ts` interface. Runs on the desktop GPU (RX 9070 XT 16GB)
- **No auth** — single local user on `localhost` (optional home-LAN). If the app is ever exposed beyond the LAN, add a single access-password middleware then; not in MVP.
- **Tailwind CSS** + a gamified design system (see [Design System & Visual Approach](#design-system--visual-approach); full tokens in [`docs/DESIGN.md`](docs/DESIGN.md))

## LLM Access Layer

All LLM calls go through a single provider abstraction in `lib/llm.ts`. Every provider exposes:

```ts
complete({ system, messages, maxTokens }): Promise<string>
stream({ system, messages, maxTokens }): AsyncIterable<string>   // token deltas
```

`stream()` is **required only for `LocalProvider`** (the streaming `conversation` role). The Claude providers serve only buffered roles — their `stream()` may be left unimplemented (throw).

Prompt code never picks a provider directly — it names a **role**, and `lib/llm.ts` resolves the role to a provider via the routing config. No provider-specific code lives in routes.

### Providers

- **`AgentSDKProvider` (default for teaching roles)** — calls Claude via the **Claude Agent SDK** (`@anthropic-ai/claude-agent-sdk`, `query()`), authenticated with the owner's Claude subscription through `CLAUDE_CODE_OAUTH_TOKEN` (generated once with `claude setup-token`). Single-turn text completion: `model: "sonnet"`, no tools (`allowedTools: []`), no file access, no project settings (`settingSources: []`), permission mode fully restricted (a `canUseTool` callback denies every tool), `maxTurns: 1`. Consumes the Agent SDK credit, not pay-per-token. The `messages[]` array is flattened into the SDK's single `prompt` (role-prefixed for multi-turn; the app is stateless and sends full history each call) and `system` is passed as `systemPrompt`.
- **`DirectAPIProvider` (fallback)** — direct `api.anthropic.com` via `@anthropic-ai/sdk` with `ANTHROPIC_API_KEY`, model `claude-sonnet-4-6`. `messages[]` maps 1:1 to the Messages API.
- **`LocalProvider` (conversation)** — **NEW.** OpenAI-compatible chat-completions against a **local LM Studio** server: `LOCAL_LLM_URL` (default `http://localhost:1234/v1`), model from `LOCAL_LLM_MODEL` (target: **Qwen3-14B**). Must support **streaming** (`stream()` yields token deltas for the real-time voice loop). `{system, messages}` map to the OpenAI `messages` array. **Qwen3 thinking must be disabled** for the conversation role (`enable_thinking: false` / `/no_think`) — `<think>` blocks blow the latency budget and pollute the spoken reply. M5a does both: the request sends `chat_template_kwargs: {enable_thinking: false}` and the partner system prompt ends with a `/no_think` line (Qwen3 soft switch); as a safety net the provider strips any `<think>...</think>` block from the streamed content (even when the tags are split across deltas) and drops leading whitespace before the first visible character. Timeouts: the request is aborted if no content delta arrives within **60 s** (`FIRST_DELTA_TIMEOUT_MS` - covers LM Studio's JIT model loading) or no chunk arrives for **30 s** after that (`IDLE_TIMEOUT_MS`); an abort surfaces as a thrown error. The HTTP body is released when the consumer stops early, so LM Studio stops generating after a client cancel.

### Role routing

Roles map to providers in `config/llm-roles.ts`, each **individually overridable** via env (`LLM_ROLE_<ROLE>=local|agent|api`) — **except `conversation`**, which is streaming-only and therefore served **only by `LocalProvider`**. The Claude providers do not implement `stream()`, so overriding `LLM_ROLE_CONVERSATION` to `agent`/`api` is unsupported (it would throw at runtime); there is **no cloud fallback for the real-time partner**.

| Role | Default provider | Mode |
|---|---|---|
| `conversation` | `LocalProvider` | streaming |
| `lesson_generation` | `AgentSDKProvider` | buffered |
| `conversation_analysis` | `AgentSDKProvider` | buffered |
| `conversation_check` | `LocalProvider` | buffered (M5c quick fix, one attempt, 4 s timeout) |
| `writing_feedback` | `AgentSDKProvider` | buffered |
| `translation_check` | `AgentSDKProvider` | buffered |

All providers return plain text, so JSON-structured completions are handled identically: parse with fence-stripping fallback, validate with zod, retry once on failure with a "return ONLY valid JSON" reminder appended.

## Deployment

**Local-first.** The app runs on the owner's **Windows desktop** (Ryzen 5700X3D, RX 9070 XT 16GB) — Next.js via `npm run dev` or `next start` — accessed at `http://localhost:3000`. Optionally bind to the LAN (`next start -H 0.0.0.0`) to use it from a phone on the same home Wi-Fi. The desktop hosts **everything locally**: a **PostgreSQL** server, the local LLM (LM Studio), and the Kokoro TTS service. Nothing runs in the cloud except the Claude Agent SDK, which runs in-process against the Claude subscription. No Docker/VPS/serverless.

Environment requirements:
- `CLAUDE_CODE_OAUTH_TOKEN` — **set** (subscription auth for the Agent SDK; generated with `claude setup-token`).
- `ANTHROPIC_API_KEY` — **must NOT be set.** If present it overrides subscription auth and bills pay-per-token. Only set it (with `LLM_ROLE_*=api`) when deliberately using the direct-API fallback.
- `DATABASE_URL` — local PostgreSQL connection string (e.g. `postgresql://postgres:postgres@localhost:5432/english_trainer`); used both at runtime (pg adapter) and by `prisma migrate`.
- `LOCAL_LLM_URL` (default `http://localhost:1234/v1`), `LOCAL_LLM_MODEL` — LM Studio server + model id.
- `KOKORO_URL` (default `http://localhost:8880`) — local Kokoro TTS service.
- `KOKORO_VOICE` (default `af_heart`), `KOKORO_SPEED` (default `1`) - optional Kokoro voice id and speed multiplier.
- `LLM_ROLE_<ROLE>` — optional per-role provider override (`local|agent|api`).
- `TYPESAFE_API_KEY` — TypeSafe (Jev) key; used by `npm run vocab:classify` (and the `judge` role from M3c).

Step-by-step local setup is in [`docs/LOCAL_SETUP.md`](docs/LOCAL_SETUP.md).

### Billing & auth notes
- The Agent SDK credit (Max 5x: $100/month, included since 2026-06-15 — see https://support.claude.com/en/articles/15036540) covers Claude Agent SDK and `claude -p` usage. It is **separate** from interactive subscription limits.
- The credit **resets monthly** and **does not roll over**.
- If the OAuth token is revoked, regenerate it with `claude setup-token` and update the env var.
- Keep `ANTHROPIC_API_KEY` unset so usage draws on the credit, not pay-per-token.

## Core Concept: The Lesson Loop

```
[Generate Lesson] → [Warm-up Conversation] → [Written Exercises] → [Speaking Scenario] → [Complete & Summarize] → [Plan Next Lesson]
```

1. **Generate**: On "Start today's lesson", the server builds a lesson plan by calling Claude with: user profile, active errors (due for review), summary of the last 3 sessions, and the previously saved "next lesson plan" draft.
2. **Run**: User goes through lesson sections in order. Objective exercises are checked locally (answers pre-generated) and translation/open-writing by Claude. Conversation turns are generated in real time by the **local LLM** (partner only, never corrects mid-flow; the app gives one quick fix per turn); after each conversation section, Claude analyses the full transcript and produces the corrections/findings. Mistakes are logged with a category.
3. **Complete**: Claude generates a session summary (what went well, recurring mistakes, new vocabulary) and a draft plan for the next lesson. Both saved to DB.

## Data Model (Prisma)

```prisma
model Profile {
  id            String   @id @default(cuid())
  level         String   // e.g. "B1+", updated over time
  goals         String   // free text: "conversational fluency, work meetings"
  interests     String   // topics for conversations: "IT, QA, gaming, medicine"
  nativeLang    String   @default("ru")
  preferredThemes String[] @default([])
  updatedAt     DateTime @updatedAt
}

model Lesson {
  id          String    @id @default(cuid())
  date        DateTime  @default(now())
  theme       String?   // curated theme key (src/lib/curriculum/themes.ts), for LRU rotation
  status      LessonStatus @default(PLANNED) // PLANNED | IN_PROGRESS | COMPLETED
  currentSection Int    @default(0) // section pointer for resume (0=Review … 4=Wrap-up). Always starts at 0; an empty section (e.g. day-1 Review with no due errors) is auto-skipped by the player, so the pointer semantics stay uniform.
  writtenScore       Float?    // share of correct written answers, 0..1 (M4a); null until the written block is complete
  writtenCompletedAt DateTime? // set once, when the last written exercise is answered (M4a)
  plan        Json      // structured lesson plan (sections, topics, exercise specs)
  summary     String?   // M6b: JSON {version, wentWell, keepWorking}
  nextPlan    String?   // M6b: JSON array of notes for the NEXT lesson (how to practise; theme and grammar stay with the code)
  exercises   Exercise[]
  turns       ConversationTurn[]
  conversations ConversationSession[] // M5a: one row per (lessonId, mode) - see ConversationSession below
  errors      ErrorRecord[]
}

model Exercise {
  id          String   @id @default(cuid())
  lessonId    String
  lesson      Lesson   @relation(fields: [lessonId], references: [id])
  type        ExerciseType // see "Exercise Types" section for the full enum + content shapes
  content     Json     // generated exercise: type-specific shape incl. correct answer(s) + explanations (pre-generated at lesson creation so objective types check locally)
  userAnswer  String?
  isCorrect   Boolean?
  feedback    String?  // Claude's explanation
  errorRecordId String? // if this exercise was generated to reinforce a specific error
  result      Json?    // GradeResult (M3c): verdict, correct answer, feedback, vocab credit, jevScores; null until answered
  answeredAt  DateTime? // set once by POST /api/exercise/check; a second submit returns the stored result instead of re-grading
  createdAt   DateTime @default(now())
}

model ErrorRecord {
  id           String   @id @default(cuid())
  lessonId     String
  lesson       Lesson   @relation(fields: [lessonId], references: [id])
  grammarTopicId String? // FK to GrammarTopic for exact mastery matching; NULL for vocab / non-grammar errors
  grammarTopic GrammarTopic? @relation(fields: [grammarTopicId], references: [id])
  category     String   // human-readable label, e.g. "Present Perfect vs Past Simple", "vocab: phrasal verbs"
  description  String   // what exactly went wrong; one `- example` line per mistake (M3c: one ErrorRecord per (lessonId, grammarTopicId, category) - a repeat cause, also from a later lesson while the record is open, appends a new example line instead of a new row - keeping only the last 5)
  source       ErrorSource // CONVERSATION | EXERCISE | WRITING
  status       ErrorStatus @default(NEW) // NEW | REVIEWING | MASTERED
  correctStreak Int     @default(0)  // consecutive correct reinforcement answers
  nextReviewAt DateTime // spaced repetition scheduling
  createdAt    DateTime @default(now())
  masteredAt   DateTime? // M4c: set when a review answer moves status to MASTERED; cleared back to NULL if it returns to REVIEWING
}

model ConversationTurn {
  id          String              @id @default(cuid())
  lessonId    String
  lesson      Lesson              @relation(fields: [lessonId], references: [id])
  sessionId   String?             // M5a: the ConversationSession this turn belongs to (null for legacy rows, none exist)
  session     ConversationSession? @relation(fields: [sessionId], references: [id])
  turnIndex   Int      @default(0) // M5a: 0 = partner opening; learner/partner alternate within a session
  role        String   // "partner" | "learner" (M5a; was "user" | "tutor")
  text        String
  corrections Json?    // NULL during the live conversation; filled POST-HOC by POST /api/conversation/finish
                       // for learner turns: [{original, corrected, explanation, category, severity, grammarTopicId}]
  createdAt   DateTime @default(now())
}

// M5a - one row per (lessonId, mode); SCENARIO is the role-play after the exercises (M6a).
enum ConversationMode { WARMUP SCENARIO }
enum ConversationStatus { ACTIVE ANALYZED SKIPPED UNAVAILABLE }

model ConversationSession {
  id        String             @id @default(cuid())
  lessonId  String
  lesson    Lesson             @relation(fields: [lessonId], references: [id])
  mode      ConversationMode
  status    ConversationStatus @default(ACTIVE) // ACTIVE | ANALYZED | SKIPPED | UNAVAILABLE
  review    Json?              // once ANALYZED: { topIssues: string[]; counts: {minor,moderate,major}; errorsAdded: number; M5d: strengths?, usedWords?, vocabCredit? }
  meta      Json?              // M5d: prompt versions and models { partner, quickFix, analysis }: { prompt, model } each
  createdAt DateTime           @default(now())
  endedAt   DateTime?          // set when the session is ANALYZED or SKIPPED
  turns     ConversationTurn[]

  @@unique([lessonId, mode]) // makes session creation idempotent; one WARMUP session per lesson
}

// ---- Curriculum (seeded from open datasets, see "Curriculum & Seed Data") ----

model GrammarTopic {
  id          String   @id @default(cuid())
  name        String   // e.g. "Present Perfect Continuous", "used to / would for past habits"
  cefrLevel   String   // A1..C2, from CEFR-J Grammar Profile
  category    String?  // e.g. "tenses", "modals", "conditionals"
  status      TopicStatus @default(NOT_STARTED) // NOT_STARTED | INTRODUCED | PRACTICING | MASTERED
  timesUsed   Int      @default(0)
  lastUsedAt  DateTime?
  sortOrder   Int      // syllabus ordering within a level
  title       String?  // learner-facing title from data/grammar-topics.json (M3b-1); NULL until enriched
  description String?  // one-paragraph explanation, from data/grammar-topics.json
  example     String?  // one example sentence, from data/grammar-topics.json
  teachable   Boolean  @default(true) // false = never selected as a lesson focus, not counted in progress
  importance  Int      @default(2) // 1 core .. 3 peripheral; orders topics inside a level
  lessonsCompleted Int @default(0) // cache (M4a): completed lessons with this focus, derived from Lesson history
  goodLessons      Int @default(0) // cache (M4a): of those, writtenScore >= 0.8
  masteredAt  DateTime? // M4c: set when status becomes MASTERED (M4a recompute); never overwritten while it stays MASTERED
  errors      ErrorRecord[] // back-relation for mastery matching
}

model VocabItem {
  id          String   @id @default(cuid())
  headword    String
  pos         String?  // part of speech
  cefrLevel   String   // from Oxford 3000/5000 or CEFR-J Vocabulary Profile
  topic       String?  // theme key from src/lib/curriculum/themes.ts, or "general"; assigned offline by TypeSafe Jev (M3a)
  isPhrase    Boolean  @default(false) // true for OPAL spoken phrases / Oxford Phrase List
  status      VocabStatus @default(NEW) // NEW | SEEN | LEARNING | KNOWN
  correctStreak Int    @default(0)
  lastSeenAt  DateTime?
  masteredAt  DateTime? // M4c: set when status becomes KNOWN; cleared back to NULL on demotion to a non-KNOWN status

  @@unique([headword, pos])
}
```

### Spaced repetition rules

- New error → `status: NEW`, `nextReviewAt = now + 1 day` (M3c, on grading).
- **Review answer, correct (M4b, `src/lib/review/schedule.ts`)** → `correctStreak++`; next review after
  `REVIEW_INTERVAL_DAYS = [1, 3, 7, 14]` days indexed by the new streak (streak 1 → 3 d, 2 → 7 d,
  3+ → 14 d); `correctStreak >= 3` → `status: MASTERED` (still eligible for occasional review), else
  `REVIEWING`.
- **Review answer, wrong** → `correctStreak = 0`, `nextReviewAt = now + 1 day`, `status: REVIEWING`, and
  the learner's wrong example is appended to the error's `description` (last 5 examples kept, via the
  existing `appendExample`).
- This updates the **review exercise's own `ErrorRecord`** in place (`recordAnswer`, same transaction as
  the answer) - a review answer never creates a new `ErrorRecord`.

## Curriculum & Seed Data

The syllabus is seeded once via `prisma db seed` from open datasets committed to `/data/` in the repo:

1. **Grammar syllabus** — CEFR-J Grammar Profile (grammatical items annotated with CEFR levels; free for use with attribution): https://github.com/openlanguageprofiles/olp-en-cefrj → `GrammarTopic` table. Assign `sortOrder` within each level following the dataset's ordering.
2. **Vocabulary** — pick one primary source:
   - Oxford 3000 grouped by CEFR level as ready JSON: https://github.com/Kolia951/The_Oxford_3000_CEFR (A1–B2)
   - CEFR-J Vocabulary Profile CSV (headword, pos, CEFR level): https://github.com/openlanguageprofiles/olp-en-cefrj/blob/master/cefrj-vocabulary-profile-1.5.csv — preferred, as the primary headword/pos/CEFR source; v1.5 has **no** thematic categories, so themes are assigned separately (see "How the curriculum drives lesson generation" below)
3. **Spoken phrases** — OPAL spoken phrases / Oxford Phrase List (see https://github.com/jnoodle/English-Vocabulary-Word-List) → `VocabItem` rows with `isPhrase: true`. High value for the conversational goal.

Seed script requirements: idempotent (upsert by `headword+pos` / topic name), filter vocabulary to levels at or one level above the user's current level, attribute datasets in README (CEFR-J requires citation).

### How the curriculum drives lesson generation

Lesson generation is a **two-step process**:

1. **Deterministic selection (code, not LLM)**: `lib/curriculum.ts` picks for today's lesson, **in this order**:
   - **Conversation theme** — chosen first, deterministically, from the **curated theme list** in `src/lib/curriculum/themes.ts` by weighted least-recently-used rotation (`Lesson.theme` history — only `IN_PROGRESS`/`COMPLETED` lessons count, so an abandoned `PLANNED` lesson does not burn a theme; themes listed in `Profile.preferredThemes` return about twice as often). CEFR-J v1.5 has no thematic categories, so every `VocabItem.topic` is assigned once, offline, by TypeSafe Jev (`npm run vocab:classify` → `data/vocab-topics.csv` → seed). This theme is an *input* to the next two steps and to Claude — it is **not** chosen by the LLM. Design: `docs/superpowers/specs/2026-09-18-m3a-curriculum-selection-design.md`.
   - 1 grammar focus: unfinished **core** (`importance = 1`) teachable topics of the band directly below the user's level (parked topics excluded from this shortcut), then the next **teachable** `GrammarTopic` with `status != MASTERED` at the user's level — `PRACTICING` with open errors → `PRACTICING` → `INTRODUCED` → `NOT_STARTED` → parked (see topic advancement below), then by `importance` (1 core … 3 peripheral), then `sortOrder`; titles, descriptions, examples, `teachable` and `importance` come from `data/grammar-topics.json`, generated once offline by Claude (`npm run grammar:enrich`), because CEFR-J items are corpus pattern labels, not teaching topics.
   - 6–10 `VocabItem`s: mix of `LEARNING` items due for reinforcement + `NEW` items whose `topic` equals the selected theme's key, with fallbacks (next band in theme → `general` at level → any `NEW` item at level).
   - Due `ErrorRecord`s for the review block.
2. **Content generation (Claude)**: the selected **theme + grammar topic + vocab list + errors** are passed into the lesson-generation prompt. Claude writes the exercises, conversation framing, and scenario *around* these inputs — it does **not** choose the theme or the grammar focus; the exercise **mix is decided by code** (`planExerciseMix`), not by Claude.

Topic/vocab statuses advance based on performance. **Attribution is lesson-grained** — there is no `Exercise → GrammarTopic` FK; instead, because each lesson has exactly **one** deterministically-selected grammar focus, "accuracy on the topic" is the accuracy of that lesson's **written block**:
- A grammar topic moves `NOT_STARTED → INTRODUCED` the first time it is selected into a lesson, `INTRODUCED → PRACTICING` after the first **completed** lesson (every written exercise in the block answered), then to `MASTERED` once it has accumulated (not necessarily consecutively) **3** lessons with a written-block score **>= 80%** - a **core topic below the learner's level** (`importance = 1`, CEFR band strictly below the learner's) needs only **1** such lesson (review-as-diagnosis). New `ErrorRecord`s on the topic do **not** block mastery (they go to review in M4b). A topic with **>= 5** completed lessons that is still not mastered is **parked**: it stays `PRACTICING`. A parked topic of the learner's **own band** is chosen only after every not-yet-started topic of that band (then round-robins with any other parked topic of the band, least-practised first), and can still come up again later. A parked **below-level core** topic (reachable only through the fast-track above, which skips parked topics) is **not** selected again as a focus at all once parked - the main selection never looks at a band below the learner's own; its `ErrorRecord`s are still revisited by review (M4b). `MASTERED` is never reverted. Per-lesson history is the source of truth (`Lesson.writtenScore`, `Lesson.writtenCompletedAt`); the cached counters `GrammarTopic.lessonsCompleted`/`goodLessons` are derived from that history and always recomputable - `npm run lessons:backfill` is the one-off that scores lessons completed before this rule existed. Design: `docs/superpowers/specs/2026-09-26-m4a-topic-advancement-design.md`.
- VocabItem (M3c): `status: NEW | SEEN | LEARNING | KNOWN`, updated from exercise answers and, since M5d, from the conversation: when it is analysed, each target word the learner used with no reported mistake naming it or standing next to it counts as one correct answer (never a wrong one). A word credited from speech earns no second correct credit in the same lesson, but a wrong exercise answer still counts; a word an exercise already decided gets no speech credit. `POST /api/exercise/check` reads the **target vocab id(s) recorded in `Exercise.content.vocab`** (see [Exercise Types](#exercise-types)) but credits a word only if it is actually **in the answer zone** — the part(s) of the exercise the learner had to get right for that word (e.g. the selected MCQ option, a specific cloze gap), not merely present elsewhere in the prompt. Credit is **once per word per lesson**: if the same word is targeted by a later exercise in the same lesson, that later credit is dropped (the first graded exercise decides). On a correct credit, `correctStreak++` and `status: LEARNING`, or `KNOWN` once `correctStreak >= 3`; on a wrong credit, `correctStreak = 0` and `status: LEARNING` (also demoting a `KNOWN` word back to `LEARNING`). `lastSeenAt` is set on every credited word. For typed/free-text zones (open-cloze gaps, error-correction fixes, translations), a word counts only if the learner's own answer contains it - an accepted synonym or paraphrase gives no credit either way; translation answers are limited to 500 characters.

## Lesson Structure

A generated lesson plan contains these sections, in the order the lesson player runs them (M5c: the warm-up conversation comes first, then the review block):

1. **Warm-up conversation** (5–10 min; text and voice): free chat on
   the lesson's selected theme (see Curriculum). Tutor turns come from the **local LLM**
   (`conversation` role) — natural partner replies only, **no corrections mid-flow**. Length is
   turn-based, not time-based: target **10** learner turns, hard cap **14** - after the reply to the
   10th learner turn the partner wraps up and "Finish & review" becomes primary; finishing any time
   is allowed, but with fewer than **2** learner turns the section is marked `SKIPPED` (no analysis,
   no errors). The section is **skippable** and **never blocks the lesson**: if the local LLM
   (LM Studio) is unreachable the section is marked `UNAVAILABLE` on the first failed turn and the
   learner can retry or skip; the lesson continues either way — this
   **replaces** the old "local services gate lesson start" rule (see Operational Notes). When the
   section ends (`POST /api/conversation/finish`), the transcript is analysed by Claude and a
   **Conversation Review** is shown (see below).
2. **Review block** (5 min, M4b): **at most 3** reinforcement exercises, one per due `ErrorRecord`
   (`nextReviewAt <= today`, most overdue first: `nextReviewAt` asc, then `createdAt`, then `id`;
   `status: MASTERED` errors are never selected), added **on top of** the written block. Written by
   Claude in the **same generation call** as the written exercises (`GenerationInputs.review`,
   `LessonEnvelope.review`) - no extra call - and validated the same way (schema → `checkExercise` →
   Jev gate), but **a dropped review exercise is only ever dropped, never causes regeneration** and
   never counts towards `MIN_EXERCISES` (the learner still gets the written lesson either way). A
   review item may use its own grammar even when it differs from the lesson's selected focus - the one
   exception to "introduce no other grammar focus" - and always has `vocab: []` (no vocab credit).
   Exercise type is chosen by **code**, not Claude (`src/lib/review/planReview.ts`):

   | Error | Review type |
   |---|---|
   | `grammarTopicId` set | `FILL_BLANK` and `ERROR_CORRECTION`, alternating in review order |
   | category starts `vocab:` or equals `general` | `MULTIPLE_CHOICE` |
   | category starts `translation:` | `TRANSLATION` |
   | `listening/spelling` | `DICTATION` |
   | category starts `writing:` | `ERROR_CORRECTION` |
   | anything else | `MULTIPLE_CHOICE` |

   A review exercise's `Exercise.errorRecordId` names the error it practises; grading updates that
   error in place (see [Spaced repetition](#spaced-repetition-rules)) and never counts towards
   `writtenScore` or topic mastery (M4a), and never keeps a lesson resumable once the written block is
   otherwise complete.
3. **Written exercises** (10 min): 5–8 new exercises, a **mix of types** (see [Exercise Types](#exercise-types)). They practice the lesson's **deterministically selected** grammar focus + target vocab (Curriculum step 1) — Claude writes only the exercise *content*, not the focus. Objective types are checked locally; only translation/open-writing hit the LLM.
4. **Speaking scenario** (5–10 min, M6a): role-play with a goal ("You're in a job interview for a QA position — convince the interviewer", "Call a hotel and change your booking"). Tutor (local LLM) stays in character, **no corrections mid-scenario**. The partner resists moderately, then gives in to a good reason. No quick fixes either. On section end, the same Claude transcript analysis + Conversation Review runs, with a verdict on the goal (`reached | partly | missed`, a reason, and the learner's deciding phrase when they really said it) that affects no score. Shown as a briefing screen (role, goal, Start / Skip) -> the conversation panel -> review -> results; a finished lesson whose scene never started offers it on the results screen. Design: `docs/superpowers/specs/2026-12-31-m6a-scenario-design.md`.
5. **Wrap-up** (M6b): on the results screen the user clicks "Finish lesson" → the lesson becomes `COMPLETED`, one Claude call writes a summary (what went well, what to keep working on) and 1-3 notes for the next lesson; word outcomes are computed by code. Claude unavailable: the lesson stays finished, "Try again" writes the summary later.

**M5c lesson order and conversation quality.** The player runs intro -> warm-up -> review -> written
-> results (the conversation comes first; the review block moved after it). Conversation rules:

- **Quick fix (the app, not the partner).** Before the partner reply the app runs a quick check of
  the learner turn (`conversation_check` role, local model, one attempt, 4 s timeout, never throws;
  any failure means no fix). At most **one** spoken quick fix per turn is shown/voiced; the partner
  itself still **never corrects**. A quick fix is stored on the learner turn (`quickFix`).
- **Turn stream format.** `POST /api/conversation/turn` streams a JSON header line
  `{"fix": {original, corrected, note} | null}` followed by a newline, then the partner text.
  The header is sent only after the partner's first delta, so an unreachable partner is still a
  clean `503`.
- **Partner prompt rules.** Each reply has two parts: a reaction to what the learner said
  (agree/disagree, own opinion or a short experience of its own - a colleague, not an interviewer),
  then EITHER one short question about something the learner mentioned OR a statement about itself
  the learner can answer. When the last two partner turns (the opening counts) both asked a
  question, code tells the next reply to ask none. The lesson's grammar structure (title only) and
  target words are background only: at most one per reply, most replies use none, never forced. Since
  M5d the topic title of the most overdue open mistake on another grammar topic joins them, if any
  (`src/lib/conversation/dueTarget.ts`); the conversation never updates that mistake's schedule.
  Stay on the thread; 2-4 short spoken sentences, plain text; never correct, even if asked
  ("We'll review everything at the end"). A streaming
  one-question guard (`src/lib/conversation/oneQuestion.ts`) cuts any text after the first
  question as a safety net.
- **Mic.** No silence auto-stop: the mic keeps listening while the learner thinks; only a 30 s
  idle safety stops it. Recognition restarts are transparent (interim words survive). When the mic
  stops by itself a beep plays and the hint "Mic stopped - tap to continue" is shown.
- **Compact review.** The Conversation Review lists "Your sentences, fixed" (original -> corrected,
  explanation, hear the correction, say it), what to review, and how many mistakes were added; the full
  annotated conversation sits in a collapsed "Show full conversation" disclosure.

**Implementation status:** the player runs warm-up -> review -> written -> scenario -> results with the wrap-up on the results screen.

**Conversation Review (both warm-up and scenario).** State lives in a `ConversationSession` row
(one per `(lessonId, mode)`, `status: ACTIVE | ANALYZED | SKIPPED | UNAVAILABLE`); its
`ConversationTurn`s carry `sessionId` + `turnIndex` (0 = the partner's opening turn, learner/partner
alternate after that). The real-time loop and the teaching feedback are split:
- **Real-time loop (local LLM, `conversation` role):** each user turn → one streaming tutor reply (2–4 sentences, spoken register). The local LLM is a conversation partner **only**: it reacts to what the user said, then either asks one short question or ends with a statement about itself (no question at all after two question replies in a row), and keeps the lesson's grammar topic title + target vocab in the background (at most one per reply, injected into its system prompt), but performs **no corrections, grammar explanations, or teaching** — even if the user asks (it says the review comes at the end and keeps the conversation going); the app itself shows one quick fix per turn. Turns persist as `ConversationTurn` rows (`sessionId`, `turnIndex`) with `corrections` left NULL.
- **Post-conversation analysis (Claude, `conversation_analysis` role):** triggered by
  `POST /api/conversation/finish {action: "review"}`, and only when at least **2** learner turns
  were exchanged (`MIN_TURNS_FOR_REVIEW`) — otherwise the session is marked `SKIPPED` with no LLM
  call and no errors. The full transcript (turns with ids) **plus the grammar topics a mistake may be
  filed under (with ids: the lesson's topic and, since M5d, every teachable topic up to the learner's
  level, mastered ones included)** is sent in **one** call → strict-JSON findings array
  `{turnId, grammarTopicId?, original, corrected, explanation, category, severity}`, where
  `severity ∈ minor | moderate | major`. Findings are written back to `ConversationTurn.corrections`
  (all severities, for the review UI). **Only `major` findings** are converted to `ErrorRecord`s
  (`source: CONVERSATION`), deduplicated by `(lessonId, grammarTopicId ?? category)` — an existing
  record for this lesson with the same key gets its example appended instead of a new row, and so does an
  open record of the same grammar topic or word from an earlier lesson (streak lost, due within a day;
  `src/lib/review/logMistake.ts`, used by exercises too) — so
  spaced-repetition isn't flooded by minor slips. `ErrorRecord.category` is the topic title for a
  finding with a valid `grammarTopicId`; otherwise `vocab: <word>` when the model's category starts
  with `vocab:`, and exactly `general` for anything else (e.g. "Articles" and "article usage",
  both returned without a topic id, land in one `general` record) - the review screen still shows the model's own label from
  `ConversationTurn.corrections`. The analysis transaction first claims the session (conditional
  update to `ANALYZED`), so a concurrent second finish writes nothing; the session then stores the
  review payload and `endedAt` set; re-finishing an already `ANALYZED`/`SKIPPED` session just
  returns the stored state (idempotent). A failed analysis call throws (`502` from the route) and
  writes nothing, so it can be retried. The UI shows a compact **Conversation Review** (M5c): "What
  went well" (M5d: at most 3 quotes the same call praises; code drops a quote that is not literally in
  that learner turn or overlaps a reported mistake) and "Target words you used" (found by code: whole
  words, inflected by part of speech; a word that is usually an easier one when heard - "will", "found" - is skipped, and so is a sentence
  asking what the word means), "What
  to review" (the top issues), "Your sentences, fixed" (original -> corrected with the explanation
  and a button to hear the correction), how many mistakes were added to the review list, and the full
  annotated conversation (inline highlights, colour-coded by severity) collapsed under "Show full
  conversation". **Say it** (M5d): when speech input works, each fixed sentence can be said aloud; the
  row shows "Got it" once its words are heard, or what was heard instead. It checks words, never
  pronunciation, stores nothing and never blocks Continue.

## Exercise Types

The written part of a lesson mixes several exercise types so practice is varied. **All objective types are graded by local code** against answers pre-generated into `Exercise.content` (no LLM at answer time); only `TRANSLATION` and `OPEN_WRITING` are LLM-graded. Each exercise's `content` carries a type-specific shape plus an `explain` string shown after grading.

**Vocab attribution.** Since there is no `Exercise → VocabItem` FK, each objective exercise's `content` also carries a **`vocab`** field — the id(s) of the target `VocabItem`s it practices (e.g. `"vocab": ["clx…", "cly…"]`, omitted/empty for pure-grammar exercises). `POST /api/exercise/check` reads this to advance `VocabItem.correctStreak` (see [Spaced repetition](#spaced-repetition-rules)). The grammar focus is not stored per-exercise — it is the lesson's single selected focus. Vocab attribution is a **heuristic, not a gate**: at generation time `checkExercise` checks structure only (answer ranges, gap counts, permutations, non-empty accept sets); `pruneVocab` removes `vocab` ids that are unknown or whose headword does not occur in the exercise's text (irregular forms such as `go`/`went` are not recognised) — the exercise itself is never dropped for this.

`ExerciseType` enum:

```prisma
enum ExerciseType {
  MULTIPLE_CHOICE   // MCQ (grammar/vocab, reading/listening MCQ)
  CLOZE_DROPDOWN    // multi-gap cloze with per-gap dropdowns
  FILL_BLANK        // open cloze / word-formation — typed, accept-set
  WORD_BANK         // build a sentence from word tiles (+ distractors)
  MATCH             // match pairs (vocab / collocation / EN↔L1)
  DIALOGUE_GAP      // fill the missing turn in a chat (OPAL phrases)
  DICTATION         // "type what you hear" (TTS plays, accept-set)
  ERROR_CORRECTION  // spot the wrong token and type the fix
  TRANSLATION       // L1↔L2 free text — LLM-graded
  OPEN_WRITING      // extended paragraph — LLM-graded
  // post-MVP: REORDER, CATEGORIZE, KEY_WORD_TRANSFORM, READ_ALOUD, LISTENING_MCQ
}
```

**MVP set (10 above; 8 fully local + `TRANSLATION`/`OPEN_WRITING` LLM-graded)** spans grammar, vocab, reading, listening, and production, escalating recognition → scaffolded production → free production.

### Local grader — normalization contract
Every typed / accept-set field is compared after: trim → collapse internal whitespace → lowercase → strip leading/trailing punctuation → normalize curly quotes/apostrophes to straight. **Contraction and spelling variants are handled by listing them in the `accept` array, not by fuzzy matching.**

### `content` shapes (objective types)

```jsonc
// MULTIPLE_CHOICE — grade: selectedIndex === answer (use answer:[..] + set-equality for multi)
{"type":"mcq","prompt":"She ___ to work every day.","options":["go","goes","going","gone"],"answer":1,
 "rationales":["base form","✓ 3rd-person -s","after 'is' only","past participle"],"explain":"..."}

// CLOZE_DROPDOWN — grade: each gap pickedIndex === gap.answer
{"type":"cloze_mc","text":"I've lived here ___ 2019, ___ five years.",
 "gaps":[{"options":["since","for"],"answer":0},{"options":["since","for"],"answer":1}],"explain":"..."}

// FILL_BLANK (open cloze / word-formation) — grade: normalized input ∈ gap.accept
{"type":"open_cloze","text":"It was a ___ (BEAUTY) day.","gaps":[{"root":"BEAUTY","accept":["beautiful"]}],"explain":"..."}

// WORD_BANK — grade: assembled tokens (normalized) === answer (or any accept_alt); distractors ignored
{"type":"word_bank","tokens":["work","I","to","go","goes"],"answer":["I","go","to","work"],"accept_alt":[],"explain":"..."}

// MATCH — grade: for each i, learner pairs left[i] with right[answer[i]]
{"type":"match","left":["frankly","broke"],"right":["with no money","to be honest"],"answer":[1,0],"explain":"..."}

// DIALOGUE_GAP — MC or typed missing turn; grade like mcq (index) or accept-set
{"type":"dialogue_gap","turns":["A: Sorry I'm late.","B: ___"],"options":["No worries.","You are welcome."],"answer":0,"explain":"..."}

// DICTATION — TTS plays `tts`; grade: normalized transcript ∈ accept
{"type":"dictation","tts":"I'd like a coffee, please.","accept":["i'd like a coffee please","i would like a coffee please"],"explain":"..."}

// ERROR_CORRECTION — grade: tapped index === answer AND typed fix ∈ accept
{"type":"error_correct","tokens":["She","don't","like","tea"],"answer":1,"accept":["doesn't"],"explain":"..."}
```

`TRANSLATION` and `OPEN_WRITING` carry the source/prompt (+ optional target-grammar hint) and are graded by the `translation_check` / `writing_feedback` roles.

### Post-MVP types
`REORDER` (drag to reorder — needs DnD + keyboard a11y), `CATEGORIZE` (drag chips into buckets), `KEY_WORD_TRANSFORM` (free-text paraphrase — LLM-graded), `READ_ALOUD` (STT + fuzzy match, partial grading), `LISTENING_MCQ` / minimal pairs (TTS), and a spaced-repetition flashcard layer over the vocab pool.

## API Routes

- `POST /api/lesson/start` — resumes a lesson instead of generating one while a `PLANNED`/`IN_PROGRESS` lesson is **dated today, or its written block is not complete and it has an unanswered written exercise** (M4a; review exercises from M4b do not keep an old lesson open) — the newest such lesson (`{lessonId, reused: true}`). Otherwise runs the deterministic selection (see [How the curriculum drives lesson generation](#how-the-curriculum-drives-lesson-generation)) and makes **one Claude call** returning 5–8 written exercises plus warm-up and scenario framing. Each exercise is validated individually: per-type zod schema → deterministic checks (`checkExercise`) → TypeSafe Jev answer-key gate (best effort — `skipped` if Jev is unavailable, nothing dropped for that reason). Fewer than 5 exercises survive → one regeneration (fresh Claude call); still fewer than 5 → `502` with every drop reason and nothing written. On success, persists the `Lesson` (`PLANNED`) and its `Exercise` rows and advances the grammar topic + vocab statuses, all in one transaction; returns `{lessonId, reused: false}`. **Concurrent calls are single-flighted**: while a generation is in flight, further calls join the same in-progress promise instead of starting a second (paid) generation, so a double click or a page reload never creates two lessons. `Lesson.plan` shape:
  ```jsonc
  { "version": 1,
    "sections": {
      "review":   { "exerciseIds": [] },
      "warmup":   { "intro": "…", "questions": ["…"] },
      "written":  { "exerciseIds": ["…"] },
      "scenario": { "title": "…", "role": "…", "goal": "…", "opening": "…" } },
    "meta": { "grammarTopicId": "…" | null, "vocabIds": ["…"], "exerciseMix": ["MULTIPLE_CHOICE", …],
              "qualityGate": "passed" | "partial" | "skipped", "drops": 0,
              "dropReasons": ["attempt 1 #2 MULTIPLE_CHOICE: …", …],
              "gateScores": [{ "exerciseIndex": 0, "scores": { "key_correct": 0.95 } }, …],
              "attempts": 1 } }
  ```
  `dropReasons` and `gateScores` are diagnostics only (never surfaced to the learner). Voice-service health checks (LM Studio, Kokoro, optional Whisper) live in `GET /api/health` (M5b), not in this route (M5a's warm-up never blocks lesson start either; see Operational Notes).
- `POST /api/exercise/check` (M3c) — `{exerciseId, answer}`; the answer shape depends on the exercise's type (`SHAPES` in `src/lib/grading/answerSchemas.ts` — e.g. `{selected: number}` for `mcq`/`dialogue_gap`, `{text: string[]}` for `open_cloze`, `{index, fix}` for `error_correct`, `{text: string}` for `dictation`/`translation`/`open_writing`); a shape mismatch or an answer that does not fit the exercise (out-of-range index, wrong gap count) is a **400**, never a learner mistake. All **objective** types are graded first by **local code** (`gradeLocally`) against the data pre-generated into `Exercise.content`, using the [normalization contract](#local-grader--normalization-contract). Typed gaps (`FILL_BLANK`), the typed fix in `ERROR_CORRECTION`, and `DICTATION` then get one more chance if the normalized input is not in the pre-generated `accept` set: TypeSafe Jev is asked one of two questions (never batched). For `FILL_BLANK`/`ERROR_CORRECTION`, "is this equally correct?" — a score **≥ 0.8** accepts a correct synonym or an alternative correct construction even if it ignores the bracketed word (`FILL_BLANK`'s `root`) or the specific drilled form; a misspelling or the wrong word form scores low and is rejected. For `DICTATION`, a stricter "same sentence?" question — it must be the **same words in the same order as the heard sentence** (`tts`); only punctuation, capitalisation, spelling variant or contraction differences are accepted, never a synonym. `TRANSLATION` is graded by Jev first ("is this an acceptable translation?", accept **≥ 0.8**); below that, one Claude call (`translation_check` role) writes `{isCorrect, corrected, explanation, category, relatesToFocus}` - `relatesToFocus` is **true when ANY mistake in the learner's answer concerns the lesson's `grammar_focus`** (the target structure, its form, or its signal words - e.g. `then`/`than` or a missing "more" in a comparatives lesson), even when other mistakes exist too; **false** only when no mistake does, or `grammar_focus` is null (M4b - files focus-related translation mistakes under the topic rather than a generic "translation" category). `OPEN_WRITING` always calls Claude (`writing_feedback` role); **correct = at least `minWords` words and no correction with `severity: "major"`**. The pre-generated answer key (`correctAnswer` / `explain`) is always returned alongside the verdict, for every type, so the learner can compare their answer to it; for `mcq` the result also carries the pre-generated per-option `rationales`, revealed only after grading. **One attempt per exercise**: a second submit does not re-grade — it returns the `Exercise.result` already stored, with `alreadyAnswered: true`; concurrent submits for the same exercise share one in-flight grading (`checkAnswer`'s `inFlight` map). On success (first grading only) it writes `Exercise.userAnswer/isCorrect/feedback/result/answeredAt` and flips `Lesson.status` `PLANNED → IN_PROGRESS`, in one transaction with the vocab and `ErrorRecord` writes below (see [Spaced repetition](#spaced-repetition-rules)). **A review exercise** (`Exercise.errorRecordId` set, M4b) is graded exactly like any other exercise of its type, but instead of creating a new `ErrorRecord` on a wrong answer, the same transaction applies `nextErrorState` to the error it names, **updating it in place** (correct/wrong intervals, `MASTERED` at streak 3, wrong example appended) - a review answer creates **no** `ErrorRecord` and never contributes to `writtenScore` (its exercise id is never in `plan.sections.written.exerciseIds`); if the named error was deleted, the answer is still recorded with no error update. Responses: **400** malformed body/answer (`InvalidAnswerError`), **404** unknown `exerciseId` (`ExerciseNotFoundError`), **502** the Claude leg failed (`GradingUnavailableError` — Jev problems never fail grading, only a failed Claude call does) — **nothing is recorded** on a 502, so the exercise stays open for retry; **500** anything else. Jev is best-effort everywhere it is used: if it is unavailable, `TRANSLATION` falls straight to Claude and a `FILL_BLANK`/`ERROR_CORRECTION`/`DICTATION` mismatch is simply rejected (no second chance), never a 502.
- **Conversation (M5a — text warm-up; these four routes replace the earlier `/api/conversation/turn`
  + `/api/conversation/analyze` sketch above):**
  - `GET /api/conversation?lessonId=&mode=` — current session state + turns (+ `review` once `ANALYZED`);
    `{ status: null, turns: [], review: null }` before the warm-up is started. `400` missing `lessonId`.
  - Since M6a every one of these routes requires `mode: "WARMUP" | "SCENARIO"` (`400` without it); below, "warm-up" is the `WARMUP` case. For `SCENARIO` the opening turn is `plan.sections.scenario.opening`, a turn runs no quick-fix check (`{"fix":null}` header), and `review.goal` holds the verdict or `null`. A target word earns one correct credit per lesson across both conversations and the exercises.
  - `POST /api/conversation/start` `{lessonId, mode}` — creates the session and its opening turn
    (`turnIndex 0`, text = the plan's `sections.warmup.intro`) — idempotent, no LLM call. `404` unknown
    lesson, or a lesson plan with no warm-up framing.
  - `POST /api/conversation/turn` `{lessonId, mode, text}` — one learner turn; the server persists it, then
    streams the `conversation` role's reply (LocalProvider/LM Studio) back as a `text/plain` stream of
    deltas (preceded by the M5c JSON header line - see above; sentence chunking is client-side since M5b), and persists the completed
    partner turn when the stream ends. `400` empty/too-long text (`MAX_TURN_CHARS = 600`); `404`
    unknown lesson; `409` the session is closed (already finished) or already **14** learner turns
    (`MAX_TURNS`), or a turn is already streaming for this lesson (single-flight); `503`
    `{error:"partner_unavailable"}` when LM Studio fails before its first delta (the learner turn is
    then removed, so a retry does not duplicate it; a failure *after* partial output instead ends the
    stream with an error marker, keeping the partial reply). Full turn history is sent each call
    (stateless on the model side; persisted history lives in `ConversationTurn`).
  - `POST /api/conversation/finish` `{lessonId, mode, action: "review" | "skip"}` — `"skip"`, or `"review"`
    with fewer than **2** learner turns, marks the session `SKIPPED` with no LLM call; otherwise
    `"review"` runs the Claude analysis above and marks it `ANALYZED`. `404` unknown lesson; `502`
    `{error}` if the Claude call fails (nothing written, retry allowed). Idempotent once
    `ANALYZED`/`SKIPPED`.
  - LM Studio being down never blocks lesson start or the written block — only `start`/`turn` on this
    section can 503; a session stuck `ACTIVE` simply resumes on reload.
- `POST /api/lesson/complete` (M6b) — `{lessonId}`; marks COMPLETED, then generates summary + nextPlan; idempotent; 409 while an exercise is unanswered, 502 when only the summary failed. (Conversation corrections are already committed by `/api/conversation/finish`; this route no longer materialises them.)
- `GET /api/progress` — stats for dashboard.

## Prompting Requirements

All prompts (Claude **and** local-LLM) live in `/lib/prompts/` as typed template functions — no inline prompt strings in routes.

- **Exercise generation** (Claude): system prompt must demand **strict JSON only** (no markdown fences, no preamble) and, for every exercise, emit the **type-specific content shape** from [Exercise Types](#exercise-types) — including the correct answer(s) and explanations — so all objective types can be checked by local code without an LLM call. Parse with fence-stripping fallback; validate with a per-type zod schema; on parse failure retry once, with a compact summary of the validation issues added to the retry prompt. Only `TRANSLATION` and `OPEN_WRITING` are checked by Claude at answer time. The generation prompt states every validator bound from the same shared constants the zod schemas and `checkExercise` enforce — all defined in `src/lib/lesson/exerciseSchemas.ts` (`OPEN_WRITING_WORDS`, `MCQ_OPTIONS`, `CLOZE_GAPS`, `CHOICE_OPTIONS`, `OPEN_CLOZE_GAPS`, `MATCH_PAIRS`, `EXPLAIN_LIMITS`) — so the limits Claude is told and the limits validation applies cannot drift apart.
- **Conversation partner** (local LLM, `conversation` role): system prompt includes profile, current CEFR level, the lesson's grammar topic and target vocab (to steer toward), and instructs the model to reply as a **partner only** — 2–4 sentences, spoken register, react to what the learner said, then either one short question or a statement about itself (none after two question replies in a row), with the grammar topic title and target vocab kept in the background (at most one per reply). It must perform **no corrections, no grammar explanations, no teaching**, even if the user asks (deflect: "we'll review at the end" and continue the conversation).
- **Conversation analysis** (Claude, `conversation_analysis` role): input = full section transcript (turns with ids) + the lesson's grammar-topic list (with ids) + profile + CEFR level. Output = **strict-JSON** findings array `{turnId, grammarTopicId?, original, corrected, explanation, category, severity}` where `severity ∈ minor|moderate|major` and `grammarTopicId` is chosen from the supplied list or `null` (empty array if clean). Fence-stripping fallback, zod validation, retry once.
- **Lesson generation** (Claude): input = profile + **deterministically selected grammar topic, theme and vocab list (see Curriculum section)** + the exercise-type mix + last 3 lesson summaries + due ErrorRecords (from M4) + the last started lesson's notes (`nextPlan`, M6b). Output = structured JSON lesson plan. The prompt must instruct Claude to build all sections around the given topic/vocab, not introduce other grammar focuses, and must ask for plausible, real-word learner-error distractors (never invented forms) in choice exercises.

## Pages / UI

- `/` - dashboard: streak (a day counts with **≥ 1 answered exercise, local time**; the streak ends today, or yesterday is marked "at risk" if today has no answer yet), today's lesson button, **syllabus progress per CEFR level** (e.g. "B2 grammar: 14/52 topics mastered", vocab known/total; grammar totals count only `teachable` topics) - each level line also shows "(n in progress)" after the grammar count and "(n learning)" after the vocab count when either is > 0, an **Errors** card ("N due today" / "Nothing due today", a bar per open category - group label, proportional fill, count - or "No open mistakes", a "See all mistakes" link to `/errors`), and a **Recently mastered** card (up to 5 most recently mastered grammar topics / words / mistakes, each with its kind and date, or "Nothing mastered yet."). The Errors/Recently mastered data (`getErrorStats`, `getRecentlyMastered`, `src/lib/errors/queries.ts`) loads sequentially after the existing loaders and renders "-" if the DB is unreachable (no crash).
- `/lesson/[id]` — the lesson player. Opens on a **lesson intro screen** (learner level, a below-level note when the grammar focus is below the learner's level, the topic's description and example, the theme, target words for the lesson, a topic-progress line - e.g. "Lesson 2 on this topic - 0 of 3 good lessons (80%+) - last time 71%", or "One good lesson (80%+) masters this topic" for a below-level core topic (M4a), and, when the lesson has any (M4b), a line with the review count ("N review exercises") - and a Start button) - skipped and going straight to the first exercise once any exercise in the lesson has been answered (e.g. on reload). After the intro the **warm-up conversation** runs first (M5c; skippable, never blocks), followed by its compact Conversation Review, then the exercises — one exercise card at a time, **the review block before the written block** (M4b: `PlayerItem.section: "review" | "written"`, review items ordered before written, each written in plan order), a small label above the card ("Review - a mistake from an earlier lesson" for a review item, "New material" for a written one), a progress bar, Check → result panel → Next, and a results screen at the end listing both sections. Keys are never sent to the browser before an answer is recorded: the client only ever sees the key-free `ExerciseView` (see `src/lib/lesson/lessonView.ts`). Reloading the page resumes at the first unanswered exercise. `DICTATION` plays through the shared TTS player (Kokoro, browser `speechSynthesis` fallback; M5b). 404s for an unknown lesson id. The results screen lists a short prompt excerpt per exercise (`viewExcerpt`, `src/lib/lesson/lessonView.ts`) — never the `DICTATION` sentence, which stays secret. **Enter** checks the current card's answer on every card (in the translation/writing textareas, **Ctrl/Cmd+Enter** submits, so plain Enter still inserts a newline); the verdict is announced through the result panel's status region; `mcq` per-option rationales are revealed only after grading, alongside the verdict. The warm-up conversation panel has voice controls (M5b: mic button, "Listening..." indicator, sound toggle, Replay per partner bubble, Partner/Voice/Mic indicators; M5d: a Listening / Thinking / Speaking / Your turn badge). M6 adds the speaking scenario (with the same compact Conversation Review after it) and the wrap-up.
- `/lesson` — redirects to the resumable lesson (`findResumableLessonId`); otherwise offers a "Start today's lesson" button.
- `/errors` - **read-only** mistake log (no "practise now" action; practice happens in lessons). Server-rendered, filters in the URL (`?status=open|mastered|all&category=<group>|all`, counts shown on each filter link, unknown values fall back to `open`/`all`). Each card shows: title (grammar topic title, or the category humanised, e.g. "Translation - meaning"), category group, status (icon + text: New / Reviewing / Mastered), "N of 3 correct in a row", due label (`formatDay`-based: "Overdue since 27 Sep" / "Due today" / "Due tomorrow" / "In N days" / "Mastered"), "First seen <date>", up to 5 example "given -> expected" lines, and a review history (date + correct/wrong icon + text per attempt, or "No reviews yet"). Empty list -> "No mistakes here yet."
- `/history` (M6c) — read-only list of started lessons, newest first, 20 per page (`?page=N`): date, theme, grammar topic, score, role-play outcome, summary, and what is still open (exercises left, not finished, summary missing). Each card links to `/lesson/[id]`, where all of that can be done.

UI language: English for lesson content, interface chrome can be English. Mobile-friendly (lessons may happen from phone).

## Design System & Visual Approach

Visual clarity is a first-class goal. Full tokens, component patterns, and the a11y checklist live in [`docs/DESIGN.md`](docs/DESIGN.md); this is the summary.

- **Direction:** **gamified but adult** — motivating, not childish. Rounded cards, visible **streak / XP**, and *juicy* correct-answer feedback (light celebration, progress rings) without clutter. Calm base, energetic accents.
- **Palette (semantic tokens, light + dark):** primary **indigo `#4F46E5`**; **green `#16A34A` = correct / progress / mastered**; **amber = review-due**; **red = error / destructive**. Never signal state by colour alone — always colour **+ icon + text**.
- **Typography:** **Nunito** (headings, XP, rounded/friendly) + **Inter** (body, maximum readability); base 16px, 1.5 line-height, tabular figures for stats/timers.
- **Motion:** 150–300ms, transform/opacity only, `prefers-reduced-motion` respected; celebration animations are brief and skippable.
- **Exercise-card feedback:** instant on submit — correct/incorrect state, an expandable explanation, and a clear "next" action; one primary CTA per card.
- **Progress visualisation:** mastery **rings / waffle** (% of level), **streak calendar**, **line/area** error-trend, **gauge/bullet** "to next level".
- **Design skills** (run on UI-bearing milestones): `frontend-design` for aesthetic direction and font locking, `ui-ux-pro-max` for tokens/patterns and the pre-delivery checklist, `emil-design-eng` for interaction & animation polish.

## Voice Stack

The client voice layer is split behind swappable interfaces so services can be replaced without touching UI logic.

### STT (`src/lib/voice/stt.ts`)
- **Default:** Web Speech API (`webkitSpeechRecognition`, Chrome), `lang: "en-US"`, interim results shown live. **Tap to talk** (M5b): tap the mic to start, tap again to stop; there is no silence auto-stop (a 30 s idle safety stops it, restarts are transparent, and a beep plus "Mic stopped - tap to continue" signal an automatic stop); speech input needs a secure context (HTTPS or localhost) - over plain http the mic is disabled with "Voice input needs HTTPS or localhost"; the transcript lands in the message input, is **editable and never auto-sent**; typing while listening stops the mic and keeps the typed text. Errors (`blocked` / `network` / `failed`) are shown as a hint and are never logged as user errors.
- The STT layer is a **swappable interface** (`src/lib/voice/stt.ts`). M5d adds a second implementation,
  `src/lib/voice/recordedStt.ts`: it records up to 60 s, sends a WAV to `POST /api/stt` (a proxy to a local
  Whisper server, `WHISPER_URL`, loopback only) and gives the text after stop. The panel switches to it for
  the rest of the mount only when Web Speech is missing or reports a network error and `/api/health` says
  the server is up. Silence is never sent; audio and transcripts are never stored or logged.
- **Possible upgrade (out of MVP scope):** local recognition as the default instead of the fallback, once it proves better on the learner's accent.

### TTS
- **Sentence chunking is client-side** (`src/lib/voice/sentences.ts`, `createSentenceSplitter`): the streamed partner reply is cut into sentences (min 20 chars, ellipsis/abbreviation/decimal rules, pieces capped at `MAX_TTS_CHARS` = 500 even while streaming). This **replaces** the earlier server-multiplexed text+audio sketch.
- **Primary:** local **Kokoro-82M** via `POST /api/tts`, a thin proxy to `${KOKORO_URL}/v1/audio/speech` (model `kokoro`, voice `KOKORO_VOICE` default `af_heart`, mp3, speed `KOKORO_SPEED` default 1; 10 s timeout for response headers; `503 tts_unavailable` when Kokoro is down). The browser player plays one sentence at a time with one-sentence prefetch.
- **Fallback chain:** the first Kokoro failure switches the rest of the page to browser `speechSynthesis`; without `speechSynthesis` the UI is text only. Nothing blocks the lesson.
- **Health and indicators:** `GET /api/health` returns `{ partner, tts, stt }` (LM Studio `/models`, Kokoro `/v1/models`, Whisper when `WHISPER_URL` is set, otherwise `stt: "off"`; 1.5 s each, never an error status). The conversation panel shows Partner / Voice / Mic indicators as text + icon (never colour alone). The check runs when the conversation opens, not on lesson start.
- **Controls:** sound toggle (mute) persisted in `localStorage` (`voice.muted`); a **Replay** button on every partner bubble (plays even when muted, stops the mic first); the opening partner turn is not auto-played (browser autoplay policy); pressing the mic stops partner audio; audio also stops on Skip, Finish, unmount and `pagehide`.
- **Dictation** exercises play their sentence through the same shared player (Kokoro, browser fallback).

### Latency budget
**Target (to be benchmarked with `npm run voice:bench`, not guaranteed) ≤ 1.5 s** from end of user speech to start of tutor audio: STT finalize ~0.5 s → local LLM → first **sentence** ready → streaming TTS begins. Streaming at both the LLM and TTS stages is what keeps this budget.

**Caveats (validate empirically before committing to the number):**
- TTS is **sentence-chunked**, so tutor audio starts on the first *complete sentence*, **not** the first token — budget the sentence-generation time, not first-token time.
- The conversation is **stateless** (full transcript re-sent each turn), so LM Studio re-processes a **growing prompt** every turn; first-sentence latency rises as the section lengthens.
- `npm run voice:bench` (M5b) streams 3 fixed learner lines through LM Studio and Kokoro and prints ms to first delta / first sentence / total and Kokoro headers/body, with `estimate = 500 + first sentence + TTS body` (the player waits for the whole clip before playing; TTS headers are informational) vs the 1500 ms target (exit 1 with the original cause and a pointer to `docs/LOCAL_SETUP.md` if a service is unreachable; other LM Studio failures print `LM Studio error: <message>`).
- On the RX 9070 XT, inference runs on **Vulkan** (not ROCm) and Kokoro may run on **CPU** — both add latency. If the model can't fully fit 16 GB VRAM (see `docs/LOCAL_SETUP.md`), partial CPU offload slows first-token further.

## Operational Notes

- **Warm-up conversation never blocks the lesson (M5a).** This **replaces** the earlier "local
  services gate lesson start" rule. `POST /api/lesson/start` does **not** health-check LM Studio or
  Kokoro. `POST /api/conversation/start` does not contact LM Studio either (it only writes the opening
  turn). The session is marked `UNAVAILABLE` on the **first failed turn** (LM Studio unreachable or
  timing out before its first delta); the panel then says the conversation partner is offline and
  offers **Try again** (resends the kept message; a successful turn sets the session back to
  `ACTIVE`) or **Skip conversation**, and the lesson simply continues to the written exercises (see
  `docs/LOCAL_SETUP.md` for starting LM Studio). "Skip conversation" is always available, also
  while a reply is pending or streaming (it aborts the turn). Status writes from a turn are
  conditional - a session already `SKIPPED`/`ANALYZED` is never reopened.
  The real-time partner (`conversation` role) is **local-only** — there is no cloud fallback (the
  Claude providers can't stream). Service health **indicators** (Partner / Voice / Mic in the conversation panel, fed by `GET /api/health`) and the voice stack (STT/TTS, including the browser-STT online caveat in
  `docs/LOCAL_SETUP.md` §2a) landed in **M5b**; they never block the lesson.
- **Mid-lesson TTS failure:** if Kokoro drops at any point, playback falls back to browser `speechSynthesis` for the rest of the page, with the Voice indicator updated (the lesson is not aborted).
- **Qwen3 thinking:** the `conversation` role must disable Qwen3 reasoning (`enable_thinking: false` / `/no_think`).
- **Prompts:** local-LLM system prompts live in `/lib/prompts/` alongside the Claude prompts.
- **Schema note:** written-exercise flow and curriculum logic are unchanged in spirit; the Prisma schema gained `Lesson.currentSection`, `ErrorRecord.grammarTopicId`, a `GrammarTopic.errors[]` back-relation, an expanded `ExerciseType` enum, and (M5a) `ConversationSession` + `ConversationTurn.sessionId`/`turnIndex`, with `ConversationTurn.corrections` filled **post-hoc** by `POST /api/conversation/finish`.

## Non-goals (MVP)

- No pronunciation scoring (STT quality is too noisy for it) — v2 idea
- No multi-user support
- No native mobile app
- No audio recording storage

## Milestones

1. **M1 — Skeleton**: Next.js + Prisma schema + `lib/llm.ts` provider abstraction (AgentSDK / DirectAPI / Local providers + `config/llm-roles.ts` routing), design-system foundation (tokens/fonts/theme per `docs/DESIGN.md`), dashboard shell
2. **M2 — Curriculum seed**: download datasets to `/data/`, write idempotent seed script, verify GrammarTopic/VocabItem counts and level distribution, dashboard syllabus progress widget
3. **M3 — Written exercises**: deterministic curriculum selection (incl. theme), lesson generation, the MVP exercise-type set + per-type local graders + gamified exercise cards, checking, ErrorRecord logging
4. **M4 — Spaced repetition**: review block, streak/interval logic, topic/vocab status advancement, errors page
5. **M5 — Conversation**, split into M5a/M5b: **M5a** (done) - text warm-up conversation,
   `ConversationSession`/`ConversationTurn`, `GET /api/conversation` + `POST /api/conversation/start|turn|finish`,
   post-hoc Claude analysis + Conversation Review screen, never blocks the lesson; **M5b** (done) - voice
   (tap-to-talk STT + editable transcript, sentence-chunked Kokoro TTS with browser fallback, service
   health indicators, latency benchmark)
6. **M6 — Scenarios + wrap-up**: M6a role-play with a goal and a verdict (same real-time loop + analysis); M6b session summary and next-lesson planning; M6c history page

Each milestone ends with a manual verification checkpoint before proceeding. **UI-bearing milestones (M1 shell, M3 exercises, M5 conversation/review) run their surfaces through the design skills** — `frontend-design` (aesthetic direction), `ui-ux-pro-max` (tokens/patterns/pre-delivery checklist), `emil-design-eng` (interaction & animation polish) — per `docs/DESIGN.md`.
