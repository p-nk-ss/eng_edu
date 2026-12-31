// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/lesson/wrapUp", async (orig) => ({ ...(await orig<typeof import("@/lib/lesson/wrapUp")>()), finishLesson: vi.fn() }));

import { LessonNotFoundError } from "@/lib/conversation/session";
import { finishLesson, LessonNotDoneError, SummaryUnavailableError } from "@/lib/lesson/wrapUp";
import { POST } from "./route";

const post = (body: unknown) => POST(new Request("http://localhost/api/lesson/complete", { method: "POST", body: JSON.stringify(body) }));
afterEach(() => vi.mocked(finishLesson).mockReset());

describe("POST /api/lesson/complete", () => {
  it("returns the wrap-up", async () => {
    vi.mocked(finishLesson).mockResolvedValue({ notes: ["n"] } as never);
    const res = await post({ lessonId: "L1" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ notes: ["n"] });
    expect(finishLesson).toHaveBeenCalledWith("L1");
  });

  it("400 on a bad body", async () => {
    expect((await post({})).status).toBe(400);
    expect(finishLesson).not.toHaveBeenCalled();
  });

  it.each([
    [404, new LessonNotFoundError("L1")],
    [409, new LessonNotDoneError("L1")],
    [502, new SummaryUnavailableError()],
    [500, new Error("boom")],
  ])("%i", async (status, error) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(finishLesson).mockRejectedValue(error);
    const res = await post({ lessonId: "L1" });
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error: error.message });
  });
});
