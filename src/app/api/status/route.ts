import { NextResponse } from "next/server";

import { countEligibleEmbedWorkers, getIndexStats } from "@/lib/db";
import { getEngineHealth } from "@/lib/embedClient";
import type { StatusResponse } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const stats = getIndexStats();
  const health = await getEngineHealth(1500);
  let engineOnline = health.ok;
  let engineModel = health.model;
  if (!engineOnline) {
    try {
      const counts = countEligibleEmbedWorkers();
      const active = Object.entries(counts)
        .filter(([, count]) => count > 0)
        .map(([profileId]) => profileId);
      if (active.length > 0) {
        engineOnline = true;
        engineModel = `worker:${active.join(",")}`;
      }
    } catch {
      // DB未作成などはローカルエンジン状態のまま表示する
    }
  }
  const payload: StatusResponse = {
    ...stats,
    engineOnline,
    engineModel,
  };
  return NextResponse.json(payload);
}
