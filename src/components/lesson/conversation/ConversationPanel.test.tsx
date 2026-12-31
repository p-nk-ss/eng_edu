import { describe, it, expect, vi, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ConversationState, ConversationTurnView } from "@/lib/conversation/session";
import { ConversationPanel } from "./ConversationPanel";
import type { VoiceDeps } from "./useVoice";

afterEach(() => vi.unstubAllGlobals());

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const enc = new TextEncoder();
const textStream = (...chunks: string[]) =>
  new Response(new ReadableStream({ start(c) { for (const ch of chunks) c.enqueue(enc.encode(ch)); c.close(); } }), { status: 200 });
/** A stream the test feeds by hand. */
function manualStream() {
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  const res = new Response(new ReadableStream<Uint8Array>({ start(c) { ctrl = c; } }), { status: 200 });
  return { res, push: (s: string) => ctrl.enqueue(enc.encode(s)), close: () => ctrl.close() };
}

/** M5b seam: silent player, idle speech input, a health check that never settles - no extra fetches. */
const quietVoice = (): VoiceDeps => ({
  player: {
    mode: "kokoro",
    muted: false,
    enqueue: () => {},
    speakAll: () => {},
    stop: () => {},
    setMuted: () => {},
    onModeChange: () => () => {},
    onSpeakingChange: () => () => {},
  },
  speech: { supported: true, start: () => {}, stop: () => {} },
  fetchHealth: () => new Promise(() => {}),
});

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
const enter = (shiftKey = false) => fireEvent.keyDown(textarea(), { key: "Enter", shiftKey });

const analyzedState = (): ConversationState => ({
  status: "ANALYZED",
  turns: [
    { id: "p0", role: "partner", text: OPENING, turnIndex: 0, quickFix: null, corrections: null },
    { id: "l1", role: "learner", text: "I goed to work.", turnIndex: 1, quickFix: null, corrections: [{ turnId: "l1", original: "goed", corrected: "went", explanation: "Irregular past.", category: "grammar", severity: "major", grammarTopicId: null }] },
    { id: "p1", role: "partner", text: "Nice.", turnIndex: 2, quickFix: null, corrections: null },
    { id: "l2", role: "learner", text: "Yes.", turnIndex: 3, quickFix: null, corrections: [] },
  ],
  review: { topIssues: ["Irregular past tense"], counts: { minor: 0, moderate: 0, major: 1 }, errorsAdded: 2 },
});

describe("ConversationPanel", () => {
  it("starts the session when it has not been started and shows the partner opening", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json(active()));
    vi.stubGlobal("fetch", fetchMock);
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={{ status: null, turns: [], review: null }} onDone={() => {}} />);
    expect(await screen.findByText(OPENING)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/conversation/start");
    expect(body(fetchMock.mock.calls[0])).toEqual({ lessonId: "L1", mode: "WARMUP" });
  });

  it("sends on Enter, shows the learner bubble at once and streams the partner reply", async () => {
    const s = manualStream();
    const fetchMock = vi.fn().mockResolvedValueOnce(s.res);
    vi.stubGlobal("fetch", fetchMock);
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={active()} onDone={() => {}} />);
    expect(screen.getByText("Warm-up conversation")).toBeInTheDocument();
    expect(screen.getByText("0 of 10")).toBeInTheDocument();
    type("I work in a bank.");
    enter();
    expect(screen.getByText("I work in a bank.")).toBeInTheDocument();
    expect(fetchMock.mock.calls[0][0]).toBe("/api/conversation/turn");
    expect(body(fetchMock.mock.calls[0])).toEqual({ lessonId: "L1", mode: "WARMUP", text: "I work in a bank." });
    await waitFor(() => expect(textarea()).toBeDisabled());
    s.push(header(null));
    s.push("That sounds ");
    expect(await screen.findByText("That sounds")).toBeInTheDocument();
    s.push("interesting!");
    s.close();
    expect(await screen.findByText("That sounds interesting!")).toBeInTheDocument();
    await waitFor(() => expect(textarea()).toBeEnabled());
    expect(screen.getByText("1 of 10")).toBeInTheDocument();
    expect(textarea()).toHaveValue("");
  });

  it("keeps the transcript scrolled to the newest message", async () => {
    const s = manualStream();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(s.res));
    const setScrollTop = vi.spyOn(Element.prototype, "scrollTop", "set");
    try {
      render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={active()} onDone={() => {}} />);
      const list = screen.getByRole("list", { name: "Conversation" });
      setScrollTop.mockClear();
      type("New message");
      enter();
      expect(setScrollTop.mock.contexts).toContain(list);
      setScrollTop.mockClear();
      s.push("Streaming reply");
      await screen.findByText("Streaming reply");
      await waitFor(() => expect(setScrollTop.mock.contexts).toContain(list)); // set in an effect after the text appears
      s.close();
      await waitFor(() => expect(textarea()).toBeEnabled());
    } finally {
      setScrollTop.mockRestore();
    }
  });

  it("409 busy removes the learner bubble, restores the text and explains", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json({ error: "busy" }, 409)));
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={active()} onDone={() => {}} />);
    type("Second try");
    enter();
    expect(await screen.findByText("The partner is still replying - wait a moment and send again.")).toBeInTheDocument();
    expect(textarea()).toHaveValue("Second try");
    expect(within(screen.getByRole("list", { name: "Conversation" })).queryByText("Second try")).not.toBeInTheDocument();
    expect(screen.getByText("0 of 10")).toBeInTheDocument();
    await waitFor(() => expect(textarea()).toBeEnabled());
  });

  it("strips the connection-lost marker even when it arrives split across chunks", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(textStream("Sure, let", "'s go\n[conne", "ction lost]")));
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={active()} onDone={() => {}} />);
    type("Hello");
    enter();
    expect(await screen.findByText("Sure, let's go")).toBeInTheDocument();
    expect(screen.getByText(/connection was lost/i)).toHaveAttribute("role", "status");
    expect(screen.queryByText(/\[conne/)).not.toBeInTheDocument();
    await waitFor(() => expect(textarea()).toBeEnabled());
  });

  it("Shift+Enter does not send", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={active()} onDone={() => {}} />);
    type("Line one");
    enter(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows a dropped connection as a notice, not as partner text", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(textStream("Well, I ", "think\n[connection lost]")));
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={active()} onDone={() => {}} />);
    type("Hello");
    enter();
    expect(await screen.findByText("Well, I think")).toBeInTheDocument();
    expect(screen.getByText(/connection was lost/i)).toHaveAttribute("role", "status");
    expect(screen.queryByText(/\[connection lost\]/)).not.toBeInTheDocument();
    await waitFor(() => expect(textarea()).toBeEnabled());
  });

  it("Finish & review is disabled below 2 learner turns, enabled from 2, primary from 10", () => {
    const { unmount } = render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={active(1)} onDone={() => {}} />);
    expect(screen.getByRole("button", { name: "Finish & review" })).toBeDisabled();
    unmount();
    const r2 = render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={active(2)} onDone={() => {}} />);
    const finish2 = screen.getByRole("button", { name: "Finish & review" });
    expect(finish2).toBeEnabled();
    expect(finish2).not.toHaveClass("bg-primary");
    r2.unmount();
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={active(10)} onDone={() => {}} />);
    expect(screen.getByRole("button", { name: "Finish & review" })).toHaveClass("bg-primary");
    expect(screen.getByText("10 of 10")).toBeInTheDocument();
  });

  it("replaces the textarea at the turn limit", () => {
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={active(14)} onDone={() => {}} />);
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.getByText("You've reached the turn limit")).toBeInTheDocument();
  });

  it("offline keeps the text: 503 shows the offline state, Try again resends the same text", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ error: "partner_unavailable" }, 503))
      .mockResolvedValueOnce(textStream("Welcome back!"));
    vi.stubGlobal("fetch", fetchMock);
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={active()} onDone={() => {}} />);
    type("Are you there?");
    enter();
    expect(await screen.findByText("Conversation partner is offline")).toBeInTheDocument();
    expect(textarea()).toHaveValue("Are you there?");
    expect(screen.queryByText("Are you there?", { selector: "li *, li" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Skip conversation" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Welcome back!")).toBeInTheDocument();
    expect(body(fetchMock.mock.calls[1])).toEqual({ lessonId: "L1", mode: "WARMUP", text: "Are you there?" });
    expect(screen.queryByText("Conversation partner is offline")).not.toBeInTheDocument();
    await waitFor(() => expect(textarea()).toBeEnabled());
  });

  it("Skip finishes with skip and calls onDone", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ status: "SKIPPED", turns: [], review: null }));
    vi.stubGlobal("fetch", fetchMock);
    const onDone = vi.fn();
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={active(1)} onDone={onDone} />);
    fireEvent.click(screen.getByRole("button", { name: "Skip conversation" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/conversation/finish");
    expect(body(fetchMock.mock.calls[0])).toEqual({ lessonId: "L1", mode: "WARMUP", action: "skip" });
  });

  it("Skip stays enabled while a turn is pending: it aborts the turn, posts skip, calls onDone, shows no error", async () => {
    let turnSignal: AbortSignal | undefined;
    const pendingTurn = (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        turnSignal = init.signal ?? undefined;
        turnSignal?.addEventListener("abort", () => reject(new DOMException("The operation was aborted.", "AbortError")));
      });
    const fetchMock = vi.fn()
      .mockImplementationOnce(pendingTurn)
      .mockResolvedValueOnce(json({ status: "SKIPPED", turns: [], review: null }));
    vi.stubGlobal("fetch", fetchMock);
    const onDone = vi.fn();
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={active(2)} onDone={onDone} />);
    type("Hello there");
    enter();
    await waitFor(() => expect(textarea()).toBeDisabled());
    expect(screen.getByRole("button", { name: "Finish & review" })).toBeDisabled();
    const skipBtn = screen.getByRole("button", { name: "Skip conversation" });
    expect(skipBtn).toBeEnabled();
    expect(turnSignal?.aborted).toBe(false);

    fireEvent.click(skipBtn);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(turnSignal?.aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe("/api/conversation/finish");
    expect(body(fetchMock.mock.calls[1])).toEqual({ lessonId: "L1", mode: "WARMUP", action: "skip" });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("Conversation partner is offline")).not.toBeInTheDocument();
  });

  it("Skip while the reply streams aborts the turn and finishes with skip", async () => {
    const s = manualStream();
    let turnSignal: AbortSignal | undefined;
    const fetchMock = vi.fn()
      .mockImplementationOnce((_url: string, init: RequestInit) => {
        turnSignal = init.signal ?? undefined;
        return Promise.resolve(s.res);
      })
      .mockResolvedValueOnce(json({ status: "SKIPPED", turns: [], review: null }));
    vi.stubGlobal("fetch", fetchMock);
    const onDone = vi.fn();
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={active(2)} onDone={onDone} />);
    type("Hello there");
    enter();
    s.push("Half a rep");
    expect(await screen.findByText("Half a rep")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Finish & review" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Skip conversation" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(turnSignal?.aborted).toBe(true);
    expect(body(fetchMock.mock.calls[1])).toEqual({ lessonId: "L1", mode: "WARMUP", action: "skip" });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("Skip while the quick-fix header is still incomplete: no quick fix is shown or voiced afterwards", async () => {
    const s = manualStream();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(s.res)
      .mockResolvedValueOnce(json({ status: "SKIPPED", turns: [], review: null }));
    vi.stubGlobal("fetch", fetchMock);
    const voice = quietVoice();
    const enqueue = vi.fn();
    const speakAll = vi.fn();
    voice.player = { ...voice.player!, enqueue, speakAll };
    const onDone = vi.fn();
    render(<ConversationPanel mode="WARMUP" voice={voice} lessonId="L1" initial={active(2)} onDone={onDone} />);
    type("I goed to work.");
    enter();
    // the whole header JSON arrived, but not its newline yet
    s.push(JSON.stringify({ fix: { original: "goed", corrected: "went", note: "Irregular past tense." } }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Skip conversation" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(screen.queryAllByText("Quick fix:")).toHaveLength(0);
    expect(enqueue).not.toHaveBeenCalled();
    expect(speakAll).not.toHaveBeenCalled();
  });

  it("Finish analyses, then shows the review; Continue calls onDone", async () => {
    let resolve!: (r: Response) => void;
    const fetchMock = vi.fn().mockReturnValueOnce(new Promise<Response>((r) => { resolve = r; }));
    vi.stubGlobal("fetch", fetchMock);
    const onDone = vi.fn();
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={active(2)} onDone={onDone} />);
    fireEvent.click(screen.getByRole("button", { name: "Finish & review" }));
    expect(await screen.findByText("Analysing your conversation...")).toBeInTheDocument();
    expect(body(fetchMock.mock.calls[0])).toEqual({ lessonId: "L1", mode: "WARMUP", action: "review" });
    resolve(json(analyzedState()));
    expect(await screen.findByText("What to review")).toBeInTheDocument();
    expect(screen.getByText("goed", { selector: "mark" })).toBeInTheDocument();
    expect(screen.getAllByText("major").length).toBeGreaterThan(0);
    expect(screen.getByText("went")).toBeInTheDocument();
    expect(screen.getByText("Irregular past.")).toBeInTheDocument();
    expect(screen.getByText("2 mistakes added to your review list")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Continue to exercises" }));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("analysis failure offers Try again and Continue without review (skip, then onDone)", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ error: "analysis unavailable" }, 502))
      .mockResolvedValueOnce(json({ error: "analysis unavailable" }, 502))
      .mockResolvedValueOnce(json({ status: "SKIPPED", turns: [], review: null }));
    vi.stubGlobal("fetch", fetchMock);
    const onDone = vi.fn();
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={active(3)} onDone={onDone} />);
    fireEvent.click(screen.getByRole("button", { name: "Finish & review" }));
    expect(await screen.findByText(/Couldn't analyse/)).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Try again" })));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/Couldn't analyse/)).toBeInTheDocument();
    expect(body(fetchMock.mock.calls[1])).toEqual({ lessonId: "L1", mode: "WARMUP", action: "review" });
    fireEvent.click(screen.getByRole("button", { name: "Continue without review" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(body(fetchMock.mock.calls[2])).toEqual({ lessonId: "L1", mode: "WARMUP", action: "skip" });
  });

  it("a non-502 finish failure shows the server error, not the analysis copy", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(json({ error: "Lesson L1: not found" }, 404)));
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={active(2)} onDone={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Finish & review" }));
    expect(await screen.findByText("Lesson L1: not found")).toBeInTheDocument();
    expect(screen.queryByText(/Couldn't analyse/)).not.toBeInTheDocument();
  });

  it("renders the review directly for an analysed session", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={analyzedState()} onDone={() => {}} />);
    expect(screen.getByText("What to review")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["SKIPPED", "UNAVAILABLE"] as const)("calls onDone immediately for a %s session", async (status) => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const onDone = vi.fn();
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={{ status, turns: turnsWith(1), review: null }} onDone={onDone} />);
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

const FIX = { original: "goed", corrected: "went", note: "Irregular past tense." };
const header = (fix: typeof FIX | null = null) => `${JSON.stringify({ fix })}\n`;
/** The strip under a learner bubble, found by its "Quick fix:" label. */
const strips = () => screen.queryAllByText("Quick fix:").map((el) => el.closest("[data-quick-fix]") as HTMLElement);

describe("ConversationPanel quick fix (M5c stream header)", () => {
  it("a header split across chunks is parsed; partner text after it renders unchanged", async () => {
    const h = header(FIX);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(textStream(h.slice(0, 15), h.slice(15) + "Nice", " story.")));
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={active()} onDone={() => {}} />);
    type("I goed to work.");
    enter();
    expect(await screen.findByText("Nice story.")).toBeInTheDocument();
    await waitFor(() => expect(textarea()).toBeEnabled());
    const list = screen.getByRole("list", { name: "Conversation" });
    expect(list).not.toHaveTextContent("fix\"");
    expect(list).not.toHaveTextContent("{");
    expect(strips()).toHaveLength(1);
  });

  it("a first chunk with the header and partner text: no fix -> no strip, text streams", async () => {
    const s = manualStream();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(s.res));
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={active()} onDone={() => {}} />);
    type("I work in a bank.");
    enter();
    s.push(`${header(null)}That sounds `);
    expect(await screen.findByText("That sounds")).toBeInTheDocument();
    s.push("interesting!");
    s.close();
    expect(await screen.findByText("That sounds interesting!")).toBeInTheDocument();
    await waitFor(() => expect(textarea()).toBeEnabled());
    expect(strips()).toHaveLength(0);
    expect(screen.getByRole("list", { name: "Conversation" })).not.toHaveTextContent("null");
  });

  it("a malformed header line is dropped; the rest is partner text, no strip", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(textStream('{"fix":oops}\nHello there.')));
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={active()} onDone={() => {}} />);
    type("Hi");
    enter();
    expect(await screen.findByText("Hello there.")).toBeInTheDocument();
    await waitFor(() => expect(textarea()).toBeEnabled());
    expect(screen.getByRole("list", { name: "Conversation" })).not.toHaveTextContent("oops");
    expect(strips()).toHaveLength(0);
  });

  it("the connection-lost marker after the header is still a notice", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(textStream(header(null), "Well, I ", "think\n[connection lost]")));
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={active()} onDone={() => {}} />);
    type("Hi");
    enter();
    expect(await screen.findByText(/connection was lost/i)).toBeInTheDocument();
    expect(screen.getByText("Well, I think")).toBeInTheDocument();
  });

  it("the strip under the learner bubble: icon, label, struck original with sr-only wording, arrow, bold corrected, note", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(textStream(header(FIX), "Nice.")));
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={active()} onDone={() => {}} />);
    type("I goed to work.");
    enter();
    await screen.findByText("Nice.");
    const [strip] = strips();
    expect(strip).toBeTruthy();
    // under that learner bubble
    expect(strip.closest("li")).toHaveTextContent("I goed to work.");
    expect(strip).toHaveTextContent(/^Quick fix: instead of goed ->, say went\s*Irregular past tense\.$/);
    const struck = within(strip).getByText("goed");
    expect(struck.closest("s, del")).not.toBeNull();
    expect(within(strip).getByText("went").closest("strong, b")).not.toBeNull();
    expect(within(strip).getByText("instead of", { exact: false })).toHaveClass("sr-only");
    expect(strip.querySelector("svg")).toHaveAttribute("aria-hidden");
    await waitFor(() => expect(textarea()).toBeEnabled());
    expect(strips()).toHaveLength(1);
  });

  it("after reload the strip comes from turn.quickFix", () => {
    vi.stubGlobal("fetch", vi.fn());
    const turns = turnsWith(2);
    turns[1] = { ...turns[1], quickFix: FIX };
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={{ status: "ACTIVE", turns, review: null }} onDone={() => {}} />);
    const all = strips();
    expect(all).toHaveLength(1);
    expect(all[0].closest("li")).toHaveTextContent("Learner message 1");
    expect(all[0]).toHaveTextContent("went");
  });
});

describe("ConversationPanel role-play", () => {
  const scenario = { title: "Change your booking", role: "You are a guest.", goal: "Move the booking to Friday." };
  const show = (initial: ConversationState, onDone = () => {}) =>
    render(<ConversationPanel mode="SCENARIO" scenario={scenario} voice={quietVoice()} lessonId="L1" initial={initial} onDone={onDone} />);

  it("keeps the title, the scene and the goal in view and sends the turn to the scene", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(textStream('{"fix":null}\n', "Why Friday?"));
    vi.stubGlobal("fetch", fetchMock);
    show(active());
    expect(screen.getByRole("heading", { name: "Change your booking" })).toBeInTheDocument();
    expect(screen.queryByText("Warm-up conversation")).not.toBeInTheDocument();
    expect(screen.getByText("Move the booking to Friday.")).toBeInTheDocument();
    type("I need Friday.");
    enter();
    expect(await screen.findByText("Why Friday?")).toBeInTheDocument();
    expect(body(fetchMock.mock.calls[0])).toEqual({ lessonId: "L1", mode: "SCENARIO", text: "I need Friday." });
  });

  it("starts and analyses the scene, not the warm-up", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json(active(2))).mockResolvedValueOnce(json(analyzedState()));
    vi.stubGlobal("fetch", fetchMock);
    show({ status: null, turns: [], review: null });
    await screen.findByText(OPENING);
    fireEvent.click(screen.getByRole("button", { name: /finish & review/i }));
    await screen.findByRole("heading", { name: "Role-play review" });
    expect(fetchMock.mock.calls.map(body)).toEqual([{ lessonId: "L1", mode: "SCENARIO" }, { lessonId: "L1", mode: "SCENARIO", action: "review" }]);
  });

  it("an offline scene opens as a chat that can go on or be reviewed; an offline warm-up stays done", () => {
    const offline: ConversationState = { ...active(3), status: "UNAVAILABLE" };
    const { unmount } = show(offline);
    expect(textarea()).toBeEnabled();
    expect(screen.getByRole("button", { name: /finish & review/i })).toBeEnabled();
    unmount();
    const onDone = vi.fn();
    render(<ConversationPanel mode="WARMUP" voice={quietVoice()} lessonId="L1" initial={offline} onDone={onDone} />);
    expect(onDone).toHaveBeenCalled();
  });

  it("Skip role-play finishes the scene", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ status: "SKIPPED", turns: [], review: null }));
    vi.stubGlobal("fetch", fetchMock);
    const onDone = vi.fn();
    show(active(), onDone);
    fireEvent.click(screen.getByRole("button", { name: "Skip role-play" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(body(fetchMock.mock.calls[0])).toEqual({ lessonId: "L1", mode: "SCENARIO", action: "skip" });
  });

  it("shows the role-play review", () => {
    show(analyzedState());
    expect(screen.getByRole("heading", { name: "Role-play review" })).toBeInTheDocument();
  });
});
