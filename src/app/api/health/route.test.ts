// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/voice/health", () => ({ checkServices: vi.fn() }));

import { checkServices } from "@/lib/voice/health";
import { GET } from "./route";

describe("GET /api/health", () => {
  it("returns the service states with no-store", async () => {
    vi.mocked(checkServices).mockResolvedValue({ partner: "up", tts: "down", stt: "off" });
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ partner: "up", tts: "down", stt: "off" });
  });
});
