// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest";

vi.mock("@/lib/conversation/session", () => ({ getConversation: vi.fn() }));

import { getConversation } from "@/lib/conversation/session";
import { GET } from "./route";

const req = (url: string) => new Request(url);

afterEach(() => vi.mocked(getConversation).mockReset());

describe("GET /api/conversation", () => {
  it("400 when lessonId or mode is missing", async () => {
    expect((await GET(req("http://localhost/api/conversation?lessonId=l1"))).status).toBe(400);
    const res = await GET(req("http://localhost/api/conversation?mode=WARMUP"));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "lessonId and mode are required" });
  });

  it("200 with the warm-up state", async () => {
    vi.mocked(getConversation).mockResolvedValue({ status: "ACTIVE", turns: [], review: null });
    const res = await GET(req("http://localhost/api/conversation?lessonId=l1&mode=WARMUP"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ACTIVE", turns: [], review: null });
    expect(getConversation).toHaveBeenCalledWith("l1", "WARMUP");
  });

  it("500 on an unexpected error", async () => {
    vi.mocked(getConversation).mockRejectedValue(new Error("boom"));
    const res = await GET(req("http://localhost/api/conversation?lessonId=l1&mode=WARMUP"));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "boom" });
  });
});
