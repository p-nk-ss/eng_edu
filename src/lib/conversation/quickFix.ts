import { complete } from "../llm";
import { stripFences } from "../llm/json";
import type { CompleteArgs } from "../llm/types";
import { quickFixPrompt, quickFixSchema, type QuickFix } from "../prompts/quickFix";

export const QUICK_FIX_TIMEOUT_MS = 4000;

export interface QuickFixDeps {
  complete?: (args: CompleteArgs) => Promise<string>;
  timeoutMs?: number;
}

const norm = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

/** Quick per-turn check via the local model. One attempt, no retry; NEVER throws (any failure -> null). */
export async function checkTurn(
  text: string,
  ctx: { level: string; grammarFocus: string | null },
  deps: QuickFixDeps = {},
): Promise<QuickFix | null> {
  const run = deps.complete ?? ((args: CompleteArgs) => complete("conversation_check", args));
  const timeoutMs = deps.timeoutMs ?? QUICK_FIX_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // On timeout the local request is aborted too: LM Studio runs one request at a time, so a check left
  // running would delay the partner reply.
  const abort = new AbortController();
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        abort.abort();
        resolve(null);
      }, timeoutMs);
    });
    const request = run({ ...quickFixPrompt({ level: ctx.level, text, grammarFocus: ctx.grammarFocus }), signal: abort.signal });
    request.catch(() => {}); // an aborted request rejects after the race is decided
    const raw = await Promise.race([request, timeout]);
    if (raw === null) return null;
    const parsed = quickFixSchema.safeParse(JSON.parse(stripFences(raw)));
    if (!parsed.success || !parsed.data.fix) return null;
    const fix = parsed.data.fix;
    if (norm(fix.original) === norm(fix.corrected)) return null;
    return fix;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
