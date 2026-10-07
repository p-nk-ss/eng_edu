// Pure, client-safe streaming sentence splitter: turns the partner's streamed reply into
// sentences for text-to-speech. No imports.

export const MAX_TTS_CHARS = 500;

const DEFAULT_MIN_CHARS = 12;
const ABBREVIATIONS = ["mr", "mrs", "ms", "dr", "st", "vs", "etc", "e.g", "i.e"];

export interface SentenceSplitter {
  push(text: string): string[];
  flush(): string[];
}

// Cut text longer than MAX_TTS_CHARS at the last comma, else the last space, else hard.
function capLength(text: string): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > MAX_TTS_CHARS) {
    const window = rest.slice(0, MAX_TTS_CHARS);
    let cut = window.lastIndexOf(",") + 1;
    if (cut <= 0) cut = window.lastIndexOf(" ");
    if (cut <= 0) cut = MAX_TTS_CHARS;
    const piece = rest.slice(0, cut).trim();
    if (piece) out.push(piece);
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

// Index just past the first real sentence boundary in buf (the end of the sentence, before
// the whitespace), or -1 when none is confirmed yet. A boundary needs whitespace after it
// that has already arrived, so "Mr" + ". Smith" and "3" + ".5" never split on push.
function findBoundary(buf: string): number {
  const re = /[.!?](["')\]]*)(\s+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(buf)) !== null) {
    const punctAt = m.index;
    const closers = m[1];
    const end = punctAt + 1 + closers.length;
    if (buf[punctAt] === ".") {
      const before = buf.slice(0, punctAt);
      const token = /[A-Za-z.]+$/.exec(before)?.[0].toLowerCase().replace(/^\.+/, "") ?? "";
      if (ABBREVIATIONS.includes(token)) continue;
    }
    if (closers.length > 0) {
      // A quoted ending followed by lowercase text continues the sentence.
      const next = buf.slice(end + m[2].length)[0];
      if (next === undefined) return -1; // wait for the next character
      if (/[a-z]/.test(next)) continue;
    }
    return end;
  }
  return -1;
}

export function createSentenceSplitter(opts: { minChars?: number } = {}): SentenceSplitter {
  const minChars = opts.minChars ?? DEFAULT_MIN_CHARS;
  let buffer = "";
  let carry = ""; // short pieces waiting to be merged into the next one

  return {
    push(text: string): string[] {
      buffer += text;
      const out: string[] = [];
      for (;;) {
        const end = findBoundary(buffer);
        if (end < 0) break;
        const piece = buffer.slice(0, end).trim();
        buffer = buffer.slice(end).replace(/^\s+/, "");
        if (!piece) continue;
        carry = carry ? `${carry} ${piece}` : piece;
        if (carry.length >= minChars) {
          out.push(...capLength(carry));
          carry = "";
        }
      }
      return out;
    },
    flush(): string[] {
      const rest = [carry, buffer.trim()].filter(Boolean).join(" ");
      buffer = "";
      carry = "";
      return rest ? capLength(rest) : [];
    },
  };
}

export function splitForTts(text: string, opts: { minChars?: number } = {}): string[] {
  const s = createSentenceSplitter(opts);
  return [...s.push(text), ...s.flush()];
}
