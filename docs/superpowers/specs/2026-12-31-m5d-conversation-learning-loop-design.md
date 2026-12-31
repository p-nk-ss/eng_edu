# M5d - Conversation learning loop: act on what the conversation shows

**Date:** 2026-12-31 · **Status:** draft, awaiting owner review · **Parents:** M5a, M5b and M5c specs,
`SPEC.md` §Conversation Review / §Spaced repetition / §Voice Stack.

## Problem

M5c made the conversation itself good. What the learner shows in it is still mostly lost:

1. The analysis knows one grammar topic (the lesson's focus). A major mistake on any other topic is
   stored as `general`, so spaced repetition cannot practise the right structure.
2. A correction is read or heard, never said. There is no production step after it.
3. The review only lists mistakes; correct use of new language is invisible.
4. Target words used correctly in speech do not count towards vocabulary progress.
5. The partner does not know which old mistakes are due, so it cannot give a chance to practise them.
6. The wait for the quick fix (up to 4 s) and the reply looks the same as the reply being written.
7. A prompt or model change cannot be linked to the conversations it produced.
8. Speech input depends on one online browser service.

## Items, in implementation order

Each item is independently shippable and has its own plan in `docs/superpowers/plans/`.

| # | Item | Depends on | Migration |
|---|---|---|---|
| 1 | Analysis sees all relevant grammar topics | - | no |
| 2 | "Say it" practice in the review | - | no |
| 3 | "What went well" in the review | - | no |
| 4 | Vocabulary credit from the conversation | 3 | no |
| 5 | A due mistake as a background target | - | no |
| 6 | Partner state indicator | - | no |
| 7 | Prompt and model versions on the session | - | yes, additive |
| 8 | Local speech-to-text fallback | 2 (shares mic wiring) | no |

### 1. Analysis sees all relevant grammar topics

- Candidates: teachable topics from A1 up to and including the learner's level, plus the lesson's
  topic whatever its level or `teachable` flag. Mastered topics are included: a relapse is real.
- The model may pick only an id from that list, or null. Code checks the id; an unknown id becomes
  null and keeps today's `vocab: <word>` / `general` rule.
- The prompt says: choose the most specific topic, and null rather than a loose match.
- Consequence: the mistake gets review exercises on its own topic. Focus selection counts open errors
  only for topics already being practised, so a mistake on a new or mastered topic does not bring a
  lesson on it sooner (selection is not changed here).
- Existing `general` records are not migrated.

### 2. "Say it" practice in the review

- Each row of "Your sentences, fixed" gets a "Say it" button. The learner says the corrected words;
  the app shows "Got it" or `Heard: "<text>" - try again`.
- Local text comparison only, no LLM: punctuation and case ignored, common contractions and the
  numbers 0-100 made equal, "he/she" accepts either word, extra words around the target allowed.
- This checks words, **not pronunciation**; the UI never says otherwise.
- Optional, never blocks Continue, stores nothing and never changes an `ErrorRecord`.
- The mic stops by itself once the target is heard in the live text (a recogniser without live text,
  item 8, needs a tap). One row records at a time.
- Hidden when speech input is unavailable. Not offered mid-conversation: it would break the flow.
- The lesson player does not show a finished conversation again after a reload (M5c rule), so neither
  the review nor "Say it" is available then.

### 3. "What went well" in the review

- The same single Claude call also returns `strengths`: at most 3 `{ turnId, quote, note }`. Code
  drops any whose `quote` is not literally in that learner turn. No invented praise.
- Target words the learner used are found by code, not the model, with a strict inflection match
  (`car` must not match `careful`).
- Shown above "What to review"; the section is absent when both lists are empty.
- Reviews stored before this change must still render. M6's wrap-up will reuse these fields.

### 4. Vocabulary credit from the conversation

- A target word used in a learner turn, with no finding touching it, counts as one correct answer
  (`nextVocabState`).
- At most one *correct* credit per word per lesson across conversation and exercises. A later wrong
  exercise answer still counts: speech must not hide a gap.
- Never a negative outcome: not using a word is not a mistake, and misuse is already an error record.

### 5. A due mistake as a background target

- The most overdue open `ErrorRecord` whose grammar topic is not the lesson's own (`nextReviewAt`,
  `createdAt`, `id`) adds its topic title to the partner's background targets.
- Same rules as other targets: at most one per reply, never forced, never corrected.
- It does not change the error's schedule; the review exercise stays the only judge.

### 6. Partner state indicator

- One visible state: `Listening` (mic on), `Thinking` (request sent, no text yet), `Speaking` (reply
  text arriving or audio playing), otherwise `Your turn`. Priority in that order. Icon plus text, never colour alone.
- Thinking replaces "Partner is typing..." while no text has arrived. No avatar or animation set.

### 7. Prompt and model versions on the session

- Additive `ConversationSession.meta Json?`: prompt versions (partner, quick fix, analysis) and the
  provider or model used for each role.
- Versions are integer constants beside each prompt. A test fails when prompt text changes without a
  version bump.
- Diagnostics only: no UI, no prompt editor, no A/B testing.

### 8. Local speech-to-text fallback

- Web Speech stays the default (live interim text). A local Whisper server is used only when Web
  Speech is unsupported or reports a network error, and only when the server is up.
- **Gate:** Whisper tends to clean up learner grammar. A trial with 10 deliberately wrong sentences
  comes first; if fewer than 8 keep their mistake, the item stops there.
- No expected text is ever sent to the recogniser: it would bias the result and hide mistakes.
- Audio goes to localhost only, is never stored and never logged.
- **Trial, 2026-12-31, synthetic voice only (decision still open):** whisper.cpp b5907, CPU build, 8
  threads, the ten sentences spoken by a Windows voice, LM Studio not loaded. small.en (q5_1): 10 of 10
  mistakes kept, slowest 1.8 s. medium.en (q5_0): 10 of 10, slowest 5.5 s, too slow. A clear synthetic
  voice is easier than a learner's, so the gate is decided on the owner's recordings.

## Unchanged rules

- Nothing here blocks a lesson; every failure falls back to M5c behaviour.
- The partner never corrects. The transcript is never auto-sent.
- One Claude call per conversation review.

## Out of scope

Pronunciation scoring, avatars, points or streak rewards, a level map, full-duplex voice, the M6
scenario and wrap-up.

## Documentation updates (with each item)

`SPEC.md` (the section the item changes) and the milestone status in `CLAUDE.md`.
