import { z } from "zod";
import type { CompleteArgs } from "../llm/types";

/** Stored with every conversation (`ConversationSession.meta`): bump on any change of the prompt text. */
export const ANALYSIS_PROMPT_VERSION = 1;

export const ANALYSIS_LIMITS = { topIssues: 3, findings: 30, strengths: 3, text: 300 } as const;
const L = ANALYSIS_LIMITS;

export type Severity = "minor" | "moderate" | "major";
export const SEVERITIES = ["minor", "moderate", "major"] as const;

export interface ConversationFinding {
  turnId: string;
  original: string;
  corrected: string;
  explanation: string;
  category: string;
  severity: Severity;
  grammarTopicId: string | null;
}

/** Something the learner said well, in their own words. */
export interface ConversationStrength {
  turnId: string;
  quote: string;
  note: string;
}

export const GOAL_OUTCOMES = ["reached", "partly", "missed"] as const;
export type GoalOutcome = (typeof GOAL_OUTCOMES)[number];

/** Did the learner achieve the goal of the role-play? */
export interface GoalVerdict {
  outcome: GoalOutcome;
  note: string;
  /** The learner's phrase that decided it. */
  quote: string | null;
}

const goalSchema = z.object({
  outcome: z.enum(GOAL_OUTCOMES),
  note: z.string().min(1).transform((s) => s.slice(0, L.text)),
  quote: z.string().max(L.text).nullable().default(null).catch(null),
});

const strengthSchema: z.ZodType<ConversationStrength> = z.object({
  turnId: z.string().min(1),
  quote: z.string().min(1).max(L.text),
  note: z.string().min(1).max(L.text),
});

const findingSchema: z.ZodType<ConversationFinding> = z.object({
  turnId: z.string().min(1),
  original: z.string().min(1).max(L.text),
  corrected: z.string().min(1).max(L.text),
  explanation: z.string().min(1).max(L.text),
  category: z.string().min(1).max(L.text),
  severity: z.enum(SEVERITIES),
  grammarTopicId: z.string().min(1).nullable(),
});

export const conversationAnalysisSchema = z.object({
  findings: z.array(findingSchema).max(L.findings).default([]),
  topIssues: z.array(z.string().min(1).max(L.text)).max(L.topIssues).default([]),
  // praise is optional: a malformed entry is dropped and never costs the learner the review
  strengths: z
    .array(z.unknown())
    .default([])
    .catch([])
    .transform((all) => all.flatMap((s) => strengthSchema.safeParse(s).data ?? [])),
  // role-play only; a malformed verdict never costs the review
  goal: goalSchema.nullable().optional().catch(null),
});

export interface ConversationAnalysis {
  findings: ConversationFinding[];
  topIssues: string[];
  strengths: ConversationStrength[];
  goal?: GoalVerdict | null;
}

export interface AnalysisInput {
  level: string;
  turns: { id: string; role: "partner" | "learner"; text: string }[];
  grammarTopics: { id: string; title: string }[];
  /** The role-play the conversation was; absent for a warm-up. */
  scenario?: { role: string; goal: string } | null;
}

function buildSystem(input: AnalysisInput): string {
  const topicsList = input.grammarTopics.length ? input.grammarTopics.map((g) => `[${g.id}] ${g.title}`).join("\n") : "(none)";
  const { scenario } = input;
  return [
    `You are an experienced English teacher reviewing a transcript of a text conversation between an AI partner and a ${input.level} learner.`,
    "Judge ONLY the learner's turns (marked with an id) for English mistakes - never the partner's turns, which are shown for context only.",
    `For each mistake, report: "turnId" (the id of the learner turn, exactly as given), "original" (the wrong words copied verbatim, up to ${L.text} characters), "corrected" (the fixed words, up to ${L.text} characters), "explanation" (why, in simple English for the learner's level, up to ${L.text} characters), "category", "severity" and "grammarTopicId".`,
    'severity: "major" = an error that blocks understanding or a core grammar error at the learner\'s level; "moderate" = a noticeable error that does not block understanding; "minor" = a small slip or a naturalness issue.',
    'category: the grammar topic title when a grammar topic applies; otherwise "vocab: <word>" for a wrong word choice; otherwise "general".',
    `grammarTopicId: the id of the grammar topic the mistake belongs to, or null when none applies. Choose the most specific topic; use null rather than a loose match. Must be one of these ids, or null:\n${topicsList}`,
    `List at most ${L.findings} findings, most important first, and at most ${L.topIssues} "topIssues" - short strings naming the learner's main recurring problems.`,
    `"strengths": at most ${L.strengths} things the learner said well at or above their level - "turnId", "quote" (their exact words, one continuous phrase, up to ${L.text} characters) and "note" (why it is good, in simple English, up to ${L.text} characters). Only real strengths; return an empty array rather than polite praise.`,
    ...(scenario
      ? [
          `The conversation is a role-play. The scene, as described to the learner: ${scenario.role} The learner's goal: ${scenario.goal}`,
          `"goal": did the learner achieve that goal? "outcome": "reached" = the partner clearly agreed or the learner clearly did what the goal asks; "partly" = only a part of it, or a compromise; "missed" = refused, or never settled. Judge what was said in the scene, not the learner's grammar. "note": one sentence in simple English on why (up to ${L.text} characters). "quote": the learner's exact words that decided it most, one continuous phrase, or null.`,
        ]
      : []),
    `Return ONLY a JSON object: {"findings":[...],"topIssues":[...],"strengths":[...]${scenario ? ',"goal":{"outcome":"...","note":"...","quote":"..."}' : ""}} (findings and topIssues are empty arrays when the learner made no mistakes). No prose, no markdown fences.`,
  ].join("\n");
}

function buildTranscript(turns: AnalysisInput["turns"]): string {
  return turns.map((t) => (t.role === "learner" ? `[${t.id}] ${t.text}` : `(partner) ${t.text}`)).join("\n");
}

/** Only the api and local providers need a limit; 30 findings do not fit their default. */
const ANALYSIS_MAX_TOKENS = 4096;

/** Post-conversation analysis (role `conversation_analysis`). Response: conversationAnalysisSchema. */
export function conversationAnalysisPrompt(input: AnalysisInput): CompleteArgs {
  const system = buildSystem(input);
  const transcript = buildTranscript(input.turns);
  return { system, messages: [{ role: "user", content: "Review this conversation.\n" + transcript }], maxTokens: ANALYSIS_MAX_TOKENS };
}
