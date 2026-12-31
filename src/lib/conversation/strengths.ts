import { normalizeLoose } from "../lesson/exerciseChecks";
import { ANALYSIS_LIMITS, type ConversationFinding, type ConversationStrength } from "../prompts/conversationAnalysis";

const wordsOf = (s: string): string[] => normalizeLoose(s).split(" ").filter(Boolean);

/** Start positions of `part` in `words`, as a run of whole words. */
function runs(words: string[], part: string[]): number[] {
  if (part.length === 0) return [];
  return words.flatMap((_, i) => (part.every((w, j) => words[i + j] === w) ? [i] : []));
}

/** At least two words, really said in one of the learner turns (case and punctuation aside). */
export function saidByLearner(quote: string, learnerTurns: { text: string }[]): boolean {
  const words = wordsOf(quote);
  return words.length >= 2 && learnerTurns.some((t) => runs(wordsOf(t.text), words).length > 0);
}

/**
 * The praise worth showing: at least two words, really said in that learner turn (case and
 * punctuation aside), sharing no words with a mistake reported on the same turn, and not a repeat.
 * At most ANALYSIS_LIMITS.strengths, in the model's order.
 */
export function verifiedStrengths(
  strengths: ConversationStrength[],
  learnerTurns: { id: string; text: string }[],
  findings: ConversationFinding[],
): ConversationStrength[] {
  const wordsById = new Map(learnerTurns.map((t) => [t.id, wordsOf(t.text)]));
  const seen = new Set<string>();
  return strengths
    .filter((s) => {
      const turn = wordsById.get(s.turnId) ?? [];
      const quote = wordsOf(s.quote);
      const quoteAt = runs(turn, quote);
      if (quote.length < 2 || quoteAt.length === 0) return false;
      const overlapsMistake = findings.some((f) => {
        if (f.turnId !== s.turnId) return false;
        const mistake = wordsOf(f.original);
        return runs(turn, mistake).some((m) => quoteAt.some((q) => q < m + mistake.length && m < q + quote.length));
      });
      const key = `${s.turnId} ${quote.join(" ")}`;
      if (overlapsMistake || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, ANALYSIS_LIMITS.strengths);
}
