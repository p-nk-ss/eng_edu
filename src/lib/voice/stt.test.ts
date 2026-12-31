import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GRACE_MS, MAX_EMPTY_RESTARTS, NO_SPEECH_MS, createWebSpeechInput, type SpeechHandlers } from "./stt";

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
    input.stop();
    rec().end();
    expect(h.onFinal).toHaveBeenCalledTimes(1);
    expect(h.onFinal).toHaveBeenCalledWith("hello there how are you");
    expect(h.onEnd).toHaveBeenCalledWith("user");
    expect(h.onEnd).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a 10 s pause after a result keeps listening", () => {
    const { input, h, rec } = setup();
    input.start(h);
    rec().result([{ t: "well", final: true }]);
    vi.advanceTimersByTime(10_000);
    expect(rec().stopped).toBe(0);
    expect(h.onEnd).not.toHaveBeenCalled();
    input.stop();
    rec().end();
    expect(h.onEnd).toHaveBeenCalledWith("user");
    expect(h.onFinal).toHaveBeenCalledWith("well");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("30 s with no result since the last one stops with idle and keeps finals", () => {
    const { input, h, rec } = setup();
    input.start(h);
    vi.advanceTimersByTime(NO_SPEECH_MS - 1);
    rec().result([{ t: "I think", final: true }]); // resets the window
    vi.advanceTimersByTime(NO_SPEECH_MS - 1);
    expect(rec().stopped).toBe(0);
    vi.advanceTimersByTime(1);
    expect(rec().stopped).toBe(1);
    rec().end();
    expect(FakeRecognition.instances).toHaveLength(1); // no restart after an idle stop
    expect(h.onFinal).toHaveBeenCalledTimes(1);
    expect(h.onFinal).toHaveBeenCalledWith("I think");
    expect(h.onEnd).toHaveBeenCalledTimes(1);
    expect(h.onEnd).toHaveBeenCalledWith("idle");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("30 s with no speech at all since start stops with idle and an empty final", () => {
    const { input, h, rec } = setup();
    input.start(h);
    vi.advanceTimersByTime(NO_SPEECH_MS - 1);
    expect(rec().stopped).toBe(0);
    vi.advanceTimersByTime(1);
    expect(rec().stopped).toBe(1);
    rec().end();
    expect(h.onEnd).toHaveBeenCalledWith("idle");
    expect(h.onFinal).toHaveBeenCalledWith("");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("user stop ends with reason user, does not restart and clears timers", () => {
    const { input, h, rec } = setup();
    input.start(h);
    rec().result([{ t: "bye", final: true }]);
    input.stop();
    rec().end();
    expect(FakeRecognition.instances).toHaveLength(1);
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
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a start while the previous session is still closing finishes it and listens again", () => {
    const { input, h: first } = setup();
    const second = { onInterim: vi.fn(), onFinal: vi.fn(), onEnd: vi.fn(), onError: vi.fn() } satisfies SpeechHandlers;
    input.start(first);
    const old = FakeRecognition.instances[0];
    old.result([{ t: "old words", final: true }]);
    input.stop(); // no end event yet
    input.start(second);

    expect(old.aborted).toBe(1);
    expect(first.onFinal).toHaveBeenCalledTimes(1);
    expect(first.onFinal).toHaveBeenCalledWith("old words");
    expect(first.onEnd).toHaveBeenCalledTimes(1);
    expect(first.onEnd).toHaveBeenCalledWith("user");
    expect(FakeRecognition.instances).toHaveLength(2);
    expect(FakeRecognition.instances[1].started).toBe(1);

    old.end(); // the late end of the old recognition changes nothing
    vi.advanceTimersByTime(GRACE_MS);
    FakeRecognition.instances[1].result([{ t: "new words", final: false }]);
    expect(second.onInterim).toHaveBeenCalledWith("new words");
    expect(second.onEnd).not.toHaveBeenCalled();
    expect(first.onInterim).not.toHaveBeenCalledWith("new words");
    expect(first.onEnd).toHaveBeenCalledTimes(1);
  });

  it("creates a fresh recognition for each session", () => {
    const { input, h, rec } = setup();
    input.start(h);
    input.stop();
    rec().end();
    input.start(h);
    expect(FakeRecognition.instances).toHaveLength(2);
    expect(rec().started).toBe(1);
    input.stop();
    rec().end();
    expect(vi.getTimerCount()).toBe(0);
  });

  describe("transparent restarts", () => {
    it("Chrome ending the session restarts a fresh recognition; finals from both sessions joined once", () => {
      const { input, h, rec } = setup();
      input.start(h);
      const first = rec();
      first.result([{ t: "hello there", final: true }]);
      first.end();
      expect(FakeRecognition.instances).toHaveLength(2);
      const second = rec();
      expect(second).not.toBe(first);
      expect(second.started).toBe(1);
      expect(second.lang).toBe("en-US");
      expect(second.continuous).toBe(true);
      expect(second.interimResults).toBe(true);
      expect(first.onresult).toBeNull();
      expect(first.onerror).toBeNull();
      expect(first.onend).toBeNull();
      expect(h.onEnd).not.toHaveBeenCalled();
      expect(h.onFinal).not.toHaveBeenCalled();
      // index keys restart at 0 in the new session: appended, not overwritten
      second.result([{ t: "how are", final: false }]);
      expect(h.onInterim).toHaveBeenLastCalledWith("hello there how are");
      second.result([{ t: "how are you", final: true }]);
      expect(h.onInterim).toHaveBeenLastCalledWith("hello there how are you");
      input.stop();
      expect(second.stopped).toBe(1);
      second.end();
      expect(FakeRecognition.instances).toHaveLength(2);
      expect(h.onFinal).toHaveBeenCalledTimes(1);
      expect(h.onFinal).toHaveBeenCalledWith("hello there how are you");
      expect(h.onEnd).toHaveBeenCalledTimes(1);
      expect(h.onEnd).toHaveBeenCalledWith("user");
      expect(vi.getTimerCount()).toBe(0);
    });

    it("the idle window spans restarts (measured since start or the last result)", () => {
      const { input, h, rec } = setup();
      input.start(h);
      vi.advanceTimersByTime(20_000);
      rec().end(); // restart, no result
      vi.advanceTimersByTime(NO_SPEECH_MS - 20_000 - 1);
      expect(rec().stopped).toBe(0);
      vi.advanceTimersByTime(1);
      expect(rec().stopped).toBe(1);
      rec().end();
      expect(FakeRecognition.instances).toHaveLength(2);
      expect(h.onEnd).toHaveBeenCalledWith("idle");
      expect(vi.getTimerCount()).toBe(0);
    });

    it(`${MAX_EMPTY_RESTARTS} consecutive empty restarts then another end finishes with service`, () => {
      const { input, h, rec } = setup();
      input.start(h);
      rec().result([{ t: "hi", final: true }]);
      for (let i = 0; i < MAX_EMPTY_RESTARTS; i++) rec().end();
      expect(FakeRecognition.instances).toHaveLength(1 + MAX_EMPTY_RESTARTS);
      expect(h.onEnd).not.toHaveBeenCalled();
      rec().end();
      expect(FakeRecognition.instances).toHaveLength(1 + MAX_EMPTY_RESTARTS);
      expect(h.onFinal).toHaveBeenCalledTimes(1);
      expect(h.onFinal).toHaveBeenCalledWith("hi");
      expect(h.onEnd).toHaveBeenCalledTimes(1);
      expect(h.onEnd).toHaveBeenCalledWith("service");
      expect(vi.getTimerCount()).toBe(0);
    });

    it("a result resets the empty-restart counter", () => {
      const { input, h, rec } = setup();
      input.start(h);
      rec().end();
      rec().end();
      rec().result([{ t: "one", final: true }]);
      rec().end();
      rec().end();
      rec().end();
      expect(h.onEnd).not.toHaveBeenCalled();
      expect(FakeRecognition.instances).toHaveLength(6);
      input.stop();
      rec().end();
      expect(h.onEnd).toHaveBeenCalledWith("user");
      expect(h.onFinal).toHaveBeenCalledWith("one");
      expect(vi.getTimerCount()).toBe(0);
    });

    it("Chrome no-speech is not an error: the session restarts", () => {
      const { input, h, rec } = setup();
      input.start(h);
      rec().error("no-speech");
      rec().end();
      expect(h.onError).not.toHaveBeenCalled();
      expect(FakeRecognition.instances).toHaveLength(2);
      expect(h.onEnd).not.toHaveBeenCalled();
      input.stop();
      rec().end();
      expect(h.onFinal).toHaveBeenCalledWith("");
      expect(h.onEnd).toHaveBeenCalledWith("user");
      expect(vi.getTimerCount()).toBe(0);
    });

    it("no-speech without onend restarts after the grace period", () => {
      const { input, h, rec } = setup();
      input.start(h);
      const first = rec();
      first.error("no-speech");
      vi.advanceTimersByTime(GRACE_MS);
      expect(first.aborted).toBe(1);
      expect(FakeRecognition.instances).toHaveLength(2);
      expect(h.onEnd).not.toHaveBeenCalled();
      input.stop();
      rec().end();
      expect(h.onEnd).toHaveBeenCalledWith("user");
      expect(vi.getTimerCount()).toBe(0);
    });

    it("no-speech ends do not use up the empty-restart budget; the idle window bounds them", () => {
      const { input, h, rec } = setup();
      input.start(h);
      for (let i = 0; i < 5; i++) {
        vi.advanceTimersByTime(5000);
        rec().error("no-speech");
        rec().end();
      }
      expect(FakeRecognition.instances).toHaveLength(6);
      vi.advanceTimersByTime(29_000 - 25_000);
      expect(h.onEnd).not.toHaveBeenCalled();
      expect(rec().stopped).toBe(0);
      vi.advanceTimersByTime(1000);
      expect(rec().stopped).toBe(1);
      rec().end();
      expect(h.onError).not.toHaveBeenCalled();
      expect(h.onEnd).toHaveBeenCalledTimes(1);
      expect(h.onEnd).toHaveBeenCalledWith("idle");
      expect(vi.getTimerCount()).toBe(0);
    });

    it("interim words survive a restart and are kept once", () => {
      const { input, h, rec } = setup();
      input.start(h);
      rec().result([{ t: "I think that", final: false }]);
      rec().end();
      expect(FakeRecognition.instances).toHaveLength(2);
      rec().result([{ t: "it is fine", final: false }]);
      expect(h.onInterim).toHaveBeenLastCalledWith("I think that it is fine");
      rec().result([{ t: "it is fine", final: true }]);
      input.stop();
      rec().end();
      expect(h.onFinal).toHaveBeenCalledTimes(1);
      expect(h.onFinal).toHaveBeenCalledWith("I think that it is fine");
      expect(vi.getTimerCount()).toBe(0);
    });

    it("an interim later finalised in the same recognition is not duplicated on restart", () => {
      const { input, h, rec } = setup();
      input.start(h);
      rec().result([{ t: "I think that", final: false }]);
      rec().result([{ t: "I think that", final: true }]);
      rec().end();
      input.stop();
      rec().end();
      expect(h.onFinal).toHaveBeenCalledWith("I think that");
      expect(vi.getTimerCount()).toBe(0);
    });

    it("a result after a no-speech error on the same recognition cancels the grace abort", () => {
      const { input, h, rec } = setup();
      input.start(h);
      rec().error("no-speech");
      vi.advanceTimersByTime(GRACE_MS - 1);
      rec().result([{ t: "hi", final: true }]);
      vi.advanceTimersByTime(GRACE_MS);
      expect(rec().aborted).toBe(0);
      expect(FakeRecognition.instances).toHaveLength(1);
      expect(h.onEnd).not.toHaveBeenCalled();
      input.stop();
      rec().end();
      expect(h.onFinal).toHaveBeenCalledWith("hi");
      expect(h.onEnd).toHaveBeenCalledWith("user");
      expect(vi.getTimerCount()).toBe(0);
    });

    it("a restart whose start() throws reports failed and ends with error, keeping finals", () => {
      const { input, h, rec } = setup();
      input.start(h);
      rec().result([{ t: "kept", final: true }]);
      const orig = FakeRecognition.prototype.start;
      FakeRecognition.prototype.start = () => {
        throw new Error("boom");
      };
      try {
        rec().end();
      } finally {
        FakeRecognition.prototype.start = orig;
      }
      expect(h.onError).toHaveBeenCalledWith("failed");
      expect(h.onFinal).toHaveBeenCalledTimes(1);
      expect(h.onFinal).toHaveBeenCalledWith("kept");
      expect(h.onEnd).toHaveBeenCalledTimes(1);
      expect(h.onEnd).toHaveBeenCalledWith("error");
      expect(vi.getTimerCount()).toBe(0);
      input.start(h); // a new learner session can start
      expect(rec().started).toBe(1);
      input.stop();
      rec().end();
    });
  });

  it.each([
    ["not-allowed", "blocked"],
    ["service-not-allowed", "blocked"],
    ["network", "network"],
    ["audio-capture", "failed"],
  ])("maps error %s to %s, then finishes once with error and no restart", (code, kind) => {
    const { input, h, rec } = setup();
    input.start(h);
    rec().result([{ t: "so far", final: true }]);
    rec().error(code);
    rec().end();
    expect(FakeRecognition.instances).toHaveLength(1);
    expect(h.onError).toHaveBeenCalledTimes(1);
    expect(h.onError).toHaveBeenCalledWith(kind);
    expect(h.onFinal).toHaveBeenCalledTimes(1);
    expect(h.onFinal).toHaveBeenCalledWith("so far");
    expect(h.onEnd).toHaveBeenCalledWith("error");
    expect(h.onEnd).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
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

  it("start() throwing reports failed, finishes with error, and allows a new start", () => {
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
    expect(h.onEnd).toHaveBeenCalledWith("error");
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
      expect(FakeRecognition.instances).toHaveLength(1);
      expect(h.onFinal).toHaveBeenCalledTimes(1);
      expect(h.onFinal).toHaveBeenCalledWith("bye");
      expect(h.onEnd).toHaveBeenCalledTimes(1);
      expect(h.onEnd).toHaveBeenCalledWith("user");
      expect(vi.getTimerCount()).toBe(0);
      input.start(h);
      expect(FakeRecognition.instances).toHaveLength(2);
    });

    it("idle stop without onend finishes after the grace period", () => {
      const { input, h } = setup();
      input.start(h);
      vi.advanceTimersByTime(NO_SPEECH_MS + GRACE_MS);
      expect(h.onEnd).toHaveBeenCalledTimes(1);
      expect(h.onEnd).toHaveBeenCalledWith("idle");
      expect(FakeRecognition.instances).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("error without onend finishes after the grace period", () => {
      const { input, h, rec } = setup();
      input.start(h);
      rec().error("network");
      vi.advanceTimersByTime(GRACE_MS);
      expect(h.onError).toHaveBeenCalledTimes(1);
      expect(h.onFinal).toHaveBeenCalledTimes(1);
      expect(h.onEnd).toHaveBeenCalledWith("error");
      expect(FakeRecognition.instances).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("late result or error after finish is ignored and leaves no timer", () => {
      const { input, h, rec } = setup();
      input.start(h);
      const r = rec();
      const onresult = r.onresult;
      const onerror = r.onerror;
      input.stop();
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

    it("first stop reason wins: user stays user past the idle deadline", () => {
      const { input, h, rec } = setup();
      input.start(h);
      vi.advanceTimersByTime(NO_SPEECH_MS - 1);
      input.stop();
      vi.advanceTimersByTime(1);
      expect(rec().stopped).toBe(1);
      rec().end();
      expect(h.onEnd).toHaveBeenCalledWith("user");
      expect(vi.getTimerCount()).toBe(0);
    });

    it("idle then user stop keeps idle", () => {
      const { input, h, rec } = setup();
      input.start(h);
      vi.advanceTimersByTime(NO_SPEECH_MS);
      input.stop();
      rec().end();
      expect(h.onEnd).toHaveBeenCalledWith("idle");
      expect(rec().stopped).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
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
      input.stop();
      rec().end();
      expect(h.onFinal).toHaveBeenCalledWith("hello there friend");
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each([
      ["user", (r: FakeRecognition, input: { stop(): void }) => { input.stop(); r.end(); }],
      ["idle", (r: FakeRecognition) => { vi.advanceTimersByTime(NO_SPEECH_MS); r.end(); }],
      ["error", (r: FakeRecognition) => { r.error("network"); r.end(); }],
    ] as const)("a trailing unfinalised interim is committed into the final on a %s end", (reason, end) => {
      const { input, h, rec } = setup();
      input.start(h);
      rec().result([{ t: "hello there", final: true }]);
      rec().result(
        [
          { t: "hello there", final: true },
          { t: "my friend", final: false },
        ],
        1,
      );
      end(rec(), input);
      expect(h.onFinal).toHaveBeenCalledTimes(1);
      expect(h.onFinal).toHaveBeenCalledWith("hello there my friend");
      expect(h.onEnd).toHaveBeenCalledWith(reason);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("a trailing interim is committed on a service end after the restart budget", () => {
      const { input, h, rec } = setup();
      input.start(h);
      rec().result([{ t: "almost", final: false }]);
      for (let i = 0; i <= MAX_EMPTY_RESTARTS; i++) rec().end();
      expect(h.onEnd).toHaveBeenCalledWith("service");
      expect(h.onFinal).toHaveBeenCalledWith("almost");
    });

    it("an interim finalised before the end is not duplicated", () => {
      const { input, h, rec } = setup();
      input.start(h);
      rec().result([{ t: "see you", final: false }]);
      rec().result([{ t: "see you", final: true }]);
      input.stop();
      rec().end();
      expect(h.onFinal).toHaveBeenCalledWith("see you");
    });
  });
});
