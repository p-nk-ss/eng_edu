# M6a - Speaking scenario (role-play) design

M6 is split: **M6a scenario (this document)**, M6b wrap-up (summary, next plan), M6c history page.

**Status:** the owner chose "a goal with a verdict", then asked the agent to work without them. The
choices marked *(call)* below are the agent's, not yet confirmed by the owner.

## Intent

After the written exercises the learner plays a short scene with a goal ("convince the interviewer",
"move the hotel booking"). It practises what the profile asks for: fluency and work situations. The
warm-up is a relaxed chat; the scene is speaking *to get something done*, with somebody who does not
simply agree.

## Behaviour

1. **Order:** intro -> warm-up -> review -> written -> **scenario** -> results.
2. **Briefing screen:** title, "The scene" (role), "Your goal", `Start role-play`, `Skip role-play`.
   The scene exists already in every plan (`sections.scenario`); lesson generation does not change.
3. **The scene** uses the warm-up's panel: voice, mic (Web Speech or Whisper), badge, 10 target / 14
   maximum turns. The goal stays visible above the transcript.
4. **The partner** plays the other person and never leaves the role. It resists moderately: one or two
   realistic questions or objections, then it gives in to a good reason. It never corrects. On the
   10th learner turn it makes its decision in character and closes the scene.
5. **No quick fixes in the scene** *(call)*: SPEC says "no corrections mid-scenario"; the quick-fix
   check is not run at all, so the reply also comes sooner.
6. **The learner ends the scene** with `Finish & review` whenever they want.
7. **Review:** the usual review plus, first, the goal: `reached` / `partly reached` / `not reached`
   *(call: three values, because many scenes end in a compromise)*, a one-sentence reason, and the
   learner's own phrase that decided it. The phrase is shown only if the learner really said it
   (checked by code). The verdict changes nothing: no score, no topic status, no schedule.
8. **Mistakes and words** work as in the warm-up. A word credited in the warm-up is not credited again
   in the scene: at most one correct credit per word per lesson, across both conversations and exercises.
9. **Results screen:** `Role-play: goal reached, 8 turns, 3 corrections` or `Role-play: skipped`.
10. **Reload / old lessons** *(call)*: a scene in progress resumes. A finished lesson whose scene was
    never started opens on the results, with an "Open role-play" card, rather than jumping into a scene.
    A scene left unfinished overnight is reachable by its lesson link only (until the history page, M6c).
11. **Failures** as in the warm-up: partner offline keeps the text and offers retry or skip; failed
    analysis offers retry or continue. A missing or malformed verdict never costs the review: it says
    that the goal could not be judged. Nothing blocks the lesson.

## Approaches considered

- **A (picked): one conversation engine with a mode.** `WARMUP | SCENARIO` is a parameter of the
  service, routes and panel; the scene has its own partner prompt; the verdict is an extra field of the
  same analysis call. No migration (`ConversationMode.SCENARIO` exists). Cost: touches the warm-up.
- **B: a separate scenario module.** The warm-up stays untouched, but most of the logic is duplicated.
- **C: A plus a goal check by the local model after each turn, ending the scene automatically.** Slower
  replies, and a wrong check would cut the scene off. Can be added later.

## Technical decisions

- `mode` is **required** in `POST /api/conversation/start|turn|finish` and `GET /api/conversation`: a
  forgotten mode must fail, not write into the warm-up.
- The turn stream format is unchanged (`{"fix":null}` header in a scene).
- `SCENARIO_PARTNER_PROMPT_VERSION` is separate; the warm-up prompt texts, and so their versions, do
  not change. The scene's analysis prompt is pinned by its own hash under `ANALYSIS_PROMPT_VERSION`.
- The one-question guard is off in a scene: it drops everything after the first question, and
  "Two days? All right, I agree." would lose the decision, also for the analysis. Only the prompt asks
  for at most one question. The warm-up's "no question after two questions" rule and the due mistake
  target do not apply: an interviewer has to ask.
- A scene whose partner went offline (`UNAVAILABLE`) resumes after a reload, unlike a warm-up.
- A major mistake that is already on this lesson's list is counted as repeated (`review.errorsRepeated`),
  and a mastered one goes back to review. Both conversations.
- From the 11th turn the partner keeps its decision and says goodbye.
- `ConversationSession.review.goal?: { outcome, note, quote } | null`.

## Not in M6a

Automatic ending, choosing or regenerating a scene, difficulty settings, replaying a finished scene,
summary / next plan (M6b), history (M6c).

## To check on the owner's PC

`npm run conversation:try -- --scenario` (three times): does Qwen stay in the role, does it resist and
then give in, is the verdict fair. Then one lesson with voice.
