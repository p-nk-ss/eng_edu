/** Pure helpers for `npm run voice:bench` (scripts/voice-bench.ts). Node-only; no I/O. */

/** Allowance for the browser to finalize the learner's speech after they stop talking. */
export const STT_FINALIZE_MS = 500;
export const TARGET_MS = 1500;

/**
 * End of speech -> first audio. The player waits for the whole clip (blob) before play(), so the
 * full TTS body counts, not just the response headers.
 */
export function estimateMs(r: { firstSentence: number; ttsHeaders?: number; ttsBody: number }): number {
  return STT_FINALIZE_MS + r.firstSentence + r.ttsBody;
}

const CONNECTION_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

function chain(e: unknown): unknown[] {
  const out: unknown[] = [];
  let cur = e;
  for (let i = 0; i < 8 && cur != null && !out.includes(cur); i++) {
    out.push(cur);
    cur = (cur as { cause?: unknown }).cause;
  }
  return out;
}

/** True when the error (or a cause) is a failure to connect, not an HTTP / protocol / timeout error. */
export function isConnectionError(e: unknown): boolean {
  return chain(e).some((x) => {
    if (!(x instanceof Error)) return false;
    const code = (x as { code?: unknown }).code;
    if (typeof code === "string" && CONNECTION_CODES.has(code)) return true;
    return x instanceof TypeError && x.message === "fetch failed";
  });
}

/** "outer (inner) (innermost)" from an error's cause chain. */
function messageWithCauses(e: unknown): string {
  const text = (x: unknown): string => {
    if (!(x instanceof Error)) return String(x);
    if (x.message) return x.message;
    // Node reports a refused dual-stack connect as an AggregateError with an empty message
    if (x instanceof AggregateError) return x.errors.map(text).filter(Boolean).join("; ");
    const code = (x as { code?: unknown }).code;
    return typeof code === "string" ? code : "";
  };
  const parts = chain(e).map(text).filter(Boolean);
  return parts.length === 0 ? "unknown error" : parts[0] + parts.slice(1).map((p) => ` (${p})`).join("");
}

/** What to print when the LM Studio part of the bench fails. */
export function describeLmFailure(e: unknown, url: string): string {
  const pointer = "Start LM Studio, load the model, and enable the local server on :1234 - see docs/LOCAL_SETUP.md section 1.";
  if (isConnectionError(e)) {
    return [`LM Studio is unreachable at ${url}.`, `Cause: ${messageWithCauses(e)}`, pointer].join("\n");
  }
  return [`LM Studio error: ${messageWithCauses(e)}`, `(server at ${url}; see docs/LOCAL_SETUP.md section 1)`].join("\n");
}
