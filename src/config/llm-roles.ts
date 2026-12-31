import type { ProviderName, Role } from "@/lib/llm/types";

const DEFAULT_ROUTES: Record<Role, ProviderName> = {
  conversation: "local",
  lesson_generation: "agent",
  conversation_check: "local",
  conversation_analysis: "agent",
  lesson_summary: "agent",
  writing_feedback: "agent",
  translation_check: "agent",
};

/** The Claude model behind each cloud provider (the local one is LOCAL_LLM_MODEL). */
export const CLAUDE_MODELS = { agent: "sonnet", api: "claude-sonnet-4-6" } as const;

function isProviderName(v: string | undefined): v is ProviderName {
  return v === "local" || v === "agent" || v === "api";
}

export function resolveProviderName(
  role: Role,
  env: Record<string, string | undefined> = process.env,
): ProviderName {
  const override = env[`LLM_ROLE_${role.toUpperCase()}`];
  return isProviderName(override) ? override : DEFAULT_ROUTES[role];
}
