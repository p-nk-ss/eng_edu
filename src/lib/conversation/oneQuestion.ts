/**
 * Streaming "one question" guard. The partner may ask only one question per turn; text after the first
 * question is swallowed.
 *
 * Rule: a "?" ENDS the first question when, after it and any closing quotes/brackets (double quote,
 * single quote, curly quotes, ")" and "]"),
 *  - the stream ends (decided on flush), or
 *  - whitespace follows, then a non-space character that is NOT a lower-case letter (a new sentence starts
 *    with an upper-case letter, a digit or a quote).
 * So `He said "really?" and left.` continues (lower-case after the quote), "think? And why?" cuts after
 * "think?", and "?!" / "?x" (no whitespace) never cut.
 *
 * push() returns the newly safe text (a trailing undecided "?" is held back until the next chunk/flush);
 * once done is true, the rest of the stream must be ignored. flush() returns any held text at stream end.
 */
export interface OneQuestionGuard {
  push(delta: string): { text: string; done: boolean };
  flush(): string;
}

const CLOSERS = new Set(['"', "'", "”", "’", ")", "]"]);
const LOWER = /^\p{Ll}$/u;

export function createOneQuestionGuard(): OneQuestionGuard {
  let held = "";
  let done = false;

  return {
    push(delta) {
      if (done) return { text: "", done: true };
      const buf = held + delta;
      held = "";
      for (let i = 0; i < buf.length; i++) {
        if (buf[i] !== "?") continue;
        let j = i + 1;
        while (j < buf.length && CLOSERS.has(buf[j])) j++;
        let k = j;
        while (k < buf.length && /\s/.test(buf[k])) k++;
        if (k === buf.length) {
          held = buf.slice(i); // undecided: wait for more text or flush
          return { text: buf.slice(0, i), done: false };
        }
        if (k === j) continue; // no whitespace after "?": not a sentence end
        if (LOWER.test(buf[k])) continue; // lower-case continuation
        done = true;
        return { text: buf.slice(0, j), done: true };
      }
      return { text: buf, done: false };
    },
    flush() {
      if (done) return "";
      done = true;
      const out = held.replace(/\s+$/, "");
      held = "";
      return out;
    },
  };
}
