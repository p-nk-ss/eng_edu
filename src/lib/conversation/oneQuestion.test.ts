// @vitest-environment node
import { describe, it, expect } from "vitest";
import { createOneQuestionGuard } from "./oneQuestion";

function run(chunks: string[]): { text: string; done: boolean } {
  const g = createOneQuestionGuard();
  let text = "";
  let done = false;
  for (const c of chunks) {
    const r = g.push(c);
    text += r.text;
    if (r.done) {
      done = true;
      break;
    }
  }
  if (!done) text += g.flush();
  return { text, done };
}

describe("createOneQuestionGuard", () => {
  it("passes everything when there is no question", () => {
    const g = createOneQuestionGuard();
    expect(g.push("Hello there. ")).toEqual({ text: "Hello there. ", done: false });
    expect(g.push("Nice day.")).toEqual({ text: "Nice day.", done: false });
    expect(g.flush()).toBe("");
  });
  it("cuts after the first question in one push", () => {
    expect(createOneQuestionGuard().push("Nice! What do you think? And why?")).toEqual({
      text: "Nice! What do you think?",
      done: true,
    });
  });
  it("cuts across chunks", () => {
    const g = createOneQuestionGuard();
    expect(g.push("Nice! What do you think")).toEqual({ text: "Nice! What do you think", done: false });
    expect(g.push("? And")).toEqual({ text: "?", done: true });
    expect(g.push(" why?")).toEqual({ text: "", done: true });
  });
  it("holds an undecided ? and releases it on flush", () => {
    const g = createOneQuestionGuard();
    expect(g.push("What do you think?")).toEqual({ text: "What do you think", done: false });
    expect(g.flush()).toBe("?");
    expect(g.flush()).toBe("");
  });
  it("holds ? plus trailing whitespace, then cuts on the next sentence", () => {
    const g = createOneQuestionGuard();
    expect(g.push("Really? ")).toEqual({ text: "Really", done: false });
    expect(g.push("Tell me.")).toEqual({ text: "?", done: true });
  });
  it("does not cut on a ? inside a quote followed by lower-case text", () => {
    const s = 'He said "really?" and left. Then he came back.';
    expect(run([s])).toEqual({ text: s, done: false });
  });
  it("includes closing quotes when cutting", () => {
    expect(createOneQuestionGuard().push('He asked "why?" Then left.')).toEqual({ text: 'He asked "why?"', done: true });
  });
  it("does not cut on ?! without whitespace", () => {
    expect(run(["Really?! Wow. Yes"]).done).toBe(false);
  });
  it("cuts when the next sentence starts with a digit", () => {
    expect(createOneQuestionGuard().push("Why? 2 more things.")).toEqual({ text: "Why?", done: true });
  });
  it("question as the very last text is returned by flush", () => {
    expect(run(["How are ", "you today", "?"])).toEqual({ text: "How are you today?", done: false });
  });
  it("ignores pushes after done", () => {
    const g = createOneQuestionGuard();
    g.push("A? B");
    expect(g.push("more")).toEqual({ text: "", done: true });
  });
});
