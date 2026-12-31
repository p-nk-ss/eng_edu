import { CLAUDE_MODELS, resolveProviderName } from "@/config/llm-roles";
import { DEFAULT_LOCAL_MODEL } from "../llm/providers/local";
import type { Role } from "../llm/types";
import { ANALYSIS_PROMPT_VERSION } from "../prompts/conversationAnalysis";
import { PARTNER_PROMPT_VERSION } from "../prompts/conversationPartner";
import { QUICK_FIX_PROMPT_VERSION } from "../prompts/quickFix";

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

/** Recorded when the conversation starts. */
export const chatMeta = (env: Env = process.env): SessionMeta => ({
  partner: { prompt: PARTNER_PROMPT_VERSION, model: modelOf("conversation", env) },
  quickFix: { prompt: QUICK_FIX_PROMPT_VERSION, model: modelOf("conversation_check", env) },
});

/** Added when it is analysed. */
export const analysisMeta = (env: Env = process.env): SessionMeta => ({
  analysis: { prompt: ANALYSIS_PROMPT_VERSION, model: modelOf("conversation_analysis", env) },
});
