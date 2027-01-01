import { NextResponse } from "next/server";

import { createWorkerJob } from "@/lib/db";
import { MODEL_PROFILES, resolveProfileId } from "@/lib/models";
import { asRecord, workerAuthError } from "@/lib/workerAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SAFETY_MODES = new Set(["safe", "all", "r18"]);
const ORDERS = new Set(["date_d", "popular_d"]);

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

  const type = typeof body.type === "string" ? body.type.trim() : "crawl";
  if (type !== "crawl") {
    return NextResponse.json(
      { error: "マスターAPIから投入できるジョブは crawl のみです" },
      { status: 400 },
    );
  }
  const rawPayload = asRecord(body.payload);
  if (!rawPayload) {
    return NextResponse.json({ error: "payload オブジェクトが必要です" }, { status: 400 });
  }

  const rawTargets = rawPayload.targets;
  const items: unknown[] = Array.isArray(rawTargets)
    ? rawTargets
    : typeof rawTargets === "string"
      ? rawTargets.split(/[\r\n]+/)
      : [];
  const targets: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (typeof item !== "string") continue;
    const target = item.replace(/\s+/g, " ").trim().slice(0, 80);
    if (!target || target.startsWith("#") || seen.has(target)) continue;
    seen.add(target);
    targets.push(target);
    if (targets.length >= 30) break;
  }
  if (targets.length === 0) {
    return NextResponse.json({ error: "検索ワードを1つ以上指定してください" }, { status: 400 });
  }

  const order = typeof rawPayload.order === "string" ? rawPayload.order : "date_d";
  if (!ORDERS.has(order)) {
    return NextResponse.json({ error: "検索順の指定が不正です" }, { status: 400 });
  }
  const mode = typeof rawPayload.mode === "string" ? rawPayload.mode : "safe";
  if (!SAFETY_MODES.has(mode)) {
    return NextResponse.json({ error: "安全設定の指定が不正です" }, { status: 400 });
  }

  const rawPages = Number(rawPayload.pages ?? 1);
  const pages = Number.isFinite(rawPages) ? Math.min(10, Math.max(1, Math.trunc(rawPages))) : 1;
  const rawMaxNew = Number(rawPayload.maxNew ?? rawPayload.max_new ?? 0);
  const maxNew = Number.isFinite(rawMaxNew)
    ? Math.min(2000, Math.max(0, Math.trunc(rawMaxNew)))
    : 0;
  const rawProfile =
    typeof rawPayload.modelProfile === "string"
      ? rawPayload.modelProfile
      : typeof rawPayload.model_profile === "string"
        ? rawPayload.model_profile
        : "";
  const modelProfile = rawProfile.trim() ? resolveProfileId(rawProfile) : "fast";
  if (!modelProfile) {
    return NextResponse.json(
      {
        error: `不明な埋め込みモデルです（対応: ${MODEL_PROFILES.map((p) => p.id).join(", ")}）`,
      },
      { status: 400 },
    );
  }

  const dryRun = rawPayload.dryRun === true || rawPayload.dry_run === true;
  const exportJsonl =
    rawPayload.exportJsonl === true || rawPayload.export_jsonl === true;
  const sendServer =
    rawPayload.sendServer === true || rawPayload.send_server === true ||
    (rawPayload.sendServer === undefined && rawPayload.send_server === undefined);

  const targetWorkerId =
    typeof body.workerId === "string" && body.workerId.trim()
      ? body.workerId.trim()
      : typeof body.targetWorkerId === "string" && body.targetWorkerId.trim()
        ? body.targetWorkerId.trim()
        : null;

  try {
    const job = createWorkerJob({
      type: "crawl",
      payload: {
        targets,
        order,
        mode,
        pages,
        maxNew,
        modelProfile,
        dryRun,
        exportJsonl,
        sendServer,
      },
      targetWorkerId,
      priority: 0,
      requestedBy: "master",
    });
    return NextResponse.json({ ok: true, job });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = message.includes("作品DBがまだ作成されていません") ? 500 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
