// Browser speech-input adapter over the Web Speech API. Browser-only module: no server imports.

export const SILENCE_MS = 2000;

export type SttError = "blocked" | "network" | "failed";

export interface SpeechHandlers {
  onInterim(text: string): void;
  onFinal(text: string): void;
  onEnd(reason: "silence" | "user" | "service"): void;
  onError(kind: SttError): void;
}

export interface SpeechInput {
  readonly supported: boolean;
  start(h: SpeechHandlers): void;
  stop(): void;
}

type SttWindow = Pick<Window, "setTimeout" | "clearTimeout"> & {
  SpeechRecognition?: unknown;
  webkitSpeechRecognition?: unknown;
};

interface RecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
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
  const supported = !!win && typeof Ctor === "function";

  let active: { rec: RecognitionLike; finish: () => void; requestStop: (r: "user") => void } | null =
    null;

  return {
    supported,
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

      let finals = "";
      let reason: "silence" | "user" | "service" = "service";
      let timer: ReturnType<SttWindow["setTimeout"]> | null = null;
      let done = false;

      const clearTimer = () => {
        if (timer !== null) {
          win.clearTimeout(timer);
          timer = null;
        }
      };
      const armTimer = () => {
        clearTimer();
        timer = win.setTimeout(() => {
          timer = null;
          reason = "silence";
          rec.stop();
        }, SILENCE_MS);
      };
      const finish = () => {
        if (done) return;
        done = true;
        clearTimer();
        if (active?.rec === rec) active = null;
        h.onFinal(finals);
        h.onEnd(reason);
      };

      rec.onresult = (e) => {
        let interim = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i];
          const t = r[0]?.transcript ?? "";
          if (r.isFinal) finals = join(finals, t);
          else interim = join(interim, t);
        }
        h.onInterim(join(finals, interim));
        armTimer();
      };
      rec.onerror = (e) => {
        const kind = mapError(e?.error);
        if (kind) h.onError(kind);
      };
      rec.onend = finish;

      active = {
        rec,
        finish,
        requestStop: (r) => {
          if (reason === "service") reason = r;
          rec.stop();
        },
      };
      armTimer();
      try {
        rec.start();
      } catch {
        h.onError("failed");
        finish();
      }
    },
    stop() {
      if (!active) return;
      active.requestStop("user");
    },
  };
}
