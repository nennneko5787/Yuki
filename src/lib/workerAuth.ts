import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

/** ワーカー / マスター管理者 API 用の Bearer 認証（WORKER_TOKEN）。 */
export function isWorkerAuthorized(request: Request): boolean {
  const expected = process.env.WORKER_TOKEN;
  if (!expected) return false;
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) return false;
  const provided = Buffer.from(match[1]);
  const expectedBuffer = Buffer.from(expected);
  if (provided.length !== expectedBuffer.length) return false;
  return timingSafeEqual(provided, expectedBuffer);
}

/** 認証エラー用の NextResponse を返す。問題なければ null。 */
export function workerAuthError(request: Request): NextResponse | null {
  if (!process.env.WORKER_TOKEN) {
    return NextResponse.json(
      { error: "サーバー側で WORKER_TOKEN が設定されていません" },
      { status: 503 },
    );
  }
  if (!isWorkerAuthorized(request)) {
    return NextResponse.json({ error: "認証に失敗しました" }, { status: 401 });
  }
  return null;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
