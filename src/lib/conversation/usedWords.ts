// Which target words did the learner really use? Stricter than `headwordOccurs` (a prefix match that
// is right for checking generated exercises): "car" must not match "careful". Irregular forms are
// missed on purpose - a miss is safer than false credit.

import { CEFR_BANDS } from "../curriculum/parse";

export interface TargetWord {
  id: string;
  headword: string;
}

/** A target word with what is needed to recognise it: the same spelling can be several words. */
export interface VocabWord extends TargetWord {
  pos: string | null;
  cefrLevel: string;
}

/** Words of one sentence, case kept; "part-time" is two words, a trailing 's is dropped. */
const wordsOf = (s: string): string[] =>
  (s.replace(/[\u2018\u2019]/g, "'").replace(/-/g, " ").match(/\p{L}[\p{L}\p{N}']*/gu) ?? []).map((w) => w.replace(/'s$/i, "").replace(/'+$/, ""));

const sentencesOf = (text: string): string[] => text.split(/[.?!]+(?=\s|$)/);

/** -s / -es / -ies: plural of a noun, third person of a verb. */
function sForms(word: string): string[] {
  if (/[^aeiou]y$/.test(word)) return [`${word.slice(0, -1)}ies`];
  return /(s|x|z|ch|sh|o)$/.test(word) ? [`${word}s`, `${word}es`] : [`${word}s`];
}

function verbForms(word: string): string[] {
  if (/[^aeiou]y$/.test(word)) return [`${word.slice(0, -1)}ied`, `${word}ing`];
  if (word.endsWith("e")) return [`${word}d`, word.endsWith("ee") ? `${word}ing` : `${word.slice(0, -1)}ing`];
  const plain = [`${word}ed`, `${word}ing`];
  if (!/[^aeiou][aeiou][^aeiouwxy]$/.test(word)) return plain;
  const last = word[word.length - 1]; // plan -> planned
  const doubled = [`${word}${last}ed`, `${word}${last}ing`];
  // A one-syllable word always doubles ("cared" is not "car"); a longer one may not ("visited").
  return (word.match(/[aeiou]+/g) ?? []).length === 1 ? doubled : [...doubled, ...plain];
}

const VERBS = new Set(["verb", "do-verb", "have-verb", "be-verb"]);

/** A test for one word of a headword; `s` / `verb`: which inflections it may take. */
function wordTest(word: string, s: boolean, verb: boolean): (w: string) => boolean {
  if (word !== word.toLowerCase()) return (w) => w === word; // "IT" is not "it", "May" is not "may"
  const forms = new Set([word]);
  if (word.length >= 3) {
    if (s || verb) for (const f of sForms(word)) forms.add(f);
    if (verb) for (const f of verbForms(word)) forms.add(f);
  }
  return (w) => forms.has(w.toLowerCase());
}

/** The words of a text in order; word positions below index into this. */
export const textWords = (text: string): string[] => sentencesOf(text).flatMap(wordsOf);

export interface WordRange {
  start: number;
  /** Exclusive. */
  end: number;
}

/** "What does X mean?", "What is a X?", "I don't know the word X": talking about a word, not using it. */
const ASKS_ABOUT_WORD = [
  /\bwhat(?:'s| is| are| does| do)\b.*\bmean(?:s|ing)?\b/i,
  /\b(?:the|this|that) word\b/i,
  /^\W*(?:(?:and|so|but) )?what(?:'s| is| are) (?:an? |the )?[\w'-]+(?: [\w'-]+)?\s*$/i,
];

function headwordTests(headword: string, pos?: string | null): ((w: string) => boolean)[][] {
  return headword
    .split("/")
    .map((alternative) => {
      const parts = wordsOf(alternative);
      return parts.map((w, i) =>
        pos ? wordTest(w, pos === "noun" && i === parts.length - 1, VERBS.has(pos) && i === 0) : wordTest(w, true, true),
      );
    })
    .filter((tests) => tests.length > 0);
}

/** Where the learner uses the word in a text; sentences that ask about a word do not count. */
export function usesOf(word: VocabWord, text: string): WordRange[] {
  const alternatives = headwordTests(word.headword, word.pos);
  const out: WordRange[] = [];
  let offset = 0;
  for (const sentence of sentencesOf(text.replace(/[\u2018\u2019]/g, "'"))) {
    const words = wordsOf(sentence);
    if (!ASKS_ABOUT_WORD.some((re) => re.test(sentence))) {
      for (const tests of alternatives) {
        words.forEach((_, i) => {
          if (i + tests.length <= words.length && tests.every((t, j) => t(words[i + j]))) {
            out.push({ start: offset + i, end: offset + i + tests.length });
          }
        });
      }
    }
    offset += words.length;
  }
  return out;
}

/**
 * Does `headword` ("a/b" alternatives, or several words in a row) occur in `text` as whole words?
 * With `pos`, only the inflections of that part of speech count ("even" is not "evening"); without
 * it, any regular inflection does.
 */
export function usesHeadword(headword: string, text: string, pos?: string | null): boolean {
  const alternatives = headwordTests(headword, pos);
  return sentencesOf(text)
    .map(wordsOf)
    .some((words) => alternatives.some((tests) => words.some((_, i) => i + tests.length <= words.length && tests.every((t, j) => t(words[i + j])))));
}

/** The target words found in the learner's texts, in the given order. */
export function usedTargetWords(vocab: VocabWord[], learnerTexts: string[]): VocabWord[] {
  return vocab.filter((v) => learnerTexts.some((text) => usesOf(v, text).length > 0));
}

/** Irregular verb forms that are also headwords of their own ("found" = establish). */
const IRREGULAR_BASE: Record<string, string> = {
  bent: "bend", bore: "bear", born: "bear", bound: "bind", broken: "break", cut: "cut", done: "do", fallen: "fall", felt: "feel",
  found: "find", frozen: "freeze", given: "give", gone: "go", ground: "grind", hidden: "hide", known: "know", lay: "lie", left: "leave",
  lit: "light", lost: "lose", meant: "mean", paid: "pay", rose: "rise", saw: "see", shot: "shoot", spoke: "speak", spoken: "speak",
  stuck: "stick", thought: "think", torn: "tear", worn: "wear", wound: "wind", written: "write",
};

/** Headwords the word may be an inflected form of: "moving" -> mov, move. */
function possibleBases(headword: string): string[] {
  const w = headword.toLowerCase();
  if (!/^[a-z]+$/.test(w)) return [];
  const bases: string[] = IRREGULAR_BASE[w] ? [IRREGULAR_BASE[w]] : [];
  const stem = /^(.{2,})(?:ing|ed)$/.exec(w)?.[1];
  if (stem) {
    bases.push(stem, `${stem}e`);
    if (/([^aeiou])\1$/.test(stem)) bases.push(stem.slice(0, -1));
  }
  if (/ie[sd]$/.test(w)) bases.push(`${w.slice(0, -3)}y`);
  if (/s$/.test(w)) bases.push(w.slice(0, -1));
  if (/es$/.test(w)) bases.push(w.slice(0, -2));
  return bases;
}

/** The headwords to load for `withoutEasierReadings`. */
export const spellingsToCheck = (words: VocabWord[]): string[] => [...new Set(words.flatMap((w) => [w.headword, ...possibleBases(w.headword)]))];

/**
 * Drops words that usually are an easier word when heard: the same spelling at a lower level as
 * another part of speech ("I will" is not the B2 noun "will"), or an inflected form of a lower-level
 * word ("I found a job" is not the B2 verb "found"). `entries` = every vocabulary entry with one of
 * `spellingsToCheck(words)`.
 */
export function withoutEasierReadings(words: VocabWord[], entries: VocabWord[]): VocabWord[] {
  const band = (v: VocabWord) => (CEFR_BANDS as readonly string[]).indexOf(v.cefrLevel);
  const reads = (easier: VocabWord, w: VocabWord) =>
    easier.headword === w.headword ||
    IRREGULAR_BASE[w.headword.toLowerCase()] === easier.headword ||
    (possibleBases(w.headword).includes(easier.headword) && usesHeadword(easier.headword, w.headword, easier.pos));
  return words.filter((w) => !entries.some((e) => e.id !== w.id && band(e) < band(w) && reads(e, w)));
}
