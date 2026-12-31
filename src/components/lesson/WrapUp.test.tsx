import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { WrapUp as WrapUpData } from "@/lib/lesson/wrapUpText";
import { WrapUp } from "./WrapUp";

const data: WrapUpData = {
  summary: { version: 1, wentWell: ["You used deadline."], keepWorking: ["goed -> went"] },
  notes: ["More questions."],
  words: [{ headword: "deadline", outcome: "good" }, { headword: "fee", outcome: "again" }, { headword: "colleague", outcome: "unused" }, { headword: "salary", outcome: "used" }],
};
const show = (d: WrapUpData) => render(<WrapUp state={{ finished: true, data: d, status: "idle", finish: vi.fn() }} />);

describe("WrapUp", () => {
  it("shows the four parts, and says in words how each target word went", () => {
    show(data);
    for (const name of ["What went well", "Keep working on", "Words", "For the next lesson"]) expect(screen.getByRole("heading", { name })).toBeInTheDocument();
    expect(screen.getByText("deadline").closest("li")).toHaveTextContent("deadlineused well");
    expect(screen.getByText("fee").closest("li")).toHaveTextContent("feepractise again");
    expect(screen.getByText("colleague").closest("li")).toHaveTextContent("colleaguenot used yet");
    expect(screen.getByText("salary").closest("li")).toHaveTextContent("salaryused");
  });

  it("leaves out empty parts", () => {
    show({ summary: { version: 1, wentWell: [], keepWorking: [] }, notes: [], words: [] });
    expect(screen.queryByRole("heading", { name: "What went well" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Keep working on" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Words" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "For the next lesson" })).not.toBeInTheDocument();
  });
});
