import { NextResponse } from "next/server";
import { z } from "zod";
import { synthesize, TtsUnavailableError } from "@/lib/voice/kokoro";
import { MAX_TTS_CHARS } from "@/lib/voice/sentences";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({ text: z.string().trim().min(1).max(MAX_TTS_CHARS) });

/** Proxy one sentence to Kokoro and stream the mp3 back. */
export async function POST(req: Request): Promise<Response> {
  let text: string;
  try {
    text = bodySchema.parse(await req.json()).text;
  } catch {
    return NextResponse.json(
      { error: `Body must be { text: string } with 1 to ${MAX_TTS_CHARS} characters` },
      { status: 400 },
    );
  }
  try {
    const upstream = await synthesize(text);
    return new Response(upstream.body, {
      headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" },
    });
  } catch (e) {
    if (e instanceof TtsUnavailableError) {
      console.warn("tts 503:", e.message);
      return NextResponse.json({ error: "tts_unavailable" }, { status: 503 });
    }
    return NextResponse.json({ error: e instanceof Error ? e.message : "Unknown error" }, { status: 500 });
  }
}
