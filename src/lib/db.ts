import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { DEFAULT_MODEL_PROFILE, MODEL_PROFILES, resolveProfileId } from "@/lib/models";
import type {
  AgeFilter,
  GenderFilter,
  MasterJobInfo,
  MasterWorkerInfo,
  MediaType,
  SourceCount,
  SourceId,
  WorkerJobStatus,
  WorkerJobType,
} from "@/lib/types";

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

function ensureMasterSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS workers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL DEFAULT '',
      capabilities TEXT NOT NULL DEFAULT '[]',
      profiles TEXT NOT NULL DEFAULT '[]',
      info TEXT NOT NULL DEFAULT '{}',
      last_seen_at TEXT NOT NULL,
      registered_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS worker_jobs (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      worker_id TEXT,
      target_worker_id TEXT,
      payload TEXT NOT NULL DEFAULT '{}',
      result TEXT,
      error TEXT,
      priority INTEGER NOT NULL DEFAULT 0,
      requested_by TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      lease_until TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_worker_jobs_queue
      ON worker_jobs(status, priority DESC, created_at);
    CREATE INDEX IF NOT EXISTS idx_worker_jobs_worker
      ON worker_jobs(worker_id, status);
    CREATE INDEX IF NOT EXISTS idx_worker_jobs_target
      ON worker_jobs(target_worker_id, status);
  `);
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
    try {
      ensureMasterSchema(db);
    } catch {
      // マスターAPI用テーブルが作れない場合でも検索自体は継続する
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

// ---------------------------------------------------------------------------
// マスターサーバー: ワーカー登録・ハートビート・ジョブキュー
// ---------------------------------------------------------------------------

const WORKER_ONLINE_TTL_MS = 45_000;
const WORKER_JOB_TYPES = new Set<WorkerJobType>(["crawl", "embed"]);
const WORKER_JOB_STATUSES = new Set<WorkerJobStatus>([
  "queued",
  "running",
  "done",
  "error",
  "canceled",
]);

function requireMasterDb(): DatabaseSync {
  const db = openDb();
  if (!db) {
    throw new Error(
      "サーバーの作品DBがまだ作成されていません。先にサーバー側で `pnpm crawl` を実行するか、data/yuki.db を配置してください。",
    );
  }
  return db;
}

function parseJsonArrayValue(value: unknown): string[] {
  if (typeof value !== "string" || !value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  } catch {
    return [];
  }
}

function parseJsonRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "string" || !value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseJsonUnknown(value: unknown): unknown {
  if (typeof value !== "string" || !value) return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function normalizeWorkerCapabilities(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().slice(0, 40);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= 20) break;
  }
  return result;
}

function normalizeWorkerProfiles(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const resolved = resolveProfileId(item);
    if (!resolved || seen.has(resolved)) continue;
    seen.add(resolved);
    result.push(resolved);
    if (result.length >= MODEL_PROFILES.length) break;
  }
  return result;
}

function rowToWorker(row: Row): MasterWorkerInfo {
  const lastSeenAt = asString(row.last_seen_at);
  const lastSeenMs = Date.parse(lastSeenAt);
  const online = Number.isFinite(lastSeenMs) && Date.now() - lastSeenMs <= WORKER_ONLINE_TTL_MS;
  return {
    id: asString(row.id),
    name: asString(row.name),
    status: online ? "online" : "offline",
    capabilities: parseJsonArrayValue(row.capabilities),
    profiles: normalizeWorkerProfiles(parseJsonArrayValue(row.profiles)),
    info: parseJsonRecord(row.info),
    lastSeenAt,
    registeredAt: asString(row.registered_at),
  };
}

function rowToJob(row: Row): MasterJobInfo {
  const type = asString(row.type) === "embed" ? "embed" : "crawl";
  const rawStatus = asString(row.status);
  const status = WORKER_JOB_STATUSES.has(rawStatus as WorkerJobStatus)
    ? (rawStatus as WorkerJobStatus)
    : "queued";
  const result = parseJsonUnknown(row.result);
  return {
    id: asString(row.id),
    type,
    status,
    workerId: asOptionalString(row.worker_id),
    targetWorkerId: asOptionalString(row.target_worker_id),
    payload: parseJsonRecord(row.payload),
    result,
    error: asOptionalString(row.error),
    priority: Number(row.priority ?? 0),
    requestedBy: asOptionalString(row.requested_by),
    attempts: Number(row.attempts ?? 0),
    createdAt: asString(row.created_at),
    startedAt: asOptionalString(row.started_at),
    completedAt: asOptionalString(row.completed_at),
  };
}

export interface RegisterWorkerInput {
  id: string;
  name?: string;
  capabilities?: unknown;
  profiles?: unknown;
  info?: unknown;
}

export function registerWorker(input: RegisterWorkerInput): MasterWorkerInfo {
  const id = typeof input.id === "string" ? input.id.trim() : "";
  if (!/^[A-Za-z0-9_.-]{1,80}$/.test(id)) {
    throw new Error("workerId は英数字と . _ - の1〜80文字で指定してください");
  }
  const db = requireMasterDb();
  const now = new Date().toISOString();
  const capabilities =
    input.capabilities === undefined
      ? ["crawl", "embed"]
      : normalizeWorkerCapabilities(input.capabilities);
  const profiles =
    input.profiles === undefined
      ? MODEL_PROFILES.map((profile) => profile.id)
      : normalizeWorkerProfiles(input.profiles);
  const name = typeof input.name === "string" ? input.name.trim().slice(0, 120) : "";
  const info = parseJsonRecord(JSON.stringify(input.info ?? {}));
  db.prepare(
    `INSERT INTO workers
       (id, name, capabilities, profiles, info, last_seen_at, registered_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       capabilities = excluded.capabilities,
       profiles = excluded.profiles,
       info = excluded.info,
       last_seen_at = excluded.last_seen_at,
       updated_at = excluded.updated_at`,
  ).run(
    id,
    name,
    JSON.stringify(capabilities),
    JSON.stringify(profiles),
    JSON.stringify(info),
    now,
    now,
    now,
  );
  const worker = getWorker(id);
  if (!worker) throw new Error("ワーカー登録の保存に失敗しました");
  return worker;
}

export function getWorker(id: string): MasterWorkerInfo | null {
  const db = requireMasterDb();
  const row = db.prepare("SELECT * FROM workers WHERE id = ?").get(id) as Row | undefined;
  return row ? rowToWorker(row) : null;
}

export function listWorkers(): MasterWorkerInfo[] {
  const db = requireMasterDb();
  const rows = db
    .prepare("SELECT * FROM workers ORDER BY last_seen_at DESC, id ASC")
    .all() as Row[];
  return rows.map(rowToWorker);
}

export interface HeartbeatWorkerInput {
  capabilities?: unknown;
  profiles?: unknown;
  info?: unknown;
  jobId?: string;
}

export function heartbeatWorker(
  workerId: string,
  input: HeartbeatWorkerInput,
): MasterWorkerInfo | null {
  const db = requireMasterDb();
  const existing = db.prepare("SELECT * FROM workers WHERE id = ?").get(workerId) as
    | Row
    | undefined;
  if (!existing) return null;
  const now = new Date().toISOString();
  const capabilities =
    input.capabilities === undefined
      ? asString(existing.capabilities)
      : JSON.stringify(normalizeWorkerCapabilities(input.capabilities));
  const profiles =
    input.profiles === undefined
      ? asString(existing.profiles)
      : JSON.stringify(normalizeWorkerProfiles(input.profiles));
  const info =
    input.info === undefined
      ? asString(existing.info)
      : JSON.stringify(parseJsonRecord(JSON.stringify(input.info)));
  db.prepare(
    `UPDATE workers
     SET capabilities = ?, profiles = ?, info = ?, last_seen_at = ?, updated_at = ?
     WHERE id = ?`,
  ).run(capabilities, profiles, info, now, now, workerId);

  if (typeof input.jobId === "string" && input.jobId.trim()) {
    const lease = new Date(Date.now() + 120_000).toISOString();
    db.prepare(
      `UPDATE worker_jobs
       SET lease_until = ?
       WHERE id = ? AND worker_id = ? AND status = 'running'`,
    ).run(lease, input.jobId.trim(), workerId);
  }
  return getWorker(workerId);
}

function pruneWorkerJobs(db: DatabaseSync): void {
  const now = Date.now();
  const staleCutoff = new Date(now - 3 * 24 * 60 * 60_000).toISOString();
  db.prepare(
    `DELETE FROM worker_jobs
     WHERE status IN ('done', 'error', 'canceled')
       AND completed_at IS NOT NULL
       AND completed_at < ?`,
  ).run(staleCutoff);
  const embedCutoff = new Date(now - 10 * 60_000).toISOString();
  db.prepare("DELETE FROM worker_jobs WHERE type = 'embed' AND created_at < ?").run(
    embedCutoff,
  );
}

export interface CreateWorkerJobInput {
  type: WorkerJobType;
  payload: Record<string, unknown>;
  targetWorkerId?: string | null;
  priority?: number;
  requestedBy?: string;
}

export function createWorkerJob(input: CreateWorkerJobInput): MasterJobInfo {
  if (!WORKER_JOB_TYPES.has(input.type)) {
    throw new Error("ジョブ種別が不正です");
  }
  const db = requireMasterDb();
  pruneWorkerJobs(db);
  const id = randomUUID();
  const now = new Date().toISOString();
  const priority = Number.isFinite(input.priority) ? Math.trunc(input.priority ?? 0) : 0;
  const targetWorkerId =
    typeof input.targetWorkerId === "string" && input.targetWorkerId.trim()
      ? input.targetWorkerId.trim()
      : null;
  db.prepare(
    `INSERT INTO worker_jobs
       (id, type, status, worker_id, target_worker_id, payload, priority, requested_by,
        attempts, created_at)
     VALUES (?, ?, 'queued', NULL, ?, ?, ?, ?, 0, ?)`,
  ).run(
    id,
    input.type,
    targetWorkerId,
    JSON.stringify(input.payload ?? {}),
    priority,
    typeof input.requestedBy === "string" ? input.requestedBy.slice(0, 80) : null,
    now,
  );
  const job = getWorkerJob(id);
  if (!job) throw new Error("ジョブ作成に失敗しました");
  return job;
}

export function getWorkerJob(id: string): MasterJobInfo | null {
  const db = requireMasterDb();
  const row = db.prepare("SELECT * FROM worker_jobs WHERE id = ?").get(id) as
    | Row
    | undefined;
  return row ? rowToJob(row) : null;
}

export function deleteWorkerJob(id: string): void {
  const db = requireMasterDb();
  db.prepare("DELETE FROM worker_jobs WHERE id = ?").run(id);
}

export function cancelWorkerJob(id: string): boolean {
  const db = requireMasterDb();
  const now = new Date().toISOString();
  const result = db
    .prepare(
      `UPDATE worker_jobs
       SET status = 'canceled', completed_at = ?, lease_until = NULL
       WHERE id = ? AND status = 'queued'`,
    )
    .run(now, id);
  return Number(result.changes ?? 0) > 0;
}

export function listWorkerJobs(options: {
  limit?: number;
  excludeEmbed?: boolean;
} = {}): MasterJobInfo[] {
  const db = requireMasterDb();
  const limit = Math.min(200, Math.max(1, options.limit ?? 50));
  const rows = (
    options.excludeEmbed
      ? db
          .prepare(
            "SELECT * FROM worker_jobs WHERE type != 'embed' ORDER BY created_at DESC LIMIT ?",
          )
          .all(limit)
      : db
          .prepare("SELECT * FROM worker_jobs ORDER BY created_at DESC LIMIT ?")
          .all(limit)
  ) as Row[];
  return rows.map(rowToJob);
}

function resetStaleWorkerJobs(db: DatabaseSync): void {
  const nowIso = new Date().toISOString();
  const rows = db
    .prepare(
      "SELECT id, attempts FROM worker_jobs WHERE status = 'running' AND lease_until IS NOT NULL AND lease_until < ?",
    )
    .all(nowIso) as Row[];
  for (const row of rows) {
    const attempts = Number(row.attempts ?? 0);
    if (attempts >= 3) {
      db.prepare(
        `UPDATE worker_jobs
         SET status = 'error', error = ?, completed_at = ?, lease_until = NULL
         WHERE id = ?`,
      ).run("ワーカーからの応答がタイムアウトしました", nowIso, asString(row.id));
    } else {
      db.prepare(
        `UPDATE worker_jobs
         SET status = 'queued', worker_id = NULL, started_at = NULL, lease_until = NULL
         WHERE id = ?`,
      ).run(asString(row.id));
    }
  }
}

/** ワーカーがキューから実行可能なジョブを1件取得する。 */
export function claimWorkerJob(workerId: string): MasterJobInfo | null {
  const db = requireMasterDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    resetStaleWorkerJobs(db);
    const workerRow = db.prepare("SELECT * FROM workers WHERE id = ?").get(workerId) as
      | Row
      | undefined;
    if (!workerRow) {
      db.exec("COMMIT");
      return null;
    }
    const capabilities = parseJsonArrayValue(workerRow.capabilities);
    const profiles = normalizeWorkerProfiles(parseJsonArrayValue(workerRow.profiles));
    const candidates = db
      .prepare(
        `SELECT * FROM worker_jobs
         WHERE status = 'queued'
           AND (target_worker_id IS NULL OR target_worker_id = ?)
         ORDER BY priority DESC, created_at ASC
         LIMIT 30`,
      )
      .all(workerId) as Row[];
    let selected: Row | undefined;
    for (const candidate of candidates) {
      const type = asString(candidate.type);
      if (!capabilities.includes(type)) continue;
      if (type === "embed") {
        const payload = parseJsonRecord(candidate.payload);
        const rawProfile =
          typeof payload.profile === "string" && payload.profile.trim()
            ? payload.profile.trim()
            : DEFAULT_MODEL_PROFILE;
        const profile = resolveProfileId(rawProfile);
        if (!profile || !profiles.includes(profile)) continue;
      }
      selected = candidate;
      break;
    }
    if (!selected) {
      db.exec("COMMIT");
      return null;
    }
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const leaseMs = asString(selected.type) === "embed" ? 10 * 60_000 : 120_000;
    const leaseUntil = new Date(now + leaseMs).toISOString();
    db.prepare(
      `UPDATE worker_jobs
       SET status = 'running', worker_id = ?, started_at = ?, attempts = attempts + 1,
           lease_until = ?
       WHERE id = ? AND status = 'queued'`,
    ).run(workerId, nowIso, leaseUntil, asString(selected.id));
    db.exec("COMMIT");
    return getWorkerJob(asString(selected.id));
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore
    }
    throw error;
  }
}

export function completeWorkerJob(input: {
  jobId: string;
  workerId: string;
  result?: unknown;
  error?: string;
}): { ok: boolean; recorded: boolean; error?: string; job?: MasterJobInfo } {
  const db = requireMasterDb();
  const row = db.prepare("SELECT * FROM worker_jobs WHERE id = ?").get(input.jobId) as
    | Row
    | undefined;
  if (!row) return { ok: true, recorded: false };
  if (asString(row.worker_id) !== input.workerId) {
    return { ok: false, recorded: false, error: "ジョブを担当したワーカーと一致しません" };
  }
  if (asString(row.status) === "canceled") {
    return { ok: true, recorded: false };
  }
  if (asString(row.status) === "done" || asString(row.status) === "error") {
    const existing = getWorkerJob(input.jobId) ?? undefined;
    return { ok: true, recorded: true, job: existing };
  }
  const now = new Date().toISOString();
  const error =
    typeof input.error === "string" && input.error.trim()
      ? input.error.trim().slice(0, 8000)
      : null;
  const result =
    input.result === undefined ? null : JSON.stringify(input.result);
  db.prepare(
    `UPDATE worker_jobs
     SET status = ?, result = ?, error = ?, completed_at = ?, lease_until = NULL
     WHERE id = ? AND status = 'running'`,
  ).run(error ? "error" : "done", result, error, now, input.jobId);
  const job = getWorkerJob(input.jobId) ?? undefined;
  return { ok: true, recorded: true, job };
}

/** 指定プロファイルの検索埋め込みを実行できるオンラインワーカーがいるか。 */
export function findEligibleEmbedWorker(profileId: string): string | null {
  const resolved = resolveProfileId(profileId);
  if (!resolved) return null;
  const db = requireMasterDb();
  const cutoff = new Date(Date.now() - WORKER_ONLINE_TTL_MS).toISOString();
  const rows = db
    .prepare("SELECT * FROM workers WHERE last_seen_at >= ? ORDER BY last_seen_at DESC")
    .all(cutoff) as Row[];
  for (const row of rows) {
    const worker = rowToWorker(row);
    if (!worker.capabilities.includes("embed")) continue;
    if (!worker.profiles.includes(resolved)) continue;
    return worker.id;
  }
  return null;
}

export function countEligibleEmbedWorkers(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const profile of MODEL_PROFILES) counts[profile.id] = 0;
  const db = requireMasterDb();
  const cutoff = new Date(Date.now() - WORKER_ONLINE_TTL_MS).toISOString();
  const rows = db
    .prepare("SELECT * FROM workers WHERE last_seen_at >= ?")
    .all(cutoff) as Row[];
  for (const row of rows) {
    const worker = rowToWorker(row);
    if (!worker.capabilities.includes("embed")) continue;
    for (const profile of worker.profiles) {
      if (profile in counts) counts[profile] += 1;
    }
  }
  return counts;
}

export function isWorkerJobType(value: unknown): value is WorkerJobType {
  return typeof value === "string" && WORKER_JOB_TYPES.has(value as WorkerJobType);
}
