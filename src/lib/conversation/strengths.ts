import { normalizeLoose } from "../lesson/exerciseChecks";
import { ANALYSIS_LIMITS, type ConversationFinding, type ConversationStrength } from "../prompts/conversationAnalysis";

const flat = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim();

/** Does `inner` occur in `outer` as whole words? False when it has no words. */
function containsWords(outer: string, inner: string): boolean {
  const words = normalizeLoose(inner);
  return words !== "" && ` ${normalizeLoose(outer)} `.includes(` ${words} `);
}

/**
 * The praise worth showing: the quote is literally in that learner turn and does not overlap a
 * mistake reported on the same turn. At most ANALYSIS_LIMITS.strengths, in the model's order.
 */
export function verifiedStrengths(
  strengths: ConversationStrength[],
  learnerTurns: { id: string; text: string }[],
  findings: ConversationFinding[],
): ConversationStrength[] {
  const textById = new Map(learnerTurns.map((t) => [t.id, t.text]));
  return strengths
    .filter((s) => {
      const text = textById.get(s.turnId);
      if (text === undefined || !flat(s.quote) || !flat(text).includes(flat(s.quote))) return false;
      return !findings.some((f) => f.turnId === s.turnId && (containsWords(s.quote, f.original) || containsWords(f.original, s.quote)));
    })
    .slice(0, ANALYSIS_LIMITS.strengths);
}
