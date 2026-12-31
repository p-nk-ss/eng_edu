/** Server-side client of a local Whisper server (OpenAI-compatible). Never import from browser code. */

/** One minute of 16 kHz mono WAV is about 2 MB. */
export const MAX_STT_BYTES = 4 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export class SttUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SttUnavailableError";
  }
}

type Env = Record<string, string | undefined>;

/** WHISPER_URL without a trailing slash; null when unset or not on this machine (recordings never leave it). */
export function whisperUrl(env: Env = process.env): string | null {
  try {
    const url = new URL(env.WHISPER_URL ?? "");
    if (!/^https?:$/.test(url.protocol) || !LOOPBACK.has(url.hostname)) return null;
    return `${url.origin}${url.pathname}`.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/** The words in a WAV recording. No prompt is sent: a hint could change what the learner said. */
export async function transcribe(audio: Blob, deps: { fetch?: typeof fetch; env?: Env; timeoutMs?: number } = {}): Promise<string> {
  const base = whisperUrl(deps.env);
  if (!base) throw new SttUnavailableError("No local transcription server is configured");
  const form = new FormData();
  form.append("file", audio, "speech.wav");
  form.append("language", "en");
  form.append("response_format", "json");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const res = await (deps.fetch ?? fetch)(`${base}/v1/audio/transcriptions`, {
      method: "POST",
      body: form,
      redirect: "error",
      signal: controller.signal,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new SttUnavailableError(`Whisper returned HTTP ${res.status}`);
    }
    const text = ((await res.json()) as { text?: unknown } | null)?.text;
    if (typeof text !== "string") throw new SttUnavailableError("Whisper returned no transcript");
    return text.replace(/\[[^\]]*\]|\([^)]*\)/g, " ").replace(/\s+/g, " ").trim(); // "[BLANK_AUDIO]", "(clicking)" are notes, not speech
  } catch (e) {
    if (e instanceof SttUnavailableError) throw e;
    throw new SttUnavailableError(controller.signal.aborted ? "Whisper timed out" : "Whisper is unreachable or answered nonsense");
  } finally {
    clearTimeout(timer);
  }
}
