import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";

vi.mock("@/lib/history/queries", () => ({ listHistory: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/history" }));

import { listHistory, type HistoryLesson } from "@/lib/history/queries";
import HistoryPage from "./page";

const base: HistoryLesson = {
  id: "L1", date: "30 Dec", theme: "Work & careers", grammar: "Past Perfect", correct: 6, total: 7, left: 0, state: "done",
  summary: { version: 1, wentWell: ["You used deadline."], keepWorking: ["goed -> went"] }, rolePlay: "goal reached",
};
async function show(lessons: HistoryLesson[], params: { page?: string } = {}, pages = 1, page = 1) {
  vi.mocked(listHistory).mockResolvedValue({ lessons, page, pages });
  render(await HistoryPage({ searchParams: Promise.resolve(params) }));
}

describe("/history", () => {
  it("shows a lesson with its score, role-play and summary, and links to it", async () => {
    await show([base]);
    const card = within(screen.getByRole("article"));
    expect(card.getByRole("heading", { name: "Work & careers" })).toBeInTheDocument();
    for (const text of ["30 Dec", "Past Perfect", "6 of 7 correct", "Role-play: goal reached", "You used deadline.", "goed -> went"]) expect(card.getByText(text)).toBeInTheDocument();
    const link = card.getByRole("link", { name: "Open lesson: Work & careers, 30 Dec" });
    expect(link).toHaveAttribute("href", "/lesson/L1");
    expect(link).toHaveTextContent("Open lesson");
  });

  it.each([
    [{ state: "exercises", left: 1 }, "1 exercise left", "Continue lesson"],
    [{ state: "exercises", left: 3 }, "3 exercises left", "Continue lesson"],
    [{ state: "unfinished" }, "Not finished yet", "Finish lesson"],
    [{ state: "no-summary" }, "The summary is not written yet", "Write the summary"],
  ] as const)("%j", async (over, text, link) => {
    await show([{ ...base, summary: null, ...over }]);
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: `${link}: Work & careers, 30 Dec` })).toBeInTheDocument();
  });

  it("a lesson without a theme, grammar, role-play and summary points", async () => {
    await show([{ ...base, theme: null, grammar: null, rolePlay: null, summary: { version: 1, wentWell: [], keepWorking: [] } }]);
    expect(screen.getByRole("heading", { name: "Lesson" })).toBeInTheDocument();
    expect(screen.queryByText(/Role-play/)).not.toBeInTheDocument();
    expect(screen.queryByText("What went well")).not.toBeInTheDocument();
  });

  it("says when there is nothing yet, without page links", async () => {
    await show([]);
    expect(screen.getByText(/No lessons yet/)).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Pages" })).not.toBeInTheDocument();
  });

  it("passes the page on and links to the neighbours that exist", async () => {
    await show([base], { page: "2" }, 3, 2);
    expect(vi.mocked(listHistory).mock.lastCall?.[0]).toBe(2);
    expect(screen.getByRole("link", { name: "Newer" })).toHaveAttribute("href", "/history?page=1");
    expect(screen.getByRole("link", { name: "Older" })).toHaveAttribute("href", "/history?page=3");
    expect(screen.getByText("Page 2 of 3")).toBeInTheDocument();
  });

  it("has no Older link on the last page and no Newer on the first", async () => {
    await show([base], {}, 2, 1);
    expect(vi.mocked(listHistory).mock.lastCall?.[0]).toBe(1);
    expect(screen.queryByRole("link", { name: "Newer" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Older" })).toBeInTheDocument();
  });
});
