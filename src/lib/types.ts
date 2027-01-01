import type { AgeFilter, GenderFilter, WorkAttributes } from "@/lib/search/attributes";

export type SourceId = "pixiv" | "x";

export type SortOption = "relevance" | "new";

export type MediaType = "illust" | "manga" | "ugoira" | "photo";

export type { AgeFilter, GenderFilter, WorkAttributes };

export interface SearchPlan {
  /** 元の入力文 */
  original: string;
  /** 検索意図の説明 */
  summary: string;
  /** 入力文から抽出したキーワード */
  keywords: string[];
  /** 類義語辞書で展開した関連タグ */
  expansions: string[];
  /** テキスト埋め込みに使ったモデル名 */
  engine: string;
}

export interface SearchResultItem {
  id: string;
  source: SourceId;
  sourceId: string;
  title: string;
  description?: string;
  authorName: string;
  authorId?: string;
  authorHandle?: string;
  /** 元サイトの作品ページ */
  pageUrl: string;
  /** 一覧用画像（プロキシ経由） */
  thumbUrl: string;
  /** 拡大表示用画像（プロキシ経由） */
  fullUrl?: string;
  /** Pixiv等のユーザータグ */
  tags: string[];
  /** 画像からゼロショット推定した属性タグ */
  autoTags?: string[];
  /** タグ等から推定した性別・年齢層の表示ラベル */
  attributeLabels?: string[];
  width?: number;
  height?: number;
  pageCount?: number;
  mediaType?: MediaType;
  isAiGenerated?: boolean;
  isR18?: boolean;
  createdAt?: string;
  /** 関連度スコア（意味類似度＋キーワードボーナス） */
  score?: number;
  /** 一致したキーワード */
  matchedKeywords?: string[];
}

export interface SearchResponse {
  plan: SearchPlan;
  results: SearchResultItem[];
  hasMore: boolean;
  warnings: string[];
  /** 条件に合う全候補数（ページング前） */
  total: number;
}

export interface SourceCount {
  source: string;
  count: number;
}

export interface StatusResponse {
  indexedCount: number;
  sources: SourceCount[];
  /** 埋め込みモデルプロファイルごとの件数（source にプロファイルIDが入る） */
  embeddingModels?: SourceCount[];
  lastCrawledAt: string | null;
  engineOnline: boolean;
  engineModel: string | null;
}

export interface SearchRequest {
  query: string;
  sort: SortOption;
  excludeAi: boolean;
  includeR18: boolean;
  gender: GenderFilter;
  ageGroup: AgeFilter;
  page: number;
}

/** マスターサーバーに登録されたワーカー */
export interface MasterWorkerInfo {
  id: string;
  name: string;
  status: "online" | "offline";
  capabilities: string[];
  profiles: string[];
  info: Record<string, unknown>;
  lastSeenAt: string;
  registeredAt: string;
}

export type WorkerJobType = "crawl" | "embed";

export type WorkerJobStatus = "queued" | "running" | "done" | "error" | "canceled";

/** マスターサーバーのワーカー向けジョブ */
export interface MasterJobInfo {
  id: string;
  type: WorkerJobType;
  status: WorkerJobStatus;
  /** 実行を担当した（または指定された）ワーカーID */
  workerId?: string;
  /** 特定ワーカー宛てに指定されたID（空なら空きワーカーが実行） */
  targetWorkerId?: string;
  payload: Record<string, unknown>;
  result?: unknown;
  error?: string;
  priority: number;
  requestedBy?: string;
  attempts: number;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
}

export interface MasterEmbedConfigInfo {
  /** auto: ワーカー優先→ローカルfallback / local: ローカルのみ / workers: ワーカーのみ */
  mode: "auto" | "local" | "workers";
  timeoutMs: number;
  /** プロファイルごとにオンラインで対応可能なワーカー数 */
  eligibleWorkers: Record<string, number>;
}

export interface MasterStateResponse {
  workers: MasterWorkerInfo[];
  jobs: MasterJobInfo[];
  embed: MasterEmbedConfigInfo;
}
