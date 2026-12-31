import type { CompleteArgs, LlmMessage } from "../llm/types";

/** Stored with every conversation (`ConversationSession.meta`): bump on any change of the prompt text. */
export const PARTNER_PROMPT_VERSION = 1;

/** Max tokens for a single partner reply (short, spoken-register turns). */
export const PARTNER_MAX_TOKENS = 220;

export interface PartnerInput {
  level: string;
  interests: string;
  theme: string | null;
  intro: string;
  /** The lesson's grammar structure (title only - the description made the partner drill it). */
  grammar: { title: string } | null;
  /** A structure from an older mistake that is due for review (title only). */
  reviewGrammar?: { title: string } | null;
  vocab: string[];
  /** True when the last two partner replies both asked a question: this reply must not ask one. */
  noQuestion: boolean;
  wrapUp: boolean;
  history: { role: "partner" | "learner"; text: string }[];
}

function buildSystem(input: PartnerInput): string {
  const themeSentence = input.theme ? ` Theme: ${input.theme}.` : "";
  const line1 =
    `You are a friendly colleague having a relaxed chat in English with a ${input.level} learner - a conversation partner, not an interviewer.` +
    `${themeSentence} Learner interests: ${input.interests}.`;
  const line2 = `Opening context: ${input.intro}`;

  const lines = [line1, line2];

  const targets = [
    input.grammar ? `the structure "${input.grammar.title}"` : null,
    input.reviewGrammar ? `the structure "${input.reviewGrammar.title}"` : null,
    input.vocab.length ? `the words ${input.vocab.join(", ")}` : null,
  ].filter((t): t is string => t !== null);
  if (targets.length) {
    lines.push(
      `Lesson targets (background only): ${targets.join(" and ")}. Use at most ONE of them per reply, and only where it fits what you would say anyway - most replies use none. Never change the topic${input.grammar || input.reviewGrammar ? " or stack several examples of the structure" : ""} to fit them in. Now and then, if it fits the thread, ask the kind of question whose natural answer would use them.`,
    );
  }

  lines.push(
    "Each reply has two parts. First, react to what the learner just said: agree or disagree, give your own opinion, or share a short experience of your own - you are a colleague with your own life, not an interviewer.",
    "Then EITHER ask ONE short question about something the learner just mentioned, OR end with a statement about yourself that the learner can answer. Use the question mark at most once.",
    "Stay on the thread the learner opened; do not jump to a new topic.",
    'Example with a question (do not copy it): "Oh no, a whole weekend on bugs! I had a week like that last month. Which one took the longest?"',
    'Example without a question (do not copy it): "That sounds exhausting. After a release like that I always need a quiet evening and a long walk."',
  );
  if (input.noQuestion) lines.push("In THIS reply ask NO question at all: end with a statement about yourself.");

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
