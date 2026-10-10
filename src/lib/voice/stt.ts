// Browser speech-input adapter over the Web Speech API. Browser-only module: no server imports.

// Silence after the learner has started speaking (armed on the first result, reset on each one).
export const SILENCE_MS = 2000;
// Before anything is recognised the learner gets a longer window to start talking.
export const NO_SPEECH_MS = 8000;
// After stop()/error, how long to wait for the recognition "end" event before finishing ourselves.
export const GRACE_MS = 1000;

export type SttError = "blocked" | "network" | "failed";

export interface SpeechHandlers {
  onInterim(text: string): void;
  onFinal(text: string): void;
  onEnd(reason: "silence" | "user" | "service"): void;
  onError(kind: SttError): void;
}

/** Why speech input is unsupported: not a secure context (plain http on a LAN), or no API. */
export type SttUnsupportedReason = "insecure" | "missing";

export interface SpeechInput {
  readonly supported: boolean;
  /** Set only when `supported` is false. */
  readonly unsupportedReason?: SttUnsupportedReason;
  start(h: SpeechHandlers): void;
  stop(): void;
}

type SttWindow = Pick<Window, "setTimeout" | "clearTimeout"> & {
  isSecureContext?: boolean;
  SpeechRecognition?: unknown;
  webkitSpeechRecognition?: unknown;
};

interface RecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  abort?(): void;
  onresult: ((e: RecognitionEventLike) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

interface RecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }>;
}

type RecognitionCtor = new () => RecognitionLike;

function mapError(code: string | undefined): SttError | null {
  if (code === "no-speech") return null;
  if (code === "not-allowed" || code === "service-not-allowed") return "blocked";
  if (code === "network") return "network";
  return "failed";
}

const join = (a: string, b: string) => `${a} ${b}`.replace(/\s+/g, " ").trim();

export function createWebSpeechInput(
  win: SttWindow | undefined = typeof window !== "undefined" ? (window as unknown as SttWindow) : undefined,
): SpeechInput {
  const Ctor = (win?.webkitSpeechRecognition ?? win?.SpeechRecognition) as
    | RecognitionCtor
    | undefined;
  // Web Speech needs a secure context (HTTPS or localhost); over plain http it only fails later.
  const insecure = !!win && win.isSecureContext === false;
  const supported = !!win && !insecure && typeof Ctor === "function";
  const unsupportedReason: SttUnsupportedReason | undefined = supported ? undefined : insecure ? "insecure" : "missing";

  let active: { stop: () => void } | null = null;

  return {
    supported,
    unsupportedReason,
    start(h) {
      if (!supported || !win || !Ctor) {
        h.onError("failed");
        return;
      }
      if (active) return;

      const rec = new Ctor();
      rec.lang = "en-US";
      rec.interimResults = true;
      rec.continuous = true;

      const finalsByIndex: string[] = [];
      let reason: "silence" | "user" | "service" = "service";
      let stopping = false;
      let done = false;
      let silenceTimer: ReturnType<SttWindow["setTimeout"]> | null = null;
      let graceTimer: ReturnType<SttWindow["setTimeout"]> | null = null;

      const clearSilence = () => {
        if (silenceTimer !== null) {
          win.clearTimeout(silenceTimer);
          silenceTimer = null;
        }
      };
      const clearGrace = () => {
        if (graceTimer !== null) {
          win.clearTimeout(graceTimer);
          graceTimer = null;
        }
      };
      const finish = () => {
        if (done) return;
        done = true;
        clearSilence();
        clearGrace();
        rec.onresult = null;
        rec.onerror = null;
        rec.onend = null;
        active = null;
        let text = "";
        for (const t of finalsByIndex) if (t) text = join(text, t);
        h.onFinal(text);
        h.onEnd(reason);
      };
      const armGrace = () => {
        if (graceTimer !== null) return;
        graceTimer = win.setTimeout(() => {
          graceTimer = null;
          try {
            rec.abort?.();
          } catch {
            /* ignore */
          }
          finish();
        }, GRACE_MS);
      };
      const beginStop = (r: "silence" | "user") => {
        if (done || stopping) return;
        stopping = true;
        reason = r;
        clearSilence();
        try {
          rec.stop();
        } catch {
          /* the grace timer finishes the session */
        }
        armGrace();
      };
      const armSilence = (ms: number) => {
        if (done || stopping) return;
        clearSilence();
        silenceTimer = win.setTimeout(() => {
          silenceTimer = null;
          beginStop("silence");
        }, ms);
      };

      rec.onresult = (e) => {
        if (done) return;
        let interim = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i];
          const t = r[0]?.transcript ?? "";
          if (r.isFinal) finalsByIndex[i] = t;
          else interim = join(interim, t);
        }
        let text = "";
        for (const t of finalsByIndex) if (t) text = join(text, t);
        h.onInterim(join(text, interim));
        armSilence(SILENCE_MS);
      };
      rec.onerror = (e) => {
        if (done) return;
        const kind = mapError(e?.error);
        if (kind) h.onError(kind);
        armGrace();
      };
      rec.onend = finish;

      active = { stop: () => beginStop("user") };
      armSilence(NO_SPEECH_MS); // until the first result; Chrome's own no-speech may end it sooner
      try {
        rec.start();
      } catch {
        h.onError("failed");
        finish();
      }
    },
    stop() {
      active?.stop();
    },
  };
}
