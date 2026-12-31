# M6b - Wrap-up design (lesson summary, notes for the next lesson)

**Status:** the owner chose "notes, not a plan" and then left the rest to the agent. Choices marked
*(call)* are the agent's.

## Intent

Lessons do not know about each other: generation reads the last three summaries, but nothing writes
them, and no lesson ever becomes `COMPLETED`. The wrap-up closes a lesson, tells the learner what to
take away, and gives the next lesson something to build on.

## Behaviour

1. The results screen gets **Finish lesson**. It marks the lesson `COMPLETED` at once, then one Claude
   call writes the summary. *(call: a button, not automatic - otherwise a role-play played after the
   results opened would be missing.)*
2. The summary: **What went well** (0-2), **Keep working on** (0-3), **Words** (computed by code:
   used well / practise again / used / not used yet) and **For the next lesson** (1-3 notes).
3. The notes say *how* to practise ("more questions", "a scene where they have to disagree"). Theme and
   grammar of the next lesson are still chosen by code; the notes must not name others.
4. The next generation gets the notes of the last started lesson (none when it was not finished) and the summaries of the last three.
5. Claude unavailable: the lesson stays finished, the screen says so and offers **Try again**, also
   after a reload. The learner is never blocked.
6. Finishing twice returns the stored summary: no second call.
7. Once a lesson is finished, Start creates a new one, also on the same day. An unfinished lesson of
   today is still reopened, as before.
8. A role-play not played yet can still be opened after finishing; the summary does not change.

## Approaches considered

- **A (picked):** on the button, shown at once.
- **B:** automatically when the results open: misses a role-play played afterwards, or needs a second call.
- **C:** silently when the next lesson starts: nothing to read after the lesson, and a longer start.

## Technical decisions

- `POST /api/lesson/complete {lessonId}` -> `200` wrap-up, `400`, `404`, `409` while a
  playable exercise is unanswered, `502` when Claude failed (the lesson is already `COMPLETED`).
- New role `lesson_summary` (Claude, overridable by `LLM_ROLE_LESSON_SUMMARY`).
- No migration: `Lesson.summary` holds JSON `{version, wentWell, keepWorking}`, `Lesson.nextPlan` a JSON
  array of notes. Unreadable values count as absent.
- Claude gets facts, not the transcripts: score, wrong answers, the conversations' findings, praise and
  goal verdict, words. The prompt forbids inventing anything beyond them.
- The generation prompt changes only when there are notes.

## Not in M6b

A learner's wish for the next lesson, editing the notes, regenerating a summary, history page (M6c).
