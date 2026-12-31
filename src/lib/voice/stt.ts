// Browser speech-input adapter over the Web Speech API. Browser-only module: no server imports.

// The mic waits while the learner thinks: no silence auto-stop. Only a safety stop after this long
// without any result, measured since start or since the last result (reason "idle").
export const NO_SPEECH_MS = 30000;
// After stop()/error, how long to wait for the recognition "end" event before finishing ourselves.
export const GRACE_MS = 1000;
// Chrome ends continuous sessions on its own; they are restarted transparently, but after this many
// consecutive restarts without any result in between the session finishes with "service".
export const MAX_EMPTY_RESTARTS = 3;

export type SttError = "blocked" | "network" | "failed";

/** user = the learner stopped it; idle = no-speech safety stop; service = Chrome kept ending it; error = onError came first. */
export type SttEndReason = "user" | "idle" | "service" | "error";

export interface SpeechHandlers {
  onInterim(text: string): void;
  /** Recorded input only: the mic is off and the text is on its way. */
  onTranscribing?(reason: SttEndReason): void;
  /** Exactly once per start(), with every final recognised across transparent restarts, right before onEnd. */
  onFinal(text: string): void;
  onEnd(reason: SttEndReason): void;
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
  /** Like stop(), but the words are not wanted: recorded audio is dropped, not transcribed. */
  cancel?(): void;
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

  let active: { stop(): void; stopping(): boolean; finishNow(): void } | null = null;

  return {
    supported,
    unsupportedReason,
    start(h) {
      if (!supported || !win || !Ctor) {
        h.onError("failed");
        return;
      }
      if (active) {
        if (!active.stopping()) return;
        active.finishNow(); // stopped but still waiting for its end event: it must not swallow this start
      }

      const Recognition = Ctor;
      // One learner session (start() .. onEnd) may span several recognitions: Chrome ends continuous
      // recognition on its own and we restart it transparently.
      let rec: RecognitionLike | null = null;
      let committed = ""; // finals of the previous recognitions in this learner session
      let finalsByIndex: string[] = []; // finals of the current recognition (keys restart at 0)
      let reason: SttEndReason = "service";
      let stopping = false; // user/idle stop or an error: the next end finishes instead of restarting
      let done = false;
      let emptyRestarts = 0; // consecutive restarts without any result in between
      // Per recognition: Chrome reported no-speech (its own pause timeout, possibly shorter than ours),
      // and the trailing interim text that no final has replaced yet.
      let noSpeechEnd = false;
      let lastInterim = "";
      let idleTimer: ReturnType<SttWindow["setTimeout"]> | null = null;
      let graceTimer: ReturnType<SttWindow["setTimeout"]> | null = null;

      const finalsText = () => {
        let text = committed;
        for (const t of finalsByIndex) if (t) text = join(text, t);
        return text;
      };
      const detach = (r: RecognitionLike) => {
        r.onresult = null;
        r.onerror = null;
        r.onend = null;
      };
      const clearIdle = () => {
        if (idleTimer !== null) {
          win.clearTimeout(idleTimer);
          idleTimer = null;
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
        clearIdle();
        clearGrace();
        if (rec) detach(rec);
        active = null;
        // A trailing interim no final replaced is still the learner's words: commit it once
        // (lastInterim is reset by every result event that finalises it, and by each restart).
        h.onFinal(join(finalsText(), lastInterim));
        h.onEnd(reason);
      };
      const fail = (kind: SttError) => {
        if (!stopping) reason = "error"; // the first stop reason wins
        stopping = true;
        clearIdle();
        h.onError(kind);
      };
      // The current recognition ended (onend, or the grace timer gave up waiting for it).
      const handleEnd = () => {
        if (done) return;
        clearGrace();
        if (stopping) {
          finish();
          return;
        }
        // A no-speech end is a thinking pause, bounded by the idle timer: it never uses up the budget.
        if (!noSpeechEnd) {
          if (emptyRestarts >= MAX_EMPTY_RESTARTS) {
            reason = "service";
            finish();
            return;
          }
          emptyRestarts++;
        }
        // Words still interim when Chrome ended the recognition would otherwise be lost.
        committed = join(finalsText(), lastInterim);
        finalsByIndex = [];
        if (rec) detach(rec);
        spawn();
      };
      const abortCurrent = () => {
        const r = rec;
        if (!r) return;
        detach(r); // a synchronous onend from abort() must not end/restart twice
        try {
          r.abort?.();
        } catch {
          /* ignore */
        }
      };
      const armGrace = () => {
        if (graceTimer !== null) return;
        graceTimer = win.setTimeout(() => {
          graceTimer = null;
          abortCurrent();
          handleEnd();
        }, GRACE_MS);
      };
      const beginStop = (r: "user" | "idle") => {
        if (done || stopping) return;
        stopping = true;
        reason = r;
        clearIdle();
        try {
          rec?.stop();
        } catch {
          /* the grace timer finishes the session */
        }
        armGrace();
      };
      // Safety stop: NO_SPEECH_MS since start or since the last result, across restarts.
      const armIdle = () => {
        if (done || stopping) return;
        clearIdle();
        idleTimer = win.setTimeout(() => {
          idleTimer = null;
          beginStop("idle");
        }, NO_SPEECH_MS);
      };

      function spawn() {
        const r = new Recognition();
        rec = r;
        r.lang = "en-US";
        r.interimResults = true;
        r.continuous = true;
        noSpeechEnd = false;
        lastInterim = "";

        r.onresult = (e) => {
          if (done || rec !== r) return;
          emptyRestarts = 0;
          noSpeechEnd = false;
          // speech came after all: a pending grace abort (from a no-speech error) is cancelled
          if (!stopping) clearGrace();
          let interim = "";
          for (let i = e.resultIndex; i < e.results.length; i++) {
            const res = e.results[i];
            const t = res[0]?.transcript ?? "";
            if (res.isFinal) finalsByIndex[i] = t;
            else interim = join(interim, t);
          }
          lastInterim = interim;
          h.onInterim(join(finalsText(), interim));
          armIdle();
        };
        r.onerror = (e) => {
          if (done || rec !== r) return;
          // no-speech is not an error: the end that follows restarts the recognition
          if (e?.error === "no-speech") noSpeechEnd = true;
          const kind = mapError(e?.error);
          if (kind) fail(kind);
          armGrace();
        };
        r.onend = () => {
          if (rec === r) handleEnd();
        };
        try {
          r.start();
        } catch {
          fail("failed");
          finish();
        }
      }

      active = {
        stop: () => beginStop("user"),
        stopping: () => stopping,
        finishNow: () => {
          abortCurrent();
          finish();
        },
      };
      armIdle();
      spawn();
    },
    stop() {
      active?.stop();
    },
  };
}
