# M6c - History page design

**Status:** approved in chat ("start the spec and carry it out"): past lessons with date, theme, score
and summary; a click opens the lesson, where a missing summary can be written and an unplayed role-play
played. Choices marked *(call)* are the agent's.

## Intent

The menu has had a History item without a page. The learner should see what they did, reread the
summaries, and get back to a lesson that Start no longer offers: a role-play left open overnight, a
lesson never finished, a summary that failed.

## Behaviour

1. `/history` lists started lessons, newest first, 20 per page (`?page=2`, "Newer" / "Older").
   A lesson without a single answer is not history; Start still offers it. *(call)*
2. A card shows the date (with the year when it is not the current one), theme, grammar topic,
   "6 of 7 correct" (the same count as the results screen), the role-play outcome, and the summary:
   what went well and what to keep working on.
3. What is still open is said in words, and the link names it:
   exercises left -> "Continue lesson"; not finished -> "Finish lesson"; finished without a summary ->
   "Write the summary"; otherwise "Open lesson". A role-play left in the middle -> "Continue role-play" (the
   lesson page opens on it).
4. The page only reads. Every action happens on the lesson page, which already handles all these states.
5. No lessons: a short text. A page number out of range or not a number falls back to the first page.

## Approaches considered

- **A (picked):** a server-rendered list that links to the existing lesson page. Least code, one place
  for every action.
- **B:** actions (write the summary, start the role-play) right in the list: a second copy of the logic.
- **C:** a separate read-only page per past lesson: duplicates the results screen.

## Technical decisions

- `src/lib/history/queries.ts`: `listHistory(page, now, db?)`; one lesson query with its exercises and
  conversations, one for the topic titles. Unreadable exercises are not counted, as on the lesson page.
- `src/components/history/LessonCard.tsx`, `src/app/history/page.tsx`. No migration, no client code.

## Not in M6c

Search, filters, charts, deleting lessons, rereading a conversation's review.

## Plan (TDD, one commit per step)

1. `listHistory` with tests: order and paging, score, states, role-play, broken data.
2. Card and page with tests.
3. Browser run on the local DB, docs, fresh review.
