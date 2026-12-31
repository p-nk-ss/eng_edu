import { describe, it, expect, vi, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ConversationState } from "@/lib/conversation/session";
import { TYPE_LABELS, toExerciseView } from "@/lib/lesson/lessonView";
import { VALID_EXERCISES as E } from "@/lib/lesson/fixtures";
import type { PlayerLesson } from "@/lib/lesson/loadLesson";
import type { GradeResult } from "@/lib/grading/types";
import { LessonPlayer } from "./LessonPlayer";

// The panel has its own tests; here it is a stub whose "Done" fires onDone twice (as StrictMode may).
vi.mock("./conversation/ConversationPanel", () => ({
  ConversationPanel: ({ lessonId, mode, scenario, initial, onDone }: { lessonId: string; mode: string; scenario?: { goal: string }; initial: ConversationState; onDone: () => void }) => (
    <section>
      <p>{`Conversation panel ${lessonId} ${initial.status ?? "new"}`}</p>
      <p>{`Turns ${initial.turns.map((t) => t.id).join(",") || "none"}`}</p>
      <p>{`Mode ${mode}, goal: ${scenario?.goal ?? "none"}`}</p>
      <button type="button" onClick={() => { onDone(); onDone(); }}>Done</button>
    </section>
  ),
}));

afterEach(() => vi.unstubAllGlobals());

const EMPTY_WARMUP: ConversationState = { status: null, turns: [], review: null };
const NO_WARMUP: PlayerLesson["warmup"] = { available: false, theme: "Work & careers", state: EMPTY_WARMUP };

const NO_SCENARIO: PlayerLesson["scenario"] = { brief: null, state: EMPTY_WARMUP };

const grade = (exerciseId: string, isCorrect: boolean): GradeResult => ({
  version: 1, exerciseId, isCorrect, parts: [{ correct: isCorrect, given: "x", expected: "had finished" }],
  correctAnswer: "had finished", explain: "Because.", feedback: null, gradedBy: "local", vocabCredit: [],
});
const lesson = (results: (GradeResult | null)[]): PlayerLesson => ({
  lessonId: "L1", themeLabel: "Work & careers", grammarTitle: "Past Perfect (had done)",
  intro: {
    learnerLevel: "B1",
    grammar: {
      title: "Past Perfect (had done)",
      level: "B2",
      description: "An earlier past action.",
      example: "She had finished.",
      status: "PRACTICING",
      goodLessons: 1,
      lessonsToMaster: 3,
      lastScore: 0.5,
    },
    topicLessonNumber: 2,
    vocab: ["apple", "cherry"],
  },
  warmup: NO_WARMUP,
  scenario: NO_SCENARIO,
  wrapUp: { finished: false, data: null },
  items: [
    { view: toExerciseView("e1", E.MULTIPLE_CHOICE), result: results[0], section: "written" },
    { view: toExerciseView("e2", E.DIALOGUE_GAP), result: results[1], section: "written" },
  ],
});
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const start = () => fireEvent.click(screen.getByRole("button", { name: "Start" }));

describe("LessonPlayer", () => {
  it("shows the intro first for a fresh lesson; Start moves to exercise 1 with its heading focused", () => {
    render(<LessonPlayer lesson={lesson([null, null])} />);
    expect(screen.getByText("Today's lesson")).toBeInTheDocument();
    expect(screen.queryByText("Exercise 1 of 2")).not.toBeInTheDocument();
    start();
    expect(screen.getByText("Exercise 1 of 2")).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: TYPE_LABELS[toExerciseView("e1", E.MULTIPLE_CHOICE).type] }));
  });

  it("resumes directly (no intro) when at least one exercise is answered", () => {
    render(<LessonPlayer lesson={lesson([grade("e1", true), null])} />);
    expect(screen.queryByText("Today's lesson")).not.toBeInTheDocument();
    expect(screen.getByText("Exercise 2 of 2")).toBeInTheDocument();
  });

  it("starts at the first unanswered exercise and shows progress", () => {
    render(<LessonPlayer lesson={lesson([grade("e1", true), null])} />);
    expect(screen.getByText("Exercise 2 of 2")).toBeInTheDocument();
    expect(screen.getByText("A: Sorry I am late.")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "1");
  });

  it("checks, shows the result, then moves on and ends on the results screen", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(ok({ ...grade("e1", false), alreadyAnswered: false }))
      .mockResolvedValueOnce(ok({ ...grade("e2", true), alreadyAnswered: false }));
    vi.stubGlobal("fetch", fetchMock);
    render(<LessonPlayer lesson={lesson([null, null])} />);
    start();
    const check = screen.getByRole("button", { name: "Check" });
    expect(check).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: /finishing/ }));
    fireEvent.click(check);
    expect(fetchMock).toHaveBeenCalledWith("/api/exercise/check", expect.objectContaining({ method: "POST", body: JSON.stringify({ exerciseId: "e1", answer: { selected: 2 } }) }));
    expect(await screen.findByText(/not quite/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("radio", { name: /no worries/i }));
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await screen.findByText("Correct");
    fireEvent.click(screen.getByRole("button", { name: /see results/i }));
    expect(screen.getByText("1 of 2 correct")).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: /lesson exercises done/i }));
  });

  it("checks on Enter (window or the card heading), not just click, once an answer is chosen", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(ok({ ...grade("e1", true), alreadyAnswered: false }))
      .mockResolvedValueOnce(ok({ ...grade("e2", true), alreadyAnswered: false }));
    vi.stubGlobal("fetch", fetchMock);
    render(<LessonPlayer lesson={lesson([null, null])} />);
    start();
    fireEvent.click(screen.getByRole("radio", { name: /finishing/ }));
    fireEvent.keyDown(window, { key: "Enter" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await screen.findByText("Correct");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("radio", { name: /no worries/i }));
    fireEvent.keyDown(screen.getByRole("heading", { name: /complete the dialogue/i }), { key: "Enter" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await screen.findByText("Correct");
  });

  it("Enter on an unselected option does not check the previous choice (the native click selects it instead)", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<LessonPlayer lesson={lesson([null, null])} />);
    start();
    fireEvent.click(screen.getByRole("radio", { name: /had finished/ }));
    const option3 = screen.getByRole("radio", { name: /finishing/ });
    fireEvent.keyDown(option3, { key: "Enter" });
    expect(fetchMock).not.toHaveBeenCalled();
    // the browser's own Enter-activation of the focused button fires this click; the handler must
    // not have called preventDefault, or that click would never happen
    fireEvent.click(option3);
    expect(option3).toBeChecked();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("Enter on the already-checked radio checks", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(ok({ ...grade("e1", true), alreadyAnswered: false }));
    vi.stubGlobal("fetch", fetchMock);
    render(<LessonPlayer lesson={lesson([null, null])} />);
    start();
    const option = screen.getByRole("radio", { name: /had finished/ });
    fireEvent.click(option);
    fireEvent.keyDown(option, { key: "Enter" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await screen.findByText("Correct");
  });

  it("does not check on Enter while focus is on a select gap", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const clozeLesson: PlayerLesson = {
      lessonId: "L4", themeLabel: null, grammarTitle: null,
      intro: { learnerLevel: null, grammar: null, topicLessonNumber: null, vocab: [] },
      warmup: NO_WARMUP,
      scenario: NO_SCENARIO,
      wrapUp: { finished: false, data: null },
      items: [{ view: toExerciseView("e4", E.CLOZE_DROPDOWN), result: null, section: "written" }],
    };
    render(<LessonPlayer lesson={clozeLesson} />);
    start();
    const select = screen.getAllByRole("combobox")[0];
    fireEvent.keyDown(select, { key: "Enter" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not check on Enter while focus is on a word-bank tile", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const wordBankLesson: PlayerLesson = {
      lessonId: "L2", themeLabel: null, grammarTitle: null,
      intro: { learnerLevel: null, grammar: null, topicLessonNumber: null, vocab: [] },
      warmup: NO_WARMUP,
      scenario: NO_SCENARIO,
      wrapUp: { finished: false, data: null },
      items: [{ view: toExerciseView("e3", E.WORD_BANK), result: null, section: "written" }],
    };
    render(<LessonPlayer lesson={wordBankLesson} />);
    start();
    const tile = screen.getByRole("button", { name: "work" });
    fireEvent.click(tile);
    fireEvent.keyDown(tile, { key: "Enter" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("ignores a repeated Enter (key held down)", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<LessonPlayer lesson={lesson([null, null])} />);
    start();
    fireEvent.click(screen.getByRole("radio", { name: /finishing/ }));
    fireEvent.keyDown(window, { key: "Enter", repeat: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats a 200 with invalid or incomplete JSON as an error, not a stored result", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("not json", { status: 200 }))
      .mockResolvedValueOnce(ok({ ...grade("e1", true), alreadyAnswered: false }));
    vi.stubGlobal("fetch", fetchMock);
    render(<LessonPlayer lesson={lesson([null, null])} />);
    start();
    fireEvent.click(screen.getByRole("radio", { name: /had finished/ }));
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn't check right now/i);
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    await screen.findByText("Correct");
  });

  it("sends one request when Check is clicked twice", async () => {
    let resolve!: (r: Response) => void;
    const fetchMock = vi.fn(() => new Promise<Response>((r) => (resolve = r)));
    vi.stubGlobal("fetch", fetchMock);
    render(<LessonPlayer lesson={lesson([null, null])} />);
    start();
    fireEvent.click(screen.getByRole("radio", { name: /had finished/ }));
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    fireEvent.click(screen.getByRole("button", { name: /checking/i }));
    fireEvent.submit(screen.getByRole("button", { name: /checking/i }).closest("form")!);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    resolve(ok({ ...grade("e1", true), alreadyAnswered: false }));
    await screen.findByText("Correct");
  });

  it("keeps the answer after a 502 and succeeds on Try again", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "Translation feedback failed" }), { status: 502 }))
      .mockResolvedValueOnce(ok({ ...grade("e1", true), alreadyAnswered: false }));
    vi.stubGlobal("fetch", fetchMock);
    render(<LessonPlayer lesson={lesson([null, null])} />);
    start();
    fireEvent.click(screen.getByRole("radio", { name: /had finished/ }));
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn't check right now/i);
    expect(screen.getByRole("radio", { name: /had finished/ })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    await screen.findByText("Correct");
    expect(fetchMock.mock.calls[1][1].body).toBe(JSON.stringify({ exerciseId: "e1", answer: { selected: 1 } }));
  });

  it("shows the results screen directly when every exercise is answered", () => {
    render(<LessonPlayer lesson={lesson([grade("e1", true), grade("e2", true)])} />);
    expect(screen.getByText("2 of 2 correct")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /back to dashboard/i })).toHaveAttribute("href", "/");
    expect(screen.getByText("She ___ the report before the deadline yesterday.")).toBeInTheDocument();
  });

  it("review first, resume at the first unanswered: shows the review label, then New material after the last review item", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(ok({ ...grade("r2", true), alreadyAnswered: false }));
    vi.stubGlobal("fetch", fetchMock);
    const reviewFirst: PlayerLesson = {
      ...lesson([null, null]),
      items: [
        { view: toExerciseView("r1", E.MULTIPLE_CHOICE), result: grade("r1", true), section: "review" },
        { view: toExerciseView("r2", E.DIALOGUE_GAP), result: null, section: "review" },
        { view: toExerciseView("e1", E.CLOZE_DROPDOWN), result: null, section: "written" },
        { view: toExerciseView("e2", E.WORD_BANK), result: null, section: "written" },
      ],
    };
    render(<LessonPlayer lesson={reviewFirst} />);
    expect(screen.getByText("Exercise 2 of 4")).toBeInTheDocument();
    expect(screen.getByText("Review - a mistake from an earlier lesson")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: /no worries/i }));
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await screen.findByText("Correct");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("New material")).toBeInTheDocument();
    expect(screen.queryByText("Review - a mistake from an earlier lesson")).not.toBeInTheDocument();
  });

  it("shows no section label when the lesson has no review items", () => {
    render(<LessonPlayer lesson={lesson([null, null])} />);
    expect(screen.queryByText("Review - a mistake from an earlier lesson")).not.toBeInTheDocument();
    expect(screen.queryByText("New material")).not.toBeInTheDocument();
  });

  it("says so when the lesson has no exercises, with a link back to the dashboard", () => {
    render(<LessonPlayer lesson={{ ...lesson([]), items: [] }} />);
    expect(screen.getByText(/this lesson has no exercises/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /back to dashboard/i })).toHaveAttribute("href", "/");
  });
});

describe("LessonPlayer warm-up conversation", () => {
  const analyzed: ConversationState = {
    status: "ANALYZED",
    turns: [
      { id: "p0", role: "partner", text: "Hi!", turnIndex: 0, quickFix: null, corrections: null },
      { id: "l1", role: "learner", text: "I goed.", turnIndex: 1, quickFix: null, corrections: [{ original: "goed" }, { original: "I" }] },
      { id: "p1", role: "partner", text: "Nice.", turnIndex: 2, quickFix: null, corrections: null },
      { id: "l2", role: "learner", text: "Yes.", turnIndex: 3, quickFix: null, corrections: [] },
    ],
    review: null,
  };
  const withWarmup = (
    state: ConversationState,
    opts: { review?: (GradeResult | null)[]; written?: (GradeResult | null)[]; available?: boolean } = {},
  ): PlayerLesson => {
    const { review = [], written = [null], available = true } = opts;
    return {
      ...lesson([null, null]),
      warmup: { available, theme: "Work & careers", state },
      items: [
        ...review.map((result, i) => ({ view: toExerciseView(`r${i + 1}`, E.MULTIPLE_CHOICE), result, section: "review" as const })),
        ...written.map((result, i) => ({ view: toExerciseView(`e${i + 1}`, E.DIALOGUE_GAP), result, section: "written" as const })),
      ],
    };
  };
  const panel = () => screen.queryByText(/^Conversation panel/);

  it("runs the conversation first, then review items, then the written ones; onDone is idempotent and refreshes the results line", async () => {
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.startsWith("/api/conversation")) return Promise.resolve(ok(analyzed));
      const { exerciseId } = JSON.parse(init!.body as string) as { exerciseId: string };
      return Promise.resolve(ok({ ...grade(exerciseId, true), alreadyAnswered: false }));
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<LessonPlayer lesson={withWarmup(EMPTY_WARMUP, { review: [null] })} />);
    expect(screen.getByText("Conversation: 10 turns on Work & careers")).toBeInTheDocument();
    start();
    expect(panel()).toHaveTextContent("Conversation panel L1 new");
    expect(screen.queryByText(/^Exercise \d of/)).not.toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuemax", "2");
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(panel()).not.toBeInTheDocument();
    expect(screen.getByText("Exercise 1 of 2")).toBeInTheDocument();
    expect(screen.getByText("Review - a mistake from an earlier lesson")).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: /multiple choice|choose/i }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/conversation?lessonId=L1&mode=WARMUP"));
    expect(fetchMock.mock.calls.filter(([url]) => url.startsWith("/api/conversation"))).toHaveLength(1);

    fireEvent.click(screen.getByRole("radio", { name: /had finished/ }));
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await screen.findByText("Correct");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Exercise 2 of 2")).toBeInTheDocument();
    expect(screen.getByText("New material")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: /no worries/i }));
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await screen.findByText("Correct");
    fireEvent.click(screen.getByRole("button", { name: /see results/i }));
    expect(screen.getByText("2 of 2 correct")).toBeInTheDocument();
    expect(screen.getByText("Conversation: 2 turns, 2 corrections")).toBeInTheDocument();
  });

  it("opens the conversation right after Start when there are no review items", () => {
    render(<LessonPlayer lesson={withWarmup(EMPTY_WARMUP)} />);
    start();
    expect(panel()).toBeInTheDocument();
    expect(screen.queryByText("Exercise 1 of 1")).not.toBeInTheDocument();
  });

  it("goes straight to the written items when the lesson has no warm-up", () => {
    render(<LessonPlayer lesson={withWarmup(EMPTY_WARMUP, { available: false })} />);
    expect(screen.queryByText(/^Conversation:/)).not.toBeInTheDocument();
    start();
    expect(panel()).not.toBeInTheDocument();
    expect(screen.getByText("Exercise 1 of 1")).toBeInTheDocument();
  });

  it("resumes an ACTIVE conversation directly while no exercise is answered; skips it once a review item is answered", () => {
    const active: ConversationState = { status: "ACTIVE", turns: [], review: null };
    const { unmount } = render(<LessonPlayer lesson={withWarmup(active, { review: [null] })} />);
    start();
    expect(panel()).toHaveTextContent("Conversation panel L1 ACTIVE");
    unmount();
    render(<LessonPlayer lesson={withWarmup(active, { review: [grade("r1", true)] })} />);
    expect(panel()).not.toBeInTheDocument();
    expect(screen.getByText("Exercise 2 of 2")).toBeInTheDocument();
  });

  it("keeps review first when the lesson has no warm-up", () => {
    render(<LessonPlayer lesson={withWarmup(EMPTY_WARMUP, { review: [null], available: false })} />);
    start();
    expect(panel()).not.toBeInTheDocument();
    expect(screen.getByText("Review - a mistake from an earlier lesson")).toBeInTheDocument();
  });

  it.each(["ANALYZED", "SKIPPED", "UNAVAILABLE"] as const)("does not show a finished (%s) conversation", (status) => {
    render(<LessonPlayer lesson={withWarmup({ status, turns: [], review: null }, { review: [grade("r1", true)] })} />);
    expect(panel()).not.toBeInTheDocument();
    expect(screen.getByText("Exercise 2 of 2")).toBeInTheDocument();
  });

  it("does not show the conversation once a written item is answered (ACTIVE, or never started on an old lesson)", () => {
    const { unmount } = render(<LessonPlayer lesson={withWarmup({ status: "ACTIVE", turns: [], review: null }, { written: [grade("e1", true), null] })} />);
    expect(panel()).not.toBeInTheDocument();
    expect(screen.getByText("Exercise 2 of 2")).toBeInTheDocument();
    unmount();
    render(<LessonPlayer lesson={withWarmup(EMPTY_WARMUP, { written: [grade("e1", true), null] })} />);
    expect(panel()).not.toBeInTheDocument();
    expect(screen.getByText("Exercise 2 of 2")).toBeInTheDocument();
  });

  it("shows 'Conversation: skipped' on the results of a finished lesson whose warm-up was skipped", () => {
    render(<LessonPlayer lesson={withWarmup({ status: "SKIPPED", turns: [], review: null }, { written: [grade("e1", true)] })} />);
    expect(screen.getByText("1 of 1 correct")).toBeInTheDocument();
    expect(screen.getByText("Conversation: skipped")).toBeInTheDocument();
  });
});

describe("LessonPlayer role-play", () => {
  const brief = { title: "Change your booking", role: "You are a hotel guest.", goal: "Move the booking to Friday." };
  const withScenario = (state: ConversationState, results: (GradeResult | null)[] = [grade("e1", true), null]): PlayerLesson => ({ ...lesson(results), scenario: { brief, state } });
  const scenePanel = () => screen.queryByText("Mode SCENARIO, goal: Move the booking to Friday.");
  const learner = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `l${i}`, role: "learner" as const, text: "x", turnIndex: i, quickFix: null, corrections: [] }));
  const reached: ConversationState = {
    status: "ANALYZED", turns: learner(3),
    review: { topIssues: [], counts: { minor: 0, moderate: 0, major: 0 }, errorsAdded: 0, goal: { outcome: "reached", note: "n", quote: null } },
  };
  /** Answers the last open exercise; the conversation routes return `state`. */
  async function answerLast(state: ConversationState) {
    const fetchMock = vi.fn((url: string, _init?: RequestInit) => Promise.resolve(ok(url.startsWith("/api/conversation") ? state : { ...grade("e2", true), alreadyAnswered: false })));
    vi.stubGlobal("fetch", fetchMock);
    fireEvent.click(screen.getByRole("radio", { name: /no worries/i }));
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await screen.findByText("Correct");
    return fetchMock;
  }

  it("after the last exercise: briefing, scene, then results with the verdict", async () => {
    render(<LessonPlayer lesson={withScenario(EMPTY_WARMUP)} />);
    const fetchMock = await answerLast(reached);
    fireEvent.click(screen.getByRole("button", { name: "Next: role-play" }));
    const heading = screen.getByRole("heading", { name: "Change your booking" });
    expect(document.activeElement).toBe(heading);
    expect(screen.getByText("You are a hotel guest.")).toBeInTheDocument();
    expect(screen.getByText("Move the booking to Friday.")).toBeInTheDocument();
    expect(scenePanel()).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Start role-play" }));
    expect(scenePanel()).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByText("2 of 2 correct")).toBeInTheDocument();
    expect(await screen.findByText("Role-play: goal reached, 3 turns, 0 corrections")).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([u]) => u === "/api/conversation?lessonId=L1&mode=SCENARIO")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Start role-play" })).not.toBeInTheDocument();
  });

  it("skipping the briefing closes the scene and shows the results", async () => {
    render(<LessonPlayer lesson={withScenario(EMPTY_WARMUP)} />);
    const fetchMock = await answerLast({ status: "SKIPPED", turns: [], review: null });
    fireEvent.click(screen.getByRole("button", { name: "Next: role-play" }));
    fireEvent.click(screen.getByRole("button", { name: "Skip role-play" }));
    expect(await screen.findByText("Role-play: skipped")).toBeInTheDocument();
    const finish = fetchMock.mock.calls.find(([u]) => u === "/api/conversation/finish");
    expect(JSON.parse(finish![1]!.body as string)).toEqual({ lessonId: "L1", mode: "SCENARIO", action: "skip" });
  });

  it("a failed skip says so and can be repeated", async () => {
    render(<LessonPlayer lesson={withScenario(EMPTY_WARMUP)} />);
    await answerLast(EMPTY_WARMUP);
    fireEvent.click(screen.getByRole("button", { name: "Next: role-play" }));
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    fireEvent.click(screen.getByRole("button", { name: "Skip role-play" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't skip right now - try again.");
    expect(screen.getByRole("button", { name: "Skip role-play" })).toBeEnabled();
  });

  it("a finished lesson whose scene never started opens on the results, with a card to start it", () => {
    render(<LessonPlayer lesson={withScenario(EMPTY_WARMUP, [grade("e1", true), grade("e2", true)])} />);
    expect(screen.getByText("2 of 2 correct")).toBeInTheDocument();
    expect(screen.getByText("Change your booking")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open role-play" }));
    expect(screen.getByRole("button", { name: "Start role-play" })).toBeInTheDocument();
  });

  it("a scene in progress resumes when every exercise is answered, and waits for them otherwise", () => {
    const active: ConversationState = { status: "ACTIVE", turns: learner(2), review: null };
    const { unmount } = render(<LessonPlayer lesson={withScenario(active, [grade("e1", true), grade("e2", true)])} />);
    expect(scenePanel()).toBeInTheDocument();
    expect(screen.getByText("Turns l0,l1")).toBeInTheDocument(); // the scene's state, not the warm-up's
    unmount();
    render(<LessonPlayer lesson={withScenario(active)} />);
    expect(scenePanel()).not.toBeInTheDocument();
    expect(screen.getByText("Exercise 2 of 2")).toBeInTheDocument();
  });

  it("a scene whose partner went offline resumes too: nothing said is lost", () => {
    render(<LessonPlayer lesson={withScenario({ status: "UNAVAILABLE", turns: learner(7), review: null }, [grade("e1", true), grade("e2", true)])} />);
    expect(scenePanel()).toBeInTheDocument();
    expect(screen.queryByText("Role-play: skipped")).not.toBeInTheDocument();
  });

  it("the briefing opened from the results can be left without closing the scene; right after the exercises there is no way back", async () => {
    const { unmount } = render(<LessonPlayer lesson={withScenario(EMPTY_WARMUP, [grade("e1", true), grade("e2", true)])} />);
    fireEvent.click(screen.getByRole("button", { name: "Open role-play" }));
    fireEvent.click(screen.getByRole("button", { name: "Back to results" }));
    expect(screen.getByText("2 of 2 correct")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open role-play" })).toBeInTheDocument();
    unmount();
    render(<LessonPlayer lesson={withScenario(EMPTY_WARMUP)} />);
    await answerLast(EMPTY_WARMUP);
    fireEvent.click(screen.getByRole("button", { name: "Next: role-play" }));
    expect(screen.queryByRole("button", { name: "Back to results" })).not.toBeInTheDocument();
  });

  it.each(["ANALYZED", "SKIPPED"] as const)("a finished (%s) scene is not offered again", async (status) => {
    render(<LessonPlayer lesson={withScenario({ status, turns: [], review: null })} />);
    await answerLast(EMPTY_WARMUP);
    fireEvent.click(screen.getByRole("button", { name: "See results" }));
    expect(screen.getByText("2 of 2 correct")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /role-play/ })).not.toBeInTheDocument();
  });
});

describe("LessonPlayer / wrap-up", () => {
  const data = {
    summary: { version: 1 as const, wentWell: ["You used deadline."], keepWorking: ["goed -> went"] },
    notes: ["More questions."],
    words: [{ headword: "deadline", outcome: "good" as const }],
  };
  const done = (over: Partial<PlayerLesson> = {}): PlayerLesson => ({ ...lesson([grade("e1", true), grade("e2", true)]), ...over });
  const finish = () => {
    const button = screen.getByRole("button", { name: "Finish lesson" });
    button.focus(); // as a real click does
    fireEvent.click(button);
  };

  it("Finish lesson posts the lesson, shows progress, then the summary with its heading focused", async () => {
    let respond!: (r: Response) => void;
    const fetchMock = vi.fn(() => new Promise<Response>((r) => (respond = r)));
    vi.stubGlobal("fetch", fetchMock);
    render(<LessonPlayer lesson={done()} />);
    finish();
    expect(fetchMock).toHaveBeenCalledWith("/api/lesson/complete", expect.objectContaining({ method: "POST", body: JSON.stringify({ lessonId: "L1" }) }));
    expect(screen.getByText(/Writing your summary/)).toHaveAttribute("role", "status");
    expect(screen.queryByRole("button", { name: "Finish lesson" })).not.toBeInTheDocument();
    respond(ok(data));
    expect(await screen.findByText("You used deadline.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Lesson complete" })).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Your summary" }));
  });

  it("the summary does not take the focus from a control the learner moved to", async () => {
    let respond!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((r) => (respond = r))));
    render(<LessonPlayer lesson={done()} />);
    finish();
    const back = screen.getByRole("link", { name: "Back to dashboard" });
    back.focus();
    respond(ok(data));
    await screen.findByText("You used deadline.");
    expect(document.activeElement).toBe(back);
  });

  it("502: the lesson is finished, and Try again writes the summary", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response("{}", { status: 502 })).mockResolvedValueOnce(ok(data));
    vi.stubGlobal("fetch", fetchMock);
    render(<LessonPlayer lesson={done()} />);
    finish();
    expect(await screen.findByRole("alert")).toHaveTextContent("The lesson is finished, but the summary could not be written.");
    expect(screen.getByRole("heading", { name: "Lesson complete" })).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Try again" }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("More questions.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("no connection or a strange answer: not finished, can be tried again", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(ok({})));
    render(<LessonPlayer lesson={done()} />);
    finish();
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't finish the lesson right now.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Couldn't finish the lesson right now."));
    expect(screen.queryByRole("heading", { name: "Lesson complete" })).not.toBeInTheDocument();
  });

  it("after a reload: a stored summary is shown; a finished lesson without one offers Try again", () => {
    const { unmount } = render(<LessonPlayer lesson={done({ wrapUp: { finished: true, data } })} />);
    expect(screen.getByText("goed -> went")).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Lesson complete" }));
    expect(screen.queryByRole("button", { name: "Finish lesson" })).not.toBeInTheDocument();
    unmount();
    render(<LessonPlayer lesson={done({ wrapUp: { finished: true, data: null } })} />);
    expect(screen.getByText(/summary is not written yet/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("the summary survives opening the role-play and coming back, also when it arrives meanwhile", async () => {
    let respond!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((r) => (respond = r))));
    render(<LessonPlayer lesson={done({ scenario: { brief: { title: "Refund", role: "You are a guest.", goal: "Get it." }, state: EMPTY_WARMUP } })} />);
    expect(screen.getByText(/play the role-play first/i)).toBeInTheDocument();
    finish();
    fireEvent.click(screen.getByRole("button", { name: "Open role-play" }));
    respond(ok(data));
    await Promise.resolve();
    fireEvent.click(screen.getByRole("button", { name: "Back to results" }));
    expect(await screen.findByText("You used deadline.")).toBeInTheDocument();
  });
});
