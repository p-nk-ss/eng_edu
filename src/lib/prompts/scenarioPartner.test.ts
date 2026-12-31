// @vitest-environment node
import { describe, expect, it } from "vitest";
import { PARTNER_MAX_TOKENS } from "./conversationPartner";
import { scenarioPartnerPrompt, type ScenarioPartnerInput } from "./scenarioPartner";

const input: ScenarioPartnerInput = {
  level: "B1",
  scenario: { role: "You are a guest talking to a receptionist.", goal: "Move the booking to Friday." },
  grammar: { title: "Polite requests" },
  vocab: ["fee", "booking"],
  stage: "open",
  history: [{ role: "partner", text: "Good evening." }, { role: "learner", text: "Hello." }],
};
const system = (over: Partial<ScenarioPartnerInput> = {}) => scenarioPartnerPrompt({ ...input, ...over }).system ?? "";

describe("scenarioPartnerPrompt", () => {
  it("maps the history and limits the reply", () => {
    const args = scenarioPartnerPrompt(input);
    expect(args.messages).toEqual([{ role: "assistant", content: "Good evening." }, { role: "user", content: "Hello." }]);
    expect(args.maxTokens).toBe(PARTNER_MAX_TOKENS);
  });

  it("casts the partner as the other person, who resists and then gives in, and never corrects", () => {
    const s = system();
    expect(s).toContain("You are a guest talking to a receptionist.");
    expect(s).toContain("Move the booking to Friday.");
    expect(s).toContain("\"you\" on the card means the learner, not you");
    expect(s).toContain("You play the OTHER person");
    expect(s).toContain("one or two realistic");
    expect(s).toContain("Never correct");
    expect(s).toContain("B1");
    expect(s).toContain("/no_think");
  });

  it("names the lesson targets only when there are any", () => {
    expect(system()).toContain('the structure "Polite requests" and the words fee, booking');
    expect(system({ grammar: null, vocab: [] })).not.toContain("Lesson targets");
  });

  it("one stage at a time: resist, decide, then only say goodbye", () => {
    const of = (stage: ScenarioPartnerInput["stage"]) => ["Do not give in at once", "decide now", "You have already decided"].filter((t) => system({ stage }).includes(t));
    expect(of("open")).toEqual(["Do not give in at once"]);
    expect(of("decide")).toEqual(["decide now"]);
    expect(of("decided")).toEqual(["You have already decided"]);
    expect(system()).toContain("at most one question");
    expect(system({ stage: "decide" })).not.toContain("at most one question");
  });
});
