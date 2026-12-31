# M5d-6 Partner State Indicator Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Always show whether the partner is listening, thinking or speaking, or it is the learner's turn.

**Architecture:** One pure function derives the state from flags the panel already has; one small badge renders it.

**Tech Stack:** React, lucide-react, Tailwind 3, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-31-m5d-conversation-learning-loop-design.md` §6

## Global Constraints

- Run `npm ci` once; `npm test` and `npx tsc --noEmit` must pass before every commit.
- Branch `feature/m5d-conversation-learning-loop`, never `main`. Commit trailer: as `CLAUDE.md` requires.
- Labels, exact: `Listening`, `Thinking`, `Speaking`, `Your turn`. Icon plus text; animation only under `motion-safe:`.
- No new live region: the transcript is already `aria-live`.

## Review Focus

- Sound off while the reply streams: `Speaking`, not `Your turn`. (Task 1)
- Audio continues after the text has ended: still `Speaking`. (Task 1)
- Partner offline or turn limit reached: no badge, because `Your turn` would mislead. (Task 1)
- Learner opens the mic while the partner talks: `Listening` at once. (Task 1)
- Reduced motion: the state is still clear. (Task 1)

---

### Task 1: State and badge

**Files:**
- Create: `src/lib/conversation/partnerState.ts`
- Modify: `src/components/lesson/conversation/VoiceControls.tsx` (new `PartnerStateBadge`), `src/components/lesson/conversation/ConversationPanel.tsx`, `SPEC.md`, `CLAUDE.md`
- Test: `src/lib/conversation/partnerState.test.ts`, `ConversationPanel.voice.test.tsx`

**Interfaces:**
- Produces:

```ts
export type PartnerState = "listening" | "thinking" | "speaking" | "yourTurn";
export function partnerState(f: { listening: boolean; streaming: boolean; pending: string | null; speaking: boolean }): PartnerState;
// VoiceControls.tsx
export function PartnerStateBadge({ state }: { state: PartnerState }): JSX.Element; // <p data-partner-state={state}>
```

- [ ] **Step 1: Write the failing unit test**

```ts
const idle = { listening: false, streaming: false, pending: null, speaking: false };
it.each([
  [{}, "yourTurn"],
  [{ streaming: true, pending: "" }, "thinking"],
  [{ streaming: true, pending: "", speaking: true }, "thinking"], // the quick fix is being spoken
  [{ streaming: true, pending: "Oh no" }, "speaking"],
  [{ speaking: true }, "speaking"],
  [{ listening: true, speaking: true }, "listening"],
])("%j -> %s", (over, want) => expect(partnerState({ ...idle, ...over })).toBe(want));
```

- [ ] **Step 2: Write the failing panel tests** with `manualStream()` and `fakes()`: the badge goes `Your turn` -> send -> `Thinking` -> header line only -> still `Thinking` -> first text -> `Speaking` -> stream closed, player not speaking -> `Your turn`. After a 503 there is no `[data-partner-state]`; the same at `MAX_TURNS`. While `Thinking`, the pending bubble no longer contains "Partner is typing..." but keeps its spinner.

- [ ] **Step 3: Run** `npx vitest run src/lib/conversation/partnerState.test.ts src/components/lesson/conversation`. Expected: the new tests FAIL.

- [ ] **Step 4: Implement.** Icons: `Ear`, `Loader2`, `AudioLines`, `MessageCircle`. Show the badge beside `SoundToggle` only when `c.phase === "chat" && !c.offline && !atLimit`. Give the bubble spinner the sr-only text `Partner is thinking`, and update existing tests that look for the old text.

- [ ] **Step 5: Run** `npm test` and `npx tsc --noEmit`. Expected: PASS.

- [ ] **Step 6: Live check (owner).** Watch one spoken turn. If the badge flickers to `Your turn` between two sentences, fix it in `ttsPlayer.ts`: the speaking flag stays true while its queue is not empty.

- [ ] **Step 7: Update docs and commit** `feat(m5d): partner state indicator`
