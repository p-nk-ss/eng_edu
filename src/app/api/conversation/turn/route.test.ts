// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest";

vi.mock("@/lib/conversation/turn", () => ({ runTurn: vi.fn() }));
vi.mock("@/lib/conversation/session", async (orig) => ({
  ...(await orig<typeof import("@/lib/conversation/session")>()),
}));
vi.mock("@/lib/db", () => ({ prisma: {} }));

import { runTurn } from "@/lib/conversation/turn";
import { LessonNotFoundError, PartnerUnavailableError, TurnAbortedError, TurnRejectedError } from "@/lib/conversation/session";
import { POST } from "./route";

const req = (body: unknown) =>
  new Request("http://localhost/api/conversation/turn", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const streamOf = (text: string) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });

afterEach(() => vi.mocked(runTurn).mockReset());

describe("POST /api/conversation/turn", () => {
  it("400 on a bad body", async () => {
    const res1 = await POST(req("not json"));
    expect(res1.status).toBe(400);
    expect(await res1.json()).toEqual({ error: 'Body must be { lessonId: string, mode: "WARMUP" | "SCENARIO", text: string }' });
    expect((await POST(req({ lessonId: "l1", text: "hi" }))).status).toBe(400); // no mode
    const res2 = await POST(req({ lessonId: "l1", mode: "WARMUP" }));
    expect(res2.status).toBe(400);
    expect(await res2.json()).toEqual({ error: 'Body must be { lessonId: string, mode: "WARMUP" | "SCENARIO", text: string }' });
  });

  it("400 when the turn is invalid", async () => {
    vi.mocked(runTurn).mockRejectedValue(new TurnRejectedError("invalid"));
    const res = await POST(req({ lessonId: "l1", mode: "WARMUP", text: "" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid" });
  });

  it("409 when the turn is closed, limited, or busy", async () => {
    for (const reason of ["closed", "limit", "busy"] as const) {
      vi.mocked(runTurn).mockRejectedValueOnce(new TurnRejectedError(reason));
      const res = await POST(req({ lessonId: "l1", mode: "WARMUP", text: "hi" }));
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: reason });
    }
  });

  it("404 when the lesson is missing", async () => {
    vi.mocked(runTurn).mockRejectedValue(new LessonNotFoundError("l9"));
    const res = await POST(req({ lessonId: "l9", mode: "WARMUP", text: "hi" }));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Lesson l9: not found" });
  });

  it("503 when the partner is unavailable, logging without secrets", async () => {
    vi.mocked(runTurn).mockRejectedValue(new PartnerUnavailableError());
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await POST(req({ lessonId: "l1", mode: "WARMUP", text: "hi" }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "partner_unavailable" });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("200 with the header line first, then the streamed text, and the right headers", async () => {
    vi.mocked(runTurn).mockResolvedValue(streamOf('{"fix":null}\nHello there'));
    const res = await POST(req({ lessonId: "l1", mode: "WARMUP", text: "hi" }));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = await res.text();
    expect(body.split("\n")[0]).toBe('{"fix":null}');
    expect(body).toBe('{"fix":null}\nHello there');
    expect(runTurn).toHaveBeenCalledWith("l1", "WARMUP", "hi", { signal: expect.any(AbortSignal) });
  });

  it("500 on an unexpected error", async () => {
    vi.mocked(runTurn).mockRejectedValue(new Error("boom"));
    const res = await POST(req({ lessonId: "l1", mode: "WARMUP", text: "hi" }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "boom" });
  });

  it("passes the request signal and answers an aborted turn with a quiet empty 499", async () => {
    vi.mocked(runTurn).mockRejectedValue(new TurnAbortedError());
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await POST(req({ lessonId: "l1", mode: "WARMUP", text: "hi" }));
    expect(res.status).toBe(499);
    expect(await res.text()).toBe("");
    expect(warn).not.toHaveBeenCalled();
    expect(vi.mocked(runTurn).mock.calls[0][3]?.signal).toBeInstanceOf(AbortSignal);
    warn.mockRestore();
  });
});
