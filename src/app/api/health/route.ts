import { NextResponse } from "next/server";
import { checkServices } from "@/lib/voice/health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Local service status for the conversation header. A down service is data, not an error. */
export async function GET(): Promise<NextResponse> {
  return NextResponse.json(await checkServices(), { headers: { "Cache-Control": "no-store" } });
}
