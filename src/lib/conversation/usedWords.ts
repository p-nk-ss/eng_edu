// Which target words did the learner really use? Stricter than `headwordOccurs` (a prefix match that
// is right for checking generated exercises): "car" must not match "careful". Irregular forms are
// missed on purpose - a miss is safer than false credit.

export interface TargetWord {
  id: string;
  headword: string;
}

const wordsOf = (s: string): string[] =>
  (s.toLowerCase().replace(/[\u2018\u2019]/g, "'").match(/[a-z][a-z'-]*/g) ?? []).map((w) => w.replace(/'s$/, "").replace(/['-]+$/, ""));

/** The regular inflections of a word, itself included. */
function formsOf(word: string): Set<string> {
  const forms = new Set([word]);
  if (word.length < 3) return forms;
  forms.add(`${word}s`);
  if (/(s|x|z|ch|sh|o)$/.test(word)) forms.add(`${word}es`);
  if (/[^aeiou]y$/.test(word)) {
    const stem = word.slice(0, -1);
    return forms.add(`${stem}ies`).add(`${stem}ied`).add(`${word}ing`);
  }
  if (word.endsWith("e")) {
    forms.add(`${word}d`);
    return forms.add(word.endsWith("ee") ? `${word}ing` : `${word.slice(0, -1)}ing`);
  }
  const doubles = /[^aeiou][aeiou][^aeiouwxy]$/.test(word); // plan -> planned
  if (doubles) {
    const last = word[word.length - 1];
    forms.add(`${word}${last}ed`).add(`${word}${last}ing`);
  }
  // A one-syllable word always doubles ("cared" is not "car"); a longer one may not ("visited").
  const oneSyllable = (word.match(/[aeiou]+/g) ?? []).length === 1;
  if (!doubles || !oneSyllable) forms.add(`${word}ed`).add(`${word}ing`);
  return forms;
}

/** Does `headword` ("a/b" alternatives, or several words in a row) occur in `text` as whole words? */
export function usesHeadword(headword: string, text: string): boolean {
  const words = wordsOf(text);
  return headword.split("/").some((alternative) => {
    const forms = wordsOf(alternative).map(formsOf);
    return forms.length > 0 && words.some((_, i) => forms.every((f, j) => f.has(words[i + j])));
  });
}

/** The target words found in the learner's texts, in the given order. */
export function usedTargetWords(vocab: TargetWord[], learnerTexts: string[]): TargetWord[] {
  return vocab.filter((v) => learnerTexts.some((text) => usesHeadword(v.headword, text)));
}
