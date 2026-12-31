import { NextResponse } from "next/server";
import { z } from "zod";
import { LessonNotFoundError } from "@/lib/conversation/session";
import { finishLesson, LessonNotDoneError, SummaryUnavailableError } from "@/lib/lesson/wrapUp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const bodySchema = z.object({ lessonId: z.string().min(1) });

/** Finish a lesson and write its summary. 502 = finished, but the summary could not be written (retry). */
export async function POST(req: Request): Promise<NextResponse> {
  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await req.json());
  } catch {
    return NextResponse.json({ error: "Body must be { lessonId: string }" }, { status: 400 });
  }
  try {
    return NextResponse.json(await finishLesson(body.lessonId));
  } catch (e) {
    const error = e instanceof Error ? e.message : "Unknown error";
    if (e instanceof LessonNotFoundError) return NextResponse.json({ error }, { status: 404 });
    if (e instanceof LessonNotDoneError) return NextResponse.json({ error }, { status: 409 });
    if (e instanceof SummaryUnavailableError) {
      console.warn("lesson/complete 502:", error);
      return NextResponse.json({ error }, { status: 502 });
    }
    return NextResponse.json({ error }, { status: 500 });
  }
}
