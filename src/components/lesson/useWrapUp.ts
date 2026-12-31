import { useCallback, useRef, useState } from "react";
import type { PlayerLesson } from "@/lib/lesson/loadLesson";
import type { WrapUp } from "@/lib/lesson/wrapUpText";

export type WrapUpState = PlayerLesson["wrapUp"] & { status: "idle" | "loading" | "error"; finish: () => void };

const isWrapUp = (v: unknown): v is WrapUp => typeof v === "object" && v !== null && "summary" in v && Array.isArray((v as { notes?: unknown }).notes);

/** Finishing a lesson. Lives in the player, so the summary survives a visit to the role-play. */
export function useWrapUp(lessonId: string, initial: PlayerLesson["wrapUp"]): WrapUpState {
  const [wrapUp, setWrapUp] = useState(initial);
  const [status, setStatus] = useState<WrapUpState["status"]>("idle");
  const running = useRef(false);

  const finish = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setStatus("loading");
    try {
      const res = await fetch("/api/lesson/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lessonId }),
      });
      // 502: the lesson is finished, only the summary is missing
      if (res.status === 502) setWrapUp({ finished: true, data: null });
      const body: unknown = res.ok ? await res.json() : null;
      if (isWrapUp(body)) setWrapUp({ finished: true, data: body });
      setStatus(isWrapUp(body) ? "idle" : "error");
    } catch {
      setStatus("error");
    } finally {
      running.current = false;
    }
  }, [lessonId]);

  return { ...wrapUp, status, finish: () => void finish() };
}
