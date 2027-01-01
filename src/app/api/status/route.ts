import { NextResponse } from "next/server";

import { getIndexStats } from "@/lib/db";
import { getEngineHealth } from "@/lib/embedClient";
import type { StatusResponse } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const stats = getIndexStats();
  const health = await getEngineHealth(1500);
  const payload: StatusResponse = {
    ...stats,
    engineOnline: health.ok,
    engineModel: health.model,
  };
  return NextResponse.json(payload);
}
