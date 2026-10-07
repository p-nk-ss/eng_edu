// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/voice/kokoro", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/voice/kokoro")>();
  return { ...actual, synthesize: vi.fn() };
});

import { synthesize, TtsUnavailableError } from "@/lib/voice/kokoro";
import { MAX_TTS_CHARS } from "@/lib/voice/sentences";
import { POST } from "./route";

const synth = vi.mocked(synthesize);

function req(body: unknown, raw = false) {
  return new Request("http://localhost/api/tts", {
    method: "POST",
    body: raw ? (body as string) : JSON.stringify(body),
  });
}

describe("POST /api/tts", () => {
  beforeEach(() => {
    synth.mockReset();
  });

  it("400 on invalid JSON", async () => {
    const res = await POST(req("{nope", true));
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty("error");
    expect(synth).not.toHaveBeenCalled();
  });

  it("400 on missing text", async () => {
    expect((await POST(req({}))).status).toBe(400);
  });

  it("400 on whitespace-only text", async () => {
    const res = await POST(req({ text: "   \n " }));
    expect(res.status).toBe(400);
    expect(synth).not.toHaveBeenCalled();
  });

  it("400 on text longer than MAX_TTS_CHARS", async () => {
    const res = await POST(req({ text: "a".repeat(MAX_TTS_CHARS + 1) }));
    expect(res.status).toBe(400);
  });

  it("200 passes the upstream audio through with headers, text trimmed", async () => {
    synth.mockResolvedValue(new Response("AUDIO", { status: 200 }));
    const res = await POST(req({ text: "  Hello.  " }));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("audio/mpeg");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.text()).toBe("AUDIO");
    expect(synth).toHaveBeenCalledWith("Hello.");
  });

  it("accepts text of exactly MAX_TTS_CHARS", async () => {
    synth.mockResolvedValue(new Response("A"));
    expect((await POST(req({ text: "a".repeat(MAX_TTS_CHARS) }))).status).toBe(200);
  });

  it("503 tts_unavailable when synthesis fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    synth.mockRejectedValue(new TtsUnavailableError("down"));
    const res = await POST(req({ text: "Hello." }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "tts_unavailable" });
    expect(warn).toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain("Hello.");
    warn.mockRestore();
  });

  it("500 on an unexpected error", async () => {
    synth.mockRejectedValue(new Error("weird"));
    const res = await POST(req({ text: "Hello." }));
    expect(res.status).toBe(500);
  });
});
