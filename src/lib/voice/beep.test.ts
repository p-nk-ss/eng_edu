import { describe, expect, it, vi } from "vitest";
import { BEEP_FREQUENCY_HZ, BEEP_GAIN, BEEP_MS, playBeep } from "./beep";

function fakeAudio() {
  const log: string[] = [];
  const osc = {
    type: "",
    frequency: { value: 0 },
    connect: vi.fn(),
    start: vi.fn((t?: number) => log.push(`start@${t}`)),
    stop: vi.fn((t?: number) => log.push(`stop@${t}`)),
    onended: null as null | (() => void),
  };
  const gain = { gain: { value: 0 }, connect: vi.fn() };
  const ctx = {
    currentTime: 5,
    destination: { dest: true },
    createOscillator: vi.fn(() => osc),
    createGain: vi.fn(() => gain),
    close: vi.fn(() => {
      log.push("close");
      return Promise.resolve();
    }),
  };
  const Ctor = vi.fn(function () {
    return ctx;
  });
  return { Ctor, ctx, osc, gain, log };
}

describe("playBeep", () => {
  it("plays an 880 Hz sine for 120 ms at gain 0.05 and closes the context afterwards", () => {
    const a = fakeAudio();
    playBeep({ AudioContext: a.Ctor as never });
    expect(BEEP_FREQUENCY_HZ).toBe(880);
    expect(BEEP_MS).toBe(120);
    expect(BEEP_GAIN).toBe(0.05);
    expect(a.Ctor).toHaveBeenCalledTimes(1);
    expect(a.osc.type).toBe("sine");
    expect(a.osc.frequency.value).toBe(880);
    expect(a.gain.gain.value).toBe(0.05);
    expect(a.osc.connect).toHaveBeenCalledWith(a.gain);
    expect(a.gain.connect).toHaveBeenCalledWith(a.ctx.destination);
    expect(a.log).toEqual(["start@5", "stop@5.12"]);
    expect(a.ctx.close).not.toHaveBeenCalled();
    a.osc.onended?.();
    expect(a.ctx.close).toHaveBeenCalledTimes(1);
  });

  it("is a no-op without AudioContext", () => {
    vi.stubGlobal("AudioContext", undefined);
    vi.stubGlobal("webkitAudioContext", undefined);
    try {
      expect(() => playBeep()).not.toThrow();
      expect(() => playBeep({})).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("never throws when the audio graph fails, and still closes the context", () => {
    const a = fakeAudio();
    a.ctx.createOscillator = vi.fn(() => {
      throw new Error("no audio");
    });
    expect(() => playBeep({ AudioContext: a.Ctor as never })).not.toThrow();
    expect(a.ctx.close).toHaveBeenCalledTimes(1);
  });

  it("never throws when the constructor throws or close rejects", () => {
    const Bad = vi.fn(function () {
      throw new Error("blocked");
    });
    expect(() => playBeep({ AudioContext: Bad as never })).not.toThrow();
    const a = fakeAudio();
    a.ctx.close = vi.fn(() => Promise.reject(new Error("closed")));
    playBeep({ AudioContext: a.Ctor as never });
    expect(() => a.osc.onended?.()).not.toThrow();
  });
});
