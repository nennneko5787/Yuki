import { NextResponse } from "next/server";

import { completeWorkerJob } from "@/lib/db";
import { asRecord, workerAuthError } from "@/lib/workerAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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
  const jobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
  if (!workerId || !jobId) {
    return NextResponse.json({ error: "workerId と jobId は必須です" }, { status: 400 });
  }

  try {
    const result = completeWorkerJob({
      jobId,
      workerId,
      result: body.result,
      error: typeof body.error === "string" ? body.error : undefined,
    });
    if (!result.ok) {
      return NextResponse.json({ error: result.error || "完了報告に失敗しました" }, { status: 400 });
    }
    return NextResponse.json({
      ok: true,
      recorded: result.recorded,
      job: result.job ?? null,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = message.includes("作品DBがまだ作成されていません") ? 500 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
