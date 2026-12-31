// @vitest-environment node
import { describe, expect, it } from "vitest";
import { encodeWav, isSilent } from "./wav";

describe("encodeWav", () => {
  it("writes a 16-bit mono WAV and clamps the samples", () => {
    const buf = encodeWav(new Float32Array([0, 1, -1, 2, -2]), 16000);
    const view = new DataView(buf);
    const ascii = (at: number) => String.fromCharCode(...new Uint8Array(buf, at, 4));
    expect([ascii(0), ascii(8), ascii(12), ascii(36)]).toEqual(["RIFF", "WAVE", "fmt ", "data"]);
    expect(buf.byteLength).toBe(44 + 10);
    expect(view.getUint32(4, true)).toBe(buf.byteLength - 8);
    expect([view.getUint16(20, true), view.getUint16(22, true), view.getUint32(24, true), view.getUint16(34, true)]).toEqual([1, 1, 16000, 16]);
    expect(view.getUint32(40, true)).toBe(10);
    expect([0, 1, 2, 3, 4].map((i) => view.getInt16(44 + 2 * i, true))).toEqual([0, 32767, -32768, 32767, -32768]);
  });
});

describe("isSilent", () => {
  it("nothing, zeros and faint noise are silent", () => {
    expect(isSilent(new Float32Array(0))).toBe(true);
    expect(isSilent(new Float32Array(16000))).toBe(true);
    expect(isSilent(new Float32Array(16000).fill(0.005))).toBe(true);
  });
  it("a click, or a loud last few samples, is not speech", () => {
    expect(isSilent(new Float32Array(48000).fill(0.05, 20000, 20080))).toBe(true);
    expect(isSilent(new Float32Array(16001).fill(0.9, 16000))).toBe(true);
  });
  it("one short word in a long pause is not", () => {
    expect(isSilent(new Float32Array(160000).fill(0.1, 50000, 53200))).toBe(false);
  });
});
