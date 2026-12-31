import { describe, it, expect } from "vitest";
import { resolveProviderName } from "./llm-roles";

describe("resolveProviderName", () => {
  it("routes conversation to local by default", () => {
    expect(resolveProviderName("conversation", {})).toBe("local");
  });

  it("routes teaching roles to agent by default", () => {
    expect(resolveProviderName("lesson_generation", {})).toBe("agent");
    expect(resolveProviderName("translation_check", {})).toBe("agent");
    expect(resolveProviderName("lesson_summary", {})).toBe("agent");
  });

  it("honors an LLM_ROLE_<ROLE> override", () => {
    expect(
      resolveProviderName("conversation", { LLM_ROLE_CONVERSATION: "api" }),
    ).toBe("api");
  });

  it("ignores an invalid override value", () => {
    expect(
      resolveProviderName("lesson_generation", { LLM_ROLE_LESSON_GENERATION: "bogus" }),
    ).toBe("agent");
  });

  it("routes conversation_check to local by default and honors the override", () => {
    expect(resolveProviderName("conversation_check", {})).toBe("local");
    expect(resolveProviderName("conversation_check", { LLM_ROLE_CONVERSATION_CHECK: "agent" })).toBe("agent");
  });
});
