// Speech input that records first and transcribes after stop, through the local Whisper server
// (/api/stt). Used when the browser's own service cannot work. Browser-only module.

import type { SpeechHandlers, SpeechInput, SttEndReason, SttError, SttUnsupportedReason } from "./stt";
import { encodeWav, isSilent } from "./wav";

export const MAX_RECORDING_MS = 60_000;
const SAMPLE_RATE = 16_000;
const POST_TIMEOUT_MS = 20_000; // a little more than the server's own limit

export interface Recording {
  /** Ends the recording, releases the mic, and gives 16 kHz mono samples. */
  stop(): Promise<Float32Array>;
  /** Releases the mic and drops the audio. */
  cancel(): void;
}

export interface RecordedSpeechDeps {
  record?: () => Promise<Recording>;
  post?: (wav: ArrayBuffer, signal: AbortSignal) => Promise<string>;
  maxMs?: number;
}

interface RecorderWindow {
  isSecureContext?: boolean;
  navigator?: { mediaDevices?: { getUserMedia?: unknown } };
  MediaRecorder?: unknown;
  OfflineAudioContext?: unknown;
}

async function decode(blob: Blob): Promise<Float32Array> {
  if (blob.size === 0) return new Float32Array(0);
  // decodeAudioData resamples to the rate of its context
  const audio = await new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(await blob.arrayBuffer());
  const mono = new Float32Array(audio.length);
  for (let c = 0; c < audio.numberOfChannels; c++) {
    audio.getChannelData(c).forEach((s, i) => {
      mono[i] += s / audio.numberOfChannels;
    });
  }
  return mono;
}

async function recordMic(): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const release = () => stream.getTracks().forEach((t) => t.stop());
  try {
    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => void chunks.push(e.data);
    // resolved also when the recorder ends by itself (the microphone was unplugged)
    const ended = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
    });
    recorder.start();
    const end = () => {
      if (recorder.state !== "inactive") recorder.stop();
    };
    return {
      async stop() {
        end();
        await ended;
        release();
        return decode(new Blob(chunks, { type: recorder.mimeType }));
      },
      cancel() {
        end();
        release();
      },
    };
  } catch (e) {
    release();
    throw e;
  }
}

async function postWav(wav: ArrayBuffer, signal: AbortSignal): Promise<string> {
  const res = await fetch("/api/stt", {
    method: "POST",
    headers: { "Content-Type": "audio/wav" },
    body: wav,
    signal: AbortSignal.any([signal, AbortSignal.timeout(POST_TIMEOUT_MS)]),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = ((await res.json()) as { text?: unknown }).text;
  if (typeof text !== "string") throw new Error("no transcript");
  return text;
}

const errorKind = (e: unknown): SttError =>
  ["NotAllowedError", "SecurityError"].includes((e as { name?: string } | null)?.name ?? "") ? "blocked" : "failed";

export function createRecordedSpeechInput(
  deps: RecordedSpeechDeps = {},
  win: RecorderWindow | undefined = typeof window !== "undefined" ? (window as unknown as RecorderWindow) : undefined,
): SpeechInput {
  const record = deps.record ?? recordMic;
  const post = deps.post ?? postWav;
  const insecure = win?.isSecureContext === false;
  const hasApis = !!win?.navigator?.mediaDevices?.getUserMedia && !!win.MediaRecorder && !!win.OfflineAudioContext;
  const supported = !!deps.record || (!insecure && hasApis);
  const unsupportedReason: SttUnsupportedReason | undefined = supported ? undefined : insecure ? "insecure" : "missing";

  let active: { transcribing(): boolean; end(reason: SttEndReason): void; drop(): void } | null = null;

  function begin(h: SpeechHandlers) {
    let phase: "opening" | "recording" | "transcribing" | "done" = "opening";
    let recording: Recording | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = new AbortController();

    const finish = (text: string, reason: SttEndReason) => {
      if (phase === "done") return;
      phase = "done";
      clearTimeout(timer);
      if (active === session) active = null;
      h.onFinal(text);
      h.onEnd(reason);
    };
    const fail = (kind: SttError) => {
      if (phase === "done") return;
      h.onError(kind);
      finish("", "error");
    };
    const session = {
      transcribing: () => phase === "transcribing",
      drop() {
        if (phase === "recording") recording?.cancel();
        abort.abort();
        finish("", "user"); // a mic still opening is released when it arrives
      },
      end(reason: SttEndReason) {
        if (phase === "opening") finish("", reason); // the mic is released when it arrives
        if (phase !== "recording" || !recording) return;
        phase = "transcribing";
        clearTimeout(timer);
        h.onTranscribing?.(reason);
        recording
          .stop()
          .then((samples) => (phase === "done" || isSilent(samples) ? "" : post(encodeWav(samples, SAMPLE_RATE), abort.signal)))
          .then(
            (text) => finish(text.trim(), reason),
            () => fail("failed"),
          );
      },
    };
    active = session;
    record().then(
      (r) => {
        if (phase === "done") {
          r.cancel();
          return;
        }
        recording = r;
        phase = "recording";
        timer = setTimeout(() => session.end("idle"), deps.maxMs ?? MAX_RECORDING_MS);
      },
      (e: unknown) => fail(errorKind(e)),
    );
  }

  return {
    supported,
    unsupportedReason,
    start(h) {
      if (!supported) {
        h.onError("failed");
        return;
      }
      if (active) {
        if (!active.transcribing()) return;
        active.drop();
      }
      begin(h);
    },
    stop() {
      active?.end("user");
    },
    cancel() {
      active?.drop();
    },
  };
}
