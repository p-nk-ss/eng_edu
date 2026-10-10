# M5c - Conversation Quality Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the warm-up feel like a conversation: a spoken quick fix before each reply, a partner that reacts and asks at most one question, a mic that waits while the learner thinks, a compact review, and the conversation first in the lesson.

**Architecture:** A new local `conversation_check` role + `quickFix` prompt checked inside the existing turn route and delivered as a JSON header line at the start of the turn stream; a pure streaming "one question" guard on partner deltas; a rewritten partner prompt; STT without silence auto-stop (30 s idle safety, transparent restart); UI: quick-fix strip, spoken fix first, recording state, compact review, new player order.

**Tech Stack:** Next.js 15 route handlers (streaming), Prisma 7 (one additive column), zod 4, LM Studio via LocalProvider, Web Speech, WebAudio (beep), React 19, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-10-10-m5c-conversation-quality-design.md` (read it first).

## Global Constraints

- **TDD:** failing test -> run red -> implement -> run green -> commit. One logical commit per task.
- **Before every commit:** `npx tsc --noEmit` and `npm test` clean; route/UI tasks also `npm run build`.
- **Commit:** `git commit -m "<subject>" -m "Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"` exactly; check `git log -1 --format=%B`.
- Branch `feature/m5c-conversation-quality` (on top of the unmerged `feature/m5b-voice`); never touch `main`, never push. No new npm deps. Never `git add` `skills-lock.json`, `AGENTS.md`, `.superpowers/`, `.env*`, `.kokoro/`.
- Values (verbatim from spec): `QUICK_FIX_TIMEOUT_MS = 4000`; quick-fix `original`/`corrected` 1..200 chars, `note` 1..80 chars and <= 12 words; at most one fix per turn; `TARGET_TURNS = 10`, `MAX_TURNS = 14`, `MIN_TURNS_FOR_REVIEW = 2`; `NO_SPEECH_MS = 30000` (no silence auto-stop); max 3 consecutive transparent restarts without any result; beep 880 Hz, 120 ms, low gain; spoken fix text "Quick fix: <corrected>."; turn stream = one JSON header line `{"fix":null}` or `{"fix":{"original","corrected","note"}}` + "\n" + partner deltas.
- The quick-fix check never blocks or fails a turn. The partner still never corrects; only the app's quick fix does.
- Local services are installed (LM Studio on :1234 with `qwen/qwen3-14b`, Kokoro on :8880) but tests never call them; only Task 7's script run is live.
- Browser modules never import server modules. UI: semantic tokens, lucide icons, state never colour alone, `min-h-11`, English copy, ASCII; respect `prefers-reduced-motion` (`motion-safe:`).

## Review Focus

1. **Quick-fix check slow or broken** -> the turn still streams; header `{"fix":null}`; total added wait <= 4 s. *(Task 3 tests)*
2. **Partner reply with two questions split across chunks** ("...today" + "? And what" + " about you?") -> only the first question survives in text, speech and storage; the provider stream is cancelled. *(Task 2 + Task 3 tests)*
3. **Learner thinks for 10 s mid-sentence** -> still listening; text accumulates across Chrome's own session restarts without duplicates. *(Task 4 tests)*
4. **Early LM Studio failure** -> still 503 with the learner turn removed and NO header line sent. *(Task 3 test)*
5. **Reload after a turn with a fix** -> the fix strip is still shown under that learner bubble. *(Task 5 test)*

---

### Task 1: Data, role, rules, quick-fix prompt

**Files:** `prisma/schema.prisma` (+ migration `m5c_quick_fix`), `src/lib/llm/types.ts`, `src/config/llm-roles.ts` (+ test), `src/lib/conversation/rules.ts` (+ test), Create `src/lib/prompts/quickFix.ts` (+ test)

**Interfaces:** `ConversationTurn.quickFix Json?`; `Role` gains `"conversation_check"` routed to `"local"` by default (the usual `LLM_ROLE_CONVERSATION_CHECK` env override stays allowed - the call is non-streaming, so Claude providers can serve it); `TARGET_TURNS = 10`, `MAX_TURNS = 14`; `QUICK_FIX_LIMITS = { text: 200, note: 80, noteWords: 12 }`; `quickFixSchema` (zod: `{ fix: null | { original, corrected, note } }`, note word count refined <= 12); `type QuickFix = { original: string; corrected: string; note: string }`; `quickFixPrompt({ level: string; text: string; grammarFocus: string | null }): CompleteArgs` (system rules from the spec §1, user = the learner text, `maxTokens: 120`, ends with `/no_think`).

- [ ] Tests first: migration is a single `ADD COLUMN "quickFix" JSONB`; role routing default local + override works; rules constants 10/14 and `shouldWrapUp(10)`; schema accepts null and a valid fix, rejects note > 12 words / > 80 chars / empty strings / missing fix key; prompt text contains the ignore-list (style, punctuation, capitalisation, contractions, fillers, informal register), "at most one", strict JSON instruction, the grammar focus when given and no "null" leak when not, `/no_think`.
- [ ] Implement; `npx prisma migrate dev --name m5c_quick_fix` (additive only; drift/reset prompt -> STOP); `npx prisma generate`.
- [ ] Commit `feat(m5c): quick-fix prompt, conversation_check role, 10/14 turn limits`.

---

### Task 2: checkTurn and the one-question guard (pure-ish)

**Files:** Create `src/lib/conversation/quickFix.ts` (+ test), `src/lib/conversation/oneQuestion.ts` (+ test)

**Interfaces:** `QUICK_FIX_TIMEOUT_MS = 4000`; `checkTurn(text: string, ctx: { level: string; grammarFocus: string | null }, deps?: { complete?: (args: CompleteArgs) => Promise<string>; timeoutMs?: number }): Promise<QuickFix | null>` (default complete = `complete("conversation_check", args)` from `@/lib/llm`; parse with the existing JSON helper used by `completeJson` (fence stripping) but NO retry; never throws); `createOneQuestionGuard(): { push(delta: string): { text: string; done: boolean }; flush(): string }` - passes text through until a sentence ending in "?" (optionally followed by closing quotes/brackets) completes, then returns that text with `done: true` and swallows everything after.

- [ ] Tests first: checkTurn - valid fix; `{fix:null}`; fenced JSON; invalid JSON -> null; schema violation -> null; `original` equal to `corrected` ignoring case/space -> null; timeout (fake complete never resolves, `timeoutMs` 20) -> null and no pending timer; thrown error -> null. Guard - no question passes everything; "Nice! What do you think? And why?" in one push -> "Nice! What do you think?" done; split across chunks ("...think" + "? And" + " why?"); "?" inside quotes mid-sentence ("He said "really?" and left.") is NOT treated as the end unless followed by whitespace + new sentence (state the exact rule in code comments and test it); question as the very last text -> done on flush.
- [ ] Implement. Commit `feat(m5c): quick-fix check and one-question guard`.

---

### Task 3: Turn route - header line, check, guard; partner prompt rewrite

**Files:** Modify `src/lib/conversation/turn.ts` (+ test), `src/lib/conversation/session.ts` (getWarmup returns `quickFix`), `src/lib/prompts/conversationPartner.ts` (+ test), `src/lib/conversation/fakeConversationDb.ts` if needed.

**Interfaces:** stream body = `JSON.stringify({ fix }) + "\n"` + guarded partner deltas; `WarmupTurn.quickFix: QuickFix | null`; `PartnerInput` loses `questions` (callers updated).

- [ ] Tests first:
  - order: learner turn persisted -> checkTurn called with the learner text -> partner stream started; the first stream line is the header; fix stored on the learner turn row (`quickFix`).
  - check failure / timeout -> header `{"fix":null}`, partner text unaffected.
  - partner deltas pass the one-question guard: stored partner text == streamed text (minus header) == text up to the first question; the provider iterator's `return()` is called (generation cancelled).
  - early partner failure -> `PartnerUnavailableError` (503 at the route), learner turn removed (and its quickFix with it), nothing streamed (no header).
  - wrap-up on the 10th learner turn; limit at 14.
  - partner prompt: contains reaction-first and "at most one question" rules and "Some replies have no question" guidance, the friendly-colleague persona, no questions list, theme/intro/grammar/vocab still present, never-correct rule still present, `/no_think` last line.
  - route test: 200 body starts with the header line.
- [ ] Implement (the quick-fix check runs after the learner turn is persisted and before the partner call; total added time bounded by the 4 s timeout). Keep every M5a/M5b behaviour (single-flight, conditional status writes, marker handling) green.
- [ ] Commit `feat(m5c): quick fix header in the turn stream; partner reacts and asks one question`.

---

### Task 4: Patient mic (STT)

**Files:** Modify `src/lib/voice/stt.ts` (+ test); Create `src/lib/voice/beep.ts` (+ test)

**Interfaces:** remove `SILENCE_MS` auto-stop; `NO_SPEECH_MS = 30000` measured since start or the last result -> stop with reason `"idle"`; `onEnd(reason: "user" | "idle" | "service" | "error")`; transparent restart: when the recognition ends (onend) without a user stop, idle stop or error, start a fresh recognition and keep accumulated finals (offset the result index map so finals are appended, not overwritten); after 3 consecutive restarts with no result in between -> finish with `"service"`; existing grace timer, handler detachment, dedup, insecure-context and no-speech handling kept. `playBeep(deps?: { AudioContext?: typeof AudioContext })`: 880 Hz, 120 ms, gain 0.05; silently no-op when unavailable.

- [ ] Tests first (fake recognition + fake timers): 10 s pause after a result -> still listening; 30 s with no result -> `onEnd("idle")`, finals kept; Chrome-style onend mid-session -> a new recognition instance is started, finals from both sessions joined once; 3 empty restarts -> `onEnd("service")`; user stop -> no restart, `"user"`; error -> `"error"` (blocked/network mapping unchanged) and no restart; timers 0 after each scenario. Beep: oscillator frequency/duration/gain set, context closed after; no AudioContext -> no throw.
- [ ] Implement. Commit `feat(m5c): mic waits while the learner thinks; transparent restarts; beep helper`.

---

### Task 5: Panel - quick-fix strip, spoken fix, recording state

**Files:** Modify `src/components/lesson/conversation/useConversation.ts`, `ConversationPanel.tsx`, `VoiceControls.tsx`, `useVoice.ts` (+ tests in the conversation folder)

- [ ] Tests first:
  - the client parses the first stream line as the header (also when it arrives split across chunks, and when the first chunk contains header + partner text); partner text rendering/feeding unchanged after the header.
  - a fix renders a strip under that learner bubble: icon + "Quick fix:" + original (struck through, with sr-only "instead of") -> corrected + note; after reload the strip comes from `turn.quickFix`.
  - the fix is enqueued as "Quick fix: <corrected>." before the first partner sentence; muted -> not enqueued.
  - while listening: mic button label "Listening... tap to stop", pulse class under motion-safe, a "Hearing: <interim>" line above the input.
  - `onEnd` reason idle/service/error -> beep called once and "Mic stopped - tap to continue" shown (role status); reason user -> no beep, no hint; recognised text stays in the input.
- [ ] Implement. Commit `feat(m5c): quick fix strip and voice, clear recording state, mic stopped hint`.

---

### Task 6: Compact review and conversation-first order

**Files:** Modify `src/components/lesson/conversation/ConversationReview.tsx` (+ test), `src/components/lesson/LessonPlayer.tsx` (+ test), `LessonIntro.tsx` (+ test)

- [ ] Tests first:
  - review order: "What to review" (topIssues), "Your sentences, fixed" (only learner turns with findings: learner text -> corrected + explanation, play button -> `player.speakAll(corrected)` even when muted), "N mistakes added to your review list", Continue; full annotated transcript inside a closed `<details>` "Show full conversation".
  - player: intro -> warm-up -> review items -> written -> results; warm-up hidden once any exercise (review or written) is answered; no warm-up -> review first as before; intro line "Conversation: 10 turns on <theme>".
- [ ] Implement (reuse the M5a transcript rendering inside the disclosure; the review gets the player via the panel's voice deps). Commit `feat(m5c): compact conversation review; conversation first in the lesson`.

---

### Task 7: Script and docs

**Files:** Modify `scripts/conversation-try.ts`, `SPEC.md`, `CLAUDE.md`, `docs/LOCAL_SETUP.md`

- [ ] Script: before each partner reply print `Quick fix: <original> -> <corrected> (<note>)` or `(no fix)`; apply the one-question guard; read stdin lines via an async line iterator so piped input works (no "readline was closed"). Run it live once with 3 piped learner lines containing one clear mistake (LM Studio and Kokoro are running) and record the output in the report (one Claude analysis call is expected and allowed).
- [ ] Docs: SPEC lesson order, quick-fix rule (app corrects once per turn; partner never corrects), turn stream header, partner prompt rules, 10/14 limits, mic behaviour, compact review, `conversation_check` role; LOCAL_SETUP: LM Studio load settings that matter (`lms load qwen/qwen3-14b --gpu max -c 8192 --parallel 1`; `LOCAL_LLM_MODEL` must equal the LM Studio identifier `qwen/qwen3-14b`, otherwise LM Studio JIT-loads a second copy) and the portable Kokoro install in `.kokoro/` (venv, espeak-ng extracted from the MSI, `uvicorn api.src.main:app --port 8880` with the env vars); CLAUDE.md: M5c status line, branch.
- [ ] Verify tsc/test/build; commit `feat(m5c): conversation try shows quick fixes; docs`.
