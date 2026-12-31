// @vitest-environment node
// Stored conversations record the prompt version that produced them, so an edited prompt needs a new
// version. Each prompt is built from one fixed input that turns on every optional line.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { CompleteArgs } from "../llm/types";
import { ANALYSIS_PROMPT_VERSION, conversationAnalysisPrompt } from "./conversationAnalysis";
import { conversationPartnerPrompt, PARTNER_PROMPT_VERSION } from "./conversationPartner";
import { QUICK_FIX_PROMPT_VERSION, quickFixPrompt } from "./quickFix";

const hash = (args: CompleteArgs) => createHash("sha256").update(JSON.stringify(args)).digest("hex").slice(0, 16);

const PROMPTS: { name: string; version: number; args: CompleteArgs; known: Record<number, string> }[] = [
  {
    name: "PARTNER",
    version: PARTNER_PROMPT_VERSION,
    args: conversationPartnerPrompt({
      level: "B1", interests: "films", theme: "Work", intro: "Hi!", grammar: { title: "Past Simple" }, reviewGrammar: { title: "Articles" },
      vocab: ["deadline"], noQuestion: true, wrapUp: true, history: [{ role: "partner", text: "Hi!" }, { role: "learner", text: "Hello." }],
    }),
    known: { 1: "043e7cd1972df20e" },
  },
  {
    name: "QUICK_FIX",
    version: QUICK_FIX_PROMPT_VERSION,
    args: quickFixPrompt({ level: "B1", text: "I goed home" }),
    known: { 1: "b8bee6b0ec801a62" },
  },
  {
    name: "ANALYSIS",
    version: ANALYSIS_PROMPT_VERSION,
    args: conversationAnalysisPrompt({
      level: "B1", grammarTopics: [{ id: "g1", title: "Past Simple" }],
      turns: [{ id: "p0", role: "partner", text: "Hi!" }, { id: "l1", role: "learner", text: "I goed home" }],
    }),
    known: { 1: "7383c69cdb2568de" },
  },
];

describe("conversation prompt versions", () => {
  it.each(PROMPTS)("$name", ({ name, version, args, known }) => {
    expect(hash(args), `Prompt text changed: bump ${name}_PROMPT_VERSION and add its hash to known (keep old entries).`).toBe(known[version]);
  });
});
