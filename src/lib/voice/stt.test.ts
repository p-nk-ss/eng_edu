import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GRACE_MS, NO_SPEECH_MS, SILENCE_MS, createWebSpeechInput, type SpeechHandlers } from "./stt";

class FakeRecognition {
  static instances: FakeRecognition[] = [];
  lang = "";
  interimResults = false;
  continuous = false;
  started = 0;
  stopped = 0;
  aborted = 0;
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
  }
  abort() {
    this.aborted++;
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

const timers = {
  setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
  clearTimeout: (id: number) => clearTimeout(id),
};

function setup() {
  const win = { ...timers, SpeechRecognition: FakeRecognition } as never;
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
    rec().result(
      [
        { t: "hi", final: true },
        { t: "again", final: true },
      ],
      1,
    );
    vi.advanceTimersByTime(SILENCE_MS - 1);
    expect(rec().stopped).toBe(0);
    vi.advanceTimersByTime(1);
    expect(rec().stopped).toBe(1);
    rec().end();
    expect(h.onEnd).toHaveBeenCalledWith("silence");
    expect(h.onFinal).toHaveBeenCalledWith("hi again");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("silence also ends a session with no speech at all, after the longer no-speech window", () => {
    const { input, h, rec } = setup();
    input.start(h);
    vi.advanceTimersByTime(NO_SPEECH_MS - 1);
    expect(rec().stopped).toBe(0);
    vi.advanceTimersByTime(1);
    expect(rec().stopped).toBe(1);
    rec().end();
    expect(h.onEnd).toHaveBeenCalledWith("silence");
    expect(h.onFinal).toHaveBeenCalledWith("");
  });

  it("no result for 3 s after start is still listening; the first result then 2 s of silence stops", () => {
    const { input, h, rec } = setup();
    input.start(h);
    vi.advanceTimersByTime(3000);
    expect(rec().stopped).toBe(0);
    expect(h.onEnd).not.toHaveBeenCalled();
    rec().result([{ t: "well", final: false }]);
    vi.advanceTimersByTime(SILENCE_MS - 1);
    expect(rec().stopped).toBe(0);
    vi.advanceTimersByTime(1);
    expect(rec().stopped).toBe(1);
    rec().end();
    expect(h.onEnd).toHaveBeenCalledWith("silence");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("user stop ends with reason user and clears timers", () => {
    const { input, h, rec } = setup();
    input.start(h);
    rec().result([{ t: "bye", final: true }]);
    input.stop();
    rec().end();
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
    FakeRecognition.instances[0].end();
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
    const input = createWebSpeechInput(timers as never);
    const onError = vi.fn();
    expect(input.supported).toBe(false);
    expect(() =>
      input.start({ onInterim: vi.fn(), onFinal: vi.fn(), onEnd: vi.fn(), onError }),
    ).not.toThrow();
    expect(onError).toHaveBeenCalledWith("failed");
  });

  it("is unsupported without any window", () => {
    vi.stubGlobal("window", undefined);
    try {
      const input = createWebSpeechInput();
      const onError = vi.fn();
      expect(input.supported).toBe(false);
      input.start({ onInterim: vi.fn(), onFinal: vi.fn(), onEnd: vi.fn(), onError });
      expect(onError).toHaveBeenCalledWith("failed");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reports the reason missing without a recognition class", () => {
    const input = createWebSpeechInput(timers as never);
    expect(input.supported).toBe(false);
    expect(input.unsupportedReason).toBe("missing");
  });

  it("is unsupported in an insecure context even with a recognition class, reason insecure", () => {
    const input = createWebSpeechInput({ ...timers, isSecureContext: false, SpeechRecognition: FakeRecognition } as never);
    expect(input.supported).toBe(false);
    expect(input.unsupportedReason).toBe("insecure");
    const onError = vi.fn();
    input.start({ onInterim: vi.fn(), onFinal: vi.fn(), onEnd: vi.fn(), onError });
    expect(onError).toHaveBeenCalledWith("failed");
    expect(FakeRecognition.instances).toHaveLength(0);
  });

  it("a secure context with a recognition class is supported, no reason", () => {
    const input = createWebSpeechInput({ ...timers, isSecureContext: true, SpeechRecognition: FakeRecognition } as never);
    expect(input.supported).toBe(true);
    expect(input.unsupportedReason).toBeUndefined();
  });

  it("supports the webkit prefix", () => {
    const input = createWebSpeechInput({
      ...timers,
      webkitSpeechRecognition: FakeRecognition,
    } as never);
    expect(input.supported).toBe(true);
  });

  it("start() throwing reports failed, finishes, and allows a new start", () => {
    const { input, h } = setup();
    const orig = FakeRecognition.prototype.start;
    FakeRecognition.prototype.start = () => {
      throw new Error("boom");
    };
    try {
      input.start(h);
    } finally {
      FakeRecognition.prototype.start = orig;
    }
    expect(h.onError).toHaveBeenCalledWith("failed");
    expect(h.onFinal).toHaveBeenCalledTimes(1);
    expect(h.onEnd).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    input.start(h);
    expect(FakeRecognition.instances).toHaveLength(2);
  });

  describe("robustness", () => {
    it("user stop without onend finishes after the grace period and allows a new start", () => {
      const { input, h, rec } = setup();
      input.start(h);
      rec().result([{ t: "bye", final: true }]);
      input.stop();
      expect(h.onEnd).not.toHaveBeenCalled();
      vi.advanceTimersByTime(GRACE_MS);
      expect(rec().aborted).toBe(1);
      expect(h.onFinal).toHaveBeenCalledTimes(1);
      expect(h.onFinal).toHaveBeenCalledWith("bye");
      expect(h.onEnd).toHaveBeenCalledTimes(1);
      expect(h.onEnd).toHaveBeenCalledWith("user");
      expect(vi.getTimerCount()).toBe(0);
      input.start(h);
      expect(FakeRecognition.instances).toHaveLength(2);
    });

    it("silence stop without onend finishes after the grace period", () => {
      const { input, h } = setup();
      input.start(h);
      vi.advanceTimersByTime(NO_SPEECH_MS + GRACE_MS);
      expect(h.onEnd).toHaveBeenCalledTimes(1);
      expect(h.onEnd).toHaveBeenCalledWith("silence");
    });

    it("error without onend finishes after the grace period", () => {
      const { input, h, rec } = setup();
      input.start(h);
      rec().error("network");
      vi.advanceTimersByTime(GRACE_MS);
      expect(h.onError).toHaveBeenCalledTimes(1);
      expect(h.onFinal).toHaveBeenCalledTimes(1);
      expect(h.onEnd).toHaveBeenCalledWith("service");
      expect(vi.getTimerCount()).toBe(0);
    });

    it("late result or error after finish is ignored and leaves no timer", () => {
      const { input, h, rec } = setup();
      input.start(h);
      const r = rec();
      const onresult = r.onresult;
      const onerror = r.onerror;
      r.end();
      expect(r.onresult).toBeNull();
      expect(r.onerror).toBeNull();
      expect(r.onend).toBeNull();
      onresult?.({
        resultIndex: 0,
        results: [Object.assign([{ transcript: "x" }], { isFinal: false })],
      });
      onerror?.({ error: "network" });
      expect(h.onInterim).not.toHaveBeenCalled();
      expect(h.onError).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("first stop reason wins: user stays user past the silence deadline", () => {
      const { input, h, rec } = setup();
      input.start(h);
      input.stop();
      vi.advanceTimersByTime(SILENCE_MS - 1);
      expect(rec().stopped).toBe(1);
      rec().end();
      expect(h.onEnd).toHaveBeenCalledWith("user");
    });

    it("silence then user stop keeps silence", () => {
      const { input, h, rec } = setup();
      input.start(h);
      vi.advanceTimersByTime(NO_SPEECH_MS);
      input.stop();
      rec().end();
      expect(h.onEnd).toHaveBeenCalledWith("silence");
      expect(rec().stopped).toBe(1);
    });

    it("a final result after stop() is included but re-arms nothing", () => {
      const { input, h, rec } = setup();
      input.start(h);
      input.stop();
      rec().result([{ t: "last words", final: true }]);
      expect(vi.getTimerCount()).toBe(1); // only the grace timer
      rec().end();
      expect(h.onFinal).toHaveBeenCalledWith("last words");
      expect(vi.getTimerCount()).toBe(0);
    });

    it("re-sent result lists do not duplicate finals", () => {
      const { input, h, rec } = setup();
      input.start(h);
      rec().result([{ t: "hello there", final: true }]);
      rec().result(
        [
          { t: "hello there", final: true },
          { t: "friend", final: false },
        ],
        0,
      );
      expect(h.onInterim).toHaveBeenLastCalledWith("hello there friend");
      rec().result(
        [
          { t: "hello there", final: true },
          { t: "friend", final: true },
        ],
        0,
      );
      rec().end();
      expect(h.onFinal).toHaveBeenCalledWith("hello there friend");
    });
  });
});
