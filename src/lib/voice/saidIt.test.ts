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
    ["he/she goes", "he goes", true],
    ["he/she goes", "she goes", true],
    ["he/she goes", "he she goes", true],
    ["he/she goes", "it goes", false],
    ["I went,home", "I went home", true],
    ["I went... home", "I went home", true],
    ["twenty-five people", "25 people", true],
    ["40 people", "forty people", true],
    ["a hundred people", "100 people", true],
    ["50% of us", "fifty percent of us", true],
    ["ok, let's go", "okay let us go", true],
    ["here's the plan", "here is the plan", true],
    ["at 5 p.m.", "at 5 p.m.", true],
    ["1,000 users", "1000 users", true],
    ["I went", "", false],
    ["...", "anything", false],
  ])("%s / %s -> %s", (target, heard, ok) => expect(saidIt(target, heard)).toBe(ok));
});
