import { describe, it, expect, vi, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { WarmupState, WarmupTurn } from "@/lib/conversation/session";
import type { TtsPlayer, VoiceMode } from "@/lib/voice/ttsPlayer";
import type { SpeechHandlers, SpeechInput } from "@/lib/voice/stt";
import { ConversationPanel } from "./ConversationPanel";
import type { Health } from "./useVoice";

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
  return { res, push: (s: string) => ctrl.enqueue(enc.encode(s)), close: () => ctrl.close() };
}

const OPENING = "Hi! Let's talk about work. What do you do?";
const turnsWith = (learner: number): WarmupTurn[] => {
  const turns: WarmupTurn[] = [{ id: "p0", role: "partner", text: OPENING, turnIndex: 0, corrections: null }];
  for (let i = 1; i <= learner; i++) {
    turns.push({ id: `l${i}`, role: "learner", text: `Learner message ${i}`, turnIndex: 2 * i - 1, corrections: null });
    turns.push({ id: `p${i}`, role: "partner", text: `Partner reply ${i}`, turnIndex: 2 * i, corrections: null });
  }
  return turns;
};
const active = (learner = 0): WarmupState => ({ status: "ACTIVE", turns: turnsWith(learner), review: null });
const body = (call: unknown[]) => JSON.parse((call[1] as RequestInit).body as string);
const textarea = () => screen.getByRole("textbox", { name: "Your message" });
const type = (text: string) => fireEvent.change(textarea(), { target: { value: text } });
const enter = () => fireEvent.keyDown(textarea(), { key: "Enter" });
const never = () => new Promise<Health | null>(() => {});

function fakes(opts: { mode?: VoiceMode; supported?: boolean; health?: () => Promise<Health | null> } = {}) {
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
    start: vi.fn((h: SpeechHandlers) => {
      handlers = h;
      log.push("speech.start");
    }),
    stop: vi.fn(() => log.push("speech.stop")),
  } satisfies SpeechInput;
  const fetchHealth = vi.fn(opts.health ?? never);
  return {
    log,
    enqueued,
    player,
    speech,
    voice: { player, speech, fetchHealth },
    emitMode: (m: VoiceMode) => act(() => {
      state.mode = m;
      for (const cb of [...modeCbs]) cb(m);
    }),
    emitSpeaking: (s: boolean) => act(() => {
      for (const cb of [...speakingCbs]) cb(s);
    }),
    /** Calls a speech handler inside act(). */
    sp: <K extends keyof SpeechHandlers>(k: K, ...args: Parameters<SpeechHandlers[K]>) =>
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
    render(<ConversationPanel lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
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
    render(<ConversationPanel lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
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
    render(<ConversationPanel lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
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
    render(<ConversationPanel lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    type("I think");
    fireEvent.click(micStart());
    const stopBtn = screen.getByRole("button", { name: "Stop speaking" });
    expect(stopBtn).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Listening...")).toBeInTheDocument();
    f.sp("onInterim", "maybe");
    expect(textarea()).toHaveValue("I think maybe");
    f.sp("onInterim", "maybe yes");
    expect(textarea()).toHaveValue("I think maybe yes");
    f.sp("onFinal", "maybe yes I do");
    expect(textarea()).toHaveValue("I think maybe yes I do");
    f.sp("onEnd", "silence");
    expect(micStart()).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText("Listening...")).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    enter();
    expect(fetchMock.mock.calls[0][0]).toBe("/api/conversation/turn");
    expect(body(fetchMock.mock.calls[0])).toEqual({ lessonId: "L1", text: "I think maybe yes I do" });
    await waitFor(() => expect(textarea()).toBeEnabled());
  });

  it("clicking the mic while listening stops recognition", () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    fireEvent.click(micStart());
    fireEvent.click(screen.getByRole("button", { name: "Stop speaking" }));
    expect(f.speech.stop).toHaveBeenCalled();
  });

  it("pressing the mic stops partner audio before listening", () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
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
    render(<ConversationPanel lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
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
    render(<ConversationPanel lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    expect(micStart()).toBeDisabled();
    expect(screen.getByText("Voice input needs Chrome")).toBeInTheDocument();
    expect(screen.getByText("Mic: needs Chrome")).toBeInTheDocument();
  });

  it("blocked microphone shows a hint and the mic line", () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    expect(screen.getByText("Mic: ready")).toBeInTheDocument();
    fireEvent.click(micStart());
    f.sp("onError", "blocked");
    f.sp("onFinal", "");
    f.sp("onEnd", "service");
    expect(screen.getByText("Microphone blocked - allow it in the browser")).toBeInTheDocument();
    expect(screen.getByText("Mic: blocked")).toBeInTheDocument();
  });

  it("network error shows a hint and keeps the recognised text", () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    fireEvent.click(micStart());
    f.sp("onInterim", "hello wor");
    f.sp("onError", "network");
    f.sp("onFinal", "");
    f.sp("onEnd", "service");
    expect(screen.getByText("Speech recognition unavailable (needs internet)")).toBeInTheDocument();
    expect(textarea()).toHaveValue("hello wor");
  });

  it("indicators: partner online, browser voice when Kokoro is down, off on mode change", async () => {
    const f = fakes({ health: () => Promise.resolve({ partner: "up", tts: "down" }) });
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    const region = screen.getByRole("status", { name: "Services" });
    expect(await screen.findByText("Partner: online")).toBeInTheDocument();
    expect(region).toHaveTextContent("Voice: browser voice");
    f.emitMode("off");
    expect(region).toHaveTextContent("Voice: off");
  });

  it("indicators: Kokoro when up, partner offline", async () => {
    const f = fakes({ health: () => Promise.resolve({ partner: "down", tts: "up" }) });
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    expect(await screen.findByText("Partner: offline")).toBeInTheDocument();
    expect(screen.getByText("Voice: Kokoro")).toBeInTheDocument();
  });

  it("indicators: health failing shows unknown", async () => {
    const f = fakes({ health: () => Promise.reject(new Error("down")) });
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    expect(await screen.findByText("Partner: unknown")).toBeInTheDocument();
    expect(screen.getByText("Voice: unknown")).toBeInTheDocument();
  });

  it("sound toggle flips aria-pressed, mutes the player and persists", () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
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
    render(<ConversationPanel lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    const toggle = screen.getByRole("button", { name: /Sound/ });
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "false");
  });

  it("Replay on a partner bubble speaks it, even when muted", () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn());
    render(<ConversationPanel lessonId="L1" initial={active(1)} onDone={() => {}} voice={f.voice} />);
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
    render(<ConversationPanel lessonId="L1" initial={active(1)} onDone={onDone} voice={f.voice} />);
    f.player.stop.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Skip conversation" }));
    expect(f.player.stop).toHaveBeenCalled();
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it("audio stops on Finish", async () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(new Promise<Response>(() => {})));
    render(<ConversationPanel lessonId="L1" initial={active(2)} onDone={() => {}} voice={f.voice} />);
    f.player.stop.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Finish & review" }));
    expect(f.player.stop).toHaveBeenCalled();
    expect(await screen.findByText("Analysing your conversation...")).toBeInTheDocument();
  });

  it("audio and listening stop on unmount and on pagehide", () => {
    const f = fakes();
    vi.stubGlobal("fetch", vi.fn());
    const { unmount } = render(<ConversationPanel lessonId="L1" initial={active()} onDone={() => {}} voice={f.voice} />);
    f.player.stop.mockClear();
    window.dispatchEvent(new Event("pagehide"));
    expect(f.player.stop).toHaveBeenCalledTimes(1);
    f.player.stop.mockClear();
    unmount();
    expect(f.player.stop).toHaveBeenCalled();
    expect(f.speech.stop).toHaveBeenCalled();
  });
});
