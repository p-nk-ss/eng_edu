import { describe, it, expect, vi } from "vitest";
import { createTtsPlayer, type AudioLike, type TtsPlayerDeps, type VoiceMode } from "./ttsPlayer";

async function flush(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve();
}

class FakeAudio implements AudioLike {
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  paused = false;
  playCalls = 0;
  constructor(public src: string, private rejectPlay = false) {}
  play(): Promise<void> {
    this.playCalls++;
    return this.rejectPlay ? Promise.reject(new Error("NotAllowedError")) : Promise.resolve();
  }
  pause(): void {
    this.paused = true;
  }
}

interface FakeUtterance {
  text: string;
  lang: string;
  rate: number;
  voice: { lang: string; name: string } | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
}

class FakeSynth {
  spoken: FakeUtterance[] = [];
  cancelCalls = 0;
  getVoices() {
    return [
      { lang: "en-GB", name: "gb" },
      { lang: "en-US", name: "us" },
    ];
  }
  speak(u: FakeUtterance) {
    this.spoken.push(u);
  }
  cancel() {
    this.cancelCalls++;
  }
}

type FetchOutcome = "ok" | "503" | "throw";

function harness(
  opts: {
    outcome?: (text: string) => FetchOutcome;
    synth?: boolean;
    initialMode?: VoiceMode;
    rejectPlay?: (src: string) => boolean;
  } = {},
) {
  const fetchTexts: string[] = [];
  const fetchInits: RequestInit[] = [];
  const audios: FakeAudio[] = [];
  const created: string[] = [];
  const revoked: string[] = [];
  const blobText = new Map<Blob, string>();
  const synth = new FakeSynth();
  let urlSeq = 0;

  const fakeFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const text = (JSON.parse(String(init?.body)) as { text: string }).text;
    fetchTexts.push(text);
    fetchInits.push(init ?? {});
    const outcome = opts.outcome?.(text) ?? "ok";
    if (outcome === "throw") throw new TypeError("network");
    if (outcome === "503") return new Response(JSON.stringify({ error: "tts_unavailable" }), { status: 503 });
    const blob = new Blob(["x"]);
    blobText.set(blob, text);
    return { ok: true, status: 200, blob: async () => blob } as unknown as Response;
  });

  const deps: TtsPlayerDeps = {
    fetch: fakeFetch as unknown as typeof fetch,
    createAudio: (url) => {
      const a = new FakeAudio(url, opts.rejectPlay?.(url) ?? false);
      audios.push(a);
      return a;
    },
    createObjectURL: (b) => {
      const url = `blob:${blobText.get(b)}#${urlSeq++}`;
      created.push(url);
      return url;
    },
    revokeObjectURL: (url) => {
      revoked.push(url);
    },
    speechSynthesis: opts.synth === false ? null : (synth as unknown as SpeechSynthesis),
    createUtterance: (text) =>
      ({ text, lang: "", rate: 1, voice: null, onend: null, onerror: null }) as unknown as SpeechSynthesisUtterance,
    initialMode: opts.initialMode,
  };
  const player = createTtsPlayer(deps);
  const textOf = (a: FakeAudio) => a.src.replace(/^blob:/, "").replace(/#\d+$/, "");
  return { player, fakeFetch, fetchTexts, fetchInits, audios, created, revoked, synth, textOf };
}

describe("createTtsPlayer - kokoro playback", () => {
  it("plays sentences in order with at most one prefetch", async () => {
    const h = harness();
    h.player.enqueue("Sentence A.");
    h.player.enqueue("Sentence B.");
    h.player.enqueue("Sentence C.");
    await flush();
    expect(h.audios.map(h.textOf)).toEqual(["Sentence A."]);
    expect(h.audios[0].playCalls).toBe(1);
    expect(h.fetchTexts).toEqual(["Sentence A.", "Sentence B."]);

    h.audios[0].onended!();
    await flush();
    expect(h.audios.map(h.textOf)).toEqual(["Sentence A.", "Sentence B."]);
    expect(h.fetchTexts).toEqual(["Sentence A.", "Sentence B.", "Sentence C."]);
    expect(h.revoked).toContain(h.audios[0].src);

    h.audios[1].onended!();
    await flush();
    expect(h.audios.map(h.textOf)).toEqual(["Sentence A.", "Sentence B.", "Sentence C."]);
    h.audios[2].onended!();
    await flush();
    expect(h.fetchTexts).toHaveLength(3);
    expect(h.revoked.sort()).toEqual([...h.created].sort());
  });

  it("posts JSON to /api/tts", async () => {
    const h = harness();
    h.player.enqueue("Hello there, friend.");
    await flush();
    const [input] = h.fakeFetch.mock.calls[0];
    expect(input).toBe("/api/tts");
    expect(h.fetchInits[0].method).toBe("POST");
    expect(JSON.parse(String(h.fetchInits[0].body))).toEqual({ text: "Hello there, friend." });
  });

  it("enqueue after the queue drained starts playing again", async () => {
    const h = harness();
    h.player.enqueue("First one.");
    await flush();
    h.audios[0].onended!();
    await flush();
    h.player.enqueue("Second one.");
    await flush();
    expect(h.audios.map(h.textOf)).toEqual(["First one.", "Second one."]);
  });

  it("ignores blank sentences", async () => {
    const h = harness();
    h.player.enqueue("   ");
    await flush();
    expect(h.fakeFetch).not.toHaveBeenCalled();
  });
});

describe("createTtsPlayer - stop and mute", () => {
  it("stop pauses audio, clears the queue, cancels speech, revokes URLs; enqueue works again", async () => {
    const h = harness();
    h.player.enqueue("Sentence A.");
    h.player.enqueue("Sentence B.");
    h.player.enqueue("Sentence C.");
    await flush();
    expect(h.created).toHaveLength(2); // A playing, B prefetched
    h.player.stop();
    expect(h.audios[0].paused).toBe(true);
    expect(h.synth.cancelCalls).toBe(1);
    expect(h.revoked.sort()).toEqual([...h.created].sort());

    h.audios[0].onended?.(); // late events from the stopped audio do nothing
    await flush();
    expect(h.audios).toHaveLength(1);
    expect(h.fetchTexts).toEqual(["Sentence A.", "Sentence B."]);

    h.player.enqueue("Sentence D.");
    await flush();
    expect(h.audios.map(h.textOf)).toEqual(["Sentence A.", "Sentence D."]);
  });

  it("a fetch that resolves after stop never plays and leaks no URL", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const h = harness();
    const original = h.fakeFetch.getMockImplementation()!;
    h.fakeFetch.mockImplementationOnce(async (input, init) => {
      await gate;
      return original(input, init);
    });
    h.player.enqueue("Slow sentence.");
    await flush();
    h.player.stop();
    release();
    await flush();
    expect(h.audios).toHaveLength(0);
    expect(h.created.filter((u) => !h.revoked.includes(u))).toEqual([]);
  });

  it("setMuted(true) stops and makes enqueue a no-op; speakAll still plays", async () => {
    const h = harness();
    h.player.enqueue("Sentence A.");
    await flush();
    h.player.setMuted(true);
    expect(h.player.muted).toBe(true);
    expect(h.audios[0].paused).toBe(true);

    h.player.enqueue("Sentence B.");
    await flush();
    expect(h.fetchTexts).toEqual(["Sentence A."]);

    h.player.speakAll("Please write this down carefully. Then check your spelling twice.");
    await flush();
    expect(h.fetchTexts.slice(1)).toEqual(["Please write this down carefully.", "Then check your spelling twice."]);
    expect(h.audios).toHaveLength(2);

    h.player.setMuted(false);
    expect(h.player.muted).toBe(false);
    h.player.enqueue("Sentence E.");
    await flush();
    h.audios[1].onended!();
    await flush();
    h.audios[2].onended!();
    await flush();
    expect(h.audios.map(h.textOf)).toEqual([
      "Sentence A.",
      "Please write this down carefully.",
      "Then check your spelling twice.",
      "Sentence E.",
    ]);
  });

  it("speakAll stops what is playing first", async () => {
    const h = harness();
    h.player.enqueue("Old sentence.");
    await flush();
    h.player.speakAll("A brand new sentence to replay.");
    await flush();
    expect(h.audios[0].paused).toBe(true);
    expect(h.audios.map(h.textOf)).toEqual(["Old sentence.", "A brand new sentence to replay."]);
  });
});

describe("createTtsPlayer - browser fallback", () => {
  it("fallback replays the failed sentence", async () => {
    const h = harness({ outcome: (t) => (t === "Sentence B." ? "503" : "ok") });
    const modes: VoiceMode[] = [];
    h.player.onModeChange((m) => modes.push(m));
    h.player.enqueue("Sentence A.");
    h.player.enqueue("Sentence B.");
    h.player.enqueue("Sentence C.");
    await flush();
    expect(h.player.mode).toBe("kokoro");
    h.audios[0].onended!();
    await flush();

    expect(h.player.mode).toBe("browser");
    expect(modes).toEqual(["browser"]);
    expect(h.synth.spoken.map((u) => u.text)).toEqual(["Sentence B."]);
    const u = h.synth.spoken[0];
    expect(u.voice?.lang).toBe("en-US");
    expect(u.lang).toBe("en-US");
    expect(u.rate).toBe(0.95);

    u.onend!();
    await flush();
    expect(h.synth.spoken.map((s) => s.text)).toEqual(["Sentence B.", "Sentence C."]);
    h.synth.spoken[1].onend!();
    h.player.enqueue("Sentence D.");
    await flush();
    expect(h.synth.spoken.map((s) => s.text)).toEqual(["Sentence B.", "Sentence C.", "Sentence D."]);
    expect(h.fetchTexts).toEqual(["Sentence A.", "Sentence B."]);
    expect(modes).toEqual(["browser"]);
    expect(h.revoked.sort()).toEqual([...h.created].sort());
  });

  it("audio onerror falls back for that same sentence", async () => {
    const h = harness();
    const modes: VoiceMode[] = [];
    h.player.onModeChange((m) => modes.push(m));
    h.player.enqueue("Sentence A.");
    h.player.enqueue("Sentence B.");
    await flush();
    h.audios[0].onerror!();
    await flush();
    expect(modes).toEqual(["browser"]);
    expect(h.synth.spoken.map((u) => u.text)).toEqual(["Sentence A."]);
    h.synth.spoken[0].onend!();
    await flush();
    expect(h.synth.spoken.map((u) => u.text)).toEqual(["Sentence A.", "Sentence B."]);
    expect(h.fetchTexts).toEqual(["Sentence A.", "Sentence B."]);
    expect(h.revoked.sort()).toEqual([...h.created].sort());
  });

  it("a network error or a rejected play() also falls back", async () => {
    const h1 = harness({ outcome: () => "throw" });
    h1.player.enqueue("Sentence A.");
    await flush();
    expect(h1.player.mode).toBe("browser");
    expect(h1.synth.spoken.map((u) => u.text)).toEqual(["Sentence A."]);

    const h2 = harness({ rejectPlay: () => true });
    h2.player.enqueue("Sentence A.");
    await flush();
    expect(h2.player.mode).toBe("browser");
    expect(h2.synth.spoken.map((u) => u.text)).toEqual(["Sentence A."]);
  });

  it("no speechSynthesis + kokoro failure -> mode off, queue drained silently", async () => {
    const h = harness({ synth: false, outcome: () => "503" });
    const modes: VoiceMode[] = [];
    const speaking: boolean[] = [];
    h.player.onModeChange((m) => modes.push(m));
    h.player.onSpeakingChange((s) => speaking.push(s));
    h.player.enqueue("Sentence A.");
    h.player.enqueue("Sentence B.");
    await flush();
    expect(h.player.mode).toBe("off");
    expect(modes).toEqual(["off"]);
    expect(h.fetchTexts).toEqual(["Sentence A."]);
    expect(() => h.player.enqueue("Sentence C.")).not.toThrow();
    expect(() => h.player.stop()).not.toThrow();
    await flush();
    expect(h.fetchTexts).toEqual(["Sentence A."]);
    expect(speaking.at(-1) ?? false).toBe(false);
  });

  it("initialMode browser never calls fetch", async () => {
    const h = harness({ initialMode: "browser" });
    expect(h.player.mode).toBe("browser");
    h.player.enqueue("Sentence A.");
    h.player.speakAll("Another full sentence here.");
    await flush();
    expect(h.fakeFetch).not.toHaveBeenCalled();
    expect(h.synth.spoken.map((u) => u.text)).toEqual(["Sentence A.", "Another full sentence here."]);
  });

  it("stop cancels speechSynthesis and a late onend does not continue the queue", async () => {
    const h = harness({ initialMode: "browser" });
    h.player.enqueue("Sentence A.");
    h.player.enqueue("Sentence B.");
    await flush();
    h.player.stop();
    expect(h.synth.cancelCalls).toBe(1);
    h.synth.spoken[0].onend?.();
    await flush();
    expect(h.synth.spoken.map((u) => u.text)).toEqual(["Sentence A."]);
  });
});

describe("createTtsPlayer - speaking state", () => {
  it("reports speaking true on start, false when the queue drains", async () => {
    const h = harness();
    const speaking: boolean[] = [];
    h.player.onSpeakingChange((s) => speaking.push(s));
    h.player.enqueue("Sentence A.");
    h.player.enqueue("Sentence B.");
    await flush();
    expect(speaking).toEqual([true]);
    h.audios[0].onended!();
    await flush();
    expect(speaking).toEqual([true]);
    h.audios[1].onended!();
    await flush();
    expect(speaking).toEqual([true, false]);
  });

  it("reports speaking false on stop, and unsubscribes", async () => {
    const h = harness();
    const speaking: boolean[] = [];
    const off = h.player.onSpeakingChange((s) => speaking.push(s));
    h.player.enqueue("Sentence A.");
    await flush();
    h.player.stop();
    expect(speaking).toEqual([true, false]);
    off();
    h.player.enqueue("Sentence B.");
    await flush();
    expect(speaking).toEqual([true, false]);
  });
});

describe("createTtsPlayer - SSR safety", () => {
  it("can be created without injected deps", () => {
    expect(() => createTtsPlayer()).not.toThrow();
  });
});
