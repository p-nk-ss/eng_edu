"use client";

import { Lightbulb, Loader2, RotateCcw, Send, Target, WifiOff } from "lucide-react";
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { partnerState } from "@/lib/conversation/partnerState";
import type { ScenarioBrief } from "@/lib/conversation/scenario";
import type { ConversationState } from "@/lib/conversation/session";
import type { QuickFix } from "@/lib/prompts/quickFix";
import { isOpen, MAX_TURN_CHARS, MAX_TURNS, MIN_TURNS_FOR_REVIEW, TARGET_TURNS, type ConversationMode } from "@/lib/conversation/rules";
import { ConversationReview } from "./ConversationReview";
import { useConversation } from "./useConversation";
import { sttUnavailable, useVoice, type VoiceDeps } from "./useVoice";
import { HearingLine, MicButton, MicHint, PartnerStateBadge, ServiceIndicators, SoundToggle, TranscribingLine } from "./VoiceControls";

const SECONDARY_BTN =
  "flex min-h-11 items-center justify-center gap-2 rounded-xl border border-border bg-surface px-5 py-3 font-display font-bold text-foreground enabled:hover:bg-surface-2 disabled:opacity-40";
const PRIMARY_BTN =
  "flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary px-5 py-3 font-display font-bold text-on-primary enabled:hover:opacity-90 disabled:opacity-40";

/** Recognised speech appended to what the learner had typed before pressing the mic. */
const withDraft = (base: string, spoken: string): string =>
  (base.trim() && spoken ? `${base.trimEnd()} ${spoken}` : base.trim() ? base : spoken).slice(0, MAX_TURN_CHARS);

/** Under the learner bubble: Quick fix: ~~original~~ -> **corrected** + note (text, not colour). */
function QuickFixStrip({ fix }: { fix: QuickFix }) {
  return (
    <div data-quick-fix className="flex max-w-[85%] items-start gap-2 rounded-xl border border-border bg-surface-2 px-3 py-2 text-sm text-foreground">
      <Lightbulb size={16} className="mt-0.5 shrink-0 text-warning" aria-hidden />
      <div className="flex flex-col gap-0.5">
        <p>
          <span className="font-semibold">Quick fix:</span>{" "}
          <span className="sr-only">instead of </span>
          <s className="text-muted-foreground">{fix.original}</s>{" "}
          <span aria-hidden>{"->"}</span>
          <span className="sr-only">, say</span>{" "}
          <strong>{fix.corrected}</strong>
        </p>
        <p className="text-muted-foreground">{fix.note}</p>
      </div>
    </div>
  );
}

function Bubble({ role, children, onReplay, replayDisabled, quickFix }: {
  role: "partner" | "learner";
  children: ReactNode;
  onReplay?: () => void;
  replayDisabled?: boolean;
  quickFix?: QuickFix | null;
}) {
  return role === "partner" ? (
    <li className="flex items-end justify-start gap-1">
      <span className="sr-only">Partner: </span>
      <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-bl-sm bg-surface-2 px-4 py-2 text-foreground">{children}</p>
      {onReplay && (
        <button type="button" aria-label="Replay this reply" onClick={onReplay} disabled={replayDisabled}
          className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl text-muted-foreground enabled:hover:text-foreground disabled:opacity-40">
          <RotateCcw size={16} aria-hidden />
        </button>
      )}
    </li>
  ) : (
    <li className="flex flex-col items-end gap-1">
      <span className="sr-only">You: </span>
      <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-primary px-4 py-2 text-on-primary">{children}</p>
      {quickFix && <QuickFixStrip fix={quickFix} />}
    </li>
  );
}

export function ConversationPanel({ lessonId, mode, scenario, initial, onDone, voice }: {
  lessonId: string;
  mode: ConversationMode;
  /** The scene of a role-play. */
  scenario?: ScenarioBrief;
  initial: ConversationState;
  onDone: () => void;
  /** Test seam: fake player / speech input / health check. Defaults create the real ones. */
  voice?: VoiceDeps;
}) {
  // voice only for a conversation that can still be used (not analysed / skipped / unavailable on
  // mount); it stays on for the review that follows in the same mount
  const v = useVoice(voice, initial.status === null || isOpen(mode, initial.status));
  const c = useConversation(lessonId, mode, initial, onDone, { onReplyDelta: v.feedDelta, onReplyEnd: v.endReply, onQuickFix: v.speakQuickFix });
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const wasStreaming = useRef(false);

  // back to the textarea once the partner has answered
  useEffect(() => {
    if (wasStreaming.current && !c.streaming) inputRef.current?.focus();
    wasStreaming.current = c.streaming;
  }, [c.streaming]);

  // the transcript list is the scroll container: keep it pinned to the newest message
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [c.turns.length, c.pending]);

  useEffect(() => {
    if (c.phase === "analysisFailed") retryRef.current?.focus();
  }, [c.phase]);

  const skip = () => {
    v.stopAudio();
    void c.skip();
  };
  const finish = () => {
    v.stopAudio();
    void c.finish();
  };
  const send = () => {
    if (v.micSource === "local" && (v.listening || v.transcribing)) {
      v.stopListening(); // the words are not in the input yet: get them there first, the learner sends then
      return;
    }
    if (v.listening) v.abandonListening(); // a late transcript must not refill the sent input
    v.dismissMicStopped();
    void c.send();
  };
  function toggleMic() {
    if (v.listening) {
      v.stopListening();
      return;
    }
    const base = c.draft;
    v.startListening({
      onInterim: (t) => c.setDraft(withDraft(base, t)),
      // final replaces interim; an empty final (error, no speech) keeps what is already in the input
      onFinal: (t) => {
        if (t) c.setDraft(withDraft(base, t));
      },
    });
  }

  if (c.phase === "review" && c.reviewState) {
    const mic = sttUnavailable(v.sttState)
      ? undefined
      : { listening: v.listening, transcribing: v.transcribing, recorded: v.micSource === "local", hearing: v.hearing, sttState: v.sttState, start: v.startListening, stop: v.stopListening };
    return <ConversationReview state={c.reviewState} scenario={scenario} onContinue={onDone} speak={v.replay} mic={mic} />;
  }
  if (c.phase === "done") return null;

  if (c.phase === "finishing") {
    return (
      <section className="flex flex-col items-center gap-3 rounded-card border border-border bg-surface p-8 shadow-sm">
        <Loader2 size={28} className="text-primary motion-safe:animate-spin" aria-hidden />
        <p role="status" className="font-display font-bold">Analysing your conversation...</p>
      </section>
    );
  }

  if (c.phase === "analysisFailed") {
    return (
      <section className="flex flex-col gap-4 rounded-card border border-border bg-surface p-5 shadow-sm">
        <p role="alert" className="text-danger">
          {c.finishError ?? "Couldn't analyse your conversation - your messages are saved."}
        </p>
        {c.error && <p role="alert" className="text-danger">{c.error}</p>}
        <div className="flex flex-wrap justify-end gap-3">
          <button type="button" onClick={skip} disabled={c.skipping} className={SECONDARY_BTN}>Continue without review</button>
          <button ref={retryRef} type="button" onClick={finish} disabled={c.skipping} className={PRIMARY_BTN}>Try again</button>
        </div>
      </section>
    );
  }

  const atLimit = c.learnerTurns >= MAX_TURNS;
  const state = partnerState({ listening: v.listening, streaming: c.streaming, pending: c.pending, speaking: v.speaking });
  const canFinish = c.learnerTurns >= MIN_TURNS_FOR_REVIEW && !c.streaming && c.phase === "chat";
  const locked = c.phase !== "chat";

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    send();
  }
  const inputDisabled = c.streaming || c.skipping || locked;

  return (
    <section className="flex flex-col gap-4 rounded-card border border-border bg-surface p-5 shadow-sm">
      <header className="flex items-baseline justify-between gap-3">
        <h2 className="font-display text-xl font-bold">{scenario ? scenario.title : "Warm-up conversation"}</h2>
        <p className="text-sm tabular-nums text-muted-foreground">
          <span className="sr-only">Your messages: </span>
          <span>{c.learnerTurns} of {TARGET_TURNS}</span>
        </p>
      </header>
      <div className="-mt-2 flex flex-wrap items-center justify-between gap-2">
        <ServiceIndicators health={v.health} mode={v.mode} sttState={v.sttState} micSource={v.micSource} />
        <div className="flex items-center gap-2">
          {c.phase === "chat" && !(state === "yourTurn" && (c.offline || atLimit)) && (
            <PartnerStateBadge state={state} />
          )}
          <SoundToggle muted={v.muted} onToggle={v.toggleMuted} />
        </div>
      </div>

      {scenario && (
        <div className="flex flex-col gap-1 rounded-xl bg-surface-2 p-3 text-sm">
          <p className="text-muted-foreground">{scenario.role}</p>
          <p className="flex items-start gap-2 font-semibold">
            <Target size={16} className="mt-0.5 shrink-0 text-primary" aria-hidden />
            <span className="sr-only">Your goal: </span>
            <span>{scenario.goal}</span>
          </p>
        </div>
      )}

      {c.phase === "starting" && (
        <p role="status" className="flex items-center gap-2 text-muted-foreground">
          <Loader2 size={18} className="motion-safe:animate-spin" aria-hidden />
          Starting the conversation...
        </p>
      )}
      {c.phase === "startFailed" && (
        <div className="flex flex-wrap items-center gap-3">
          <p role="alert" className="text-danger">{c.error}</p>
          <button type="button" onClick={() => void c.start()} className={SECONDARY_BTN}>Try again</button>
        </div>
      )}

      <ol ref={listRef} aria-label="Conversation" aria-live="polite" aria-busy={c.streaming} className="flex max-h-[28rem] flex-col gap-3 overflow-y-auto">
        {c.turns.map((t) => (
          <Bubble key={t.id} role={t.role} onReplay={t.role === "partner" ? () => v.replay(t.text) : undefined} replayDisabled={v.mode === "off"}
            quickFix={t.role === "learner" ? t.quickFix : null}>
            {t.text}
          </Bubble>
        ))}
        {c.pending !== null && (
          <Bubble role="partner">
            {c.pending ? (
              c.pending
            ) : (
              <span className="flex min-h-6 items-center text-muted-foreground">
                <Loader2 size={16} className="motion-safe:animate-spin" aria-hidden />
                <span className="sr-only">Partner is thinking</span>
              </span>
            )}
          </Bubble>
        )}
      </ol>

      {c.notice && <p role="status" className="text-sm text-warning">{c.notice}</p>}

      {c.offline && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-danger p-3">
          <WifiOff size={18} className="shrink-0 text-danger" aria-hidden />
          <div className="flex flex-1 flex-col">
            <p className="font-semibold">Conversation partner is offline</p>
            <p className="text-sm text-muted-foreground">Your message is kept. Try again, or skip this part.</p>
          </div>
          <button type="button" onClick={send} disabled={c.streaming || !c.draft.trim()} className={SECONDARY_BTN}>
            Try again
          </button>
        </div>
      )}
      {c.error && c.phase !== "startFailed" && <p role="alert" className="text-danger">{c.error}</p>}

      {c.phase !== "starting" && c.phase !== "startFailed" && (atLimit ? (
        <p className="rounded-xl bg-surface-2 p-3 text-center font-semibold">You&apos;ve reached the turn limit</p>
      ) : (
        <div className="flex flex-col gap-2">
          {v.listening && <HearingLine text={v.hearing} recorded={v.micSource === "local"} />}
          {v.transcribing && <TranscribingLine />}
          <div className="flex items-end gap-2">
            <MicButton listening={v.listening} disabled={sttUnavailable(v.sttState) || v.transcribing || (!v.listening && inputDisabled)} onClick={toggleMic} />
            <textarea
              ref={inputRef}
              aria-label="Your message"
              rows={2}
              maxLength={MAX_TURN_CHARS}
              value={c.draft}
              disabled={inputDisabled}
              onChange={(e) => {
                if (v.listening || v.transcribing) v.abandonListening(); // typing wins: no later transcript overwrites it
                c.setDraft(e.target.value);
              }}
              onKeyDown={onKeyDown}
              placeholder="Type your reply - Enter to send, Shift+Enter for a new line"
              className="min-h-11 flex-1 resize-y rounded-xl border border-border bg-background px-3 py-2 text-foreground focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60"
            />
            <button type="button" aria-label="Send" onClick={send} disabled={inputDisabled || v.transcribing || !c.draft.trim()}
              className={`${PRIMARY_BTN} min-w-11 px-3`}>
              <Send size={18} aria-hidden />
            </button>
          </div>
          <MicHint listening={v.listening} stopped={v.micStopped} nothingHeard={v.nothingHeard} sttState={v.sttState} />
        </div>
      ))}

      <div className="flex flex-wrap justify-end gap-3">
        <button type="button" onClick={skip} disabled={c.skipping || c.phase === "starting"}
          className="min-h-11 rounded-xl px-4 py-3 font-display font-bold text-muted-foreground enabled:hover:text-foreground disabled:opacity-40">
          {scenario ? "Skip role-play" : "Skip conversation"}
        </button>
        <button type="button" onClick={finish} disabled={!canFinish}
          className={c.learnerTurns >= TARGET_TURNS ? PRIMARY_BTN : SECONDARY_BTN}>
          Finish &amp; review
        </button>
      </div>
    </section>
  );
}
