import { describe, expect, it } from "vitest";
import { partnerState } from "./partnerState";

describe("partnerState", () => {
  const idle = { listening: false, streaming: false, pending: null, speaking: false };
  it.each([
    [{}, "yourTurn"],
    [{ streaming: true, pending: "" }, "thinking"],
    [{ streaming: true, pending: "", speaking: true }, "thinking"], // the quick fix is being spoken
    [{ streaming: true, pending: "Oh no" }, "speaking"], // also with the sound off
    [{ speaking: true }, "speaking"], // the audio outlasts the text
    [{ listening: true, speaking: true }, "listening"],
    [{ listening: true, streaming: true, pending: "" }, "listening"],
  ] as const)("%j -> %s", (over, want) => expect(partnerState({ ...idle, ...over })).toBe(want));
});
