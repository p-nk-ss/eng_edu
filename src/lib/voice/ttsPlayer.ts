// Browser text-to-speech player: a sequential queue that fetches each sentence's audio from
// POST /api/tts (Kokoro), prefetching at most one sentence ahead. The first Kokoro failure switches
// to the browser's speechSynthesis for the rest of the page's life and replays the failed sentence;
// without speechSynthesis the player goes silent ("off"). An autoplay block (NotAllowedError) only
// drops the current queue. A stall watchdog (max(STALL_MIN_MS, chars * STALL_MS_PER_CHAR)) ends a
// clip or utterance that never arrives / starts / ends. SSR-safe: no window access at import.

import { splitForTts } from "./sentences";

export type VoiceMode = "kokoro" | "browser" | "off";

export interface AudioLike {
  play(): Promise<void>;
  pause(): void;
  onended: (() => void) | null;
  onerror: (() => void) | null;
  src: string;
}

export interface TtsPlayerDeps {
  fetch?: typeof fetch;
  createAudio?: (url: string) => AudioLike;
  createObjectURL?: (b: Blob) => string;
  revokeObjectURL?: (url: string) => void;
  speechSynthesis?: SpeechSynthesis | null;
  createUtterance?: (text: string) => SpeechSynthesisUtterance;
  initialMode?: VoiceMode;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (id: unknown) => void;
}

export interface TtsPlayer {
  readonly mode: VoiceMode;
  enqueue(sentence: string): void; // no-op while muted
  speakAll(text: string): void; // stop() then enqueue each splitForTts piece; plays even when muted
  stop(): void;
  setMuted(muted: boolean): void;
  readonly muted: boolean;
  onModeChange(cb: (m: VoiceMode) => void): () => void;
  onSpeakingChange(cb: (speaking: boolean) => void): () => void;
}

const TTS_URL = "/api/tts";
const BROWSER_RATE = 0.95;
const BROWSER_LANG = "en-US";
export const STALL_MIN_MS = 10_000;
export const STALL_MS_PER_CHAR = 150;
const stallMs = (text: string) => Math.max(STALL_MIN_MS, text.length * STALL_MS_PER_CHAR);

type ClipResult = "ok" | "failed" | "blocked";

interface Item {
  text: string;
  // Resolves to an object URL, or null when Kokoro failed (or the fetch went stale).
  audio?: Promise<string | null>;
}

function resolveDeps(deps: TtsPlayerDeps) {
  const hasWindow = typeof window !== "undefined";
  const fetchFn = deps.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const createAudio = deps.createAudio ?? ((url: string) => new Audio(url) as AudioLike);
  const createObjectURL = deps.createObjectURL ?? ((b: Blob) => URL.createObjectURL(b));
  const revokeObjectURL = deps.revokeObjectURL ?? ((url: string) => URL.revokeObjectURL(url));
  let synth: SpeechSynthesis | null;
  let createUtterance: ((text: string) => SpeechSynthesisUtterance) | null;
  if (deps.speechSynthesis !== undefined) {
    synth = deps.speechSynthesis;
    createUtterance = deps.createUtterance ?? (hasWindow && typeof window.SpeechSynthesisUtterance === "function"
      ? (t: string) => new window.SpeechSynthesisUtterance(t)
      : null);
  } else {
    const supported =
      hasWindow && "speechSynthesis" in window && typeof window.SpeechSynthesisUtterance === "function";
    synth = supported ? window.speechSynthesis : null;
    createUtterance = deps.createUtterance ?? (supported ? (t: string) => new window.SpeechSynthesisUtterance(t) : null);
  }
  if (!createUtterance) synth = null;
  const setTimer = deps.setTimeout ?? ((fn: () => void, ms: number) => globalThis.setTimeout(fn, ms));
  const clearTimer = deps.clearTimeout ?? ((id: unknown) => globalThis.clearTimeout(id as ReturnType<typeof setTimeout>));
  return { fetchFn, createAudio, createObjectURL, revokeObjectURL, synth, createUtterance, setTimer, clearTimer };
}

function pickVoice(synth: SpeechSynthesis): SpeechSynthesisVoice | null {
  let voices: SpeechSynthesisVoice[] = [];
  try {
    voices = synth.getVoices();
  } catch {
    return null;
  }
  return voices.find((v) => v.lang === BROWSER_LANG) ?? voices.find((v) => v.lang.toLowerCase().startsWith("en")) ?? null;
}

export function createTtsPlayer(deps: TtsPlayerDeps = {}): TtsPlayer {
  const { fetchFn, createAudio, createObjectURL, revokeObjectURL, synth, createUtterance, setTimer, clearTimer } =
    resolveDeps(deps);

  let mode: VoiceMode = deps.initialMode ?? "kokoro";
  if (mode === "browser" && !synth) mode = "off";
  let muted = false;
  let speaking = false;
  let queue: Item[] = [];
  let running = false;
  let generation = 0;
  let abort = new AbortController();
  let current: AudioLike | null = null;
  let cancelWait: (() => void) | null = null; // resolves whatever the pump is awaiting
  const liveUrls = new Set<string>();
  const modeListeners = new Set<(m: VoiceMode) => void>();
  const speakingListeners = new Set<(s: boolean) => void>();

  function setSpeaking(s: boolean) {
    if (speaking === s) return;
    speaking = s;
    for (const cb of [...speakingListeners]) cb(s);
  }

  function revoke(url: string) {
    if (!liveUrls.delete(url)) return;
    revokeObjectURL(url);
  }

  function revokeAll() {
    for (const url of [...liveUrls]) revoke(url);
  }

  function fallback() {
    if (mode !== "kokoro") return;
    mode = synth ? "browser" : "off";
    abort.abort(); // a stalled or prefetching request is no longer needed
    abort = new AbortController();
    revokeAll(); // a prefetched clip will never be played now
    for (const cb of [...modeListeners]) cb(mode);
  }

  function ensureFetch(item: Item | undefined, gen: number): Promise<string | null> | undefined {
    if (!item || mode !== "kokoro") return undefined;
    if (!item.audio) {
      const signal = abort.signal;
      item.audio = (async () => {
        try {
          const res = await fetchFn(TTS_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: item.text }),
            signal,
          });
          if (!res.ok) return null;
          const blob = await res.blob();
          if (gen !== generation || mode !== "kokoro") return null; // stale: never create a URL
          const url = createObjectURL(blob);
          liveUrls.add(url);
          return url;
        } catch {
          return null;
        }
      })();
    }
    return item.audio;
  }

  // Waits for a clip's audio; "stalled" when it does not arrive in time, null when cancelled by stop().
  function awaitAudio(audio: Promise<string | null>, text: string): Promise<string | null | "stalled"> {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v: string | null | "stalled") => {
        if (done) return;
        done = true;
        clearTimer(timer);
        if (cancelWait === cancel) cancelWait = null;
        resolve(v);
      };
      const cancel = () => finish(null);
      const timer = setTimer(() => finish("stalled"), stallMs(text));
      cancelWait = cancel;
      audio.then(finish, () => finish(null));
    });
  }

  // Plays one clip: "ok" on end (or cancel, or a started clip that stalls), "failed" on error / rejected
  // play / a clip that never starts, "blocked" when the browser refused autoplay.
  function playClip(url: string, text: string): Promise<ClipResult> {
    return new Promise<ClipResult>((resolve) => {
      const audio = createAudio(url);
      current = audio;
      let done = false;
      let started = false;
      const finish = (r: ClipResult) => {
        if (done) return;
        done = true;
        clearTimer(timer);
        audio.onended = null;
        audio.onerror = null;
        if (current === audio) current = null;
        if (cancelWait === cancel) cancelWait = null;
        resolve(r);
      };
      const cancel = () => finish("ok");
      const timer = setTimer(() => {
        try {
          audio.pause();
        } catch {
          // ignore
        }
        finish(started ? "ok" : "failed");
      }, stallMs(text));
      cancelWait = cancel;
      audio.onended = () => finish("ok");
      audio.onerror = () => finish("failed");
      setSpeaking(true);
      try {
        audio.play().then(
          () => {
            started = true;
          },
          (e: unknown) => finish((e as { name?: unknown } | null)?.name === "NotAllowedError" ? "blocked" : "failed"),
        );
      } catch {
        finish("failed");
      }
    });
  }

  function speakBrowser(text: string): Promise<void> {
    return new Promise<void>((resolve) => {
      if (!synth || !createUtterance) return resolve();
      const u = createUtterance(text);
      const voice = pickVoice(synth);
      if (voice) u.voice = voice;
      u.lang = BROWSER_LANG;
      u.rate = BROWSER_RATE;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimer(timer);
        u.onend = null;
        u.onerror = null;
        if (cancelWait === finish) cancelWait = null;
        resolve();
      };
      // An utterance that never ends (a known speechSynthesis bug) is cancelled and counts as spoken.
      const timer = setTimer(() => {
        try {
          synth.cancel();
        } catch {
          // ignore
        }
        finish();
      }, stallMs(text));
      cancelWait = finish;
      u.onend = finish;
      u.onerror = finish;
      setSpeaking(true);
      try {
        synth.speak(u);
      } catch {
        finish();
      }
    });
  }

  async function pump(gen: number) {
    while (gen === generation && queue.length > 0) {
      const item = queue[0];
      if (mode === "kokoro") {
        const pending = ensureFetch(item, gen);
        const url = pending ? await awaitAudio(pending, item.text) : null;
        if (gen !== generation) return;
        if (url === null || url === "stalled") {
          fallback();
          continue; // replay this same sentence in the new mode
        }
        void ensureFetch(queue[1], gen); // prefetch one ahead
        const result = await playClip(url, item.text);
        revoke(url);
        if (gen !== generation) return;
        if (result === "blocked") {
          stop(); // autoplay refused: drop this reply, keep Kokoro for the next one
          return;
        }
        if (result === "failed") {
          fallback();
          continue;
        }
      } else if (mode === "browser") {
        await speakBrowser(item.text);
        if (gen !== generation) return;
      }
      // mode "off": drop silently
      queue.shift();
    }
    if (gen === generation) {
      running = false;
      setSpeaking(false);
    }
  }

  function add(sentence: string) {
    const text = sentence.trim();
    if (!text || mode === "off") return;
    queue.push({ text });
    if (!running) {
      running = true;
      setSpeaking(true); // already while the first clip is fetched, so nobody is told to talk just before it plays
      void pump(generation);
    } else if (queue.length === 2 && current) {
      // the first sentence is already playing: prefetch this one now
      void ensureFetch(queue[1], generation);
    }
  }

  function stop() {
    generation++;
    abort.abort();
    abort = new AbortController();
    queue = [];
    running = false;
    const audio = current;
    current = null;
    if (audio) {
      try {
        audio.pause();
      } catch {
        // ignore
      }
    }
    const wait = cancelWait;
    cancelWait = null;
    wait?.();
    if (synth) {
      try {
        synth.cancel();
      } catch {
        // ignore
      }
    }
    revokeAll();
    setSpeaking(false);
  }

  return {
    get mode() {
      return mode;
    },
    get muted() {
      return muted;
    },
    enqueue(sentence: string) {
      if (muted) return;
      add(sentence);
    },
    speakAll(text: string) {
      stop();
      for (const piece of splitForTts(text)) add(piece);
    },
    stop,
    setMuted(m: boolean) {
      muted = m;
      if (m) stop();
    },
    onModeChange(cb) {
      modeListeners.add(cb);
      return () => {
        modeListeners.delete(cb);
      };
    },
    onSpeakingChange(cb) {
      speakingListeners.add(cb);
      return () => {
        speakingListeners.delete(cb);
      };
    },
  };
}
