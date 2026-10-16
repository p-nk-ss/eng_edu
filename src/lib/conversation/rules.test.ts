// @vitest-environment node
import { describe, it, expect } from "vitest";
import { canSend, finishOutcome, lastTwoPartnerTurnsAsked, learnerTurnCount, shouldWrapUp, MAX_TURNS, TARGET_TURNS } from "./rules";

describe("conversation rules", () => {
  it("counts learner turns only", () => {
    expect(learnerTurnCount([{ role: "partner" }, { role: "learner" }, { role: "partner" }, { role: "learner" }])).toBe(2);
  });
  it("wraps up on the reply to the 10th learner turn only", () => {
    expect(TARGET_TURNS).toBe(10);
    expect(shouldWrapUp(7)).toBe(false);
    expect(shouldWrapUp(10)).toBe(true);
    expect(shouldWrapUp(9)).toBe(false);
  });
  it("allows sending only while active and under the cap", () => {
    expect(MAX_TURNS).toBe(14);
    expect(canSend("ACTIVE", 11)).toBe("ok");
    expect(canSend("ACTIVE", 14)).toBe("limit");
    expect(canSend("ANALYZED", 3)).toBe("closed");
    expect(canSend("SKIPPED", 0)).toBe("closed");
    expect(canSend(null, 0)).toBe("closed");
    expect(canSend("UNAVAILABLE", 0)).toBe("ok"); // a retry after an outage reopens the conversation
  });
  it("analyses from 2 learner turns", () => {
    expect(finishOutcome(1)).toBe("skip");
    expect(finishOutcome(2)).toBe("analyze");
  });
});

describe("lastTwoPartnerTurnsAsked", () => {
  const p = (text: string) => ({ role: "partner", text });
  const l = (text: string) => ({ role: "learner", text });
  it("is true only when the last two partner turns both contain a question mark", () => {
    expect(lastTwoPartnerTurnsAsked([p("Hi, how are you?"), l("fine"), p("Cool. Busy day?"), l("yes")])).toBe(true);
    expect(lastTwoPartnerTurnsAsked([p("Hi there."), l("fine"), p("Busy day?"), l("yes")])).toBe(false);
    expect(lastTwoPartnerTurnsAsked([p("Hi?"), l("a"), p("Nice."), l("b"), p("Why?"), l("c")])).toBe(false);
  });
  it("is false with fewer than two partner turns", () => {
    expect(lastTwoPartnerTurnsAsked([])).toBe(false);
    expect(lastTwoPartnerTurnsAsked([p("How are you?"), l("fine?")])).toBe(false);
  });
});
