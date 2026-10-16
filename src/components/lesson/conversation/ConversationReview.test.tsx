import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { WarmupState } from "@/lib/conversation/session";
import { ConversationReview } from "./ConversationReview";

const finding = (turnId: string, original: string, corrected: string, severity: "minor" | "moderate" | "major") => ({
  turnId, original, corrected, explanation: `Explain ${original}.`, category: "grammar", severity, grammarTopicId: null,
});

const analyzed = (): WarmupState => ({
  status: "ANALYZED",
  turns: [
    { id: "t0", role: "partner", text: "Hi! How was your week?", turnIndex: 0, quickFix: null, corrections: null },
    { id: "t1", role: "learner", text: "I goed to the office every day.", turnIndex: 1, quickFix: null, corrections: [finding("t1", "goed", "went", "major")] },
    { id: "t2", role: "partner", text: "Sounds busy.", turnIndex: 2, quickFix: null, corrections: null },
    { id: "t3", role: "learner", text: "Yes it was very busy week.", turnIndex: 3, quickFix: null, corrections: [finding("t3", "very busy week", "a very busy week", "moderate"), finding("t3", "absent words", "present words", "minor")] },
    { id: "t4", role: "partner", text: "Nice.", turnIndex: 4, quickFix: null, corrections: null },
    { id: "t5", role: "learner", text: "Thanks.", turnIndex: 5, quickFix: null, corrections: [] },
  ],
  review: { topIssues: ["Irregular past tense", "Articles before adjectives"], counts: { minor: 1, moderate: 1, major: 1 }, errorsAdded: 2 },
});

describe("ConversationReview", () => {
  const fixedList = () => screen.getByRole("list", { name: "Your sentences, fixed" });

  it("lists what to review", () => {
    render(<ConversationReview state={analyzed()} onContinue={() => {}} />);
    const list = screen.getByRole("list", { name: "What to review" });
    expect(within(list).getByText("Irregular past tense")).toBeInTheDocument();
    expect(within(list).getByText("Articles before adjectives")).toBeInTheDocument();
  });

  it("lists one row per finding in turn order with original, corrected and explanation", () => {
    render(<ConversationReview state={analyzed()} onContinue={() => {}} />);
    const rows = within(fixedList()).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent("goed");
    expect(rows[0]).toHaveTextContent("went");
    expect(rows[0]).toHaveTextContent("Explain goed.");
    expect(rows[1]).toHaveTextContent("very busy week");
    expect(rows[1]).toHaveTextContent("a very busy week");
    expect(rows[2]).toHaveTextContent("absent words");
    expect(rows[2]).toHaveTextContent("present words");
    expect(within(rows[0]).getByText("major")).toBeInTheDocument();
    expect(within(rows[1]).getByText("moderate")).toBeInTheDocument();
    expect(within(rows[2]).getByText("minor")).toBeInTheDocument();
  });

  it("plays the corrected text through speak", () => {
    const speak = vi.fn();
    render(<ConversationReview state={analyzed()} onContinue={() => {}} speak={speak} />);
    const buttons = within(fixedList()).getAllByRole("button", { name: /^Hear the corrected version/ });
    expect(buttons).toHaveLength(3);
    expect(within(fixedList()).getByRole("button", { name: "Hear the corrected version: went" })).toBeInTheDocument();
    fireEvent.click(within(fixedList()).getByRole("button", { name: "Hear the corrected version: a very busy week" }));
    expect(speak).toHaveBeenCalledWith("a very busy week");
  });

  it("keeps the annotated full conversation inside a closed disclosure", () => {
    const { container } = render(<ConversationReview state={analyzed()} onContinue={() => {}} />);
    const details = container.querySelector("details")!;
    expect(details).not.toHaveAttribute("open");
    expect(within(details).getByText("Show full conversation")).toBeInTheDocument();
    const chevron = details.querySelector("summary svg")!;
    expect(chevron).toHaveAttribute("aria-hidden", "true");
    expect(chevron).toHaveClass("group-open:rotate-90", "motion-safe:transition-transform");
    expect(details).toHaveClass("group");
    const marks = Array.from(details.querySelectorAll("mark")).map((m) => m.textContent);
    expect(marks).toEqual(["goed", "very busy week"]);
    expect(details.querySelector("mark")).toHaveClass("text-danger");
    expect(within(details).getByText("Hi! How was your week?")).toBeInTheDocument();
  });

  it("shows how many mistakes were added after the fixed sentences, then Continue", () => {
    const onContinue = vi.fn();
    render(<ConversationReview state={analyzed()} onContinue={onContinue} />);
    const added = screen.getByText("2 mistakes added to your review list");
    expect(fixedList().compareDocumentPosition(added) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue to exercises" }));
    expect(onContinue).toHaveBeenCalledTimes(1);
  });

  it("orders the sections: what to review, fixed sentences, added line, Continue", () => {
    render(<ConversationReview state={analyzed()} onContinue={() => {}} />);
    const order = [
      screen.getByText("What to review"),
      screen.getByText("Your sentences, fixed"),
      screen.getByText("2 mistakes added to your review list"),
      screen.getByRole("button", { name: "Continue to exercises" }),
    ];
    for (let i = 0; i < order.length - 1; i++) {
      expect(order[i].compareDocumentPosition(order[i + 1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it("uses the singular for one added mistake and says so when there is nothing to fix", () => {
    const one = analyzed();
    one.review = { topIssues: [], counts: { minor: 0, moderate: 0, major: 0 }, errorsAdded: 1 };
    const { unmount } = render(<ConversationReview state={one} onContinue={() => {}} />);
    expect(screen.getByText("1 mistake added to your review list")).toBeInTheDocument();
    unmount();
    const clean: WarmupState = { ...analyzed(), turns: analyzed().turns.map((t) => ({ ...t, corrections: t.role === "learner" ? [] : null })) };
    clean.review = { topIssues: [], counts: { minor: 0, moderate: 0, major: 0 }, errorsAdded: 0 };
    render(<ConversationReview state={clean} onContinue={() => {}} />);
    expect(screen.getByText("No mistakes to fix - nice work.")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Your sentences, fixed" })).not.toBeInTheDocument();
    expect(screen.queryByText(/added to your review list/)).not.toBeInTheDocument();
  });
});
