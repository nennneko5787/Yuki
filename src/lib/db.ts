import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { DEFAULT_MODEL_PROFILE, resolveProfileId } from "@/lib/models";
import type { AgeFilter, GenderFilter, MediaType, SourceCount, SourceId } from "@/lib/types";

export interface IndexedWork {
  id: string;
  source: SourceId;
  sourceId: string;
  title: string;
  description: string;
  authorName: string;
  authorId?: string;
  authorHandle?: string;
  pageUrl: string;
  thumbUrl: string;
  fullUrl?: string;
  tags: string[];
  /** 画像からゼロショット推定した属性タグ */
  autoTags: string[];
  width?: number;
  height?: number;
  pageCount?: number;
  mediaType?: MediaType;
  isAiGenerated: boolean;
  isR18: boolean;
  createdAt?: string;
  /** 旧スキーマ互換の最初の埋め込み */
  embedding: Float32Array;
  embeddingDim: number;
  embedModel: string;
  /** モデルプロファイルID → 正規化済み埋め込み */
  embeddings: Record<string, Float32Array>;
}

export function resolveDbPath(): string {
  const override = process.env.YUKI_DB_PATH;
  if (override) {
    const expanded = override.startsWith("~")
      ? path.join(os.homedir(), override.slice(1))
      : override;
    return path.resolve(expanded);
  }
  return path.join(process.cwd(), "data", "yuki.db");
}

let cachedDb: { path: string; db: DatabaseSync } | null = null;

function ensureMultiModelSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS work_embeddings (
      work_id TEXT NOT NULL,
      model TEXT NOT NULL,
      embedding BLOB NOT NULL,
      embedding_dim INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (work_id, model)
    );
    CREATE INDEX IF NOT EXISTS idx_work_embeddings_model ON work_embeddings(model);
  `);

  const missingRow = db
    .prepare(
      `SELECT COUNT(*) AS c FROM works w
       WHERE w.embedding_dim > 0
         AND NOT EXISTS (SELECT 1 FROM work_embeddings e WHERE e.work_id = w.id)`,
    )
    .get() as Row | undefined;
  const missing = Number(missingRow?.c ?? 0);
  if (missing === 0) return;

  const rows = db
    .prepare(
      `SELECT id, embedding, embedding_dim, embed_model, crawled_at, updated_at
       FROM works w
       WHERE w.embedding_dim > 0
         AND NOT EXISTS (SELECT 1 FROM work_embeddings e WHERE e.work_id = w.id)`,
    )
    .all() as Row[];
  const insert = db.prepare(
    `INSERT OR IGNORE INTO work_embeddings
       (work_id, model, embedding, embedding_dim, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const timestamp = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const row of rows) {
      const rawModel = asOptionalString(row.embed_model);
      const model = resolveProfileId(rawModel) ?? rawModel ?? DEFAULT_MODEL_PROFILE;
      const dim = asOptionalNumber(row.embedding_dim) ?? 0;
      if (!row.embedding || dim <= 0) continue;
      insert.run(
        asString(row.id),
        model,
        row.embedding as Uint8Array,
        dim,
        asOptionalString(row.crawled_at) ?? timestamp,
        asOptionalString(row.updated_at) ?? timestamp,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw error;
  }
}

function openDb(): DatabaseSync | null {
  const dbPath = resolveDbPath();
  if (!fs.existsSync(/*turbopackIgnore: true*/ dbPath)) return null;
  if (cachedDb && cachedDb.path === dbPath) return cachedDb.db;

  if (cachedDb) {
    try {
      cachedDb.db.close();
    } catch {
      // ignore
    }
    cachedDb = null;
  }

  let db: DatabaseSync;
  try {
    db = new DatabaseSync(dbPath);
    db.exec("PRAGMA busy_timeout = 3000");
    const hasWorks = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'works'")
      .get();
    if (!hasWorks) {
      db.close();
      return null;
    }
    try {
      ensureMultiModelSchema(db);
    } catch {
      // 読み取り専用DBなどでマイグレーションできない場合は旧カラムへフォールバックする
    }
  } catch {
    return null;
  }

  cachedDb = { path: dbPath, db };
  return db;
}

export interface IngestWork {
  id: string;
  source: SourceId;
  sourceId: string;
  title: string;
  description: string;
  authorName: string;
  authorId?: string;
  authorHandle?: string;
  pageUrl: string;
  thumbUrl: string;
  fullUrl?: string;
  tags: string[];
  autoTags: string[];
  width?: number;
  height?: number;
  pageCount?: number;
  mediaType?: MediaType;
  isAiGenerated: boolean;
  isR18: boolean;
  createdAt?: string;
  embedding: Float32Array;
  /** 正規化済みモデルプロファイルID（例: fast / balanced / quality） */
  embedModel: string;
}

export function getIngestContext(): {
  indexedCount: number;
  profileIds: string[];
} {
  const fallback = { indexedCount: 0, profileIds: [] as string[] };
  const db = openDb();
  if (!db) return fallback;
  try {
    const countRow = db.prepare("SELECT COUNT(*) AS c FROM works").get() as Row | undefined;
    const indexedCount = Number(countRow?.c ?? 0);
    // サーバーが受け入れ可能なモデルは組み込みプロファイル全体。
    // 既存の埋め込みモデル一覧は参考情報として返す。
    const profileRows = db
      .prepare("SELECT DISTINCT model FROM work_embeddings")
      .all() as Row[];
    const profileIds = profileRows
      .map((row) => resolveProfileId(asString(row.model)) ?? asString(row.model))
      .filter((value) => value.length > 0);
    return { indexedCount, profileIds };
  } catch {
    return fallback;
  }
}

export function ingestWorkerWorks(works: IngestWork[]): {
  inserted: number;
  insertedWorks: number;
  insertedEmbeddings: number;
  duplicates: number;
} {
  const db = openDb();
  if (!db) {
    throw new Error(
      "サーバーの作品DBがまだ作成されていません。先にサーバー側で `pnpm crawl` を実行するか、data/yuki.db を配置してください。",
    );
  }
  try {
    ensureMultiModelSchema(db);
  } catch {
    // テーブル作成に失敗しても以下のINSERTでエラーになる
  }

  const insertWork = db.prepare(
    `INSERT INTO works (
       id, source, source_id, title, description, author_name, author_id,
       author_handle, page_url, thumb_url, full_url, tags, auto_tags, width,
       height, page_count, media_type, is_ai_generated, is_r18, created_at, crawled_at,
       updated_at, embedding, embedding_dim, embed_model
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO NOTHING`,
  );
  const insertEmbedding = db.prepare(
    `INSERT INTO work_embeddings (
       work_id, model, embedding, embedding_dim, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(work_id, model) DO NOTHING`,
  );

  let insertedWorks = 0;
  let insertedEmbeddings = 0;
  const timestamp = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const work of works) {
      const embedding = new Float32Array(work.embedding);
      const blob = Buffer.from(embedding.buffer, embedding.byteOffset, embedding.byteLength);
      const model = resolveProfileId(work.embedModel) ?? work.embedModel;
      const workResult = insertWork.run(
        work.id,
        work.source,
        work.sourceId,
        work.title,
        work.description,
        work.authorName,
        work.authorId ?? null,
        work.authorHandle ?? null,
        work.pageUrl,
        work.thumbUrl,
        work.fullUrl ?? null,
        JSON.stringify(work.tags),
        JSON.stringify(work.autoTags),
        work.width ?? null,
        work.height ?? null,
        work.pageCount ?? null,
        work.mediaType ?? null,
        work.isAiGenerated ? 1 : 0,
        work.isR18 ? 1 : 0,
        work.createdAt ?? null,
        timestamp,
        timestamp,
        blob,
        embedding.length,
        model,
      );
      insertedWorks += Number(workResult.changes ?? 0);

      const embeddingResult = insertEmbedding.run(
        work.id,
        model,
        blob,
        embedding.length,
        timestamp,
        timestamp,
      );
      insertedEmbeddings += Number(embeddingResult.changes ?? 0);
    }
    db.exec("COMMIT");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw error;
  }

  return {
    inserted: insertedEmbeddings,
    insertedWorks,
    insertedEmbeddings,
    duplicates: works.length - insertedEmbeddings,
  };
}

export type Row = Record<string, unknown>;

function asString(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function asOptionalString(value: unknown): string | undefined {
  const text = asString(value).trim();
  return text ? text : undefined;
}

function asOptionalNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "bigint") return Number(value);
  return undefined;
}

function parseTags(value: unknown): string[] {
  if (typeof value !== "string" || !value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((tag): tag is string => typeof tag === "string" && tag.trim().length > 0);
  } catch {
    return [];
  }
}

function toFloat32Array(blob: unknown): Float32Array {
  if (!(blob instanceof Uint8Array) || blob.byteLength === 0 || blob.byteLength % 4 !== 0) {
    return new Float32Array(0);
  }
  // アライメントを保証するためコピーしてから Float32Array にする
  const copy = new Uint8Array(blob.byteLength);
  copy.set(blob);
  return new Float32Array(copy.buffer);
}

function rowToWork(row: Row): IndexedWork {
  const source = asString(row.source) === "x" ? "x" : "pixiv";
  const rawEmbedModel = asString(row.embed_model);
  return {
    id: asString(row.id),
    source,
    sourceId: asString(row.source_id),
    title: asString(row.title),
    description: asString(row.description),
    authorName: asString(row.author_name),
    authorId: asOptionalString(row.author_id),
    authorHandle: asOptionalString(row.author_handle),
    pageUrl: asString(row.page_url),
    thumbUrl: asString(row.thumb_url),
    fullUrl: asOptionalString(row.full_url),
    tags: parseTags(row.tags),
    autoTags: parseTags(row.auto_tags),
    width: asOptionalNumber(row.width),
    height: asOptionalNumber(row.height),
    pageCount: asOptionalNumber(row.page_count),
    mediaType: asOptionalString(row.media_type) as MediaType | undefined,
    isAiGenerated: Number(row.is_ai_generated ?? 0) > 0,
    isR18: Number(row.is_r18 ?? 0) > 0,
    createdAt: asOptionalString(row.created_at),
    embedding: toFloat32Array(row.embedding),
    embeddingDim: asOptionalNumber(row.embedding_dim) ?? 0,
    embedModel: resolveProfileId(rawEmbedModel) ?? rawEmbedModel,
    embeddings: {},
  };
}

export interface IndexStats {
  indexedCount: number;
  sources: SourceCount[];
  embeddingModels: SourceCount[];
  lastCrawledAt: string | null;
}

export function getIndexStats(): IndexStats {
  const db = openDb();
  if (!db) return { indexedCount: 0, sources: [], embeddingModels: [], lastCrawledAt: null };
  try {
    const countRow = db.prepare("SELECT COUNT(*) AS count FROM works").get() as Row | undefined;
    const sourceRows = db
      .prepare("SELECT source, COUNT(*) AS count FROM works GROUP BY source ORDER BY count DESC")
      .all() as Row[];
    let embeddingRows: Row[] = [];
    try {
      embeddingRows = db
        .prepare("SELECT model, COUNT(*) AS count FROM work_embeddings GROUP BY model ORDER BY count DESC")
        .all() as Row[];
    } catch {
      embeddingRows = [];
    }
    const metaRow = db.prepare("SELECT value FROM meta WHERE key = 'last_crawl_at'").get() as
      | Row
      | undefined;

    const modelCounts = new Map<string, number>();
    for (const row of embeddingRows) {
      const raw = asString(row.model);
      const model = resolveProfileId(raw) ?? raw;
      if (!model) continue;
      modelCounts.set(model, (modelCounts.get(model) ?? 0) + Number(row.count ?? 0));
    }
    return {
      indexedCount: Number(countRow?.count ?? 0),
      sources: sourceRows.map((row) => ({
        source: asString(row.source),
        count: Number(row.count ?? 0),
      })),
      embeddingModels: [...modelCounts.entries()].map(([model, count]) => ({ source: model, count })),
      lastCrawledAt: asOptionalString(metaRow?.value) ?? null,
    };
  } catch {
    return { indexedCount: 0, sources: [], embeddingModels: [], lastCrawledAt: null };
  }
}

let workCache: {
  path: string;
  count: number;
  taggedCount: number;
  embeddingCount: number;
  embeddingLatest: string;
  works: IndexedWork[];
} | null = null;

export function loadAllWorks(): IndexedWork[] {
  const db = openDb();
  if (!db) return [];
  const dbPath = resolveDbPath();

  try {
    const countRow = db
      .prepare(
        "SELECT COUNT(*) AS count, SUM(CASE WHEN auto_tags IS NOT NULL THEN 1 ELSE 0 END) AS tagged_count FROM works",
      )
      .get() as Row | undefined;
    const count = Number(countRow?.count ?? 0);
    const taggedCount = Number(countRow?.tagged_count ?? 0);
    let embeddingCount = 0;
    let embeddingLatest = "";
    try {
      const embeddingStats = db
        .prepare(
          "SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), '') AS latest FROM work_embeddings",
        )
        .get() as Row | undefined;
      embeddingCount = Number(embeddingStats?.c ?? 0);
      embeddingLatest = asString(embeddingStats?.latest);
    } catch {
      embeddingCount = 0;
      embeddingLatest = "";
    }
    if (
      workCache &&
      workCache.path === dbPath &&
      workCache.count === count &&
      workCache.taggedCount === taggedCount &&
      workCache.embeddingCount === embeddingCount &&
      workCache.embeddingLatest === embeddingLatest
    ) {
      return workCache.works;
    }

    const rows = db
      .prepare(
        `SELECT id, source, source_id, title, description, author_name, author_id,
                author_handle, page_url, thumb_url, full_url, tags, auto_tags, width,
                height, page_count, media_type, is_ai_generated, is_r18, created_at,
                embedding, embedding_dim, embed_model
         FROM works`,
      )
      .all() as Row[];

    const embeddingsByWork = new Map<string, Record<string, Float32Array>>();
    try {
      const embeddingRows = db
        .prepare("SELECT work_id, model, embedding, embedding_dim FROM work_embeddings")
        .all() as Row[];
      for (const row of embeddingRows) {
        const workId = asString(row.work_id);
        const rawModel = asString(row.model);
        const model = resolveProfileId(rawModel) ?? rawModel;
        if (!workId || !model) continue;
        const vector = toFloat32Array(row.embedding);
        if (vector.length === 0) continue;
        const declaredDim = asOptionalNumber(row.embedding_dim);
        if (declaredDim !== undefined && declaredDim > 0 && declaredDim !== vector.length) {
          continue;
        }
        let map = embeddingsByWork.get(workId);
        if (!map) {
          map = {};
          embeddingsByWork.set(workId, map);
        }
        if (!map[model]) map[model] = vector;
      }
    } catch {
      // 旧スキーマ（work_embeddings なし）は下のレガシー埋め込みへフォールバック
    }

    const works: IndexedWork[] = [];
    for (const row of rows) {
      const work = rowToWork(row);
      const map = embeddingsByWork.get(work.id);
      if (map) work.embeddings = { ...map };
      if (Object.keys(work.embeddings).length === 0 && work.embedding.length > 0) {
        const model =
          resolveProfileId(work.embedModel) ?? work.embedModel ?? DEFAULT_MODEL_PROFILE;
        work.embeddings[model] = work.embedding;
      }
      if (Object.keys(work.embeddings).length > 0) works.push(work);
    }
    workCache = {
      path: dbPath,
      count,
      taggedCount,
      embeddingCount,
      embeddingLatest,
      works,
    };
    return works;
  } catch {
    return [];
  }
}
