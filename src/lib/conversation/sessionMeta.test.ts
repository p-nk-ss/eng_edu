// @vitest-environment node
import { describe, expect, it } from "vitest";
import { ANALYSIS_PROMPT_VERSION } from "../prompts/conversationAnalysis";
import { PARTNER_PROMPT_VERSION } from "../prompts/conversationPartner";
import { QUICK_FIX_PROMPT_VERSION } from "../prompts/quickFix";
import { analysisMeta, chatMeta } from "./sessionMeta";

describe("session metadata", () => {
  it("records the prompt version and the default local model", () => {
    expect(chatMeta("WARMUP", {})).toEqual({
      partner: { prompt: PARTNER_PROMPT_VERSION, model: "local:qwen/qwen3-14b" },
      quickFix: { prompt: QUICK_FIX_PROMPT_VERSION, model: "local:qwen/qwen3-14b" },
    });
    expect(analysisMeta({})).toEqual({ analysis: { prompt: ANALYSIS_PROMPT_VERSION, model: "agent:sonnet" } });
  });

  it("follows the environment, an empty model name included (the provider sends it as is)", () => {
    expect(chatMeta("WARMUP", { LOCAL_LLM_MODEL: "other" }).partner?.model).toBe("local:other");
    expect(chatMeta("WARMUP", { LOCAL_LLM_MODEL: "" }).partner?.model).toBe("local:");
    expect(analysisMeta({ LLM_ROLE_CONVERSATION_ANALYSIS: "api" }).analysis?.model).toBe("api:claude-sonnet-4-6");
    expect(analysisMeta({ LLM_ROLE_CONVERSATION_ANALYSIS: "local", LOCAL_LLM_MODEL: "m" }).analysis?.model).toBe("local:m");
  });
});
