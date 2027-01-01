import { NextResponse } from "next/server";

import { cancelWorkerJob } from "@/lib/db";
import { workerAuthError } from "@/lib/workerAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const authError = workerAuthError(request);
  if (authError) return authError;
  const { id } = await context.params;
  try {
    const canceled = cancelWorkerJob(id);
    return NextResponse.json({ ok: true, canceled });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
