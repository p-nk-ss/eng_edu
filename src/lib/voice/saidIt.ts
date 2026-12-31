// "Say it" practice: were the words of the target phrase heard? Compares words, never pronunciation.

import { normalizeLoose } from "../lesson/exerciseChecks";

const NUMBERS = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty",
];

const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

/** 0-100 as spoken; larger numbers stay digits. */
function numberWords(n: number): string[][] | null {
  if (n <= 20) return [[NUMBERS[n]]];
  if (n < 100) return n % 10 ? [[TENS[Math.floor(n / 10)]], [NUMBERS[n % 10]]] : [[TENS[n / 10]]];
  return n === 100 ? [["one", "a"], ["hundred"]] : null;
}

/** After these words 's is "is" or "has"; after any other word it may be a possessive and stays. */
const IS_HAS = /^(it|he|she|that|what|who|there|where|here|how|when|why)'s$/;
const WHOLE: Record<string, string[][]> = {
  "can't": [["cannot"]],
  "won't": [["will"], ["not"]],
  "let's": [["let"], ["us"]],
  ok: [["okay"]],
};
const TAILS: Record<string, string[]> = { "n't": ["not"], "'d": ["would", "had"], "'m": ["am"], "'re": ["are"], "'ve": ["have"], "'ll": ["will"] };

/** One spoken word as the words it may stand for: "it's" -> [["it"], ["is", "has"]]. */
function expand(word: string): string[][] {
  if (/^\d+$/.test(word)) return numberWords(Number(word)) ?? [[word]];
  if (Object.hasOwn(WHOLE, word)) return WHOLE[word];
  if (IS_HAS.test(word)) return [[word.slice(0, -2)], ["is", "has"]];
  const m = /^(.+)(n't|'d|'m|'re|'ve|'ll)$/.exec(word);
  return m ? [[m[1]], TAILS[m[2]]] : [[word]];
}

const plainWords = (s: string): string[][] => normalizeLoose(s).split(" ").filter(Boolean).flatMap(expand);

/** `slashIsOr`: "he/she" is one word, either of the two; otherwise it is both words in a row. */
function wordsOf(s: string, slashIsOr: boolean): string[][] {
  return s
    .replace(/[-\u2010-\u2014\u2026]|\.{2,}/g, " ")
    .replace(/([\p{L}])[,;:!?](?=\p{L})/gu, "$1 ") // "went,home": a missing space must not glue the words
    .replace(/%/g, " percent")
    .replace(/\bcan not\b/gi, "cannot")
    .split(/\s+/)
    .flatMap((chunk) => {
      const parts = chunk.split("/").map(plainWords).filter((p) => p.length > 0);
      return slashIsOr && parts.length > 1 && parts.every((p) => p.length === 1) ? [parts.flatMap((p) => p[0])] : parts.flat();
    });
}

/** True when the whole target phrase occurs in the heard text, word for word. */
export function saidIt(target: string, heard: string): boolean {
  const got = wordsOf(heard, false);
  return [true, false].some((slashIsOr) => {
    const want = wordsOf(target, slashIsOr);
    return want.length > 0 && got.some((_, i) => want.every((w, j) => got[i + j]?.some((x) => w.includes(x)) ?? false));
  });
}
