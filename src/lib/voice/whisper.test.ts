// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { SttUnavailableError, transcribe, whisperUrl } from "./whisper";

const env = { WHISPER_URL: "http://localhost:8081/" };
const wav = new Blob(["RIFF"], { type: "audio/wav" });
const run = (fetchImpl: unknown, over = {}) => transcribe(wav, { fetch: fetchImpl as typeof fetch, env, ...over });

describe("whisperUrl", () => {
  it.each([
    ["", null],
    [undefined, null],
    ["http://localhost:8081/", "http://localhost:8081"],
    ["http://127.0.0.1:8081", "http://127.0.0.1:8081"],
    ["http://[::1]:8081", "http://[::1]:8081"],
    ["http://192.168.1.5:8081", null],
    ["http://localhost.evil.com", null],
    ["http://localhost@evil.com", null],
    ["file://localhost/x", null],
    ["nonsense", null],
  ])("%s -> %s", (WHISPER_URL, want) => expect(whisperUrl({ WHISPER_URL })).toBe(want));
});

describe("transcribe", () => {
  it("posts the audio without any hint of the expected words and returns clean text", async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ text: " I have went there.\n Twice.\n" }));
    expect(await run(fetchMock)).toBe("I have went there. Twice.");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://localhost:8081/v1/audio/transcriptions");
    const form = init.body as FormData;
    expect([...form.keys()].sort()).toEqual(["file", "language", "response_format"]); // no "prompt"
    expect(form.get("language")).toBe("en");
    expect(form.get("response_format")).toBe("json");
  });

  it.each([" [BLANK_AUDIO]\n", " (keyboard clicking)\n"])("drops the recogniser's own notes: %s", async (text) => {
    expect(await run(vi.fn().mockResolvedValue(Response.json({ text })))).toBe("");
  });

  it.each([
    ["HTTP error", async () => new Response("x", { status: 500 })],
    ["bad JSON", async () => new Response("<html>")],
    ["no text", async () => Response.json({ error: "x" })],
    ["network", async () => Promise.reject(new TypeError("fetch failed"))],
  ])("%s -> SttUnavailableError", async (_n, impl) => {
    await expect(run(impl)).rejects.toBeInstanceOf(SttUnavailableError);
  });

  it("times out, also while the body is still arriving", async () => {
    const hanging = async (_u: unknown, init: RequestInit) =>
      new Response(new ReadableStream({ start: (c) => init.signal!.addEventListener("abort", () => c.error(new Error("aborted"))) }));
    await expect(run(hanging, { timeoutMs: 20 })).rejects.toBeInstanceOf(SttUnavailableError);
  });

  it("without a server makes no request", async () => {
    const fetchMock = vi.fn();
    await expect(run(fetchMock, { env: {} })).rejects.toBeInstanceOf(SttUnavailableError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
