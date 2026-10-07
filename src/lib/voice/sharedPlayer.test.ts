import { describe, it, expect, beforeEach } from "vitest";
import { __resetSharedPlayer, getSharedPlayer } from "./sharedPlayer";

describe("getSharedPlayer", () => {
  beforeEach(() => __resetSharedPlayer());

  it("returns the same player until reset", () => {
    const a = getSharedPlayer();
    expect(getSharedPlayer()).toBe(a);
    __resetSharedPlayer();
    expect(getSharedPlayer()).not.toBe(a);
  });
});
