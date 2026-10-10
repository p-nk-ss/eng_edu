// @vitest-environment node
import { describe, expect, it } from "vitest";
import { STT_FINALIZE_MS, describeLmFailure, estimateMs, isConnectionError } from "./benchReport";

describe("estimateMs", () => {
  it("adds the STT allowance, the first sentence and the full TTS body (not the headers)", () => {
    expect(STT_FINALIZE_MS).toBe(500);
    expect(estimateMs({ firstSentence: 400, ttsHeaders: 50, ttsBody: 300 })).toBe(1200);
  });
});

const refused = () => {
  const cause = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1234"), { code: "ECONNREFUSED" });
  return new TypeError("fetch failed", { cause });
};

describe("isConnectionError", () => {
  it.each([
    ["fetch failed with ECONNREFUSED cause", refused()],
    ["fetch failed without a cause", new TypeError("fetch failed")],
    ["a bare ENOTFOUND", Object.assign(new Error("getaddrinfo ENOTFOUND lm"), { code: "ENOTFOUND" })],
    ["wrapped deeper", new Error("outer", { cause: refused() })],
  ])("true for %s", (_n, e) => {
    expect(isConnectionError(e)).toBe(true);
  });

  it.each([
    ["HTTP error", new Error("LocalProvider HTTP 500")],
    ["timeout", new Error("LocalProvider timeout: first delta for 20000 ms")],
    ["empty reply", new Error("empty reply")],
    ["not an error", "boom"],
  ])("false for %s", (_n, e) => {
    expect(isConnectionError(e)).toBe(false);
  });
});

describe("describeLmFailure", () => {
  const url = "http://localhost:1234/v1";

  it("connection failure: unreachable + the original cause + the setup pointer", () => {
    const text = describeLmFailure(refused(), url);
    expect(text).toContain(`LM Studio is unreachable at ${url}.`);
    expect(text).toContain("Cause: fetch failed (connect ECONNREFUSED 127.0.0.1:1234)");
    expect(text).toContain("docs/LOCAL_SETUP.md section 1");
  });

  it("Node's real shape: an empty-message AggregateError cause shows its inner errors", () => {
    const inner = [
      Object.assign(new Error("connect ECONNREFUSED ::1:1234"), { code: "ECONNREFUSED" }),
      Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1234"), { code: "ECONNREFUSED" }),
    ];
    const agg = Object.assign(new AggregateError(inner, ""), { code: "ECONNREFUSED" });
    const text = describeLmFailure(new TypeError("fetch failed", { cause: agg }), url);
    expect(text).toContain("Cause: fetch failed (connect ECONNREFUSED ::1:1234; connect ECONNREFUSED 127.0.0.1:1234)");
  });

  it("any other failure: LM Studio error with its message, never unreachable", () => {
    const text = describeLmFailure(new Error("LocalProvider HTTP 500"), url);
    expect(text).toContain("LM Studio error: LocalProvider HTTP 500");
    expect(text).not.toContain("unreachable");
  });
});
