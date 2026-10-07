import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SILENCE_MS, createWebSpeechInput, type SpeechHandlers } from "./stt";

class FakeRecognition {
  static instances: FakeRecognition[] = [];
  lang = "";
  interimResults = false;
  continuous = false;
  started = 0;
  stopped = 0;
  onresult: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onend: (() => void) | null = null;
  constructor() {
    FakeRecognition.instances.push(this);
  }
  start() {
    this.started++;
  }
  stop() {
    this.stopped++;
    this.onend?.();
  }
  // test helpers
  result(items: { t: string; final: boolean }[], resultIndex = 0) {
    const results = items.map((i) => Object.assign([{ transcript: i.t }], { isFinal: i.final }));
    this.onresult?.({ resultIndex, results });
  }
  error(code: string) {
    this.onerror?.({ error: code });
  }
  end() {
    this.onend?.();
  }
}

function setup() {
  const win = {
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
    clearTimeout: (id: number) => clearTimeout(id),
    SpeechRecognition: FakeRecognition,
  } as never;
  const input = createWebSpeechInput(win);
  const h = {
    onInterim: vi.fn(),
    onFinal: vi.fn(),
    onEnd: vi.fn(),
    onError: vi.fn(),
  } satisfies SpeechHandlers;
  const rec = () => FakeRecognition.instances[FakeRecognition.instances.length - 1];
  return { input, h, rec };
}

beforeEach(() => {
  FakeRecognition.instances = [];
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("createWebSpeechInput", () => {
  it("configures recognition", () => {
    const { input, h, rec } = setup();
    expect(input.supported).toBe(true);
    input.start(h);
    expect(rec().lang).toBe("en-US");
    expect(rec().interimResults).toBe(true);
    expect(rec().continuous).toBe(true);
    expect(rec().started).toBe(1);
  });

  it("reports interim text and the concatenated final on end", () => {
    const { input, h, rec } = setup();
    input.start(h);
    rec().result([{ t: "hello", final: false }]);
    expect(h.onInterim).toHaveBeenLastCalledWith("hello");
    rec().result([{ t: "hello there", final: true }]);
    expect(h.onInterim).toHaveBeenLastCalledWith("hello there");
    rec().result(
      [
        { t: "hello there", final: true },
        { t: "how are", final: false },
      ],
      1,
    );
    expect(h.onInterim).toHaveBeenLastCalledWith("hello there how are");
    rec().result(
      [
        { t: "hello there", final: true },
        { t: "how are you", final: true },
      ],
      1,
    );
    rec().end();
    expect(h.onFinal).toHaveBeenCalledTimes(1);
    expect(h.onFinal).toHaveBeenCalledWith("hello there how are you");
    expect(h.onEnd).toHaveBeenCalledWith("service");
    expect(h.onEnd).toHaveBeenCalledTimes(1);
  });

  it("ends with silence after 2000 ms without results; results reset the timer", () => {
    const { input, h, rec } = setup();
    input.start(h);
    rec().result([{ t: "hi", final: true }]);
    vi.advanceTimersByTime(SILENCE_MS - 1);
    expect(rec().stopped).toBe(0);
    rec().result([{ t: "hi", final: true }, { t: "again", final: true }], 1);
    vi.advanceTimersByTime(SILENCE_MS - 1);
    expect(rec().stopped).toBe(0);
    vi.advanceTimersByTime(1);
    expect(rec().stopped).toBe(1);
    expect(h.onEnd).toHaveBeenCalledWith("silence");
    expect(h.onFinal).toHaveBeenCalledWith("hi again");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("silence also ends a session with no speech at all", () => {
    const { input, h } = setup();
    input.start(h);
    vi.advanceTimersByTime(SILENCE_MS);
    expect(h.onEnd).toHaveBeenCalledWith("silence");
    expect(h.onFinal).toHaveBeenCalledWith("");
  });

  it("user stop ends with reason user and clears the timer", () => {
    const { input, h, rec } = setup();
    input.start(h);
    rec().result([{ t: "bye", final: true }]);
    input.stop();
    expect(h.onEnd).toHaveBeenCalledWith("user");
    expect(h.onFinal).toHaveBeenCalledWith("bye");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("start while listening is a no-op; stop when idle is a no-op", () => {
    const { input, h } = setup();
    input.stop();
    input.start(h);
    input.start(h);
    expect(FakeRecognition.instances).toHaveLength(1);
    input.stop();
    input.stop();
    expect(h.onEnd).toHaveBeenCalledTimes(1);
  });

  it("creates a fresh recognition for each session", () => {
    const { input, h, rec } = setup();
    input.start(h);
    rec().end();
    input.start(h);
    expect(FakeRecognition.instances).toHaveLength(2);
    expect(rec().started).toBe(1);
  });

  it.each([
    ["not-allowed", "blocked"],
    ["service-not-allowed", "blocked"],
    ["network", "network"],
    ["audio-capture", "failed"],
  ])("maps error %s to %s, then finishes once", (code, kind) => {
    const { input, h, rec } = setup();
    input.start(h);
    rec().error(code);
    rec().end();
    expect(h.onError).toHaveBeenCalledTimes(1);
    expect(h.onError).toHaveBeenCalledWith(kind);
    expect(h.onFinal).toHaveBeenCalledTimes(1);
    expect(h.onEnd).toHaveBeenCalledWith("service");
    expect(h.onEnd).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("no-speech is not an error and ends with an empty final", () => {
    const { input, h, rec } = setup();
    input.start(h);
    rec().error("no-speech");
    rec().end();
    expect(h.onError).not.toHaveBeenCalled();
    expect(h.onFinal).toHaveBeenCalledWith("");
    expect(h.onEnd).toHaveBeenCalledTimes(1);
  });

  it("is unsupported without a recognition class and start reports failed", () => {
    const input = createWebSpeechInput({
      setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
      clearTimeout: (id: number) => clearTimeout(id),
    } as never);
    const onError = vi.fn();
    expect(input.supported).toBe(false);
    expect(() =>
      input.start({ onInterim: vi.fn(), onFinal: vi.fn(), onEnd: vi.fn(), onError }),
    ).not.toThrow();
    expect(onError).toHaveBeenCalledWith("failed");
  });

  it("is unsupported without any window", () => {
    expect(createWebSpeechInput(undefined as never).supported).toBe(
      typeof window !== "undefined" &&
        !!((window as never as Record<string, unknown>).SpeechRecognition ||
          (window as never as Record<string, unknown>).webkitSpeechRecognition),
    );
  });
});
