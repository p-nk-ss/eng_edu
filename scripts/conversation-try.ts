/**
 * Live tool for M5a/M5c: hold a short terminal warm-up conversation against LM Studio for a synthetic
 * lesson input (no DB writes), then run ONE post-conversation analysis call (Claude) and print the
 * findings.
 *   npm run conversation:try
 *   npm run conversation:try -- --scenario   # M6a: a role-play instead (up to 6 turns, no quick fixes, goal verdict)
 * Type learner lines at the "You:" prompt (up to 3 turns), or type /end to stop early. Piped input works.
 * Before each partner reply the quick fix for the learner line is shown (the same check the app runs).
 */
import * as readline from "node:readline";
import { config as loadEnv } from "dotenv";
import type { CompleteArgs } from "../src/lib/llm/types";
import { createOneQuestionGuard, type OneQuestionGuard } from "../src/lib/conversation/oneQuestion";

loadEnv({ path: ".env" });
loadEnv({ path: ".env.local", override: true });

/** This script's own learner-turn cap (independent of the app's TARGET_TURNS=10 / MAX_TURNS=14). */
const SCENARIO_MODE = process.argv.includes("--scenario");
const MAX_SCRIPT_TURNS = SCENARIO_MODE ? 6 : 3;

const SYNTHETIC = {
  level: "B1",
  interests: "IT, QA, gaming",
  theme: "work",
  intro: "Let's talk about your work. What does a typical day look like for you?",
  grammarId: "g1",
  grammarTitle: "Past Perfect (had done)",
  vocab: ["deadline", "colleague"],
} as const;

const SCENARIO = {
  role: "You are a QA engineer talking to your manager, Sam, a week before a release.",
  goal: "Convince Sam to move the release by two days so that you can finish testing.",
  opening: "Hi, you wanted to talk about the release? I only have a few minutes.",
} as const;

/** Real, conspicuous topic titles: if the partner drills the due structure, it shows. One per run. */
const DUE_TITLES = [
  "Third Conditional (If + past perfect, would have + past participle)",
  "Used to (past habits)",
  "Reported Speech with Tell",
];
const dueTitle = DUE_TITLES[Math.floor(Math.random() * DUE_TITLES.length)];

type TurnRole = "partner" | "learner";
interface Turn {
  id: string;
  role: TurnRole;
  text: string;
}

class LmUnavailableError extends Error {
  constructor(cause?: unknown) {
    super("Conversation partner (LM Studio) unreachable", { cause });
    this.name = "LmUnavailableError";
  }
}

/**
 * Streams the partner's reply to stdout (through the one-question guard). Failure before the first
 * delta is reported as LmUnavailableError (unreachable LM Studio); a failure after partial output is
 * treated as a dropped connection - the partial reply is kept and the turn continues.
 */
async function streamPartnerReply(
  streamFn: (args: CompleteArgs) => AsyncIterable<string>,
  args: CompleteArgs,
): Promise<string> {
  const iterator = streamFn(args)[Symbol.asyncIterator]();
  let first: IteratorResult<string>;
  try {
    first = await iterator.next();
    if (first.done) throw new Error("Partner returned an empty reply");
  } catch (e) {
    throw new LmUnavailableError(e);
  }

  // like the app: a role-play reply is never cut
  const guard: OneQuestionGuard = SCENARIO_MODE ? { push: (text) => ({ text, done: false }), flush: () => "" } : createOneQuestionGuard();
  let reply = "";
  let stopped = false;
  const emit = (delta: string): void => {
    const r = guard.push(delta);
    process.stdout.write(r.text);
    reply += r.text;
    if (r.done) stopped = true;
  };

  emit(first.value);
  while (!stopped) {
    let next: IteratorResult<string>;
    try {
      next = await iterator.next();
    } catch {
      process.stdout.write("\n[connection lost]");
      break;
    }
    if (next.done) break;
    emit(next.value);
  }
  if (stopped) {
    // Cancel the generation so LM Studio stops producing tokens nobody will read.
    await iterator.return?.().catch(() => {});
  } else {
    const rest = guard.flush();
    process.stdout.write(rest);
    reply += rest;
  }
  return reply;
}

async function main() {
  if (process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is set - unset it (pay-per-token billing).");

  const { stream, completeJson } = await import("../src/lib/llm");
  const { conversationPartnerPrompt } = await import("../src/lib/prompts/conversationPartner");
  const { scenarioPartnerPrompt } = await import("../src/lib/prompts/scenarioPartner");
  const { conversationAnalysisPrompt, conversationAnalysisSchema } = await import("../src/lib/prompts/conversationAnalysis");
  const { checkTurn } = await import("../src/lib/conversation/quickFix");
  const { saidByLearner, verifiedStrengths } = await import("../src/lib/conversation/strengths");
  const { lastTwoPartnerTurnsAsked, MIN_TURNS_FOR_REVIEW, shouldWrapUp } = await import("../src/lib/conversation/rules");

  const opening = SCENARIO_MODE ? SCENARIO.opening : SYNTHETIC.intro;
  const turns: Turn[] = [{ id: "t1", role: "partner", text: opening }];
  console.log(SCENARIO_MODE ? `Scene: ${SCENARIO.role}\nYour goal: ${SCENARIO.goal}\n` : `Due structure in the background: ${dueTitle}\n`);
  console.log(`Partner: ${opening}\n`);
  console.log(`(up to ${MAX_SCRIPT_TURNS} learner turns - type /end to stop early)\n`);

  const interactive = Boolean(process.stdin.isTTY);
  const prompt = (): void => {
    if (interactive) process.stdout.write("You: ");
  };
  const rl = readline.createInterface({ input: process.stdin });
  let learnerTurns = 0;

  try {
    prompt();
    // An async line iterator (not rl.question) so piped input works and EOF just ends the loop.
    for await (const line of rl) {
      const text = line.trim();
      if (!text) {
        prompt();
        continue;
      }
      if (!interactive) console.log(`You: ${text}`);
      if (text.toLowerCase() === "/end") break;

      turns.push({ id: `t${turns.length + 1}`, role: "learner", text });
      learnerTurns++;

      if (!SCENARIO_MODE) {
        const fix = await checkTurn(text, { level: SYNTHETIC.level });
        console.log(fix ? `Quick fix: ${fix.original} -> ${fix.corrected} (${fix.note})` : "Quick fix: (no fix)");
      }

      const history = turns.map((t) => ({ role: t.role, text: t.text }));
      const args = SCENARIO_MODE ? scenarioPartnerPrompt({
        level: SYNTHETIC.level,
        scenario: SCENARIO,
        grammar: { title: SYNTHETIC.grammarTitle },
        vocab: [...SYNTHETIC.vocab],
        stage: learnerTurns === MAX_SCRIPT_TURNS ? "decide" : "open", // the script's last turn stands for the app's 10th
        history,
      }) : conversationPartnerPrompt({
        level: SYNTHETIC.level,
        interests: SYNTHETIC.interests,
        theme: SYNTHETIC.theme,
        intro: SYNTHETIC.intro,
        grammar: { title: SYNTHETIC.grammarTitle },
        reviewGrammar: { title: dueTitle },
        noQuestion: lastTwoPartnerTurnsAsked(turns),
        vocab: [...SYNTHETIC.vocab],
        wrapUp: shouldWrapUp(learnerTurns),
        history,
      });

      process.stdout.write("Partner: ");
      const reply = await streamPartnerReply((a) => stream("conversation", a), args);
      console.log("\n");
      turns.push({ id: `t${turns.length + 1}`, role: "partner", text: reply });

      if (learnerTurns >= MAX_SCRIPT_TURNS) break;
      prompt();
    }
  } finally {
    rl.close();
  }

  if (learnerTurns < MIN_TURNS_FOR_REVIEW) {
    console.log(`Skipping analysis - only ${learnerTurns} learner turn(s), need at least ${MIN_TURNS_FOR_REVIEW}.`);
    return;
  }

  console.log("Analysing the conversation...\n");
  const analysisArgs = conversationAnalysisPrompt({
    level: SYNTHETIC.level,
    turns: turns.map((t) => ({ id: t.id, role: t.role, text: t.text })),
    grammarTopics: [{ id: SYNTHETIC.grammarId, title: SYNTHETIC.grammarTitle }],
    scenario: SCENARIO_MODE ? SCENARIO : null,
  });
  const analysis = await completeJson("conversation_analysis", analysisArgs, conversationAnalysisSchema);

  if (SCENARIO_MODE) {
    const g = analysis.goal;
    console.log(g ? `Goal: ${g.outcome} - ${g.note}` : "Goal: no verdict (missing or malformed)");
    if (g?.quote) console.log(`  decided by "${g.quote}"${saidByLearner(g.quote, turns.filter((t) => t.role === "learner")) ? "" : " (NOT said by the learner - the app hides it)"}`);
  }

  if (analysis.findings.length === 0) {
    console.log("No findings.");
  } else {
    console.log(`${analysis.findings.length} finding(s):`);
    for (const f of analysis.findings) {
      console.log(`  [${f.severity}] ${f.turnId} "${f.original}" -> "${f.corrected}" (${f.category}) - ${f.explanation}`);
    }
  }
  const strengths = verifiedStrengths(analysis.strengths, turns.filter((t) => t.role === "learner"), analysis.findings);
  console.log(`Went well (${strengths.length} of ${analysis.strengths.length} passed the quote check):`);
  for (const s of strengths) console.log(`  ${s.turnId} "${s.quote}" - ${s.note}`);
  console.log(`Top issues: ${analysis.topIssues.length ? analysis.topIssues.join("; ") : "- none -"}`);
}

main().catch((e) => {
  if (e instanceof LmUnavailableError) {
    console.error(
      [
        `LM Studio is unreachable at ${process.env.LOCAL_LLM_URL ?? "http://localhost:1234/v1"}.`,
        "Start LM Studio, load the model, and enable the local server on :1234 - see docs/LOCAL_SETUP.md section 1.",
      ].join("\n"),
    );
    process.exit(1);
  }
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
