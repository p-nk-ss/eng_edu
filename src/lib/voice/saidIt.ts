// "Say it" practice: were the words of the target phrase heard? Compares words, never pronunciation.

import { normalizeLoose } from "../lesson/exerciseChecks";

const NUMBERS = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty",
];

/** After these words 's is "is" or "has"; after any other word it may be a possessive and stays. */
const IS_HAS = /^(it|he|she|that|what|who|there|where)'s$/;

/** One spoken word as the words it may stand for: "it's" -> [["it"], ["is", "has"]]. */
function expand(word: string): string[][] {
  if (/^\d+$/.test(word)) return [[NUMBERS[Number(word)] ?? word]];
  if (word === "can't") return [["cannot"]];
  if (word === "won't") return [["will"], ["not"]];
  if (IS_HAS.test(word)) return [[word.slice(0, -2)], ["is", "has"]];
  const m = /^(.+)(n't|'d|'m|'re|'ve|'ll)$/.exec(word);
  if (!m) return [[word]];
  const tail: Record<string, string[]> = { "n't": ["not"], "'d": ["would", "had"], "'m": ["am"], "'re": ["are"], "'ve": ["have"], "'ll": ["will"] };
  return [[m[1]], tail[m[2]]];
}

const wordsOf = (s: string): string[][] =>
  normalizeLoose(s.replace(/[-\u2010-\u2014]/g, " "))
    .replace(/\bcan not\b/g, "cannot")
    .split(" ")
    .filter(Boolean)
    .flatMap(expand);

/** True when the whole target phrase occurs in the heard text, word for word. */
export function saidIt(target: string, heard: string): boolean {
  const want = wordsOf(target);
  const got = wordsOf(heard);
  if (want.length === 0) return false;
  return got.some((_, i) => want.every((w, j) => got[i + j]?.some((x) => w.includes(x)) ?? false));
}
