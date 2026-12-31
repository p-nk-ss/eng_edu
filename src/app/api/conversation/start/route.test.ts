// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest";

vi.mock("@/lib/conversation/session", async (orig) => ({
  ...(await orig<typeof import("@/lib/conversation/session")>()),
  startConversation: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ prisma: {} }));

import { startConversation, LessonNotFoundError } from "@/lib/conversation/session";
import { POST } from "./route";

const req = (body: unknown) =>
  new Request("http://localhost/api/conversation/start", {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

afterEach(() => vi.mocked(startConversation).mockReset());

describe("POST /api/conversation/start", () => {
  it("400 on a bad body", async () => {
    const res1 = await POST(req("not json"));
    expect(res1.status).toBe(400);
    expect(await res1.json()).toEqual({ error: 'Body must be { lessonId: string, mode: "WARMUP" | "SCENARIO" }' });
    expect((await POST(req({ lessonId: "l1", mode: "OTHER" }))).status).toBe(400);
    const res2 = await POST(req({ lessonId: "l1" }));
    expect(res2.status).toBe(400);
    expect(await res2.json()).toEqual({ error: 'Body must be { lessonId: string, mode: "WARMUP" | "SCENARIO" }' });
  });

  it("404 when the lesson is missing", async () => {
    vi.mocked(startConversation).mockRejectedValue(new LessonNotFoundError("l9"));
    const res = await POST(req({ lessonId: "l9", mode: "WARMUP" }));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Lesson l9: not found" });
  });

  it("200 with the conversation state", async () => {
    vi.mocked(startConversation).mockResolvedValue({ status: "ACTIVE", turns: [], review: null });
    const res = await POST(req({ lessonId: "l1", mode: "WARMUP" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ACTIVE", turns: [], review: null });
    expect(startConversation).toHaveBeenCalledWith("l1", "WARMUP");
  });

  it("500 on an unexpected error", async () => {
    vi.mocked(startConversation).mockRejectedValue(new Error("boom"));
    const res = await POST(req({ lessonId: "l1", mode: "WARMUP" }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "boom" });
  });
});
