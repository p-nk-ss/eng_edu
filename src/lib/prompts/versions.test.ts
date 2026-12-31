// @vitest-environment node
// Stored conversations record the prompt version that produced them, so an edited prompt needs a new
// version. Each prompt is built from one fixed input that turns on every optional line.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { CompleteArgs } from "../llm/types";
import { ANALYSIS_PROMPT_VERSION, conversationAnalysisPrompt } from "./conversationAnalysis";
import { conversationPartnerPrompt, PARTNER_PROMPT_VERSION } from "./conversationPartner";
import { QUICK_FIX_PROMPT_VERSION, quickFixPrompt } from "./quickFix";
import { SCENARIO_PARTNER_PROMPT_VERSION, scenarioPartnerPrompt } from "./scenarioPartner";

const hash = ({ system, messages }: CompleteArgs) => createHash("sha256").update(JSON.stringify([system, messages])).digest("hex").slice(0, 16);

const PROMPTS: { name: string; version: number; args: CompleteArgs; known: Record<number, string> }[] = [
  {
    name: "PARTNER",
    version: PARTNER_PROMPT_VERSION,
    args: conversationPartnerPrompt({
      level: "B1", interests: "films", theme: "Work", intro: "Hi!", grammar: { title: "Past Simple" }, reviewGrammar: { title: "Articles" },
      vocab: ["deadline"], noQuestion: true, wrapUp: true, history: [{ role: "partner", text: "Hi!" }, { role: "learner", text: "Hello." }],
    }),
    known: { 1: "ee70830886b00daa" },
  },
  {
    name: "QUICK_FIX",
    version: QUICK_FIX_PROMPT_VERSION,
    args: quickFixPrompt({ level: "B1", text: "I goed home" }),
    known: { 1: "ae1025e12e051a60" },
  },
  {
    name: "ANALYSIS",
    version: ANALYSIS_PROMPT_VERSION,
    args: conversationAnalysisPrompt({
      level: "B1", grammarTopics: [{ id: "g1", title: "Past Simple" }],
      turns: [{ id: "p0", role: "partner", text: "Hi!" }, { id: "l1", role: "learner", text: "I goed home" }],
    }),
    known: { 1: "cb5dd6472791835f" },
  },
  {
    // the same prompt with its role-play lines, under the same version
    name: "ANALYSIS",
    version: ANALYSIS_PROMPT_VERSION,
    args: conversationAnalysisPrompt({
      level: "B1", grammarTopics: [], scenario: { role: "You are a guest.", goal: "Get a refund." },
      turns: [{ id: "p0", role: "partner", text: "Hi!" }, { id: "l1", role: "learner", text: "I goed home" }],
    }),
    known: { 1: "851ce8b5e92af228" },
  },
  {
    name: "SCENARIO_PARTNER",
    version: SCENARIO_PARTNER_PROMPT_VERSION,
    args: {
      messages: [],
      system: (["open", "decide", "decided"] as const).map((stage) => scenarioPartnerPrompt({
        level: "B1", scenario: { role: "You are a guest.", goal: "Get a refund." }, grammar: { title: "Past Simple" }, vocab: ["deadline"], stage, history: [],
      }).system).join("\n---\n"),
    },
    known: { 1: "4b5e3c577f346189" },
  },
];

describe("conversation prompt versions", () => {
  it.each(PROMPTS)("$name", ({ name, version, args, known }) => {
    expect(hash(args), `Prompt text changed: bump ${name}_PROMPT_VERSION and add its hash to known (keep old entries).`).toBe(known[version]);
  });
});
