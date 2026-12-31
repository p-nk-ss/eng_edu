/**
 * Trial of a local Whisper server (M5d item 8): does it keep a learner's mistakes, and how fast is it?
 * Sends every .wav of a folder (default .whisper/trial, or the first argument) to the server and prints
 * transcript, time, and whether the mistake survived. Files are named 01.wav ... 10.wav after SENTENCES.
 *   npm run stt:trial
 * Setup: docs/LOCAL_SETUP.md, section 2b. Nothing leaves this machine, nothing is stored.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const URL_BASE = (process.env.WHISPER_URL || "http://127.0.0.1:8081").replace(/\/+$/, "");

/** What to read aloud, exactly with the mistake, and the words that show the mistake was kept. */
const SENTENCES: [text: string, kept: RegExp][] = [
  ["Yesterday I go to the office.", /\bi go\b/],
  ["My brother work in a bank.", /\bbrother work\b/],
  ["I have went there twice.", /\bhave went\b|\bi've went\b/],
  ["She don't like coffee.", /\bshe don't\b/],
  ["I did a big mistake.", /\bdid a big mistake\b/],
  ["He is engineer in our team.", /\b(?:is|he's) engineer\b/],
  ["I am here since Monday.", /\b(?:am|i'm) here since\b/],
  ["We discussed about the release.", /\bdiscussed about\b/],
  ["There is many bugs today.", /\b(?:there is|there's) many\b/],
  ["I didn't saw the message.", /\bdidn't saw\b/],
];

async function transcribe(wav: Buffer): Promise<{ text: string; ms: number }> {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "speech.wav");
  form.append("language", "en");
  form.append("response_format", "json"); // no prompt: a hint could change what was said
  const started = performance.now();
  const res = await fetch(`${URL_BASE}/v1/audio/transcriptions`, { method: "POST", body: form });
  const raw = await res.text();
  if (!res.ok) throw new Error(`${res.url} answered HTTP ${res.status}: ${raw.slice(0, 200)}`);
  const body = JSON.parse(raw) as { text?: string };
  if (typeof body.text !== "string") throw new Error(`No transcript in the answer: ${raw.slice(0, 200)}`);
  return { text: body.text.trim(), ms: Math.round(performance.now() - started) };
}

async function main() {
  const dir = process.argv[2] ?? ".whisper/trial";
  const files = (await readdir(dir).catch(() => [])).filter((f) => /\.wav$/i.test(f)).sort();
  if (files.length === 0) throw new Error(`No .wav files in ${dir}. Record these, one file each (01.wav, 02.wav, ...):\n${SENTENCES.map(([t], i) => `  ${i + 1}. ${t}`).join("\n")}`);

  let kept = 0;
  let judged = 0;
  let slowest = 0;
  // the first request also warms the model up, so it is sent twice and only the second is counted
  await transcribe(await readFile(path.join(dir, files[0])));
  for (const file of files) {
    const { text, ms } = await transcribe(await readFile(path.join(dir, file)));
    const sentence = SENTENCES[parseInt(file, 10) - 1];
    const ok = sentence?.[1].test(text.toLowerCase().replace(/\u2019/g, "'"));
    if (sentence) judged++;
    if (ok) kept++;
    slowest = Math.max(slowest, ms);
    console.log(`${file.padEnd(8)} ${String(ms).padStart(6)} ms  ${sentence ? (ok ? "kept   " : "CHANGED") : "?      "}  ${text}`);
  }
  console.log(`\nMistake kept: ${kept} of ${judged} (need 8 of 10). Slowest: ${slowest} ms (need 2000 or less).`);
}

main().catch((e: unknown) => {
  const cause = e instanceof Error && e.cause instanceof Error ? ` (${e.cause.message})` : "";
  console.error(`${e instanceof Error ? e.message : String(e)}${cause}`);
  process.exitCode = 1;
});
