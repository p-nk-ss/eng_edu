/**
 * Live latency benchmark for M5b: for 3 fixed learner lines, stream the partner reply from LM Studio,
 * measure time to first content delta / first complete sentence / total, then synthesize the first
 * sentence through Kokoro and measure time to response headers / full body. No DB, no secrets printed.
 *   npm run voice:bench
 * Estimate = 500 ms (STT finalize) + first sentence + Kokoro full body (the player waits for the
 * whole clip before play()), against the 1500 ms target; TTS headers are shown for information.
 */
import { config as loadEnv } from "dotenv";

loadEnv({ path: ".env" });
loadEnv({ path: ".env.local", override: true });


const LEARNER_LINES = [
  "Hi! I usually start my day by checking my emails and the bug reports.",
  "Yesterday I had finished the tests before the meeting started.",
  "I think the most interesting part is finding strange bugs in games.",
];

const INTRO = "Let's talk about your work. What does a typical day look like for you?";

class LmFailure extends Error {
  constructor(cause: unknown) {
    super("Conversation partner (LM Studio) failed", { cause });
    this.name = "LmFailure";
  }
}

interface Row {
  line: number;
  firstDelta: number;
  firstSentence: number;
  total: number;
  ttsHeaders: number;
  ttsBody: number;
  bytes: number;
  estimate: number;
}

function pad(v: string | number, w: number): string {
  return String(v).padStart(w);
}

async function main() {
  if (process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is set - unset it (pay-per-token billing).");

  const { stream } = await import("../src/lib/llm");
  const { conversationPartnerPrompt } = await import("../src/lib/prompts/conversationPartner");
  const { createSentenceSplitter } = await import("../src/lib/voice/sentences");
  const { synthesize, TtsUnavailableError } = await import("../src/lib/voice/kokoro");
  const { STT_FINALIZE_MS, TARGET_MS, estimateMs } = await import("../src/lib/voice/benchReport");

  const rows: Row[] = [];
  const history: { role: "partner" | "learner"; text: string }[] = [{ role: "partner", text: INTRO }];

  for (let i = 0; i < LEARNER_LINES.length; i++) {
    history.push({ role: "learner", text: LEARNER_LINES[i] });
    const args = conversationPartnerPrompt({
      level: "B1",
      interests: "IT, QA, gaming",
      theme: "work",
      intro: INTRO,
      questions: ["What do you usually do first when you start work?", "What is the most interesting part of your job right now?"],
      grammar: { title: "Past Perfect (had done)", description: "an action completed before another past action" },
      vocab: ["deadline", "colleague"],
      wrapUp: false,
      history,
    });

    const splitter = createSentenceSplitter();
    const t0 = performance.now();
    let firstDelta = -1;
    let firstSentenceAt = -1;
    let firstSentence = "";
    let reply = "";
    try {
      for await (const delta of stream("conversation", args)) {
        if (firstDelta < 0) firstDelta = performance.now() - t0;
        reply += delta;
        if (firstSentenceAt < 0) {
          const out = splitter.push(delta);
          if (out.length > 0) {
            firstSentenceAt = performance.now() - t0;
            firstSentence = out[0];
          }
        }
      }
    } catch (e) {
      throw new LmFailure(e);
    }
    const total = performance.now() - t0;
    if (firstDelta < 0) throw new LmFailure(new Error("empty reply"));
    if (firstSentenceAt < 0) {
      const rest = splitter.flush();
      firstSentence = rest[0] ?? reply.trim();
      firstSentenceAt = total;
    }
    history.push({ role: "partner", text: reply.trim() });

    const t1 = performance.now();
    let ttsHeaders: number;
    let ttsBody: number;
    let bytes: number;
    try {
      const res = await synthesize(firstSentence);
      ttsHeaders = performance.now() - t1;
      bytes = (await res.arrayBuffer()).byteLength;
      ttsBody = performance.now() - t1;
    } catch (e) {
      if (e instanceof TtsUnavailableError) throw e;
      throw new TtsUnavailableError(e instanceof Error ? e.message : String(e));
    }

    rows.push({
      line: i + 1,
      firstDelta,
      firstSentence: firstSentenceAt,
      total,
      ttsHeaders,
      ttsBody,
      bytes,
      estimate: estimateMs({ firstSentence: firstSentenceAt, ttsHeaders, ttsBody }),
    });
  }

  console.log("line | first delta | first sentence | LLM total | TTS headers | TTS body |   bytes");
  console.log("-----+-------------+----------------+-----------+-------------+----------+--------");
  for (const r of rows) {
    console.log(
      `${pad(r.line, 4)} | ${pad(Math.round(r.firstDelta), 8)} ms | ${pad(Math.round(r.firstSentence), 11)} ms | ${pad(Math.round(r.total), 6)} ms | ${pad(Math.round(r.ttsHeaders), 8)} ms | ${pad(Math.round(r.ttsBody), 5)} ms | ${pad(r.bytes, 7)}`,
    );
  }
  console.log("");
  for (const r of rows) {
    const verdict = r.estimate <= TARGET_MS ? "OK" : "over";
    console.log(
      `line ${r.line}: estimate = ${STT_FINALIZE_MS} + ${Math.round(r.firstSentence)} + ${Math.round(r.ttsBody)} (TTS body) = ${Math.round(r.estimate)} ms vs ${TARGET_MS} ms target -> ${verdict}`,
    );
  }
}

main().catch(async (e) => {
  if (e instanceof LmFailure) {
    const { describeLmFailure } = await import("../src/lib/voice/benchReport");
    console.error(describeLmFailure(e.cause, process.env.LOCAL_LLM_URL ?? "http://localhost:1234/v1"));
    process.exit(1);
  }
  if (e instanceof Error && e.name === "TtsUnavailableError") {
    console.error(
      [
        `Kokoro TTS is unreachable at ${process.env.KOKORO_URL ?? "http://localhost:8880"}.`,
        "Start the Kokoro service on :8880 - see docs/LOCAL_SETUP.md section 2.",
      ].join("\n"),
    );
    process.exit(1);
  }
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
