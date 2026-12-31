/** What the conversation is doing right now, as shown to the learner. */
export type PartnerState = "listening" | "thinking" | "speaking" | "yourTurn";

/**
 * The learner's mic wins; then a reply that has no text yet; then text arriving or audio playing
 * (with the sound off the arriving text alone is "speaking").
 */
export function partnerState(f: { listening: boolean; streaming: boolean; pending: string | null; speaking: boolean }): PartnerState {
  if (f.listening) return "listening";
  if (f.streaming && !f.pending) return "thinking";
  if (f.streaming || f.speaking) return "speaking";
  return "yourTurn";
}
