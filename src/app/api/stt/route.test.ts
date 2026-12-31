// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/voice/whisper", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/voice/whisper")>();
  return { ...actual, transcribe: vi.fn() };
});

import { encodeWav } from "@/lib/voice/wav";
import { MAX_STT_BYTES, SttUnavailableError, transcribe } from "@/lib/voice/whisper";
import { POST } from "./route";

const stt = vi.mocked(transcribe);
const wav = encodeWav(new Float32Array(1600).fill(0.1), 16000);
const req = (body: BodyInit) => new Request("http://localhost/api/stt", { method: "POST", headers: { "Content-Type": "audio/wav" }, body });

describe("POST /api/stt", () => {
  beforeEach(() => void stt.mockReset());

  it("200 with the transcript", async () => {
    stt.mockResolvedValue("I go home");
    const res = await POST(req(wav));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ text: "I go home" });
  });

  it.each([["empty", ""], ["not a WAV", "x".repeat(100)], ["header only", wav.slice(0, 44)]])("400 on %s", async (_n, body) => {
    expect((await POST(req(body))).status).toBe(400);
    expect(stt).not.toHaveBeenCalled();
  });

  it("415 for another content type, so another website cannot post without a preflight", async () => {
    expect((await POST(new Request("http://localhost/api/stt", { method: "POST", headers: { "Content-Type": "text/plain" }, body: wav }))).status).toBe(415);
    expect(stt).not.toHaveBeenCalled();
  });

  it("413 above the limit", async () => {
    expect((await POST(req(new Uint8Array(MAX_STT_BYTES + 1)))).status).toBe(413);
    expect(stt).not.toHaveBeenCalled();
  });

  it("503 when the server is not there", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    stt.mockRejectedValue(new SttUnavailableError("down"));
    const res = await POST(req(wav));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "stt_unavailable" });
  });
});
