# M5d-7 Prompt and Model Versions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Know which prompts and models produced every stored conversation.

**Architecture:** Version constants sit beside each prompt, guarded by a hash test. A small module builds the metadata, written when the session is created and extended when it is analysed.

**Tech Stack:** TypeScript, Prisma 7 migration, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-31-m5d-conversation-learning-loop-design.md` §7

## Global Constraints

- Run `npm ci` once; `npm test` and `npx tsc --noEmit` must pass before every commit.
- Branch `feature/m5d-conversation-learning-loop`, never `main`. Commit trailer: as `CLAUDE.md` requires.
- The migration is additive: one nullable column.
- Implement after items 1, 3 and 5, which change prompts: version 1 is the text at that point.
- Never store prompt text, environment values other than the model name, or tokens.

## Review Focus

- Sessions created before the migration (`meta` null): analysis still works and writes only its own part. (Task 2)
- A role moved to another provider by `LLM_ROLE_*`: the stored value follows it. (Task 1)
- Empty `LOCAL_LLM_MODEL=`: record what the provider really uses. (Task 1)
- Prompt text edited without a bump: a test fails and says what to do. (Task 1)
- Conversation skipped before it started: `meta` stays null, no error. (Task 2)

---

### Task 1: Versions and metadata

**Files:**
- Create: `src/lib/conversation/sessionMeta.ts`, `src/lib/prompts/versions.test.ts`
- Modify: `src/lib/prompts/conversationPartner.ts`, `quickFix.ts`, `conversationAnalysis.ts` (one constant each); `src/lib/llm/providers/local.ts` (export `DEFAULT_LOCAL_MODEL = "qwen/qwen3-14b"` and use it)
- Test: `src/lib/conversation/sessionMeta.test.ts`

**Interfaces:**
- Produces:

```ts
export const PARTNER_PROMPT_VERSION = 1; export const QUICK_FIX_PROMPT_VERSION = 1; export const ANALYSIS_PROMPT_VERSION = 1;
export interface RoleMeta { prompt: number; model: string }
export interface SessionMeta { partner?: RoleMeta; quickFix?: RoleMeta; analysis?: RoleMeta }
export function chatMeta(env?: Record<string, string | undefined>): SessionMeta;      // partner, quickFix
export function analysisMeta(env?: Record<string, string | undefined>): SessionMeta;  // analysis
```

`model` is `local:<model name>` for the local provider, otherwise the provider name (`agent`, `api`).

- [ ] **Step 1: Write the failing metadata tests**

```ts
expect(chatMeta({})).toEqual({ partner: { prompt: 1, model: "local:qwen/qwen3-14b" }, quickFix: { prompt: 1, model: "local:qwen/qwen3-14b" } });
expect(chatMeta({ LOCAL_LLM_MODEL: "other" }).partner?.model).toBe("local:other");
expect(chatMeta({ LOCAL_LLM_MODEL: "" }).partner?.model).toBe("local:"); // LocalProvider uses ??, so an empty value is what it sends
expect(analysisMeta({ LLM_ROLE_CONVERSATION_ANALYSIS: "api" }).analysis?.model).toBe("api");
```

- [ ] **Step 2: Write the guard test** `versions.test.ts`: for each prompt, sha256 of `JSON.stringify` of the prompt built from one fixed input that turns on every optional line, compared with `KNOWN[VERSION]` in a `Record<number, string>`. Assertion message: `Prompt text changed: bump <NAME>_PROMPT_VERSION and add its hash to KNOWN (keep old entries).`

- [ ] **Step 3: Run** `npx vitest run src/lib/prompts/versions.test.ts src/lib/conversation/sessionMeta.test.ts`. Expected: FAIL.

- [ ] **Step 4: Implement**, then fill `KNOWN[1]` with the printed hashes.

- [ ] **Step 5: Run** the same command. Expected: PASS. Change one prompt word, see the guard fail with its message, and revert the word.

- [ ] **Step 6: Commit** `feat(m5d): versioned conversation prompts`

### Task 2: Store it on the session

**Files:**
- Modify: `prisma/schema.prisma` (`ConversationSession.meta Json? // M5d: SessionMeta`), `src/lib/conversation/session.ts` (`startWarmup`; `loadWarmupSession` selects `meta`), `src/lib/conversation/analyze.ts` (final session update), `src/lib/conversation/fakeConversationDb.ts` (`meta` on fake sessions), `SPEC.md` (§Data Model), `CLAUDE.md`
- Create: `prisma/migrations/<timestamp>_m5d_session_meta/migration.sql` (generated)
- Test: `src/lib/conversation/session.test.ts`, `src/lib/conversation/analyze.test.ts`

**Interfaces:**
- Consumes: `chatMeta`, `analysisMeta`, `SessionMeta` (Task 1).

- [ ] **Step 1: Write the failing tests**

```ts
expect(fake.state.sessions[0].meta).toEqual(chatMeta());                             // after startWarmup
expect(fake.state.sessions[0].meta).toEqual({ ...chatMeta(), ...analysisMeta() });   // after start + finish(review)
expect(fake.state.sessions[0].meta).toEqual(analysisMeta());                         // finish on a session with meta: null
```

The API state must not expose it: `getWarmup` results have no `meta` key.

- [ ] **Step 2: Run** `npx vitest run src/lib/conversation`. Expected: the new tests FAIL.

- [ ] **Step 3: Create the migration.** `npm run db:start`, then `npx prisma migrate dev --name m5d_session_meta`. Expected SQL: a single `ALTER TABLE "ConversationSession" ADD COLUMN "meta" JSONB;`. If Prisma proposes a reset, stop and ask the owner: the database holds real learning history.

- [ ] **Step 4: Implement** the two writes; the finish write merges over the stored object.

- [ ] **Step 5: Run** `npm test` and `npx tsc --noEmit`. Expected: PASS.

- [ ] **Step 6: Update docs** (CLAUDE.md prompt convention: bump the version when a conversation prompt changes) and **commit** `feat(m5d): store prompt and model versions on the conversation session`
