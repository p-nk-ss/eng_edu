import { describe, it, expect, vi, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ConversationState, ConversationTurnView } from "@/lib/conversation/session";
import type { TtsPlayer, VoiceMode } from "@/lib/voice/ttsPlayer";
import type { SpeechHandlers, SpeechInput } from "@/lib/voice/stt";
import { MAX_TURNS } from "@/lib/conversation/rules";
import { ConversationPanel } from "./ConversationPanel";
import { fetchHealthFromApi, type Health } from "./useVoice";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  try {
    window.localStorage.clear();
  } catch {
    // ignore
  }
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const enc = new TextEncoder();
const textStream = (...chunks: string[]) =>
  new Response(new ReadableStream({ start(c) { for (const ch of chunks) c.enqueue(enc.encode(ch)); c.close(); } }), { status: 200 });
function manualStream() {
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  const res = new Response(new ReadableStream<Uint8Array>({ start(c) { ctrl = c; } }), { status: 200 });
  return { res, push: (s: string) => ctrl.enqueue(enc.encode(s)), close: () => ctrl.close(), error: () => ctrl.error(new Error("dropped")) };
}

const OPENING = "Hi! Let's talk about work. What do you do?";
const turnsWith = (learner: number): ConversationTurnView[] => {
  const turns: ConversationTurnView[] = [{ id: "p0", role: "partner", text: OPENING, turnIndex: 0, quickFix: null, corrections: null }];
  for (let i = 1; i <= learner; i++) {
    turns.push({ id: `l${i}`, role: "learner", text: `Learner message ${i}`, turnIndex: 2 * i - 1, quickFix: null, corrections: null });
    turns.push({ id: `p${i}`, role: "partner", text: `Partner reply ${i}`, turnIndex: 2 * i, quickFix: null, corrections: null });
  }
  return turns;
};
const active = (learner = 0): ConversationState => ({ status: "ACTIVE", turns: turnsWith(learner), review: null });
const body = (call: unknown[]) => JSON.parse((call[1] as RequestInit).body as string);
const textarea = () => screen.getByRole("textbox", { name: "Your message" });
const type = (text: string) => fireEvent.change(textarea(), { target: { value: text } });
const enter = () => fireEvent.keyDown(textarea(), { key: "Enter" });
const never = () => new Promise<Health | null>(() => {});

function fakes(opts: { mode?: VoiceMode; supported?: boolean; reason?: "insecure" | "missing"; health?: () => Promise<Health | null> } = {}) {
  const log: string[] = [];
  const modeCbs = new Set<(m: VoiceMode) => void>();
  const speakingCbs = new Set<(s: boolean) => void>();
  const state = { mode: opts.mode ?? ("kokoro" as VoiceMode), muted: false };
  const enqueued: string[] = [];
  const player = {
    get mode() {
      return state.mode;
    },
    get muted() {
      return state.muted;
    },
    enqueue: vi.fn((s: string) => {
      if (state.muted) return; // the real player's contract
      enqueued.push(s);
      log.push(`enqueue:${s}`);
    }),
    speakAll: vi.fn((t: string) => log.push(`speakAll:${t}`)),
    stop: vi.fn(() => log.push("stop")),
    setMuted: vi.fn((m: boolean) => {
      state.muted = m;
    }),
    onModeChange: (cb: (m: VoiceMode) => void) => {
      modeCbs.add(cb);
      return () => void modeCbs.delete(cb);
    },
    onSpeakingChange: (cb: (s: boolean) => void) => {
      speakingCbs.add(cb);
      return () => void speakingCbs.delete(cb);
    },
  } satisfies TtsPlayer;
  let handlers: SpeechHandlers | null = null;
  const speech = {
    supported: opts.supported ?? true,
    unsupportedReason: opts.reason,
    start: vi.fn((h: SpeechHandlers) => {
      handlers = h;
      log.push("speech.start");
    }),
    stop: vi.fn(() => log.push("speech.stop")),
  } satisfies SpeechInput;
  const fetchHealth = vi.fn(opts.health ?? never);
  const beep = vi.fn();
  return {
    log,
    enqueued,
    player,
    speech,
    beep,
    voice: { player, speech, fetchHealth, beep },
    emitMode: (m: VoiceMode) => act(() => {
      state.mode = m;
      for (const cb of [...modeCbs]) cb(m);
    }),
    emitSpeaking: (s: boolean) => act(() => {
      for (const cb of [...speakingCbs]) cb(s);
    }),
    /** Calls a speech handler inside act(). */
    sp: <K extends keyof SpeechHandlers>(k: K, ...args: Parameters<NonNullable<SpeechHandlers[K]>>) =>
      act(() => {
        (handlers![k] as (...a: unknown[]) => void)(...args);
      }),
  };
}

const micStart = () => screen.getByRole("button", { name: "Start speaking" });

describe("ConversationPanel voice", () => {
  it("feeds the streamed reply to the splitter and enqueues sentence by sentence, the rest on end", async () => {
    const f = fakes();
    const s = manualStream();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(s.res));
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    expect(f.player.enqueue).not.toHaveBeenCalled(); // the opening turn is not auto-played
    expect(f.player.speakAll).not.toHaveBeenCalled();
    type("I work in a bank.");
    enter();
    s.push("That sounds really interesting. What ");
    expect(await screen.findByText(/That sounds really interesting/)).toBeInTheDocument();
    await waitFor(() => expect(f.enqueued).toEqual(["That sounds really interesting."]));
    s.push("do you like about it?");
    s.close();
    await waitFor(() => expect(textarea()).toBeEnabled());
    expect(f.enqueued).toEqual(["That sounds really interesting.", "What do you like about it?"]);
  });

  it("never speaks the connection-lost marker", async () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(textStream("Sure, let", "'s go there now.\n[conne", "ction lost]")));
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    type("Hello");
    enter();
    expect(await screen.findByText("Sure, let's go there now.")).toBeInTheDocument();
    await waitFor(() => expect(textarea()).toBeEnabled());
    expect(f.enqueued).toEqual(["Sure, let's go there now."]);
  });

  it("muted (restored from localStorage) enqueues nothing", async () => {
    window.localStorage.setItem("voice.muted", "true");
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(textStream("That sounds really interesting. Tell me more.")));
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    await waitFor(() => expect(f.player.setMuted).toHaveBeenCalledWith(true));
    expect(screen.getByRole("button", { name: /Sound/ })).toHaveAttribute("aria-pressed", "false");
    type("Hello");
    enter();
    expect(await screen.findByText("That sounds really interesting. Tell me more.")).toBeInTheDocument();
    await waitFor(() => expect(textarea()).toBeEnabled());
    expect(f.enqueued).toEqual([]);
  });

  it("mic fills the textarea after the draft, final replaces interim, nothing is sent until Enter", async () => {
    const f = fakes();
    const fetchMock = vi.fn().mockResolvedValueOnce(textStream("Nice."));
    vi.stubGlobal("fetch", fetchMock);
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    type("I think");
    fireEvent.click(micStart());
    const stopBtn = screen.getByRole("button", { name: "Listening... tap to stop" });
    expect(stopBtn).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Listening... tap to stop")).toBeInTheDocument();
    f.sp("onInterim", "maybe");
    expect(textarea()).toHaveValue("I think maybe");
    f.sp("onInterim", "maybe yes");
    expect(textarea()).toHaveValue("I think maybe yes");
    f.sp("onFinal", "maybe yes I do");
    expect(textarea()).toHaveValue("I think maybe yes I do");
    f.sp("onEnd", "idle");
    expect(micStart()).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText("Listening... tap to stop")).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    enter();
    expect(fetchMock.mock.calls[0][0]).toBe("/api/conversation/turn");
    expect(body(fetchMock.mock.calls[0])).toEqual({ lessonId: "L1", mode: "WARMUP", text: "I think maybe yes I do" });
    await waitFor(() => expect(textarea()).toBeEnabled());
  });

  it("clicking the mic while listening stops recognition", () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    fireEvent.click(micStart());
    fireEvent.click(screen.getByRole("button", { name: "Listening... tap to stop" }));
    expect(f.speech.stop).toHaveBeenCalled();
  });

  it("pressing the mic stops partner audio before listening", () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    f.emitSpeaking(true);
    f.log.length = 0;
    fireEvent.click(micStart());
    expect(f.log.indexOf("stop")).toBeGreaterThanOrEqual(0);
    expect(f.log.indexOf("stop")).toBeLessThan(f.log.indexOf("speech.start"));
  });

  it("the mic is disabled while a reply streams", async () => {
    const f = fakes();
    const s = manualStream();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(s.res));
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    type("Hello");
    enter();
    await waitFor(() => expect(micStart()).toBeDisabled());
    s.push("Hi there.");
    s.close();
    await waitFor(() => expect(micStart()).toBeEnabled());
  });

  it("unsupported speech input disables the mic with a hint", () => {
    const f = fakes({ supported: false });
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    expect(micStart()).toBeDisabled();
    expect(screen.getByText("Voice input needs Chrome")).toBeInTheDocument();
    expect(screen.getByText("Mic: needs Chrome")).toBeInTheDocument();
  });

  it("an insecure context (plain http on a LAN) disables the mic with an HTTPS hint", () => {
    const f = fakes({ supported: false, reason: "insecure" });
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    expect(micStart()).toBeDisabled();
    expect(screen.getByText("Voice input needs HTTPS or localhost")).toBeInTheDocument();
    expect(screen.getByText("Mic: needs HTTPS")).toBeInTheDocument();
    expect(screen.queryByText("Voice input needs Chrome")).not.toBeInTheDocument();
  });

  it("blocked microphone shows a hint and the mic line", () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    expect(screen.getByText("Mic: ready")).toBeInTheDocument();
    fireEvent.click(micStart());
    f.sp("onError", "blocked");
    f.sp("onFinal", "");
    f.sp("onEnd", "error");
    expect(screen.getByText("Microphone blocked - allow it in the browser")).toBeInTheDocument();
    expect(screen.getByText("Mic: blocked")).toBeInTheDocument();
  });

  it("network error shows a hint and keeps the recognised text", () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    fireEvent.click(micStart());
    f.sp("onInterim", "hello wor");
    f.sp("onError", "network");
    f.sp("onFinal", "");
    f.sp("onEnd", "error");
    expect(screen.getByText("Speech recognition unavailable (needs internet)")).toBeInTheDocument();
    expect(textarea()).toHaveValue("hello wor");
  });

  it("indicators: the Voice line follows the player mode only, not the health check", async () => {
    const f = fakes({ health: () => Promise.resolve({ partner: "up", tts: "down" }) });
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    const region = screen.getByRole("status", { name: "Services" });
    expect(region).toHaveTextContent("Voice: Kokoro"); // before the health check answers
    expect(await screen.findByText("Partner: online")).toBeInTheDocument();
    expect(region).toHaveTextContent("Voice: Kokoro"); // Kokoro reported down, but the player has not switched yet
    f.emitMode("browser");
    expect(region).toHaveTextContent("Voice: browser voice");
    f.emitMode("off");
    expect(region).toHaveTextContent("Voice: off");
  });

  it("indicators: Kokoro when up, partner offline", async () => {
    const f = fakes({ health: () => Promise.resolve({ partner: "down", tts: "up" }) });
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    expect(await screen.findByText("Partner: offline")).toBeInTheDocument();
    expect(screen.getByText("Voice: Kokoro")).toBeInTheDocument();
  });

  it("indicators: health failing shows unknown", async () => {
    const f = fakes({ health: () => Promise.reject(new Error("down")) });
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    expect(await screen.findByText("Partner: unknown")).toBeInTheDocument();
    expect(screen.getByText("Voice: Kokoro")).toBeInTheDocument();
  });

  it("sound toggle flips aria-pressed, mutes the player and persists", () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    const toggle = screen.getByRole("button", { name: /Sound/ });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(f.player.setMuted).toHaveBeenLastCalledWith(true);
    expect(window.localStorage.getItem("voice.muted")).toBe("true");
    fireEvent.click(toggle);
    expect(f.player.setMuted).toHaveBeenLastCalledWith(false);
    expect(window.localStorage.getItem("voice.muted")).toBe("false");
  });

  it("storage throwing is ignored", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    const toggle = screen.getByRole("button", { name: /Sound/ });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
  });

  it("Replay on a partner bubble speaks it, even when muted", () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active(1)} onDone={() => {}} voice={f.voice} />);
    fireEvent.click(screen.getByRole("button", { name: /Sound/ }));
    const replays = screen.getAllByRole("button", { name: "Replay this reply" });
    expect(replays).toHaveLength(2);
    fireEvent.click(replays[0]);
    expect(f.player.speakAll).toHaveBeenLastCalledWith(OPENING);
    fireEvent.click(replays[1]);
    expect(f.player.speakAll).toHaveBeenLastCalledWith("Partner reply 1");
  });

  it("audio stops on Skip", async () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json({ status: "SKIPPED", turns: [], review: null })));
    const onDone = vi.fn();
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active(1)} onDone={onDone} voice={f.voice} />);
    f.player.stop.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Skip conversation" }));
    expect(f.player.stop).toHaveBeenCalled();
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it("a review play button speaks the corrected text through the player even when muted", async () => {
    const f = fakes();
    const analyzed: ConversationState = {
      status: "ANALYZED",
      turns: [
        { id: "p0", role: "partner", text: OPENING, turnIndex: 0, quickFix: null, corrections: null },
        { id: "l1", role: "learner", text: "I goed to work.", turnIndex: 1, quickFix: null, corrections: [{ turnId: "l1", original: "goed", corrected: "went", explanation: "Irregular past.", category: "grammar", severity: "major", grammarTopicId: null }] },
      ],
      review: { topIssues: [], counts: { minor: 0, moderate: 0, major: 1 }, errorsAdded: 1 },
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json(analyzed)));
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active(2)} onDone={() => {}} voice={f.voice} />);
    fireEvent.click(screen.getByRole("button", { name: "Sound on" }));
    expect(f.player.muted).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Finish & review" }));
    fireEvent.click(await screen.findByRole("button", { name: "Hear the corrected version: went" }));
    expect(f.player.speakAll).toHaveBeenLastCalledWith("went");
  });

  it("audio stops on Finish", async () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(new Promise<Response>(() => {})));
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active(2)} onDone={() => {}} voice={f.voice} />);
    f.player.stop.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Finish & review" }));
    expect(f.player.stop).toHaveBeenCalled();
    expect(await screen.findByText("Analysing your conversation...")).toBeInTheDocument();
  });

  it("audio and listening stop on unmount and on pagehide", () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn());
    const { unmount } = render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    f.player.stop.mockClear();
    window.dispatchEvent(new Event("pagehide"));
    expect(f.player.stop).toHaveBeenCalledTimes(1);
    f.player.stop.mockClear();
    unmount();
    expect(f.player.stop).toHaveBeenCalled();
    expect(f.speech.stop).toHaveBeenCalled();
  });

  it("removes the pagehide listener on unmount", () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn());
    const { unmount } = render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    unmount();
    f.player.stop.mockClear();
    f.speech.stop.mockClear();
    window.dispatchEvent(new Event("pagehide"));
    expect(f.player.stop).not.toHaveBeenCalled();
    expect(f.speech.stop).not.toHaveBeenCalled();
  });

  it("typing while listening stops the mic and keeps exactly what was typed", () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    fireEvent.click(micStart());
    f.sp("onInterim", "I goed");
    expect(textarea()).toHaveValue("I goed");
    type("I went");
    expect(f.speech.stop).toHaveBeenCalled();
    expect(micStart()).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText("Listening... tap to stop")).not.toBeInTheDocument();
    f.sp("onInterim", "I goed to");
    f.sp("onFinal", "I goed to work");
    f.sp("onEnd", "user");
    expect(textarea()).toHaveValue("I went");
  });

  it("a late final after Send does not refill the input", async () => {
    const f = fakes();
    const fetchMock = vi.fn().mockResolvedValueOnce(textStream("Nice."));
    vi.stubGlobal("fetch", fetchMock);
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    fireEvent.click(micStart());
    f.sp("onInterim", "hello there");
    enter();
    expect(body(fetchMock.mock.calls[0])).toEqual({ lessonId: "L1", mode: "WARMUP", text: "hello there" });
    f.sp("onFinal", "hello there friend");
    f.sp("onEnd", "user");
    await waitFor(() => expect(textarea()).toBeEnabled());
    expect(textarea()).toHaveValue("");
  });

  it("Replay while listening stops the mic first", () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    fireEvent.click(micStart());
    f.log.length = 0;
    fireEvent.click(screen.getByRole("button", { name: "Replay this reply" }));
    expect(f.log.indexOf("speech.stop")).toBeGreaterThanOrEqual(0);
    expect(f.log.indexOf("speech.stop")).toBeLessThan(f.log.indexOf(`speakAll:${OPENING}`));
    expect(micStart()).toHaveAttribute("aria-pressed", "false");
    f.sp("onFinal", "partner words");
    expect(textarea()).toHaveValue("");
  });

  it("a dropped stream never stores or speaks a partial connection-lost marker", async () => {
    const f = fakes();
    const s = manualStream();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(s.res));
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    type("Hello");
    enter();
    s.push("Sure, let us go there now.\n[conn");
    expect(await screen.findByText("Sure, let us go there now.")).toBeInTheDocument();
    s.error();
    expect(await screen.findByText(/connection was lost/i)).toBeInTheDocument();
    await waitFor(() => expect(textarea()).toBeEnabled());
    const list = screen.getByRole("list", { name: "Conversation" });
    expect(list).not.toHaveTextContent("[conn");
    expect(screen.getByText("Sure, let us go there now.")).toBeInTheDocument();
    expect(f.enqueued.join(" ")).not.toContain("[");
  });

  it.each([
    ["analysed", { status: "ANALYZED", turns: turnsWith(1), review: { topIssues: [], counts: { minor: 0, moderate: 0, major: 0 }, errorsAdded: 0 } }],
    ["skipped", { status: "SKIPPED", turns: turnsWith(1), review: null }],
    ["unavailable", { status: "UNAVAILABLE", turns: [], review: null }],
  ] as const)("no voice setup and no health fetch for a %s session", async (_name, initial) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const onDone = vi.fn();
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={initial as ConversationState} onDone={onDone} />);
    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("ConversationPanel local speech-to-text", () => {
  const services = (stt?: Health["stt"]) => async (): Promise<Health> => ({ partner: "up", tts: "up", stt });
  function setup(opts: Parameters<typeof fakes>[0] = {}) {
    const web = fakes(opts);
    const local = fakes();
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={{ ...web.voice, fallbackSpeech: local.speech }} />);
    return { web, local };
  }

  it("unsupported browser + server up -> records locally, the text appears after stop", async () => {
    const { web, local } = setup({ supported: false, reason: "missing", health: services("up") });
    expect(await screen.findByText("Mic: local")).toBeInTheDocument();
    expect(screen.queryByText("Voice input needs Chrome")).not.toBeInTheDocument();
    type("I think");
    fireEvent.click(micStart());
    expect(local.speech.start).toHaveBeenCalledTimes(1);
    expect(web.speech.start).not.toHaveBeenCalled();
    expect(screen.getByText("Recording (up to 1 minute) - the text appears when you stop")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Listening... tap to stop" }));
    expect(local.speech.stop).toHaveBeenCalled();
    local.sp("onTranscribing", "user");
    expect(screen.getByText("Transcribing...")).toBeInTheDocument();
    expect(micStart()).toBeDisabled();
    local.sp("onFinal", "maybe yes");
    local.sp("onEnd", "user");
    expect(textarea()).toHaveValue("I think maybe yes");
    expect(screen.queryByText("Transcribing...")).not.toBeInTheDocument();
    expect(micStart()).toBeEnabled();
  });

  it("Enter while recording or transcribing sends nothing and keeps the speech", async () => {
    const { local } = setup({ supported: false, reason: "missing", health: services("up") });
    await screen.findByText("Mic: local");
    type("I think");
    fireEvent.click(micStart());
    enter();
    expect(local.speech.stop).toHaveBeenCalledTimes(1);
    local.sp("onTranscribing", "user");
    enter();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    expect(fetch).not.toHaveBeenCalled();
    local.sp("onFinal", "it is good");
    local.sp("onEnd", "user");
    expect(textarea()).toHaveValue("I think it is good");
  });

  it("says so when nothing was recognised, until the next try", async () => {
    const { local } = setup({ supported: false, reason: "missing", health: services("up") });
    await screen.findByText("Mic: local");
    fireEvent.click(micStart());
    local.sp("onTranscribing", "user");
    local.sp("onFinal", "");
    local.sp("onEnd", "user");
    expect(screen.getByText("Didn't catch that - try again")).toBeInTheDocument();
    fireEvent.click(micStart());
    expect(screen.queryByText("Didn't catch that - try again")).not.toBeInTheDocument();
    local.sp("onTranscribing", "user");
    local.sp("onError", "failed");
    local.sp("onFinal", "");
    local.sp("onEnd", "error");
    expect(screen.queryByText("Didn't catch that - try again")).not.toBeInTheDocument();
    expect(screen.getByText("Speech recognition failed - try again or type")).toBeInTheDocument();
  });

  it("beeps once, when the time limit closes the mic, not when the text arrives", async () => {
    const { web, local } = setup({ supported: false, reason: "missing", health: services("up") });
    await screen.findByText("Mic: local");
    fireEvent.click(micStart());
    local.sp("onTranscribing", "idle");
    expect(web.beep).toHaveBeenCalledTimes(1);
    local.sp("onFinal", "Long story");
    local.sp("onEnd", "idle");
    expect(web.beep).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Mic stopped - tap to continue")).toBeInTheDocument();
  });

  it("typing while the text is on its way wins", async () => {
    const { local } = setup({ supported: false, reason: "missing", health: services("up") });
    await screen.findByText("Mic: local");
    fireEvent.click(micStart());
    local.sp("onTranscribing", "user");
    type("typed instead");
    local.sp("onFinal", "late words");
    expect(textarea()).toHaveValue("typed instead");
    expect(micStart()).toBeEnabled();
  });

  it("a network error moves the next tap to the local mic", async () => {
    const { web, local } = setup({ health: services("up") });
    await screen.findByText("Partner: online");
    fireEvent.click(micStart());
    expect(web.speech.start).toHaveBeenCalledTimes(1);
    web.sp("onError", "network");
    web.sp("onFinal", "");
    web.sp("onEnd", "error");
    expect(screen.getByText("Mic: local")).toBeInTheDocument();
    expect(screen.getByText("Mic stopped - tap to continue")).toBeInTheDocument();
    fireEvent.click(micStart());
    expect(web.speech.start).toHaveBeenCalledTimes(1);
    expect(local.speech.start).toHaveBeenCalledTimes(1);
  });

  it.each(["down", "off", undefined] as const)("server %s -> the hints stay as they were", async (stt) => {
    setup({ supported: false, reason: "missing", health: services(stt) });
    await screen.findByText("Partner: online");
    expect(screen.getByText("Mic: needs Chrome")).toBeInTheDocument();
    expect(micStart()).toBeDisabled();
  });

  it("an insecure page and a blocked mic never switch", async () => {
    setup({ supported: false, reason: "insecure", health: services("up") });
    await screen.findByText("Partner: online");
    expect(screen.getByText("Mic: needs HTTPS")).toBeInTheDocument();
    cleanup();
    const { web, local } = setup({ health: services("up") });
    await screen.findByText("Partner: online");
    fireEvent.click(micStart());
    web.sp("onError", "blocked");
    web.sp("onEnd", "error");
    expect(screen.getByText("Mic: blocked")).toBeInTheDocument();
    fireEvent.click(micStart());
    expect(local.speech.start).not.toHaveBeenCalled();
  });

  it("a working Web Speech is never replaced", async () => {
    const { web, local } = setup({ health: services("up") });
    await screen.findByText("Partner: online");
    fireEvent.click(micStart());
    web.sp("onFinal", "Hello");
    web.sp("onEnd", "user");
    expect(screen.getByText("Mic: ready")).toBeInTheDocument();
    expect(local.speech.start).not.toHaveBeenCalled();
  });

  it("leaving the page stops the local recording", async () => {
    const { local } = setup({ supported: false, reason: "missing", health: services("up") });
    await screen.findByText("Mic: local");
    fireEvent.click(micStart());
    cleanup();
    expect(local.speech.stop).toHaveBeenCalled();
  });
});

describe("fetchHealthFromApi with speech-to-text", () => {
  it("passes stt through; a body without it still parses", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json({ partner: "up", tts: "up", stt: "up" })).mockResolvedValueOnce(json({ partner: "up", tts: "up" })));
    expect(await fetchHealthFromApi()).toEqual({ partner: "up", tts: "up", stt: "up" });
    expect(await fetchHealthFromApi()).toEqual({ partner: "up", tts: "up" });
  });
});

describe("ConversationPanel partner state", () => {
  const badge = () => document.querySelector("[data-partner-state]");
  const setup = (res: Response, initial = active()) => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(res));
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={initial} onDone={() => {}} voice={f.voice} />);
    return f;
  };

  it("goes Your turn -> Thinking -> Speaking -> Your turn", async () => {
    const s = manualStream();
    const f = setup(s.res);
    expect(badge()).toHaveTextContent("Your turn");
    type("Hello");
    enter();
    await waitFor(() => expect(badge()).toHaveTextContent("Thinking"));
    const bubble = screen.getByText("Partner is thinking");
    expect(bubble).toHaveClass("sr-only");
    expect(screen.queryByText("Partner is typing...")).not.toBeInTheDocument();
    s.push('{"fix":null}\n');
    await act(async () => {});
    expect(badge()).toHaveTextContent("Thinking");
    s.push("That sounds nice. ");
    await waitFor(() => expect(badge()).toHaveTextContent("Speaking"));
    f.emitSpeaking(true);
    s.close();
    await waitFor(() => expect(textarea()).toBeEnabled());
    expect(badge()).toHaveTextContent("Speaking"); // the audio is still playing
    f.emitSpeaking(false);
    expect(badge()).toHaveTextContent("Your turn");
  });

  it("shows Listening while the mic is on", () => {
    const f = setup(json({}));
    f.emitSpeaking(true);
    fireEvent.click(micStart());
    expect(badge()).toHaveTextContent("Listening");
  });

  it("still shows Thinking and Speaking for the reply to the last allowed message", async () => {
    const s = manualStream();
    setup(s.res, active(MAX_TURNS - 1));
    type("Bye");
    enter();
    await waitFor(() => expect(badge()).toHaveTextContent("Thinking"));
    s.push('{"fix":null}\nBye for now. ');
    await waitFor(() => expect(badge()).toHaveTextContent("Speaking"));
    s.close();
    await waitFor(() => expect(badge()).toBeNull());
  });

  it("is hidden while the partner is offline and at the turn limit", async () => {
    setup(json({ error: "partner_unavailable" }, 503));
    type("Hello");
    enter();
    expect(await screen.findByText("Conversation partner is offline")).toBeInTheDocument();
    expect(badge()).toBeNull();
    cleanup();
    setup(json({}), active(MAX_TURNS));
    expect(screen.getByText("You've reached the turn limit")).toBeInTheDocument();
    expect(badge()).toBeNull();
  });
});

describe("ConversationPanel voice in a finished review", () => {
  const reviewed: ConversationState = {
    status: "ANALYZED",
    turns: [
      { id: "p0", role: "partner", text: OPENING, turnIndex: 0, quickFix: null, corrections: null },
      { id: "l1", role: "learner", text: "I goed home.", turnIndex: 1, quickFix: null, corrections: [
        { turnId: "l1", original: "goed", corrected: "went", explanation: "Irregular.", category: "grammar", severity: "major", grammarTopicId: null },
      ] },
    ],
    review: { topIssues: [], counts: { minor: 0, moderate: 0, major: 1 }, errorsAdded: 1 },
  };

  /** The learner finishes a conversation in this mount; the server answers with the review. */
  async function finishInto(f: ReturnType<typeof fakes>) {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json(reviewed)));
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active(3)} onDone={() => {}} voice={f.voice} />);
    fireEvent.click(screen.getByRole("button", { name: /Finish/ }));
    await screen.findByText("Conversation review");
  }

  it("Say it starts the mic right after Hear and marks the phrase", async () => {
    const f = fakes();
    await finishInto(f);
    fireEvent.click(screen.getByRole("button", { name: "Hear the corrected version: went" }));
    expect(f.player.speakAll).toHaveBeenCalledWith("went");

    fireEvent.click(screen.getByRole("button", { name: "Say it: went" }));
    expect(f.log.slice(-2)).toEqual(["stop", "speech.start"]); // the partner goes quiet first
    f.sp("onInterim", "I went");
    expect(screen.getByText("Got it")).toBeInTheDocument();
    f.sp("onFinal", "I went");
    f.sp("onEnd", "user");
    expect(screen.getByRole("button", { name: "Say it: went" })).toBeEnabled();
  });

  it("no Say it when speech input cannot work here; Hear stays", async () => {
    const f = fakes({ supported: false, reason: "missing" });
    await finishInto(f);
    expect(screen.queryByRole("button", { name: /^Say it/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hear the corrected version: went" })).toBeInTheDocument();
  });
});

describe("fetchHealthFromApi", () => {
  it.each([
    ["non-ok", () => Promise.resolve(json({ partner: "up", tts: "up" }, 500))],
    ["bad body", () => Promise.resolve(json({ partner: "maybe", tts: "up" }))],
    ["not json", () => Promise.resolve(new Response("oops", { status: 200 }))],
    ["throw", () => Promise.reject(new TypeError("network"))],
  ])("%s -> null", async (_name, impl) => {
    vi.stubGlobal("fetch", vi.fn(impl));
    expect(await fetchHealthFromApi()).toBeNull();
  });

  it("valid body -> the health object", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json({ partner: "up", tts: "down" })));
    expect(await fetchHealthFromApi()).toEqual({ partner: "up", tts: "down" });
  });

  it("the panel shows unknown when the default health check fails", async () => {
    const f = fakes();
    const fetchMock = vi.fn().mockResolvedValue(json({}, 500));
    vi.stubGlobal("fetch", fetchMock);
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={{ player: f.player, speech: f.speech }} />);
    expect(await screen.findByText("Partner: unknown")).toBeInTheDocument();
    expect(fetchMock.mock.calls[0][0]).toBe("/api/health");
  });
});

const FIX = { original: "goed", corrected: "I went to work", note: "Irregular past tense." };
const header = (fix: typeof FIX | null = null) => `${JSON.stringify({ fix })}\n`;
const listeningBtn = () => screen.getByRole("button", { name: "Listening... tap to stop" });

describe("ConversationPanel voice (M5c)", () => {
  it("speaks the quick fix before the first partner sentence", async () => {
    const f = fakes();
    const s = manualStream();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(s.res));
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    type("I goed to work.");
    enter();
    s.push(`${header(FIX)}That sounds really interesting. What `);
    expect(await screen.findByText(/That sounds really interesting\. What/)).toBeInTheDocument();
    await waitFor(() => expect(f.enqueued).toEqual(["Quick fix: I went to work.", "That sounds really interesting."]));
    s.push("do you do there?");
    s.close();
    await waitFor(() => expect(textarea()).toBeEnabled());
    expect(f.enqueued).toEqual(["Quick fix: I went to work.", "That sounds really interesting.", "What do you do there?"]);
  });

  it("does not add a second full stop to a corrected sentence that already ends one", async () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(textStream(header({ ...FIX, corrected: "I went to work." }), "Nice.")));
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    type("I goed to work.");
    enter();
    await waitFor(() => expect(textarea()).toBeEnabled());
    expect(f.enqueued).toEqual(["Quick fix: I went to work.", "Nice."]);
  });

  it("no fix -> nothing extra is spoken", async () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(textStream(header(null), "Nice.")));
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    type("I went to work.");
    enter();
    await waitFor(() => expect(textarea()).toBeEnabled());
    expect(f.enqueued).toEqual(["Nice."]);
  });

  it("muted -> the quick fix is not spoken (the strip still shows)", async () => {
    window.localStorage.setItem("voice.muted", "true");
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(textStream(header(FIX), "Nice.")));
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    await waitFor(() => expect(f.player.setMuted).toHaveBeenCalledWith(true));
    type("I goed to work.");
    enter();
    expect(await screen.findByText("Quick fix:")).toBeInTheDocument();
    await waitFor(() => expect(textarea()).toBeEnabled());
    expect(f.enqueued).toEqual([]);
  });

  it("while listening: label, pulse under motion-safe plus a ring, and a Hearing line above the input", () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    expect(micStart().className).not.toContain("animate-pulse");
    fireEvent.click(micStart());
    const btn = listeningBtn();
    expect(btn).toHaveAttribute("aria-pressed", "true");
    expect(btn.className).toContain("motion-safe:animate-pulse");
    expect(btn.className).toMatch(/(^|\s)ring-2(\s|$)/);
    f.sp("onInterim", "I think maybe");
    const hearing = screen.getByText(/^Hearing:/);
    expect(hearing).toHaveTextContent("Hearing: I think maybe");
    // above the input
    expect(hearing.compareDocumentPosition(textarea()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    f.sp("onFinal", "I think maybe");
    f.sp("onEnd", "user");
    expect(screen.queryByText(/^Hearing:/)).not.toBeInTheDocument();
  });

  it.each(["idle", "service", "error"] as const)("onEnd %s -> one beep, a Mic stopped status, text kept", (reason) => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    fireEvent.click(micStart());
    f.sp("onInterim", "hello there");
    f.sp("onFinal", "hello there");
    f.sp("onEnd", reason);
    expect(f.beep).toHaveBeenCalledTimes(1);
    const hint = screen.getByText("Mic stopped - tap to continue");
    expect(hint.closest("[role=status]")).not.toBeNull();
    expect(textarea()).toHaveValue("hello there");
    expect(micStart()).toHaveAttribute("aria-pressed", "false");
  });

  it("onEnd user -> no beep, no hint, text kept", () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    fireEvent.click(micStart());
    f.sp("onInterim", "hello");
    fireEvent.click(listeningBtn());
    f.sp("onFinal", "hello");
    f.sp("onEnd", "user");
    expect(f.beep).not.toHaveBeenCalled();
    expect(screen.queryByText("Mic stopped - tap to continue")).not.toBeInTheDocument();
    expect(textarea()).toHaveValue("hello");
  });

  it("the Mic stopped hint clears when the mic starts again", () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    fireEvent.click(micStart());
    f.sp("onFinal", "");
    f.sp("onEnd", "idle");
    expect(screen.getByText("Mic stopped - tap to continue")).toBeInTheDocument();
    fireEvent.click(micStart());
    expect(screen.queryByText("Mic stopped - tap to continue")).not.toBeInTheDocument();
  });

  it("the Mic stopped hint clears when a message is sent", async () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(textStream(header(null), "Nice.")));
    render(<ConversationPanel mode="WARMUP" lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    fireEvent.click(micStart());
    f.sp("onFinal", "hello");
    f.sp("onEnd", "service");
    expect(screen.getByText("Mic stopped - tap to continue")).toBeInTheDocument();
    enter();
    expect(screen.queryByText("Mic stopped - tap to continue")).not.toBeInTheDocument();
    await waitFor(() => expect(textarea()).toBeEnabled());
  });
});
