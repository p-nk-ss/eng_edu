import { describe, it, expect, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { ConversationState } from "@/lib/conversation/session";
import type { GoalVerdict } from "@/lib/prompts/conversationAnalysis";
import { ConversationReview, type ReviewMic } from "./ConversationReview";
import type { ListenHandlers } from "./useVoice";

const finding = (turnId: string, original: string, corrected: string, severity: "minor" | "moderate" | "major") => ({
  turnId, original, corrected, explanation: `Explain ${original}.`, category: "grammar", severity, grammarTopicId: null,
});

const analyzed = (): ConversationState => ({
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

describe("ConversationReview - Say it", () => {
  /** A mic the test drives: start() captures the handlers, `set` re-renders with new mic state. */
  function setup() {
    const h: { current: ListenHandlers | null } = { current: null };
    const start = vi.fn((x: ListenHandlers) => void (h.current = x));
    const stop = vi.fn();
    const mic = (over: Partial<ReviewMic> = {}): ReviewMic => ({ listening: false, hearing: "", sttState: "ready", start, stop, ...over });
    const ui = (over?: Partial<ReviewMic>) => <ConversationReview state={analyzed()} onContinue={() => {}} mic={mic(over)} />;
    const { rerender } = render(ui());
    return {
      start,
      stop,
      set: (over: Partial<ReviewMic>) => rerender(ui(over)),
      hear: (k: keyof ListenHandlers, text: string) => act(() => h.current![k](text)),
    };
  }
  const row = (i: number) => within(screen.getByRole("list", { name: "Your sentences, fixed" })).getAllByRole("listitem")[i];
  const say = (name: string) => screen.getByRole("button", { name: `Say it: ${name}` });

  it("shows no Say it buttons without a mic", () => {
    render(<ConversationReview state={analyzed()} onContinue={() => {}} />);
    expect(screen.queryByRole("button", { name: /^Say it/ })).not.toBeInTheDocument();
  });

  it("offers no Say it for a correction without words", () => {
    const state = analyzed();
    const turn = state.turns.find((t) => Array.isArray(t.corrections) && t.corrections.length > 0)!;
    turn.corrections = [{ ...(turn.corrections as object[])[0], corrected: "?" }];
    const mic: ReviewMic = { listening: false, hearing: "", sttState: "ready", start: vi.fn(), stop: vi.fn() };
    render(<ConversationReview state={state} onContinue={() => {}} mic={mic} />);
    expect(screen.queryByRole("button", { name: "Say it: ?" })).not.toBeInTheDocument();
  });

  it("marks a phrase as said and stops the mic; a later final keeps the result", () => {
    const m = setup();
    fireEvent.click(say("went"));
    expect(m.start).toHaveBeenCalledTimes(1);
    m.set({ listening: true });
    m.hear("onInterim", "yes I");
    expect(m.stop).not.toHaveBeenCalled();
    m.hear("onInterim", "yes I went");
    m.hear("onInterim", "yes I went there");
    expect(m.stop).toHaveBeenCalledTimes(1);
    expect(row(0)).toHaveTextContent("Got it");
    m.hear("onFinal", "noise");
    m.set({ listening: false });
    expect(row(0)).toHaveTextContent("Got it");
    expect(row(0)).not.toHaveTextContent("try again");
  });

  it("accepts the phrase in the final text alone", () => {
    const m = setup();
    fireEvent.click(say("went"));
    m.hear("onFinal", "I went");
    expect(row(0)).toHaveTextContent("Got it");
  });

  it("shows what was heard on a miss and clears it on a retry", () => {
    const m = setup();
    fireEvent.click(say("went"));
    m.hear("onFinal", "I want");
    expect(row(0)).toHaveTextContent('Heard: "I want" - try again');
    expect(say("went")).toBeEnabled();
    fireEvent.click(say("went"));
    expect(m.start).toHaveBeenCalledTimes(2);
    expect(row(0)).not.toHaveTextContent("Heard:");
  });

  it("asks to try again when nothing was recognised", () => {
    const m = setup();
    fireEvent.click(say("went"));
    m.hear("onFinal", "");
    expect(row(0)).toHaveTextContent("Didn't catch that - try again");
  });

  it("a blocked mic shows the reason in the row and the row can be tried again", () => {
    const m = setup();
    fireEvent.click(say("went"));
    m.hear("onFinal", "");
    m.set({ sttState: "blocked" });
    expect(row(0)).toHaveTextContent("Microphone blocked - allow it in the browser");
    expect(row(0)).not.toHaveTextContent("Didn't catch that");
    expect(row(1)).not.toHaveTextContent("Microphone blocked");
    expect(say("went")).toBeEnabled();
  });

  it("shows that a recorded try is being transcribed and blocks a second start", () => {
    const m = setup();
    fireEvent.click(screen.getAllByRole("button", { name: /^Say it/ })[0]);
    m.set({ transcribing: true, recorded: true });
    expect(screen.getByText("Transcribing...")).toBeInTheDocument();
    for (const b of screen.getAllByRole("button", { name: /^Say it/ })) expect(b).toBeDisabled();
  });

  it("only the active row listens", () => {
    const m = setup();
    fireEvent.click(say("went"));
    m.set({ listening: true, hearing: "I" });
    expect(within(row(0)).getByText("Hearing: I")).toBeInTheDocument();
    expect(say("a very busy week")).toBeDisabled();
    expect(say("present words")).toBeDisabled();
    fireEvent.click(within(row(0)).getByRole("button", { name: "Stop" }));
    expect(m.stop).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Continue to exercises" })).toBeEnabled();
  });
});

describe("ConversationReview", () => {
  const fixedList = () => screen.getByRole("list", { name: "Your sentences, fixed" });

  it("lists what to review", () => {
    render(<ConversationReview state={analyzed()} onContinue={() => {}} />);
    const list = screen.getByRole("list", { name: "What to review" });
    expect(within(list).getByText("Irregular past tense")).toBeInTheDocument();
    expect(within(list).getByText("Articles before adjectives")).toBeInTheDocument();
  });

  it("shows what went well and the used target words before what to review", () => {
    const state = analyzed();
    state.review = {
      ...state.review!,
      strengths: [{ turnId: "t3", quote: "Yes it was", note: "Correct past tense." }],
      usedWords: [{ id: "v1", headword: "deadline" }, { id: "v2", headword: "report" }],
    };
    render(<ConversationReview state={state} onContinue={() => {}} />);
    const well = screen.getByRole("list", { name: "What went well" });
    expect(well).toHaveTextContent("Yes it was");
    expect(well).toHaveTextContent("Correct past tense.");
    const words = screen.getByRole("list", { name: "Target words you used" });
    expect(within(words).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["deadline", "report"]);
    const issues = screen.getByRole("list", { name: "What to review" });
    expect(well.compareDocumentPosition(words) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(words.compareDocumentPosition(issues) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows used words alone when there is no praise", () => {
    const state = analyzed();
    state.review = { ...state.review!, strengths: [], usedWords: [{ id: "v1", headword: "deadline" }] };
    render(<ConversationReview state={state} onContinue={() => {}} />);
    expect(screen.getByRole("list", { name: "Target words you used" })).toBeInTheDocument();
    expect(screen.queryByText("What went well")).not.toBeInTheDocument();
  });

  it("a review stored without these fields shows neither section", () => {
    render(<ConversationReview state={analyzed()} onContinue={() => {}} />);
    expect(screen.queryByText("What went well")).not.toBeInTheDocument();
    expect(screen.queryByText("Target words you used")).not.toBeInTheDocument();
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

  it.each([
    [0, 1, "1 mistake was already on your review list"],
    [2, 3, "2 mistakes added to your review list, 3 were already there"],
  ])("%i added, %i repeated: %s", (errorsAdded, errorsRepeated, line) => {
    const state = analyzed();
    render(<ConversationReview state={{ ...state, review: { ...state.review!, errorsAdded, errorsRepeated } }} onContinue={() => {}} />);
    expect(screen.getByText(line)).toBeInTheDocument();
  });

  it("uses the singular for one added mistake and says so when there is nothing to fix", () => {
    const one = analyzed();
    one.review = { topIssues: [], counts: { minor: 0, moderate: 0, major: 0 }, errorsAdded: 1 };
    const { unmount } = render(<ConversationReview state={one} onContinue={() => {}} />);
    expect(screen.getByText("1 mistake added to your review list")).toBeInTheDocument();
    unmount();
    const clean: ConversationState = { ...analyzed(), turns: analyzed().turns.map((t) => ({ ...t, corrections: t.role === "learner" ? [] : null })) };
    clean.review = { topIssues: [], counts: { minor: 0, moderate: 0, major: 0 }, errorsAdded: 0 };
    render(<ConversationReview state={clean} onContinue={() => {}} />);
    expect(screen.getByText("No mistakes to fix - nice work.")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Your sentences, fixed" })).not.toBeInTheDocument();
    expect(screen.queryByText(/added to your review list/)).not.toBeInTheDocument();
  });
});

describe("ConversationReview - role-play", () => {
  const scenario = { title: "Change your booking", role: "You are a guest.", goal: "Move the booking to Friday." };
  const withGoal = (goal: GoalVerdict | null): ConversationState => ({ ...analyzed(), review: { ...analyzed().review!, goal } });

  it.each([["reached", "Goal reached"], ["partly", "Goal partly reached"], ["missed", "Goal not reached"]] as const)("%s: verdict, goal, reason and the deciding phrase come first", (outcome, title) => {
    render(<ConversationReview state={withGoal({ outcome, note: "She agreed to Friday.", quote: "I am a regular guest" })} scenario={scenario} onContinue={() => {}} />);
    const headings = screen.getAllByRole("heading").map((h) => h.textContent);
    expect(headings.slice(0, 2)).toEqual(["Role-play review", title]);
    expect(screen.getByText("Move the booking to Friday.")).toBeInTheDocument();
    expect(screen.getByText("She agreed to Friday.")).toBeInTheDocument();
    expect(screen.getByText("I am a regular guest")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "See results" })).toBeInTheDocument();
  });

  it("says when the goal could not be judged", () => {
    render(<ConversationReview state={withGoal(null)} scenario={scenario} onContinue={() => {}} />);
    expect(screen.getByText("The goal could not be judged this time.")).toBeInTheDocument();
  });

  it("a phrase that is not there is not mentioned", () => {
    render(<ConversationReview state={withGoal({ outcome: "missed", note: "n", quote: null })} scenario={scenario} onContinue={() => {}} />);
    expect(screen.queryByText(/What decided it/)).not.toBeInTheDocument();
  });

  it("the warm-up review shows no goal", () => {
    render(<ConversationReview state={analyzed()} onContinue={() => {}} />);
    expect(screen.queryByText(/goal/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue to exercises" })).toBeInTheDocument();
  });
});
