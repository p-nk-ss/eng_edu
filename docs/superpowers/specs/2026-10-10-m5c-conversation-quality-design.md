# M5c - Conversation quality: quick fixes, a real partner, a patient mic

**Date:** 2026-10-10 · **Status:** approved design · **Parents:** M5a spec
(`2026-10-04-m5a-text-conversation-design.md`), M5b spec (`2026-10-04-m5b-voice-design.md`),
`SPEC.md` §Lesson flow / §Conversation Review / §Voice Stack.

## Problem (owner's first live voice lesson, 2026-10-10)

1. The partner feels like a questionnaire, not a conversation.
2. It asks two loosely related questions per turn - and keeps doing so after being asked not to.
3. The mic stops after 2 s of silence; a pause to think ends the recording, often unnoticed.
4. Mistakes are only shown as text at the end; the owner wants an immediate, spoken, teacher-like
   correction.

Owner direction: **the lesson is centred on speaking; the written part is repetition/consolidation.**

## Decisions (owner, 2026-10-10)

1. **Quick fix before the reply** (option A): after each learner turn the local model checks the
   sentence (separate short call); if there is one clear mistake, the app says
   "Quick fix: <corrected>." before the partner's reply and shows it under the learner bubble. At most
   one fix per turn; minor slips ignored. The final Claude analysis stays (it records `major`
   mistakes for review) but its screen becomes compact.
2. **Mic stops only when the learner stops it** (option A): no silence auto-stop; a 30 s
   no-speech safety stop; a clearly visible recording state; a soft beep + text when recording stops
   by itself; Chrome's own session end is restarted transparently.
3. **Staging** (option A): M5c = conversation quality + conversation first in the lesson
   (10 learner turns target, 14 max). M6 = new lesson shape: conversation -> scenario -> written
   consolidation generated *after* the conversation from its mistakes and due errors, plus wrap-up.
4. **Transport:** the quick fix is the first line of the existing turn stream (a JSON header line),
   followed by the partner text - one request, guaranteed order.

## Components

### 1. Quick-fix check

- New role `conversation_check` routed to `local` (LocalProvider, non-streaming via `complete`;
  `config/llm-roles.ts`, not overridable to Claude - same reasoning as `conversation`).
- Prompt module `src/lib/prompts/quickFix.ts`: `quickFixSchema` =
  `{ fix: null | { original: string (1..200), corrected: string (1..200), note: string (1..80, <= 12 words) } }`,
  `QUICK_FIX_LIMITS`, `QUICK_FIX_EXAMPLES`, `quickFixPrompt({ level, text })` (no grammar focus: it
  biased the model towards "fixing" correct sentences into the lesson's structure). Rules in the
  text: at most ONE clear grammar or word-choice mistake (the one that matters most); the fix is the
  SMALLEST change that makes the learner's own words correct (never rewrite, improve style or switch
  to a more advanced tense); time words decide the tense (yesterday/ago -> past simple); ignore
  punctuation, capitals, contractions, fillers, informal style and sound-alike spellings (speech
  recognition); `{ "fix": null }` when correct or not completely sure; one line of JSON. Six few-shot
  user/assistant pairs (three fixes, three correct sentences) precede the real text; every user turn
  ends with `/no_think`; `maxTokens` 160.
- `src/lib/conversation/quickFix.ts`: `checkTurn(text, ctx, deps) -> Promise<QuickFix | null>` -
  4 s timeout (`QUICK_FIX_TIMEOUT_MS = 4000`); any failure (timeout, HTTP, invalid JSON, schema,
  `original === corrected` case-insensitively) -> `null`. Never throws.

### 2. Data (one additive migration)

`ConversationTurn.quickFix Json?` - `{ original, corrected, note }` on learner turns, null otherwise.
`getWarmup` returns it on each turn.

### 3. Turn stream contract (changes M5a's)

`POST /api/conversation/turn` 200 body = `"<header-json>\n"` + partner text deltas.
Header: `{"fix":null}` or `{"fix":{"original":"...","corrected":"...","note":"..."}}` (single line,
JSON-escaped). Order in `runTurn`: persist learner turn -> `checkTurn` (fix saved on the learner turn)
-> start the partner stream -> enqueue header -> deltas. A quick-fix failure never blocks the turn.
The first-delta / early-failure semantics of M5a stay attached to the partner stream (the header is
sent only once the partner's first delta has arrived, so a 503 can still be returned cleanly).

### 4. Partner prompt rewrite (`src/lib/prompts/conversationPartner.ts`)

- React first to what the learner just said: agree/disagree, a short opinion, or a brief example or
  experience of "your own" (the partner is a friendly colleague persona, not an interviewer).
- **At most one question per reply**; roughly every third reply has no question at all and ends with a
  statement that invites the learner to continue.
- Stay on the thread the learner opened; do not jump to unrelated topics; never ask two questions.
- The list of warm-up "questions" is no longer sent; the theme, the warm-up intro and the lesson's
  grammar/vocab targets remain (used naturally, never as a drill).
- Final-review revision: the grammar/vocab targets are "background only" (at most one per reply, most
  replies use none; the grammar description is no longer sent - title only); each reply has two
  parts (react, then EITHER one short question OR a statement about yourself), with one example of
  each; `PartnerInput.noQuestion` - set in code (`lastTwoPartnerTurnsAsked`, `rules.ts`) when the
  last two partner turns (the opening counts) both contain "?" - adds "In THIS reply ask NO question
  at all".
- Still: never correct, explain or teach (the app's quick fix does that); 2-4 short sentences; plain
  text; `/no_think`; wrap-up on the reply to the 10th learner turn.
- **Code guard** (`src/lib/conversation/oneQuestion.ts`, pure, streaming): once a sentence ending in
  "?" has completed, everything after it is dropped and the provider stream is cancelled. Applied
  inside `runTurn` to the partner deltas (so stored text = spoken text).

### 5. Turn limits

`TARGET_TURNS = 10`, `MAX_TURNS = 14` (rules.ts); `MIN_TURNS_FOR_REVIEW = 2` unchanged.

### 6. Mic behaviour (`src/lib/voice/stt.ts`, `useVoice`, `VoiceControls`)

- No silence auto-stop. `NO_SPEECH_MS = 30000`: if no result at all for 30 s since start or since the
  last result, stop with reason `"idle"`.
- Chrome ends continuous sessions on its own (~60 s or on network hiccups): when recognition ends
  with reason `"service"` while the learner has not stopped it and no error occurred, restart a fresh
  recognition transparently (max 3 consecutive restarts without any result, then stop with
  `"service"`); finals already recognised are kept and new ones appended.
- `onEnd` reasons: `"user" | "idle" | "service" | "error"`. For every reason except `"user"`: a soft
  beep (WebAudio oscillator, 880 Hz, 120 ms, low gain; skipped if AudioContext is unavailable) and the
  hint "Mic stopped - tap to continue" (`role="status"`). Recognised text stays in the input.
- Recording state: the mic button pulses (`motion-safe:animate-pulse`; with reduced motion a solid
  ring) with the label "Listening... tap to stop"; a line "Hearing: <interim text>" above the input
  while listening.
- Unchanged: transcript lands in the input, never auto-sent; typing while listening abandons the mic;
  Replay stops the mic; insecure-context hint.

### 7. Quick fix in the UI

- Under the learner bubble: a strip with an icon + "Quick fix:" + ~~original~~ -> **corrected** +
  note (text, not colour-only). Rendered from the stream header live and from `turn.quickFix` after
  reload.
- Spoken first: the player enqueues "Quick fix: <corrected>." before the partner's sentences
  (respects mute like any auto-play).

### 8. Compact Conversation Review

Order: "What to review" (topIssues, 2-3), "Your sentences, fixed" (only learner turns with findings:
learner text -> corrected text + one-line explanation; a play button speaks the corrected text via
the player, plays even when muted), "N mistakes added to your review list", Continue. The full
annotated transcript (M5a view) is collapsed under a "Show full conversation" disclosure
(`<details>`). Analysis, ErrorRecords and statuses unchanged.

### 9. Lesson order

Intro -> **warm-up conversation** -> review exercises -> written exercises -> results. The warm-up is
shown when the plan has one, its status is null/ACTIVE, and **no exercise (review or written) has
been answered**. Intro line: "Conversation: 10 turns on <theme>". Everything else about the player
unchanged.

### 10. Script

`npm run conversation:try` prints the quick fix (or "no fix") before each partner reply, and reads
learner lines robustly when stdin is piped (no "readline was closed").

## Error handling

| Situation | Behaviour |
|---|---|
| quick-fix check times out / fails / bad JSON | no fix; turn proceeds |
| partner asks two questions | text after the first question dropped, generation cancelled |
| learner pauses to think | mic keeps listening (until 30 s without any speech) |
| Chrome ends the session by itself | transparent restart, text kept |
| mic stops unexpectedly | soft beep + "Mic stopped - tap to continue"; text kept |
| quick fix wrong | learner can ignore it; the final Claude analysis is the record |

## Testing (TDD, no live services)

quickFix prompt/schema; `checkTurn` (timeout, invalid JSON, same-text fix -> null); turn stream
(header first, then deltas; header `{"fix":null}` on check failure; early partner failure still 503
with the learner turn removed and no header sent; fix persisted); oneQuestion guard (streamed chunks,
"?" inside quotes, no question, question at the end); partner prompt text (one-question rule,
reaction-first, no questions list, /no_think, wrap-up at 10); rules 10/14; stt (no silence stop, 30 s
idle stop, transparent restart and its cap, reasons, beep hook); panel (fix strip live and after
reload, fix spoken before the reply, Hearing line, pulse label, stopped hint); compact review;
player order (warm-up before review; hidden once any exercise is answered). `npx tsc --noEmit`,
`npm run build`. Live: `npm run conversation:try`, then one spoken lesson.

## Out of scope (M6)

Scenario conversation, written consolidation generated after the conversation from its mistakes,
lesson wrap-up and next-lesson plan, one-button launcher (moves after M6 or into it).

## Documentation updates

SPEC.md: lesson order, quick-fix rule (replaces "no corrections mid-flow" - the partner still never
corrects; the app does, once per turn), turn stream header, partner prompt rules, turn limits, mic
behaviour, compact review, `conversation_check` role. CLAUDE.md: M5c status, branch.
