// One lazily created TtsPlayer per page, for UI that only needs fire-and-forget playback
// (e.g. the dictation card). Browser-only: returns a silent player on the server and never
// touches window at import time.

import { createTtsPlayer, type TtsPlayer } from "./ttsPlayer";

let shared: TtsPlayer | null = null;

export function getSharedPlayer(): TtsPlayer {
  if (!shared) shared = createTtsPlayer(typeof window === "undefined" ? { initialMode: "off" } : {});
  return shared;
}

// Test-only.
export function __resetSharedPlayer(): void {
  shared = null;
}
