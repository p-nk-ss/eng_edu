// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { checkServices } from "./health";

const ok = () => new Response("{}", { status: 200 });

describe("checkServices", () => {
  it("reports both up and hits the right URLs in order", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok());
    const res = await checkServices({ fetch: fetchMock as unknown as typeof fetch, env: {} });
    expect(res).toEqual({ partner: "up", tts: "up", stt: "off" });
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      "http://localhost:1234/v1/models",
      "http://localhost:8880/v1/models",
    ]);
  });

  it("honours env overrides", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => ok());
    await checkServices({
      fetch: fetchMock as unknown as typeof fetch,
      env: { LOCAL_LLM_URL: "http://a/v1", KOKORO_URL: "http://b" },
    });
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(["http://a/v1/models", "http://b/v1/models"]);
  });

  it("partner down on a 500", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("x", { status: 500 }))
      .mockResolvedValueOnce(ok());
    const res = await checkServices({ fetch: fetchMock as unknown as typeof fetch, env: {} });
    expect(res).toEqual({ partner: "down", tts: "up", stt: "off" });
  });

  it("tts down on a network error", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(ok())
      .mockRejectedValueOnce(new TypeError("fetch failed"));
    const res = await checkServices({ fetch: fetchMock as unknown as typeof fetch, env: {} });
    expect(res).toEqual({ partner: "up", tts: "down", stt: "off" });
  });

  it("a hanging check becomes down after timeoutMs and the next check still runs", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        (_url: unknown, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal!.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      )
      .mockImplementationOnce(async () => ok());
    const res = await checkServices({ fetch: fetchMock as unknown as typeof fetch, env: {}, timeoutMs: 20 });
    expect(res).toEqual({ partner: "down", tts: "up", stt: "off" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("checks the transcription server only when it is configured; any answer means it is running", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => (url.includes("8081") ? new Response("x", { status: 404 }) : ok()));
    const env = { WHISPER_URL: "http://localhost:8081" };
    expect((await checkServices({ fetch: fetchMock as unknown as typeof fetch, env })).stt).toBe("up");
    expect(fetchMock).toHaveBeenLastCalledWith("http://localhost:8081/", expect.anything());
    const down = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    expect((await checkServices({ fetch: down as unknown as typeof fetch, env })).stt).toBe("down");
  });
});
