import type { CompleteArgs } from "../llm/types";
import { PARTNER_MAX_TOKENS } from "./conversationPartner";

/** Stored with every role-play (`ConversationSession.meta`): bump on any change of the prompt text. */
export const SCENARIO_PARTNER_PROMPT_VERSION = 1;

export type SceneStage = "open" | "decide" | "decided";

export interface ScenarioPartnerInput {
  level: string;
  scenario: { role: string; goal: string };
  /** The lesson's grammar structure (title only). */
  grammar: { title: string } | null;
  vocab: string[];
  /** open: resist, then agree; decide: the last planned reply; decided: the learner went on after it. */
  stage: SceneStage;
  history: { role: "partner" | "learner"; text: string }[];
}

const STAGE: Record<SceneStage, string> = {
  open: "Do not give in at once. First raise one or two realistic questions, doubts or conditions that this person would really have, one at a time. When the learner answers them with a good reason or a fair offer, agree and say clearly what you agree to. Be firm but polite; never make it impossible.",
  decide: "This is your last line: decide now, in your role, from what the learner has said so far. Say clearly what you agree to or refuse, and end the scene politely. Do not ask a question.",
  decided: "You have already decided and the scene is ending. Keep your decision, raise nothing new, answer in one short sentence and say goodbye. Do not ask a question.",
};

function buildSystem(input: ScenarioPartnerInput): string {
  const lines = [
    `You are acting in a short role-play in English with a ${input.level} learner.`,
    `The learner's card ("you" on the card means the learner, not you): "${input.scenario.role}"`,
    `The learner's task: "${input.scenario.goal}"`,
    "You play the OTHER person on the card, never the learner. Stay in this role in every reply and speak only that person's words. Never say that the learner has a task or that this is an exercise.",
    STAGE[input.stage],
    "React to what the learner just said. If you do not understand it, ask what they mean, as this person would. Do not repeat an objection that is already answered, and do not take back what you agreed to.",
    `Use simple words that the learner's level can follow. Reply in 1-3 short sentences in a natural spoken register${input.stage === "open" ? ", with at most one question" : ""}. Plain text only - no markdown, emojis, lists, names before the line or stage directions.`,
    "Never correct the learner, no grammar explanations, no teaching - even if asked; just carry on with the scene.",
  ];

  const targets = [
    input.grammar ? `the structure "${input.grammar.title}"` : null,
    input.vocab.length ? `the words ${input.vocab.join(", ")}` : null,
  ].filter((t): t is string => t !== null);
  if (targets.length) {
    lines.push(`Lesson targets (background only): ${targets.join(" and ")}. Use one only where this person would say it anyway; most replies use none.`);
  }

  // Qwen3 soft switch: skip reasoning (the provider also strips any <think> block that still appears).
  lines.push("/no_think");
  return lines.join("\n");
}

/** The other person's reply in the role-play (role `conversation`, streamed). Plain text. */
export function scenarioPartnerPrompt(input: ScenarioPartnerInput): CompleteArgs {
  return {
    system: buildSystem(input),
    messages: input.history.map((t) => ({ role: t.role === "partner" ? ("assistant" as const) : ("user" as const), content: t.text })),
    maxTokens: PARTNER_MAX_TOKENS,
  };
}
