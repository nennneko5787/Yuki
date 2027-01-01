import { NextResponse } from "next/server";

import { claimWorkerJob, heartbeatWorker } from "@/lib/db";
import { asRecord, workerAuthError } from "@/lib/workerAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function POST(request: Request) {
  const authError = workerAuthError(request);
  if (authError) return authError;

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    const record = asRecord(parsed);
    if (!record) throw new Error("invalid body");
    body = record;
  } catch {
    return NextResponse.json({ error: "リクエスト形式が不正です" }, { status: 400 });
  }

  const workerId = typeof body.workerId === "string" ? body.workerId.trim() : "";
  if (!workerId) {
    return NextResponse.json({ error: "workerId は必須です" }, { status: 400 });
  }
  const waitSecondsRaw = Number(body.waitSeconds ?? 8);
  const waitSeconds = Number.isFinite(waitSecondsRaw)
    ? Math.min(10, Math.max(0, waitSecondsRaw))
    : 8;

  try {
    const worker = heartbeatWorker(workerId, {
      capabilities: body.capabilities,
      profiles: body.profiles,
      info: body.info,
    });
    if (!worker) {
      return NextResponse.json(
        { error: "worker_not_registered", message: "ワーカーが登録されていません" },
        { status: 404 },
      );
    }

    const deadline = Date.now() + waitSeconds * 1000;
    while (true) {
      const job = claimWorkerJob(workerId);
      if (job) return NextResponse.json({ ok: true, job });
      if (Date.now() >= deadline) break;
      await sleep(250);
    }
    return NextResponse.json({ ok: true, job: null });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = message.includes("作品DBがまだ作成されていません") ? 500 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
