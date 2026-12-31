import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { toExerciseView } from "@/lib/lesson/lessonView";
import { VALID_EXERCISES as E } from "@/lib/lesson/fixtures";
import type { PlayerLesson } from "@/lib/lesson/loadLesson";
import { LessonIntro } from "./LessonIntro";

const grammarLesson: PlayerLesson = {
  lessonId: "L1",
  themeLabel: "Work & careers",
  grammarTitle: "Comparative with more",
  items: [
    { view: toExerciseView("e1", E.MULTIPLE_CHOICE), result: null, section: "written" },
    { view: toExerciseView("e2", E.DIALOGUE_GAP), result: null, section: "written" },
  ],
  intro: {
    learnerLevel: "B1",
    grammar: {
      title: "Comparative with more",
      level: "A2",
      description: "Use more + adjective to compare two things.",
      example: "This book is more interesting than that one.",
      status: "PRACTICING",
      goodLessons: 0,
      lessonsToMaster: 3,
      lastScore: 0.714,
    },
    topicLessonNumber: 3,
    vocab: ["apple", "cherry"],
  },
  warmup: { available: false, theme: "Work & careers", state: { status: null, turns: [], review: null } },
  scenario: { brief: null, state: { status: null, turns: [], review: null } },
  wrapUp: { finished: false, data: null },
};

const vocabOnlyLesson: PlayerLesson = {
  lessonId: "L2",
  themeLabel: "Food & drink",
  grammarTitle: null,
  items: [{ view: toExerciseView("e1", E.MULTIPLE_CHOICE), result: null, section: "written" }],
  intro: { learnerLevel: "B1", grammar: null, topicLessonNumber: null, vocab: ["bread", "milk"] },
  warmup: { available: false, theme: "Food & drink", state: { status: null, turns: [], review: null } },
  scenario: { brief: null, state: { status: null, turns: [], review: null } },
  wrapUp: { finished: false, data: null },
};

describe("LessonIntro", () => {
  it("shows the grammar focus, level, below-level note, description, example, topic lesson number, theme, words and exercise count", () => {
    render(<LessonIntro lesson={grammarLesson} onStart={vi.fn()} />);
    expect(screen.getByText("Today's lesson")).toBeInTheDocument();
    expect(screen.getByText("Comparative with more")).toBeInTheDocument();
    expect(screen.getByText("A2")).toBeInTheDocument();
    expect(screen.getByText("Review of A2 basics - closing gaps below your B1 level")).toBeInTheDocument();
    expect(screen.getByText("Use more + adjective to compare two things.")).toBeInTheDocument();
    expect(screen.getByText("This book is more interesting than that one.")).toBeInTheDocument();
    expect(screen.getByText("Lesson 3 on this topic")).toBeInTheDocument();
    expect(screen.getByText("0 of 3 good lessons (80%+)")).toBeInTheDocument();
    expect(screen.getByText("Last time: 71%")).toBeInTheDocument();
    expect(screen.getByText("Theme: Work & careers")).toBeInTheDocument();
    expect(screen.getByText("apple")).toBeInTheDocument();
    expect(screen.getByText("cherry")).toBeInTheDocument();
    expect(screen.getByText("2 exercises")).toBeInTheDocument();
    expect(screen.getByText("Words in this lesson")).toBeInTheDocument();
  });

  it("says 'First lesson on this topic' when this is the topic's first lesson", () => {
    render(<LessonIntro lesson={{ ...grammarLesson, intro: { ...grammarLesson.intro, topicLessonNumber: 1 } }} onStart={vi.fn()} />);
    expect(screen.getByText("First lesson on this topic")).toBeInTheDocument();
  });

  it("says 'One good lesson (80%+) masters this topic' when lessonsToMaster is 1", () => {
    render(
      <LessonIntro
        lesson={{ ...grammarLesson, intro: { ...grammarLesson.intro, grammar: { ...grammarLesson.intro.grammar!, lessonsToMaster: 1 } } }}
        onStart={vi.fn()}
      />,
    );
    expect(screen.getByText("One good lesson (80%+) masters this topic")).toBeInTheDocument();
  });

  it("shows 'Mastered - review lesson' instead of the good-lessons line when the topic is mastered, and keeps 'Last time'", () => {
    render(
      <LessonIntro
        lesson={{ ...grammarLesson, intro: { ...grammarLesson.intro, grammar: { ...grammarLesson.intro.grammar!, status: "MASTERED" } } }}
        onStart={vi.fn()}
      />,
    );
    expect(screen.getByText("Mastered - review lesson")).toBeInTheDocument();
    expect(screen.queryByText(/good lessons/)).not.toBeInTheDocument();
    expect(screen.getByText("Last time: 71%")).toBeInTheDocument();
  });

  it("omits the 'Last time' line when there is no previous score", () => {
    render(
      <LessonIntro
        lesson={{ ...grammarLesson, intro: { ...grammarLesson.intro, grammar: { ...grammarLesson.intro.grammar!, lastScore: null } } }}
        onStart={vi.fn()}
      />,
    );
    expect(screen.queryByText(/Last time/)).not.toBeInTheDocument();
  });

  it("omits the below-level note when the topic is at or above the learner's level", () => {
    render(<LessonIntro lesson={{ ...grammarLesson, intro: { ...grammarLesson.intro, grammar: { ...grammarLesson.intro.grammar!, level: "B1" } } }} onStart={vi.fn()} />);
    expect(screen.queryByText(/closing gaps below/i)).not.toBeInTheDocument();
  });

  it("renders no grammar block for a vocab-only lesson, but shows the theme, words and exercise count", () => {
    render(<LessonIntro lesson={vocabOnlyLesson} onStart={vi.fn()} />);
    expect(screen.queryByText("Comparative with more")).not.toBeInTheDocument();
    expect(screen.queryByText(/lesson.*on this topic/i)).not.toBeInTheDocument();
    expect(screen.getByText("Theme: Food & drink")).toBeInTheDocument();
    expect(screen.getByText("bread")).toBeInTheDocument();
    expect(screen.getByText("1 exercise")).toBeInTheDocument();
  });

  it("shows '2 review exercises' when there are 2 review items, and counts only written items in the exercise count", () => {
    const withReview: PlayerLesson = {
      ...grammarLesson,
      items: [
        { view: toExerciseView("r1", E.MULTIPLE_CHOICE), result: null, section: "review" },
        { view: toExerciseView("r2", E.DIALOGUE_GAP), result: null, section: "review" },
        { view: toExerciseView("e1", E.CLOZE_DROPDOWN), result: null, section: "written" },
      ],
    };
    render(<LessonIntro lesson={withReview} onStart={vi.fn()} />);
    expect(screen.getByText("2 review exercises")).toBeInTheDocument();
    expect(screen.getByText("1 exercise")).toBeInTheDocument();
  });

  it("shows '1 review exercise' (singular) for a single review item", () => {
    const oneReview: PlayerLesson = {
      ...grammarLesson,
      items: [
        { view: toExerciseView("r1", E.MULTIPLE_CHOICE), result: null, section: "review" },
        { view: toExerciseView("e1", E.CLOZE_DROPDOWN), result: null, section: "written" },
      ],
    };
    render(<LessonIntro lesson={oneReview} onStart={vi.fn()} />);
    expect(screen.getByText("1 review exercise")).toBeInTheDocument();
  });

  it("shows no review line when there are no review items", () => {
    render(<LessonIntro lesson={grammarLesson} onStart={vi.fn()} />);
    expect(screen.queryByText(/review exercise/)).not.toBeInTheDocument();
  });

  it("shows 'Conversation: 10 turns on <theme>' when the lesson has a warm-up", () => {
    render(<LessonIntro lesson={{ ...grammarLesson, warmup: { ...grammarLesson.warmup, available: true } }} onStart={vi.fn()} />);
    expect(screen.getByText("Conversation: 10 turns on Work & careers")).toBeInTheDocument();
  });

  it("shows 'Conversation: 10 turns' without a theme", () => {
    render(<LessonIntro lesson={{ ...grammarLesson, warmup: { ...grammarLesson.warmup, available: true, theme: null } }} onStart={vi.fn()} />);
    expect(screen.getByText("Conversation: 10 turns")).toBeInTheDocument();
  });

  it("shows no conversation line when the lesson has no warm-up", () => {
    render(<LessonIntro lesson={grammarLesson} onStart={vi.fn()} />);
    expect(screen.queryByText(/^Conversation:/)).not.toBeInTheDocument();
  });

  it("calls onStart when Start is clicked", () => {
    const onStart = vi.fn();
    render(<LessonIntro lesson={grammarLesson} onStart={onStart} />);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(onStart).toHaveBeenCalledTimes(1);
  });
});

describe("LessonIntro role-play line", () => {
  it("names the scene when the lesson has one", () => {
    const brief = { title: "Change your booking", role: "r", goal: "g" };
    const { unmount } = render(<LessonIntro lesson={{ ...grammarLesson, scenario: { ...grammarLesson.scenario, brief } }} onStart={vi.fn()} />);
    expect(screen.getByText("Role-play: Change your booking")).toBeInTheDocument();
    unmount();
    render(<LessonIntro lesson={grammarLesson} onStart={vi.fn()} />);
    expect(screen.queryByText(/^Role-play/)).not.toBeInTheDocument();
  });
});
