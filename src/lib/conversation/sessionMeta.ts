import { CLAUDE_MODELS, resolveProviderName } from "@/config/llm-roles";
import { DEFAULT_LOCAL_MODEL } from "../llm/providers/local";
import type { Role } from "../llm/types";
import { ANALYSIS_PROMPT_VERSION } from "../prompts/conversationAnalysis";
import { PARTNER_PROMPT_VERSION } from "../prompts/conversationPartner";
import { QUICK_FIX_PROMPT_VERSION } from "../prompts/quickFix";
import { SCENARIO_PARTNER_PROMPT_VERSION } from "../prompts/scenarioPartner";
import type { ConversationMode } from "./rules";

export interface RoleMeta {
  /** The prompt's *_PROMPT_VERSION. */
  prompt: number;
  /** "<provider>:<model>", e.g. "local:qwen/qwen3-14b" or "agent:sonnet". */
  model: string;
}

/** `ConversationSession.meta`: which prompts and models produced the stored conversation. */
export interface SessionMeta {
  partner?: RoleMeta;
  quickFix?: RoleMeta;
  analysis?: RoleMeta;
}

type Env = Record<string, string | undefined>;

function modelOf(role: Role, env: Env): string {
  const provider = resolveProviderName(role, env);
  return provider === "local" ? `local:${env.LOCAL_LLM_MODEL ?? DEFAULT_LOCAL_MODEL}` : `${provider}:${CLAUDE_MODELS[provider]}`;
}

/** Recorded when the conversation starts. A role-play has its own partner prompt and no quick fixes. */
export function chatMeta(mode: ConversationMode, env: Env = process.env): SessionMeta {
  const model = modelOf("conversation", env);
  if (mode === "SCENARIO") return { partner: { prompt: SCENARIO_PARTNER_PROMPT_VERSION, model } };
  return {
    partner: { prompt: PARTNER_PROMPT_VERSION, model },
    quickFix: { prompt: QUICK_FIX_PROMPT_VERSION, model: modelOf("conversation_check", env) },
  };
}

/** Added when it is analysed. */
export const analysisMeta = (env: Env = process.env): SessionMeta => ({
  analysis: { prompt: ANALYSIS_PROMPT_VERSION, model: modelOf("conversation_analysis", env) },
});
