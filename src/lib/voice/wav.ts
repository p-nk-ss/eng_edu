/** 16 kHz mono WAV helpers for the recorded speech input. */

export const WAV_HEADER_BYTES = 44;

/** Mono, 16-bit PCM. */
export function encodeWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const dataBytes = samples.length * 2;
  const buf = new ArrayBuffer(WAV_HEADER_BYTES + dataBytes);
  const view = new DataView(buf);
  const ascii = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i));
  };
  ascii(0, "RIFF");
  view.setUint32(4, buf.byteLength - 8, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, dataBytes, true);
  samples.forEach((s, i) => {
    const v = Math.max(-1, Math.min(1, s));
    view.setInt16(WAV_HEADER_BYTES + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true);
  });
  return buf;
}

const SILENCE_WINDOW = 800; // 50 ms at 16 kHz
const SPEECH_RMS = 0.01;
const MIN_LOUD_WINDOWS = 3; // a click is over in one or two

/** Fewer than three 50 ms windows are loud enough to be speech. A recogniser may invent words for such audio. */
export function isSilent(samples: Float32Array): boolean {
  let loud = 0;
  for (let from = 0; from + SILENCE_WINDOW <= samples.length; from += SILENCE_WINDOW) {
    const window = samples.subarray(from, from + SILENCE_WINDOW);
    let sum = 0;
    for (const s of window) sum += s * s;
    if (Math.sqrt(sum / window.length) >= SPEECH_RMS && ++loud >= MIN_LOUD_WINDOWS) return false;
  }
  return true;
}
