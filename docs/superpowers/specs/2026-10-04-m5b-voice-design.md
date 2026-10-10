# M5b - Voice for the warm-up conversation (and dictation)

**Date:** 2026-10-04 · **Status:** approved design · **Parent:** `SPEC.md` §Voice Stack, §Pages
(lesson player voice controls), M5a spec `2026-10-04-m5a-text-conversation-design.md`.

## Problem

M5a's warm-up is typed. The goal of the app is spoken fluency: the learner should speak to the
partner and hear it answer, within a latency budget (target <= 1.5 s from end of speech to the start
of partner audio - to be measured, not guaranteed). Dictation still uses the browser voice.

## Decisions (owner, 2026-10-04)

1. **Speaking: tap-to-talk with an editable transcript.** Mic button next to the input: tap to start,
   tap again (or 2 s of silence) to stop; the recognised text lands in the textarea, the learner may
   edit it and sends with Enter / Send. Typing stays available at any time (one shared input).
2. **Partner voice: auto-play, text visible.** Each reply is spoken automatically, sentence by
   sentence while it streams; the text streams in the transcript as in M5a; every partner bubble has a
   Replay button; a sound on/off toggle is remembered in the browser.
3. **Scope:** also (a) Kokoro voice for the DICTATION exercise via the same player (browser voice as
   fallback), (b) service indicators in the conversation header, (c) `npm run voice:bench` latency
   script. Voice chosen by `KOKORO_VOICE` env (default `af_heart`); no settings UI.
4. **Architecture: client-side sentence chunking + a server TTS proxy.** The browser splits the
   streamed reply into sentences and requests audio per sentence from `POST /api/tts`, which proxies
   Kokoro. The M5a turn stream contract is unchanged. (SPEC's sketch of a server-multiplexed
   text+audio stream is replaced.)
5. **Nothing blocks the lesson** (continues M5a decision 2): every voice failure degrades to the
   browser voice, or to text only.

## Components

### 1. Sentence splitter - `src/lib/voice/sentences.ts` (pure)

`createSentenceSplitter({ minChars = 20 })` -> `{ push(text): string[]; flush(): string[] }`.
`push` appends streamed text and returns the sentences completed so far; `flush` returns the rest
(trimmed, non-empty). A sentence ends at `.`, `!` or `?` (optionally followed by closing quotes or
brackets) followed by whitespace, or at end of text on flush. Not a boundary: common abbreviations
(`Mr.`, `Mrs.`, `Ms.`, `Dr.`, `e.g.`, `i.e.`, `etc.`, `vs.`, `St.`), decimals (`3.5`), ellipsis
inside a sentence followed by a lower-case word. Pieces shorter than `minChars` are joined to the next
sentence ("Oh! That sounds fun." stays one chunk). Also exports `MAX_TTS_CHARS = 500`; longer sentences
are cut at the last comma/space before the limit.

### 2. TTS proxy - `POST /api/tts`

Body `{ text: string }` (1..`MAX_TTS_CHARS`, trimmed) -> `fetch(\`${KOKORO_URL}/v1/audio/speech\`,
{ model: "kokoro", input: text, voice: KOKORO_VOICE ?? "af_heart", response_format: "mp3",
speed: KOKORO_SPEED ?? 1 })` with a 10 s `AbortSignal.timeout`. Success -> the audio body streamed
back with `Content-Type: audio/mpeg`, `Cache-Control: no-store`. 400 bad body; 503
`{ error: "tts_unavailable" }` on network error, timeout or non-OK from Kokoro (logged with
`console.warn`, no body echo). Service function `synthesize(text, deps)` in `src/lib/voice/kokoro.ts`
(injectable fetch, env read at call time) so the route stays thin.

### 3. Health - `GET /api/health`

`checkServices(deps)` in `src/lib/voice/health.ts`: in sequence, `GET ${LOCAL_LLM_URL}/models` and
`GET ${KOKORO_URL}/v1/models`, each with a 1.5 s timeout; OK status = `"up"`, anything else
`"down"`. Response `{ partner: "up" | "down", tts: "up" | "down" }`, never an error status (a failing
check is data). `Cache-Control: no-store`.

### 4. TTS player - `src/lib/voice/ttsPlayer.ts` (browser)

`createTtsPlayer(deps?)` with injectable `fetch`, `createAudio(url)`, `speechSynthesis`,
`URL.createObjectURL/revokeObjectURL`. API: `enqueue(sentence)`, `speakAll(text)` (splits with the
splitter, used for Replay and dictation), `stop()` (stops current audio, clears the queue, cancels
speechSynthesis, revokes object URLs), `setMuted(boolean)` (muted = enqueue is a no-op and stop()),
`onModeChange(cb)`, `mode: "kokoro" | "browser" | "off"`. Playback is sequential; while sentence N
plays, sentence N+1's audio is already being fetched (at most one prefetch). The first Kokoro failure
(503 / network / audio error) switches `mode` to `"browser"` for the rest of the page's life and
replays the failed sentence with `speechSynthesis` (en-US voice preferred, rate 0.95); if
speechSynthesis is missing, `mode` becomes `"off"` (text only). The player always starts in
`"kokoro"` mode (the health check does not set it): a down Kokoro costs one fast failed request, then
the fallback above. The Voice indicator is driven by `player.mode` only, so it shows "Kokoro" until
the player has actually switched and never claims "browser voice" early. A `play()` rejected with
`NotAllowedError` (autoplay policy) only drops the current queue and keeps `"kokoro"`. A stall
watchdog of `max(10 s, 150 ms per character)` per sentence: audio that never arrives or a clip that
never starts counts as a Kokoro failure (fallback); a clip or utterance that never ends is treated
as finished and the queue moves on.

### 5. Speech input - `src/lib/voice/stt.ts` (browser)

`interface SpeechInput { supported: boolean; start(h: { onInterim(text); onFinal(text); onEnd(reason);
onError(kind) }): void; stop(): void }`. `createWebSpeechInput(win = window)`:
`webkitSpeechRecognition ?? SpeechRecognition`, `lang: "en-US"`, `interimResults: true`,
`continuous: true`; final segments are concatenated; the 2 s silence timer (`SILENCE_MS = 2000`) is
armed on the first result and reset on every later one; before any result a longer no-speech window
applies (`NO_SPEECH_MS = 8000`), after which recognition stops with reason `"silence"`;
`onEnd("silence" | "user" | "service")`.
Errors mapped to `kind`: `not-allowed`/`service-not-allowed` -> `"blocked"`, `network` ->
`"network"`, `no-speech` -> handled as an empty end, anything else -> `"failed"`. Unsupported browser
-> `supported: false, unsupportedReason: "missing"`; an insecure context (`isSecureContext === false`,
e.g. plain http from a phone on the LAN) -> `supported: false, unsupportedReason: "insecure"`.

### 6. Conversation panel changes (`src/components/lesson/conversation/`)

- New hook `useVoice({ onTranscript })` wrapping the player and speech input; the panel feeds every
  streamed partner delta to the splitter -> `player.enqueue`, and `flush` when the reply ends.
- Mic button (lucide `Mic` / `Square`, `aria-pressed`, label "Start speaking" / "Stop speaking"),
  left of the textarea, `min-h-11`. While listening: a "Listening..." indicator (icon + text) and the
  textarea shows the existing draft + interim text (final text replaces interim). Pressing the mic
  stops partner audio first. The mic is disabled while a reply streams or the input is closed.
  Unsupported -> disabled with "Voice input needs Chrome"; insecure context -> disabled with "Voice
  input needs HTTPS or localhost"; blocked -> "Microphone blocked - allow it
  in the browser"; network -> "Speech recognition unavailable (needs internet)"; recognised text is
  never auto-sent.
- Header indicators (text + icon, `role="status"` region, fetched once from `/api/health` on mount):
  "Partner: online/offline", "Voice: Kokoro / browser voice / off" (live from `player.mode`),
  "Mic: ready / needs Chrome / needs HTTPS / blocked".
- Sound toggle (lucide `Volume2` / `VolumeX`, `aria-pressed`, "Sound on/off"), persisted in
  `localStorage["voice.muted"]` with try/catch.
- Replay button on each partner bubble (lucide `RotateCcw`, label "Replay this reply") -> `stop()`
  then `speakAll(text)`.
- Audio stops on Skip, Finish, unmount and `pagehide`.

### 7. Dictation

`DictationCard` plays its `tts` text through a shared `createTtsPlayer()` (`speakAll`) instead of
`src/lib/speech.ts`; the browser voice remains the fallback inside the player. `src/lib/speech.ts` is
removed if nothing else imports it. Replay behaviour on the card is unchanged.

### 8. Benchmark - `scripts/voice-bench.ts` (`npm run voice:bench`)

Loads `.env.local` (no DB). For 3 fixed learner lines with a synthetic B1 partner prompt
(`conversationPartnerPrompt`): measures time to first content delta, time to first complete sentence
(splitter), total reply time; then Kokoro time for the first sentence (`synthesize`, bytes received);
prints a table and the estimated "end of speech -> first audio" = 0.5 s STT allowance + first
sentence + full TTS body (the player waits for the whole clip before `play()`; TTS headers are an
informational column), against the 1.5 s target. Unreachable service -> clear message with the
original cause, exit 1; any other LM Studio failure prints "LM Studio error: <message>".

## Error handling

| Situation | Behaviour |
|---|---|
| Kokoro down at start or mid-conversation | browser voice for the rest of the page; indicator "browser voice" |
| no Kokoro and no speechSynthesis | text only; indicator "off" |
| no Web Speech (non-Chrome) | mic disabled with a hint; typing works |
| mic permission denied | hint; typing works |
| recognition network error | hint; recognised text so far kept in the input |
| empty recognition | nothing sent |
| mic pressed while partner speaks | audio stops immediately |
| /api/health fails | indicators show "unknown"; nothing else changes |
| leaving the page | audio stops |

## Testing (TDD, no live services)

Splitter (abbreviations, decimals, quotes, short pieces, chunked input, long sentences); kokoro
`synthesize` + `/api/tts` (request body, env defaults, timeout, 503, headers); health (both up, one
down, timeout); player (order, single prefetch, stop/mute, fallback switch and replay of the failed
sentence, off mode, URL revocation); speech input against a fake recognition object (interim/final,
silence stop, error mapping, unsupported); panel (mic fills the textarea, never auto-sends, stops
audio, indicators, toggle persistence, replay, audio stops on skip/unmount); dictation via the player.
`npx tsc --noEmit`, `npm run build`. Live: `npm run voice:bench`, then one spoken lesson in Chrome.

## Out of scope

Voice/speed settings UI, hands-free mode, server-side STT (Whisper), audio for the review screen,
scenario (M6).

## Documentation updates

`SPEC.md` §Voice Stack (client chunking + `/api/tts`, `/api/health`, fallbacks, indicators, bench),
§Pages (voice controls as built), `docs/LOCAL_SETUP.md` (`KOKORO_VOICE`, `KOKORO_SPEED`, the bench
command; the "health-checks on lesson start" sentence corrected), `CLAUDE.md` (M5b status,
`npm run voice:bench`).
