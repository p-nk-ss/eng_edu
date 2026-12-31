import { NextResponse } from "next/server";
import { z } from "zod";
import { CONVERSATION_MODES } from "@/lib/conversation/rules";
import { LessonNotFoundError, startConversation } from "@/lib/conversation/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({ lessonId: z.string().min(1), mode: z.enum(CONVERSATION_MODES) });

/** Start (or resume) the warm-up session for a lesson. Idempotent. */
export async function POST(req: Request): Promise<NextResponse> {
  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await req.json());
  } catch {
    return NextResponse.json({ error: 'Body must be { lessonId: string, mode: "WARMUP" | "SCENARIO" }' }, { status: 400 });
  }
  try {
    return NextResponse.json(await startConversation(body.lessonId, body.mode));
  } catch (e) {
    if (e instanceof LessonNotFoundError) return NextResponse.json({ error: e.message }, { status: 404 });
    return NextResponse.json({ error: e instanceof Error ? e.message : "Unknown error" }, { status: 500 });
  }
}
