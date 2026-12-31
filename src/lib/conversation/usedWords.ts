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

/**
 * Does `headword` ("a/b" alternatives, or several words in a row) occur in `text` as whole words?
 * With `pos`, only the inflections of that part of speech count ("even" is not "evening"); without
 * it, any regular inflection does.
 */
export function usesHeadword(headword: string, text: string, pos?: string | null): boolean {
  const sentences = sentencesOf(text).map(wordsOf);
  return headword.split("/").some((alternative) => {
    const parts = wordsOf(alternative);
    const tests = parts.map((w, i) =>
      pos ? wordTest(w, pos === "noun" && i === parts.length - 1, VERBS.has(pos) && i === 0) : wordTest(w, true, true),
    );
    return tests.length > 0 && sentences.some((words) => words.some((_, i) => tests.every((t, j) => i + j < words.length && t(words[i + j]))));
  });
}

/** The target words found in the learner's texts, in the given order. */
export function usedTargetWords(vocab: VocabWord[], learnerTexts: string[]): VocabWord[] {
  return vocab.filter((v) => learnerTexts.some((text) => usesHeadword(v.headword, text, v.pos)));
}

/**
 * Drops words whose spelling is also a lower-level word of another part of speech: "I will" says
 * nothing about the B2 noun "will". `sameSpelling` = every vocabulary entry with one of the headwords.
 */
export function withoutLowerHomographs(words: VocabWord[], sameSpelling: VocabWord[]): VocabWord[] {
  const band = (v: VocabWord) => (CEFR_BANDS as readonly string[]).indexOf(v.cefrLevel);
  return words.filter((w) => !sameSpelling.some((o) => o.headword === w.headword && o.id !== w.id && band(o) < band(w)));
}
