import { z } from "zod";
import type { CompleteArgs } from "../llm/types";

export const QUICK_FIX_LIMITS = { text: 200, note: 80, noteWords: 12 } as const;
const L = QUICK_FIX_LIMITS;

export interface QuickFix {
  original: string;
  corrected: string;
  note: string;
}

const wordCount = (s: string): number => s.trim().split(/\s+/).filter(Boolean).length;

const fixSchema = z.object({
  original: z.string().min(1).max(L.text),
  corrected: z.string().min(1).max(L.text),
  note: z
    .string()
    .min(1)
    .max(L.note)
    .refine((n) => wordCount(n) <= L.noteWords, { message: `note must be at most ${L.noteWords} words` }),
});

export const quickFixSchema = z.object({ fix: fixSchema.nullable() });

export interface QuickFixInput {
  level: string;
  text: string;
  grammarFocus: string | null;
}

function buildSystem(input: QuickFixInput): string {
  const lines = [
    `You check ONE sentence spoken or typed by a ${input.level} English learner during a casual conversation.`,
    "Flag only a clear grammar or word-choice error that makes the sentence wrong.",
    "IGNORE style, punctuation, capitalisation, contractions, filler words and informal spoken register.",
    "Report at most one fix - the most important one.",
    `"original" = the wrong fragment exactly as the learner wrote it (up to ${L.text} characters); "corrected" = the corrected fragment, or the corrected short sentence if the fragment is unclear (up to ${L.text} characters); "note" = why, in simple English, at most ${L.noteWords} words and ${L.note} characters.`,
  ];
  if (input.grammarFocus) lines.push(`Today's grammar focus is: ${input.grammarFocus}. Prefer a mistake related to it when there are several.`);
  lines.push(
    "The text often comes from speech recognition, so missing punctuation and capital letters are expected and are never a mistake.",
    'If you are not sure it is a mistake, return {"fix":null}.',
    'Return ONLY strict JSON, for example {"fix":{"original":"I goed","corrected":"I went","note":"Past simple of go is went"}}, or {"fix":null} when the sentence is fine. No prose, no markdown fences.',
  );
  return lines.join("\n");
}

/** Per-turn quick fix (role `conversation_check`). Response: quickFixSchema. */
export function quickFixPrompt(input: QuickFixInput): CompleteArgs {
  return {
    system: buildSystem(input),
    messages: [{ role: "user", content: `Learner sentence:\n${input.text}\n/no_think` }],
    maxTokens: 120,
  };
}
