// Browser text-to-speech player: a sequential queue that fetches each sentence's audio from
// POST /api/tts (Kokoro), prefetching at most one sentence ahead. The first Kokoro failure switches
// to the browser's speechSynthesis for the rest of the page's life and replays the failed sentence;
// without speechSynthesis the player goes silent ("off"). SSR-safe: no window access at import.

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
  return { fetchFn, createAudio, createObjectURL, revokeObjectURL, synth, createUtterance };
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
  const { fetchFn, createAudio, createObjectURL, revokeObjectURL, synth, createUtterance } = resolveDeps(deps);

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

  // Plays one clip; resolves true on end, false on error/rejected play, true when cancelled.
  function playClip(url: string): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const audio = createAudio(url);
      current = audio;
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        audio.onended = null;
        audio.onerror = null;
        if (current === audio) current = null;
        if (cancelWait === cancel) cancelWait = null;
        resolve(ok);
      };
      const cancel = () => finish(true);
      cancelWait = cancel;
      audio.onended = () => finish(true);
      audio.onerror = () => finish(false);
      setSpeaking(true);
      try {
        audio.play().catch(() => finish(false));
      } catch {
        finish(false);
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
        u.onend = null;
        u.onerror = null;
        if (cancelWait === finish) cancelWait = null;
        resolve();
      };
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
        const url = await ensureFetch(item, gen);
        if (gen !== generation) return;
        if (url === null || url === undefined) {
          fallback();
          continue; // replay this same sentence in the new mode
        }
        void ensureFetch(queue[1], gen); // prefetch one ahead
        const ok = await playClip(url);
        revoke(url);
        if (gen !== generation) return;
        if (!ok) {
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
