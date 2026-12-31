import { z } from "zod";
import type { CompleteArgs, LlmMessage } from "../llm/types";

/** Stored with every conversation (`ConversationSession.meta`): bump on any change of the prompt text. */
export const QUICK_FIX_PROMPT_VERSION = 1;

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
}

/** Few-shot pairs: learner text -> the exact one-line JSON answer (each validates against quickFixSchema). */
export const QUICK_FIX_EXAMPLES: [string, string][] = [
  [
    "yesterday I have went to the office",
    '{"fix":{"original":"yesterday I have went","corrected":"yesterday I went","note":"With yesterday use past simple: went"}}',
  ],
  ["my brother work in a bank", '{"fix":{"original":"my brother work","corrected":"my brother works","note":"He or she takes -s in present simple"}}'],
  [
    "I did a big mistake in the report",
    '{"fix":{"original":"did a big mistake","corrected":"made a big mistake","note":"We make a mistake, not do"}}',
  ],
  ["when I arrived the meeting had already started", '{"fix":null}'],
  ["I have lived here since 2019 so I know the area", '{"fix":null}'],
  ["yeah I'm gonna try it next week I guess", '{"fix":null}'],
];

function buildSystem(input: QuickFixInput): string {
  return [
    `You check what a ${input.level} English learner just said in a casual spoken conversation, like a kind teacher who only stops the learner for real mistakes.`,
    "Find at most ONE clear grammar or word-choice mistake - the one that matters most. The message may have several sentences.",
    "The fix is the SMALLEST change that makes the learner's own words correct: keep their meaning and every word that is already right. Never rewrite, never improve style, never switch to a more advanced tense.",
    'Time words decide the tense: yesterday, last week, ago, in 2019 -> past simple ("I went"), never "have gone" or "had gone". A sentence that is already correct in any tense is correct.',
    "IGNORE punctuation, capital letters, contractions, filler words (um, like, you know), informal spoken style and sound-alike spellings (there/their, to/too) - the text comes from speech recognition.",
    'If the message is correct, or you are not completely sure, answer {"fix":null}.',
    `"original" = the wrong words copied exactly from the message with 1-3 words around them (at most 8 words); "corrected" = the same words with only the mistake fixed; "note" = the rule in at most ${L.noteWords} simple words.`,
    "Answer with ONE line of JSON only, exactly like the examples. No prose, no markdown.",
  ].join("\n");
}

const learnerSaid = (text: string): string => `Learner said:\n${text}\n/no_think`;

/** Per-turn quick fix (role `conversation_check`). Response: quickFixSchema. */
export function quickFixPrompt(input: QuickFixInput): CompleteArgs {
  const messages: LlmMessage[] = QUICK_FIX_EXAMPLES.flatMap(([said, json]): LlmMessage[] => [
    { role: "user", content: learnerSaid(said) },
    { role: "assistant", content: json },
  ]);
  messages.push({ role: "user", content: learnerSaid(input.text) });
  return { system: buildSystem(input), messages, maxTokens: 160 };
}
