import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import {
  getIngestContext,
  ingestWorkerWorks,
  type IngestWork,
} from "@/lib/db";
import { MODEL_PROFILES, getProfile, resolveProfileId } from "@/lib/models";
import type { MediaType, SourceId } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_RECORDS = 100;
const MAX_BODY_BYTES = 6_000_000;

const PAGE_HOSTS: Record<SourceId, Set<string>> = {
  pixiv: new Set(["www.pixiv.net", "pixiv.net"]),
  x: new Set(["x.com", "www.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com"]),
};

const MEDIA_HOSTS: Record<SourceId, Set<string>> = {
  pixiv: new Set(["i.pximg.net"]),
  x: new Set(["pbs.twimg.com"]),
};

const MEDIA_TYPES = new Set(["illust", "manga", "ugoira", "photo"]);

function isAuthorized(request: Request): boolean {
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

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function optionalString(
  value: unknown,
  field: string,
  index: number,
  errors: string[],
  maxLength: number,
): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== "string") {
    errors.push(`[${index}] ${field}: 文字列である必要があります`);
    return undefined;
  }
  if (value.length > maxLength) {
    errors.push(`[${index}] ${field}: 長すぎます（最大 ${maxLength} 文字）`);
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed || undefined;
}

function requiredString(
  value: unknown,
  field: string,
  index: number,
  errors: string[],
  maxLength: number,
  allowEmpty = false,
): string {
  if (typeof value !== "string") {
    errors.push(`[${index}] ${field}: 文字列である必要があります`);
    return "";
  }
  if (value.length > maxLength) {
    errors.push(`[${index}] ${field}: 長すぎます（最大 ${maxLength} 文字）`);
    return "";
  }
  if (!allowEmpty && !value.trim()) {
    errors.push(`[${index}] ${field}: 空にできません`);
    return "";
  }
  return value;
}

function validateUrl(
  value: unknown,
  field: string,
  index: number,
  errors: string[],
  hosts: Set<string>,
  required: boolean,
): string | undefined {
  if (value === null || value === undefined || value === "") {
    if (required) errors.push(`[${index}] ${field}: 必須です`);
    return undefined;
  }
  if (typeof value !== "string" || value.length > 2048) {
    errors.push(`[${index}] ${field}: URLが不正です`);
    return undefined;
  }
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" || !hosts.has(parsed.hostname)) {
      errors.push(`[${index}] ${field}: 許可されていないURLです`);
      return undefined;
    }
    return parsed.toString();
  } catch {
    errors.push(`[${index}] ${field}: URLとして解釈できません`);
    return undefined;
  }
}

function validateStringArray(
  value: unknown,
  field: string,
  index: number,
  errors: string[],
  maxItems: number,
  maxLength: number,
): string[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value) || value.length > maxItems) {
    errors.push(`[${index}] ${field}: 配列（最大 ${maxItems} 件）である必要があります`);
    return [];
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") {
      errors.push(`[${index}] ${field}: 文字列のみ許可されます`);
      return [];
    }
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > maxLength || /[\r\n\t]/.test(trimmed)) {
      errors.push(`[${index}] ${field}: 不正な要素が含まれています`);
      return [];
    }
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function optionalInt(
  value: unknown,
  field: string,
  index: number,
  errors: string[],
  min: number,
  max: number,
): number | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
    errors.push(`[${index}] ${field}: 整数である必要があります`);
    return undefined;
  }
  if (value < min || value > max) {
    errors.push(`[${index}] ${field}: 範囲外です (${min}〜${max})`);
    return undefined;
  }
  return value;
}

function validateWork(
  raw: unknown,
  index: number,
  context: ReturnType<typeof getIngestContext>,
): { work: IngestWork | null; errors: string[] } {
  const errors: string[] = [];
  const rec = asRecord(raw);
  if (!rec) return { work: null, errors: [`[${index}] オブジェクトではありません`] };

  const source = rec.source === "pixiv" || rec.source === "x" ? (rec.source as SourceId) : null;
  if (!source) errors.push(`[${index}] source: pixiv または x である必要があります`);
  const sourceId =
    typeof rec.sourceId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(rec.sourceId)
      ? rec.sourceId
      : "";
  if (!sourceId) errors.push(`[${index}] sourceId: 不正です`);
  const id = typeof rec.id === "string" ? rec.id : "";
  if (!id || !source || !sourceId || id !== `${source}:${sourceId}`) {
    errors.push(`[${index}] id: source:sourceId の形式と一致する必要があります`);
  }

  if (!source) {
    return { work: null, errors };
  }

  const title = requiredString(rec.title, "title", index, errors, 500, true);
  const description = requiredString(rec.description, "description", index, errors, 10_000, true);
  const authorName = requiredString(rec.authorName, "authorName", index, errors, 200, true);
  const authorId = optionalString(rec.authorId, "authorId", index, errors, 100);
  const authorHandle = optionalString(rec.authorHandle, "authorHandle", index, errors, 100);

  const pageUrl = validateUrl(rec.pageUrl, "pageUrl", index, errors, PAGE_HOSTS[source], true);
  const thumbUrl = validateUrl(rec.thumbUrl, "thumbUrl", index, errors, MEDIA_HOSTS[source], true);
  const fullUrl = validateUrl(rec.fullUrl, "fullUrl", index, errors, MEDIA_HOSTS[source], false);

  const tags = validateStringArray(rec.tags, "tags", index, errors, 100, 100);
  const autoTags = validateStringArray(rec.autoTags, "autoTags", index, errors, 128, 100);

  const width = optionalInt(rec.width, "width", index, errors, 1, 100_000);
  const height = optionalInt(rec.height, "height", index, errors, 1, 100_000);
  const pageCount = optionalInt(rec.pageCount, "pageCount", index, errors, 1, 2000);

  let mediaType: MediaType | undefined;
  if (rec.mediaType !== null && rec.mediaType !== undefined) {
    if (typeof rec.mediaType !== "string" || !MEDIA_TYPES.has(rec.mediaType)) {
      errors.push(`[${index}] mediaType: 不正です`);
    } else {
      mediaType = rec.mediaType as MediaType;
    }
  }

  const isAiGenerated = rec.isAiGenerated === true;
  if (rec.isAiGenerated !== undefined && typeof rec.isAiGenerated !== "boolean") {
    errors.push(`[${index}] isAiGenerated: 真偽値である必要があります`);
  }
  const isR18 = rec.isR18 === true;
  if (rec.isR18 !== undefined && typeof rec.isR18 !== "boolean") {
    errors.push(`[${index}] isR18: 真偽値である必要があります`);
  }

  let createdAt: string | undefined;
  if (rec.createdAt !== null && rec.createdAt !== undefined) {
    if (typeof rec.createdAt !== "string" || Number.isNaN(Date.parse(rec.createdAt))) {
      errors.push(`[${index}] createdAt: 日時として解釈できません`);
    } else {
      createdAt = rec.createdAt;
    }
  }

  const rawEmbedModel =
    typeof rec.embedModel === "string" && rec.embedModel.trim()
      ? rec.embedModel.trim()
      : "";
  let embedModel: string | null = null;
  if (!rawEmbedModel) {
    errors.push(`[${index}] embedModel: 必須です`);
  } else {
    const resolved = resolveProfileId(rawEmbedModel);
    if (!resolved) {
      errors.push(
        `[${index}] embedModel: 不明な埋め込みモデルです（対応: ${MODEL_PROFILES.map((profile) => profile.id).join(", ")}）`,
      );
    } else {
      embedModel = resolved;
    }
  }
  const expectedDimension = embedModel ? getProfile(embedModel)?.dimension ?? null : null;

  if (!Array.isArray(rec.embedding)) {
    errors.push(`[${index}] embedding: 数値配列である必要があります`);
  }
  let embedding: Float32Array | null = null;
  if (Array.isArray(rec.embedding)) {
    if (expectedDimension !== null && rec.embedding.length !== expectedDimension) {
      errors.push(
        `[${index}] embedding: 次元数が一致しません（モデル ${embedModel}: 期待 ${expectedDimension} / 実際 ${rec.embedding.length}）`,
      );
    } else if (rec.embedding.some((value) => typeof value !== "number" || !Number.isFinite(value))) {
      errors.push(`[${index}] embedding: 有限の数値のみ許可されます`);
    } else {
      let normSquared = 0;
      for (const value of rec.embedding as number[]) normSquared += value * value;
      const norm = Math.sqrt(normSquared);
      if (norm < 0.5 || norm > 1.5) {
        errors.push(`[${index}] embedding: 正規化されたベクトルではありません`);
      } else {
        embedding = new Float32Array(rec.embedding.length);
        for (let i = 0; i < rec.embedding.length; i += 1) {
          embedding[i] = (rec.embedding as number[])[i] / norm;
        }
      }
    }
  }

  if (
    rec.embeddingDim !== undefined &&
    expectedDimension !== null &&
    rec.embeddingDim !== expectedDimension
  ) {
    errors.push(
      `[${index}] embeddingDim: 次元数が一致しません（モデル ${embedModel}: 期待 ${expectedDimension}）`,
    );
  }

  if (errors.length > 0 || !embedding || !pageUrl || !thumbUrl || !embedModel) {
    return { work: null, errors };
  }

  return {
    work: {
      id,
      source,
      sourceId,
      title,
      description,
      authorName,
      authorId,
      authorHandle,
      pageUrl,
      thumbUrl,
      fullUrl,
      tags,
      autoTags,
      width,
      height,
      pageCount,
      mediaType,
      isAiGenerated,
      isR18,
      createdAt,
      embedding,
      embedModel,
    },
    errors: [],
  };
}

export async function POST(request: Request) {
  if (!process.env.WORKER_TOKEN) {
    return NextResponse.json(
      { error: "サーバー側で WORKER_TOKEN が設定されていません" },
      { status: 503 },
    );
  }
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "認証に失敗しました" }, { status: 401 });
  }

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return NextResponse.json({ error: "本文を読み取れませんでした" }, { status: 400 });
  }
  if (rawBody.length > MAX_BODY_BYTES) {
    return NextResponse.json(
      { error: `リクエストが大きすぎます（最大 ${MAX_BODY_BYTES} バイト）` },
      { status: 413 },
    );
  }

  let payload: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(rawBody);
    const rec = asRecord(parsed);
    if (!rec) throw new Error("invalid");
    payload = rec;
  } catch {
    return NextResponse.json({ error: "JSONの形式が不正です" }, { status: 400 });
  }

  const rawResults = payload.results;
  if (!Array.isArray(rawResults) || rawResults.length === 0) {
    return NextResponse.json({ error: "results が空です" }, { status: 400 });
  }
  if (rawResults.length > MAX_RECORDS) {
    return NextResponse.json(
      { error: `1回の送信は最大 ${MAX_RECORDS} 件です` },
      { status: 413 },
    );
  }

  const context = getIngestContext();
  const errors: string[] = [];
  const works: IngestWork[] = [];
  rawResults.forEach((raw, index) => {
    const validated = validateWork(raw, index, context);
    if (validated.errors.length > 0) {
      errors.push(...validated.errors);
    } else if (validated.work) {
      works.push(validated.work);
    }
  });

  if (errors.length > 0) {
    return NextResponse.json(
      {
        error: `検証エラーが ${errors.length} 件あります`,
        errors: errors.slice(0, 30),
      },
      { status: 400 },
    );
  }

  // 同一リクエスト内の重複（同じID×同じモデル）は先頭のみ採用。
  // 同じIDでも別モデルの埋め込みは両方受け入れる。
  const unique = new Map<string, IngestWork>();
  for (const work of works) {
    const key = `${work.id}\u0000${work.embedModel}`;
    if (!unique.has(key)) unique.set(key, work);
  }
  const accepted = [...unique.values()];

  try {
    const result = ingestWorkerWorks(accepted);
    return NextResponse.json({
      ok: true,
      received: rawResults.length,
      accepted: accepted.length,
      // inserted は新規に保存された埋め込み数（別モデルの追加も含む）
      inserted: result.inserted,
      insertedWorks: result.insertedWorks,
      insertedEmbeddings: result.insertedEmbeddings,
      duplicates: rawResults.length - result.inserted,
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "サーバーDBへの書き込みに失敗しました",
      },
      { status: 500 },
    );
  }
}
