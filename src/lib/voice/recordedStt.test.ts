// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRecordedSpeechInput, type Recording } from "./recordedStt";

const LOUD = new Float32Array(16000).fill(0.2);
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
}
const recording = (samples = LOUD) => ({ stop: vi.fn(async () => samples), cancel: vi.fn() }) satisfies Recording;
function handlers() {
  const log: string[] = [];
  return {
    log,
    onInterim: (t: string) => void log.push(`interim:${t}`),
    onTranscribing: (r: string) => void log.push(r === "user" ? "transcribing" : `transcribing:${r}`),
    onFinal: (t: string) => void log.push(`final:${t}`),
    onEnd: (r: string) => void log.push(`end:${r}`),
    onError: (k: string) => void log.push(`error:${k}`),
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("createRecordedSpeechInput", () => {
  it("records until stop, then gives the transcript once", async () => {
    const rec = recording();
    const post = vi.fn(async (_wav: ArrayBuffer) => " I go home ");
    const s = createRecordedSpeechInput({ record: async () => rec, post });
    const h = handlers();
    s.start(h);
    await flush();
    s.start(handlers()); // already recording: ignored
    s.stop();
    s.stop();
    await flush();
    expect(h.log).toEqual(["transcribing", "final:I go home", "end:user"]);
    expect(rec.stop).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0].byteLength).toBe(44 + 2 * LOUD.length);
  });

  it("never sends silence", async () => {
    const post = vi.fn();
    const s = createRecordedSpeechInput({ record: async () => recording(new Float32Array(16000)), post });
    const h = handlers();
    s.start(h);
    await flush();
    s.stop();
    await flush();
    expect(post).not.toHaveBeenCalled();
    expect(h.log).toEqual(["transcribing", "final:", "end:user"]);
  });

  it.each([["NotAllowedError", "blocked"], ["NotFoundError", "failed"]])("%s -> %s", async (name, kind) => {
    const s = createRecordedSpeechInput({ record: () => Promise.reject(Object.assign(new Error("x"), { name })), post: vi.fn() });
    const h = handlers();
    s.start(h);
    await flush();
    expect(h.log).toEqual([`error:${kind}`, "final:", "end:error"]);
  });

  it("a failed transcription is an error, and the next start works", async () => {
    const post = vi.fn().mockRejectedValueOnce(new Error("503")).mockResolvedValueOnce("Hello");
    const s = createRecordedSpeechInput({ record: async () => recording(), post });
    for (const want of [["transcribing", "error:failed", "final:", "end:error"], ["transcribing", "final:Hello", "end:user"]]) {
      const h = handlers();
      s.start(h);
      await flush();
      s.stop();
      await flush();
      expect(h.log).toEqual(want);
    }
  });

  it("stops and transcribes at the time limit", async () => {
    const s = createRecordedSpeechInput({ record: async () => recording(), post: async () => "Long story", maxMs: 1000 });
    const h = handlers();
    s.start(h);
    await flush();
    vi.advanceTimersByTime(1000);
    await flush();
    expect(h.log).toEqual(["transcribing:idle", "final:Long story", "end:idle"]);
  });

  it("stop before the mic opened releases it when it arrives", async () => {
    const d = deferred<Recording>();
    const rec = recording();
    const s = createRecordedSpeechInput({ record: () => d.promise, post: vi.fn() });
    const h = handlers();
    s.start(h);
    s.stop();
    d.resolve(rec);
    await flush();
    expect(rec.cancel).toHaveBeenCalledTimes(1);
    expect(h.log).toEqual(["final:", "end:user"]);
  });

  it("a start during the transcription drops the old result", async () => {
    const d = deferred<string>();
    const post = vi.fn().mockReturnValueOnce(d.promise).mockResolvedValueOnce("Second");
    const s = createRecordedSpeechInput({ record: async () => recording(), post });
    const first = handlers();
    s.start(first);
    await flush();
    s.stop();
    await flush();
    const second = handlers();
    s.start(second);
    d.resolve("First");
    await flush();
    s.stop();
    await flush();
    expect(first.log).toEqual(["transcribing", "final:", "end:user"]);
    expect(second.log).toEqual(["transcribing", "final:Second", "end:user"]);
  });

  it("cancel while recording sends nothing; cancel while transcribing aborts the request", async () => {
    const rec = recording();
    const post = vi.fn((_wav: ArrayBuffer, _signal: AbortSignal) => new Promise<string>(() => {}));
    const s = createRecordedSpeechInput({ record: async () => rec, post });
    const h = handlers();
    s.start(h);
    await flush();
    s.cancel!();
    await flush();
    expect(rec.cancel).toHaveBeenCalledTimes(1);
    expect(post).not.toHaveBeenCalled();
    expect(h.log).toEqual(["final:", "end:user"]);

    s.start(handlers());
    await flush();
    s.stop();
    await flush();
    s.cancel!();
    expect(post.mock.calls[0][1].aborted).toBe(true);
  });

  it("is unsupported without the browser APIs, and on an insecure page", () => {
    expect(createRecordedSpeechInput({}, undefined)).toMatchObject({ supported: false, unsupportedReason: "missing" });
    expect(createRecordedSpeechInput({}, { isSecureContext: false })).toMatchObject({ supported: false, unsupportedReason: "insecure" });
  });
});
