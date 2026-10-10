// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import { checkTurn } from "./quickFix";

const ctx = { level: "B1", grammarFocus: null };
const fix = { original: "I goed", corrected: "I went", note: "Past simple of go is went" };
const reply = (s: string) => async () => s;

describe("checkTurn", () => {
  it("returns a valid fix", async () => {
    expect(await checkTurn("I goed home", ctx, { complete: reply(JSON.stringify({ fix })) })).toEqual(fix);
  });
  it("returns null for {fix:null}", async () => {
    expect(await checkTurn("ok", ctx, { complete: reply('{"fix":null}') })).toBeNull();
  });
  it("parses fenced JSON", async () => {
    expect(await checkTurn("x", ctx, { complete: reply("```json\n" + JSON.stringify({ fix }) + "\n```") })).toEqual(fix);
  });
  it("returns null on invalid JSON", async () => {
    expect(await checkTurn("x", ctx, { complete: reply("not json") })).toBeNull();
  });
  it("returns null on a schema violation", async () => {
    expect(await checkTurn("x", ctx, { complete: reply('{"fix":{"original":"a"}}') })).toBeNull();
  });
  it("returns null when original equals corrected ignoring case and spaces", async () => {
    const same = { original: "I  Went", corrected: "i went", note: "n" };
    expect(await checkTurn("x", ctx, { complete: reply(JSON.stringify({ fix: same })) })).toBeNull();
  });
  it("returns null on timeout and leaves no pending timer", async () => {
    vi.useFakeTimers();
    try {
      const p = checkTurn("x", ctx, { complete: () => new Promise<string>(() => {}), timeoutMs: 20 });
      await vi.advanceTimersByTimeAsync(25);
      expect(await p).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it("aborts the request signal on timeout", async () => {
    let signal: AbortSignal | undefined;
    const complete = (args: { signal?: AbortSignal }) => {
      signal = args.signal;
      return new Promise<string>(() => {});
    };
    expect(await checkTurn("x", ctx, { complete: complete as never, timeoutMs: 5 })).toBeNull();
    expect(signal).toBeDefined();
    expect(signal?.aborted).toBe(true);
  });
  it("does not abort the signal when the check answers in time", async () => {
    let signal: AbortSignal | undefined;
    const complete = async (args: { signal?: AbortSignal }) => {
      signal = args.signal;
      return '{"fix":null}';
    };
    await checkTurn("x", ctx, { complete: complete as never });
    expect(signal?.aborted).toBe(false);
  });
  it("returns null when complete throws", async () => {
    const complete = async (): Promise<string> => {
      throw new Error("boom");
    };
    expect(await checkTurn("x", ctx, { complete })).toBeNull();
  });
  it("passes level, text and focus into the prompt", async () => {
    const complete = vi.fn(async (_args: unknown) => '{"fix":null}');
    await checkTurn("I goed", { level: "A2", grammarFocus: "Past simple" }, { complete: complete as never });
    const args = complete.mock.calls[0][0] as { system?: string; messages: { content: string }[] };
    expect(args.system).toContain("A2");
    expect(args.system).toContain("Past simple");
    expect(args.messages[0].content).toContain("I goed");
  });
});
