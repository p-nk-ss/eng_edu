// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { synthesize, TtsUnavailableError } from "./kokoro";

function okResponse() {
  return new Response("audio", { status: 200 });
}

describe("synthesize", () => {
  it("posts the exact body to the default URL", async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    const res = await synthesize("Hello there.", { fetch: fetchMock as unknown as typeof fetch, env: {} });
    expect(res.ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://localhost:8880/v1/audio/speech");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(init.body)).toEqual({
      model: "kokoro",
      input: "Hello there.",
      voice: "af_heart",
      response_format: "mp3",
      speed: 1,
    });
  });

  it("honours KOKORO_URL, KOKORO_VOICE and KOKORO_SPEED", async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    await synthesize("Hi", {
      fetch: fetchMock as unknown as typeof fetch,
      env: { KOKORO_URL: "http://example:9000", KOKORO_VOICE: "am_adam", KOKORO_SPEED: "1.1" },
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://example:9000/v1/audio/speech");
    const body = JSON.parse(init.body);
    expect(body.voice).toBe("am_adam");
    expect(body.speed).toBe(1.1);
  });

  it("falls back to speed 1 when KOKORO_SPEED is not a number", async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    await synthesize("Hi", {
      fetch: fetchMock as unknown as typeof fetch,
      env: { KOKORO_SPEED: "fast" },
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).speed).toBe(1);
  });

  it("aborts after timeoutMs", async () => {
    const fetchMock = vi.fn(
      (_url: unknown, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal!.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    await expect(
      synthesize("Hi", { fetch: fetchMock as unknown as typeof fetch, env: {}, timeoutMs: 20 }),
    ).rejects.toBeInstanceOf(TtsUnavailableError);
  });

  it("throws TtsUnavailableError on a non-OK status", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("boom", { status: 500 }));
    await expect(
      synthesize("Hi", { fetch: fetchMock as unknown as typeof fetch, env: {} }),
    ).rejects.toBeInstanceOf(TtsUnavailableError);
  });

  it("throws TtsUnavailableError on a network error", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    await expect(
      synthesize("Hi", { fetch: fetchMock as unknown as typeof fetch, env: {} }),
    ).rejects.toBeInstanceOf(TtsUnavailableError);
  });
});
