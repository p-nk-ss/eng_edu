/** Server-side Kokoro TTS client (OpenAI-compatible /v1/audio/speech). Never import from browser code. */

export class TtsUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TtsUnavailableError";
  }
}

export interface KokoroDeps {
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Request speech for `text`. Returns the OK upstream Response (the caller streams its body).
 * The timeout covers the wait for the response headers; it is always cleared before returning.
 */
export async function synthesize(text: string, deps: KokoroDeps = {}): Promise<Response> {
  const doFetch = deps.fetch ?? fetch;
  const env = deps.env ?? process.env;
  const baseUrl = (env.KOKORO_URL || "http://localhost:8880").replace(/\/+$/, "");
  const speed = Number(env.KOKORO_SPEED);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const res = await doFetch(`${baseUrl}/v1/audio/speech`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "kokoro",
        input: text,
        voice: env.KOKORO_VOICE || "af_heart",
        response_format: "mp3",
        speed: env.KOKORO_SPEED && Number.isFinite(speed) && speed > 0 ? speed : 1,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new TtsUnavailableError(`Kokoro returned HTTP ${res.status}`);
    }
    return res;
  } catch (e) {
    if (e instanceof TtsUnavailableError) throw e;
    throw new TtsUnavailableError(controller.signal.aborted ? "Kokoro timed out" : "Kokoro is unreachable");
  } finally {
    clearTimeout(timer);
  }
}
