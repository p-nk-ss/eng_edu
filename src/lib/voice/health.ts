/** Server-side health probes for the local services. Never import from browser code. */

import { whisperUrl } from "./whisper";

export type ServiceState = "up" | "down";

export interface HealthDeps {
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 1_500;

async function probe(url: string, doFetch: typeof fetch, timeoutMs: number, anyAnswer = false): Promise<ServiceState> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await doFetch(url, { method: "GET", signal: controller.signal });
    await res.body?.cancel().catch(() => {});
    return res.ok || anyAnswer ? "up" : "down";
  } catch {
    return "down";
  } finally {
    clearTimeout(timer);
  }
}

/** Check LM Studio, Kokoro and (when configured) Whisper one after the other; a failing check is data, never an error. */
export async function checkServices(deps: HealthDeps = {}): Promise<{ partner: ServiceState; tts: ServiceState; stt: ServiceState | "off" }> {
  const doFetch = deps.fetch ?? fetch;
  const env = deps.env ?? process.env;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const llm = (env.LOCAL_LLM_URL || "http://localhost:1234/v1").replace(/\/+$/, "");
  const kokoro = (env.KOKORO_URL || "http://localhost:8880").replace(/\/+$/, "");
  const partner = await probe(`${llm}/models`, doFetch, timeoutMs);
  const tts = await probe(`${kokoro}/v1/models`, doFetch, timeoutMs);
  const whisper = whisperUrl(env);
  const stt = whisper ? await probe(`${whisper}/`, doFetch, timeoutMs, true) : "off"; // it has no health route
  return { partner, tts, stt };
}
