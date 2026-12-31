import { NextResponse } from "next/server";
import { CONVERSATION_MODES } from "@/lib/conversation/rules";
import { getConversation } from "@/lib/conversation/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Current state of one conversation of a lesson (empty state before it is started). */
export async function GET(req: Request): Promise<NextResponse> {
  const params = new URL(req.url).searchParams;
  const lessonId = params.get("lessonId");
  const mode = CONVERSATION_MODES.find((m) => m === params.get("mode"));
  if (!lessonId || !mode) return NextResponse.json({ error: "lessonId and mode are required" }, { status: 400 });
  try {
    return NextResponse.json(await getConversation(lessonId, mode));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Unknown error" }, { status: 500 });
  }
}
