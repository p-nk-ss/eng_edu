// A short, soft beep via WebAudio (the mic stopped by itself). Browser-only, SSR-safe, never throws.

export const BEEP_FREQUENCY_HZ = 880;
export const BEEP_MS = 120;
export const BEEP_GAIN = 0.05;

type AudioCtor = new () => AudioContext;

function defaultCtor(): AudioCtor | undefined {
  if (typeof window === "undefined") return undefined;
  const w = window as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor };
  return w.AudioContext ?? w.webkitAudioContext;
}

export function playBeep(deps: { AudioContext?: typeof AudioContext } = {}): void {
  const Ctor = (deps.AudioContext ?? defaultCtor()) as AudioCtor | undefined;
  if (typeof Ctor !== "function") return;
  let ctx: AudioContext;
  try {
    ctx = new Ctor();
  } catch {
    return;
  }
  const close = () => {
    try {
      void ctx.close().catch(() => {});
    } catch {
      /* ignore */
    }
  };
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = BEEP_FREQUENCY_HZ;
    gain.gain.value = BEEP_GAIN;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.onended = close;
    const t = ctx.currentTime;
    osc.start(t);
    osc.stop(t + BEEP_MS / 1000);
  } catch {
    close();
  }
}
