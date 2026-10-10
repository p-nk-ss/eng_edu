import type { CompleteArgs, LlmMessage } from "../llm/types";

/** Max tokens for a single partner reply (short, spoken-register turns). */
export const PARTNER_MAX_TOKENS = 220;

export interface PartnerInput {
  level: string;
  interests: string;
  theme: string | null;
  intro: string;
  grammar: { title: string; description: string | null } | null;
  vocab: string[];
  wrapUp: boolean;
  history: { role: "partner" | "learner"; text: string }[];
}

function buildSystem(input: PartnerInput): string {
  const themeSentence = input.theme ? ` Theme: ${input.theme}.` : "";
  const line1 =
    `You are a friendly colleague having a relaxed chat in English with a ${input.level} learner - a conversation partner, not an interviewer.` +
    `${themeSentence} Learner interests: ${input.interests}.`;
  const line2 = `Opening context: ${input.intro}`;

  const grammarPart = input.grammar
    ? input.grammar.description
      ? `${input.grammar.title} (${input.grammar.description})`
      : input.grammar.title
    : null;
  const vocabPart = input.vocab.length ? input.vocab.join(", ") : null;

  const lines = [line1, line2];

  if (grammarPart && vocabPart) {
    lines.push(`Gently create chances for the learner to use ${grammarPart} and these words: ${vocabPart}. Use them yourself naturally, never as a drill.`);
  } else if (grammarPart) {
    lines.push(`Gently create chances for the learner to use ${grammarPart}. Use it yourself naturally, never as a drill.`);
  } else if (vocabPart) {
    lines.push(`Gently create chances for the learner to use these words: ${vocabPart}. Use them yourself naturally, never as a drill.`);
  }

  lines.push(
    "React first to what the learner just said: agree or disagree, give a short opinion, or share a brief example or experience of your own.",
  );
  lines.push(
    "At most one question per reply. Some replies have no question at all - roughly every third reply, end with a statement that invites the learner to continue instead.",
  );
  lines.push("Stay on the thread the learner opened; do not jump to unrelated topics. Never ask two questions.");
  lines.push("Reply in 2-4 short sentences in a natural spoken register. Plain text only - no markdown, emojis, lists or stage directions.");
  lines.push(
    'Never correct the learner, no grammar explanations, no teaching - even if asked (the app shows its own quick fix); say "We\'ll review everything at the end" and keep talking.',
  );

  if (input.wrapUp) {
    lines.push("This is the last reply: thank the learner warmly, briefly wrap up the conversation. Do not ask a new question.");
  }

  // Qwen3 soft switch: skip reasoning (the provider also strips any <think> block that still appears).
  lines.push("/no_think");

  return lines.join("\n");
}

/** Conversation partner reply (role `conversation`, streamed). No response schema - plain text. */
export function conversationPartnerPrompt(input: PartnerInput): CompleteArgs {
  const messages: LlmMessage[] = input.history.map((t) => ({
    role: t.role === "partner" ? "assistant" : "user",
    content: t.text,
  }));
  return { system: buildSystem(input), messages, maxTokens: PARTNER_MAX_TOKENS };
}
