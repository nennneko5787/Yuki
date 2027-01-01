import {
  createWorkerJob,
  deleteWorkerJob,
  findEligibleEmbedWorker,
  getWorkerJob,
} from "@/lib/db";
import { getWorkerEmbedSettings } from "@/lib/embedSettings";

const DEFAULT_EMBED_URL = "http://127.0.0.1:8001";

export function getEmbedServiceUrl(): string {
  return (process.env.YUKI_EMBED_URL || DEFAULT_EMBED_URL).replace(/\/+$/, "");
}

export class EmbedServiceError extends Error {
  readonly statusCode?: number;
  readonly connectionError: boolean;

  constructor(
    message: string,
    options: { statusCode?: number; connectionError?: boolean } = {},
  ) {
    super(message);
    this.name = "EmbedServiceError";
    this.statusCode = options.statusCode;
    this.connectionError = Boolean(options.connectionError);
  }
}

export interface EngineHealth {
  ok: boolean;
  model: string | null;
}

export async function getEngineHealth(timeoutMs = 1500): Promise<EngineHealth> {
  try {
    const response = await fetch(`${getEmbedServiceUrl()}/health`, {
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return { ok: false, model: null };
    const data = (await response.json()) as { ok?: boolean; model?: string };
    return {
      ok: Boolean(data.ok),
      model: typeof data.model === "string" ? data.model : null,
    };
  } catch {
    return { ok: false, model: null };
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseVectors(value: unknown): number[][] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const vectors: number[][] = [];
  let dimension = 0;
  for (const candidate of value) {
    if (!Array.isArray(candidate) || candidate.length === 0) return null;
    if (!candidate.every((entry) => typeof entry === "number" && Number.isFinite(entry))) {
      return null;
    }
    if (dimension === 0) dimension = candidate.length;
    else if (candidate.length !== dimension) return null;
    vectors.push(candidate as number[]);
  }
  return vectors;
}

function combineVectors(
  vectors: number[][],
  model: string,
): { vector: Float32Array; model: string } {
  if (vectors.length === 1) {
    return { vector: Float32Array.from(vectors[0]), model };
  }
  // 元の文を主、展開語を副として重み付き平均し、L2正規化する
  const weights = vectors.length === 2 ? [0.65, 0.35] : vectors.map(() => 1 / vectors.length);
  const dimension = vectors[0].length;
  const combined = new Float32Array(dimension);
  let normSquared = 0;

  vectors.forEach((values, vectorIndex) => {
    const weight = weights[vectorIndex] ?? 0;
    const length = Math.min(dimension, values.length);
    for (let i = 0; i < length; i += 1) {
      combined[i] += values[i] * weight;
    }
  });

  for (let i = 0; i < dimension; i += 1) {
    normSquared += combined[i] * combined[i];
  }
  const norm = Math.sqrt(normSquared);
  if (norm > 0) {
    for (let i = 0; i < dimension; i += 1) combined[i] /= norm;
  }
  return { vector: combined, model };
}

/**
 * 登録済みワーカーに検索文の埋め込みジョブを投げ、完了を待つ。
 * 対象プロファイルを扱えるオンラインワーカーがいない・タイムアウト・エラー時は null。
 */
async function embedViaWorkers(
  texts: string[],
  profileId: string,
): Promise<{ vector: Float32Array; model: string } | null> {
  const settings = getWorkerEmbedSettings();
  if (settings.mode === "local") return null;

  let workerAvailable = false;
  try {
    workerAvailable = findEligibleEmbedWorker(profileId) !== null;
  } catch {
    workerAvailable = false;
  }
  if (!workerAvailable) return null;

  let jobId: string | null = null;
  try {
    const job = createWorkerJob({
      type: "embed",
      payload: { profile: profileId, texts },
      priority: 100,
      requestedBy: "search",
    });
    jobId = job.id;
    const deadline = Date.now() + settings.timeoutForProfile(profileId);
    while (Date.now() < deadline) {
      const current = getWorkerJob(job.id);
      if (!current) return null;
      if (current.status === "done") {
        const result =
          current.result && typeof current.result === "object"
            ? (current.result as Record<string, unknown>)
            : null;
        const vectors = parseVectors(result?.vectors);
        if (!vectors) return null;
        const model =
          typeof result?.profile === "string" && result.profile
            ? result.profile
            : profileId;
        return combineVectors(vectors, model);
      }
      if (current.status === "error" || current.status === "canceled") {
        return null;
      }
      await sleep(100);
    }
    return null;
  } catch {
    return null;
  } finally {
    if (jobId) {
      try {
        deleteWorkerJob(jobId);
      } catch {
        // ignore cleanup failure
      }
    }
  }
}

async function embedViaLocalService(
  texts: string[],
  profileId: string,
): Promise<{ vector: Float32Array; model: string }> {
  let response: Response | null = null;
  // uvicornのkeep-alive切れ直後に接続がリセットされることがあるので1回だけ再試行する
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      response = await fetch(`${getEmbedServiceUrl()}/embed`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ texts, profile: profileId }),
        cache: "no-store",
        signal: AbortSignal.timeout(profileId === "fast" ? 30000 : 120000),
      });
      break;
    } catch {
      if (attempt === 1) {
        throw new EmbedServiceError(
          "ローカルAIエンジンに接続できませんでした。`pnpm embed:serve` で起動してから検索してください。",
          { connectionError: true },
        );
      }
    }
  }

  if (!response) {
    throw new EmbedServiceError(
      "ローカルAIエンジンに接続できませんでした。`pnpm embed:serve` で起動してから検索してください。",
      { connectionError: true },
    );
  }

  if (!response.ok) {
    let detail = "";
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === "string") detail = `: ${body.detail}`;
    } catch {
      // ignore
    }
    throw new EmbedServiceError(
      `ローカルAIエンジンがエラーを返しました (HTTP ${response.status}${detail})`,
      { statusCode: response.status },
    );
  }

  const data = (await response.json()) as { embeddings?: unknown; model?: unknown };
  const vectors = parseVectors(data.embeddings);
  if (!vectors) {
    throw new EmbedServiceError("埋め込みベクトルを取得できませんでした");
  }
  const model = typeof data.model === "string" ? data.model : profileId;
  return combineVectors(vectors, model);
}

/**
 * 検索文（必要なら類義語展開文も）を指定プロファイルのテキスト空間のベクトルにする。
 * expansionText がある場合は元の文と重み付き平均し、正規化して返す。
 *
 * YUKI_WORKER_EMBED_MODE:
 * - auto（既定）: 登録ワーカーがいればそちらを優先し、無い/失敗時はローカルサービスへフォールバック
 * - local: ローカル埋め込みサービスのみ
 * - workers: 登録ワーカーのみ（ローカルへはフォールバックしない）
 */
export async function embedQuery(
  text: string,
  expansionText?: string,
  profileId = "fast",
): Promise<{ vector: Float32Array; model: string }> {
  const trimmedExpansion = expansionText?.trim();
  const texts = trimmedExpansion ? [text, trimmedExpansion] : [text];
  const settings = getWorkerEmbedSettings();

  if (settings.mode !== "local") {
    const viaWorker = await embedViaWorkers(texts, profileId);
    if (viaWorker) return viaWorker;
    if (settings.mode === "workers") {
      throw new EmbedServiceError(
        `登録ワーカーから埋め込みベクトルを取得できませんでした（${profileId}）。ワーカーの稼働状況と対応プロファイルを確認してください。`,
      );
    }
  }

  return embedViaLocalService(texts, profileId);
}
