import { describe, expect, it } from "vitest";
import { saidIt } from "./saidIt";

describe("saidIt", () => {
  it.each([
    ["I went home.", "i went home", true],
    ["went", "yesterday I went to the office", true],
    ["went", "wentworth", false],
    ["I don't know", "I do not know", true],
    ["I can't come", "I can not come", true],
    ["we won't go", "we will not go", true],
    ["it has changed", "it's changed", true],
    ["it is late", "it's late", true],
    ["it is late and he has gone", "it's late and he's gone", true],
    ["she would like", "she'd like", true],
    ["my brother's car", "my brother is car", false],
    ["three meetings", "3 meetings", true],
    ["a well-known bug", "a well known bug", true],
    ["a very busy week", "very busy week", false],
    ["I went", "", false],
    ["...", "anything", false],
  ])("%s / %s -> %s", (target, heard, ok) => expect(saidIt(target, heard)).toBe(ok));
});
