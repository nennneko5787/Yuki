import { NextResponse } from "next/server";

import { registerWorker } from "@/lib/db";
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
  if (!/^[A-Za-z0-9_.-]{1,80}$/.test(workerId)) {
    return NextResponse.json(
      { error: "workerId は英数字と . _ - の1〜80文字で指定してください" },
      { status: 400 },
    );
  }

  try {
    const worker = registerWorker({
      id: workerId,
      name: typeof body.name === "string" ? body.name : undefined,
      capabilities: body.capabilities,
      profiles: body.profiles,
      info: body.info,
    });
    return NextResponse.json({ ok: true, worker });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = message.includes("作品DBがまだ作成されていません") ? 500 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
