import { NextResponse } from "next/server";

import { countEligibleEmbedWorkers, listWorkerJobs, listWorkers } from "@/lib/db";
import { getWorkerEmbedSettings } from "@/lib/embedSettings";
import { workerAuthError } from "@/lib/workerAuth";
import type { MasterStateResponse } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const authError = workerAuthError(request);
  if (authError) return authError;

  try {
    const settings = getWorkerEmbedSettings();
    const payload: MasterStateResponse = {
      workers: listWorkers(),
      jobs: listWorkerJobs({ limit: 60, excludeEmbed: true }),
      embed: {
        mode: settings.mode,
        timeoutMs: settings.timeoutMs,
        eligibleWorkers: countEligibleEmbedWorkers(),
      },
    };
    return NextResponse.json(payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
