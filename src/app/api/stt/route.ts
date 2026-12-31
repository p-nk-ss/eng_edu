import { NextResponse } from "next/server";
import { WAV_HEADER_BYTES } from "@/lib/voice/wav";
import { MAX_STT_BYTES, SttUnavailableError, transcribe } from "@/lib/voice/whisper";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

function isWav(buf: ArrayBuffer): boolean {
  if (buf.byteLength <= WAV_HEADER_BYTES) return false;
  const head = new TextDecoder("latin1").decode(buf.slice(0, 12));
  return head.startsWith("RIFF") && head.endsWith("WAVE");
}

/** Proxy one WAV recording to the local Whisper server. The audio and the text are never stored or logged. */
export async function POST(req: Request): Promise<Response> {
  const tooLarge = () => NextResponse.json({ error: "Recording too long" }, { status: 413 });
  // not a CORS-safelisted type, so another website cannot post here without a preflight
  if (!/^audio\/wav\b/i.test(req.headers.get("content-type") ?? "")) return NextResponse.json({ error: "Send audio/wav" }, { status: 415 });
  if (Number(req.headers.get("content-length")) > MAX_STT_BYTES) return tooLarge();
  try {
    const audio = await req.arrayBuffer();
    if (audio.byteLength > MAX_STT_BYTES) return tooLarge();
    if (!isWav(audio)) return NextResponse.json({ error: "Body must be a WAV recording" }, { status: 400 });
    const text = await transcribe(new Blob([audio], { type: "audio/wav" }));
    return NextResponse.json({ text }, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof SttUnavailableError) {
      console.warn("stt 503:", e.message);
      return NextResponse.json({ error: "stt_unavailable" }, { status: 503 });
    }
    return NextResponse.json({ error: "Unknown error" }, { status: 500 });
  }
}
