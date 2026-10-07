import { describe, it, expect, vi, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { TtsPlayer, VoiceMode } from "@/lib/voice/ttsPlayer";
import { toExerciseView, type ViewOf } from "@/lib/lesson/lessonView";
import { VALID_EXERCISES as E } from "@/lib/lesson/fixtures";
import { FillBlankCard } from "./FillBlankCard";
import { DictationCard } from "./DictationCard";
import { ErrorCorrectCard } from "./ErrorCorrectCard";
import { TranslationCard, WritingCard } from "./FreeTextCard";

afterEach(() => vi.unstubAllGlobals());
const v = <T,>(id: string, c: unknown) => toExerciseView(id, c as never) as T;

describe("FillBlankCard", () => {
  it("shows the root word and emits {text: [...]} once a gap is filled", () => {
    const onChange = vi.fn();
    render(<FillBlankCard view={v<ViewOf<"open_cloze">>("e1", E.FILL_BLANK)} disabled={false} result={null} onChange={onChange} />);
    const input = screen.getByRole("textbox", { name: /gap 1/i });
    expect(screen.getByText(/\(BEAUTY\)/)).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "   " } });
    expect(onChange).toHaveBeenLastCalledWith(null);
    fireEvent.change(input, { target: { value: "beautiful" } });
    expect(onChange).toHaveBeenLastCalledWith({ text: ["beautiful"] });
  });
});

function fakePlayer(mode: VoiceMode = "kokoro") {
  const listeners = new Set<(m: VoiceMode) => void>();
  const raw = {
    mode,
    muted: false,
    enqueue: vi.fn(),
    speakAll: vi.fn(),
    stop: vi.fn(),
    setMuted: vi.fn(),
    onModeChange: (cb: (m: VoiceMode) => void) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    onSpeakingChange: () => () => {},
  };
  return {
    player: raw as unknown as TtsPlayer,
    setMode: (m: VoiceMode) => {
      raw.mode = m;
      listeners.forEach((cb) => cb(m));
    },
  };
}

describe("DictationCard", () => {
  const dictation = () => v<ViewOf<"dictation">>("e1", E.DICTATION);

  it("plays the sentence through the player, replays it, and emits {text}", () => {
    const { player } = fakePlayer();
    const onChange = vi.fn();
    render(<DictationCard view={dictation()} disabled={false} result={null} onChange={onChange} player={player} />);
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(player.speakAll).toHaveBeenCalledTimes(1);
    expect(player.speakAll).toHaveBeenLastCalledWith("I'd like a coffee, please.");
    expect(screen.queryByText("I'd like a coffee, please.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Play again" }));
    expect(player.speakAll).toHaveBeenCalledTimes(2);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "I'd like a coffee" } });
    expect(onChange).toHaveBeenLastCalledWith({ text: "I'd like a coffee" });
  });

  it("says when audio is unavailable (player off) but still accepts typing", () => {
    const { player } = fakePlayer("off");
    const onChange = vi.fn();
    render(<DictationCard view={dictation()} disabled={false} result={null} onChange={onChange} player={player} />);
    expect(screen.getByText(/audio isn't available/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /play/i })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "x" } });
    expect(onChange).toHaveBeenLastCalledWith({ text: "x" });
  });

  it("switches to the unavailable message when the player goes off later", () => {
    const { player, setMode } = fakePlayer();
    render(<DictationCard view={dictation()} disabled={false} result={null} onChange={vi.fn()} player={player} />);
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
    act(() => setMode("off"));
    expect(screen.getByText(/audio isn't available/i)).toBeInTheDocument();
  });

  it("stops the audio on unmount", () => {
    const { player } = fakePlayer();
    const { unmount } = render(<DictationCard view={dictation()} disabled={false} result={null} onChange={vi.fn()} player={player} />);
    unmount();
    expect(player.stop).toHaveBeenCalled();
  });
});

describe("ErrorCorrectCard", () => {
  it("needs a picked token and a fix; the fix field starts with the token", () => {
    const onChange = vi.fn();
    render(<ErrorCorrectCard view={v<ViewOf<"error_correct">>("e1", E.ERROR_CORRECTION)} disabled={false} result={null} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "don't" }));
    const fix = screen.getByRole("textbox", { name: /correction/i });
    expect(fix).toHaveValue("don't");
    expect(document.activeElement).toBe(fix);
    expect(onChange).toHaveBeenLastCalledWith({ index: 1, fix: "don't" });
    fireEvent.change(fix, { target: { value: "doesn't" } });
    expect(onChange).toHaveBeenLastCalledWith({ index: 1, fix: "doesn't" });
    fireEvent.change(fix, { target: { value: " " } });
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(screen.getByRole("button", { name: "don't" })).toHaveAttribute("aria-pressed", "true");
  });
});

describe("TranslationCard / WritingCard", () => {
  it("translation: shows the Russian source, caps at 500 characters and emits {text}", () => {
    const onChange = vi.fn();
    render(<TranslationCard view={v<ViewOf<"translation">>("e1", E.TRANSLATION)} disabled={false} result={null} onChange={onChange} />);
    expect(screen.getByText((E.TRANSLATION as { source: string }).source)).toBeInTheDocument();
    const box = screen.getByRole("textbox");
    expect(box).toHaveAttribute("maxLength", "500");
    fireEvent.change(box, { target: { value: "I finished it." } });
    expect(onChange).toHaveBeenLastCalledWith({ text: "I finished it." });
    expect(screen.getByText("14 / 500")).toBeInTheDocument();
  });

  it("writing: counts words against the minimum", () => {
    const onChange = vi.fn();
    render(<WritingCard view={v<ViewOf<"open_writing">>("e1", E.OPEN_WRITING)} disabled={false} result={null} onChange={onChange} />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "one two  three" } });
    expect(screen.getByText("3 / 60 words")).toBeInTheDocument();
    expect(onChange).toHaveBeenLastCalledWith({ text: "one two  three" });
  });

  it("writing: says in text (not colour alone) when the minimum is reached", () => {
    render(<WritingCard view={v<ViewOf<"open_writing">>("e1", E.OPEN_WRITING)} disabled={false} result={null} onChange={vi.fn()} />);
    const box = screen.getByRole("textbox");
    fireEvent.change(box, { target: { value: "word ".repeat(59) } });
    expect(screen.queryByText(/minimum reached/i)).not.toBeInTheDocument();
    fireEvent.change(box, { target: { value: "word ".repeat(60) } });
    expect(screen.getByText(/minimum reached/i)).toBeInTheDocument();
  });

  it("Enter adds a newline, Ctrl+Enter submits", () => {
    const onSubmit = vi.fn();
    render(<WritingCard view={v<ViewOf<"open_writing">>("e1", E.OPEN_WRITING)} disabled={false} result={null} onChange={vi.fn()} onSubmit={onSubmit} />);
    const box = screen.getByRole("textbox");
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(box, { key: "Enter", metaKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });
});
