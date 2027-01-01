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

/**
 * 検索文（必要なら類義語展開文も）を指定プロファイルのテキスト空間のベクトルにする。
 * expansionText がある場合は元の文と重み付き平均し、正規化して返す。
 */
export async function embedQuery(
  text: string,
  expansionText?: string,
  profileId = "fast",
): Promise<{ vector: Float32Array; model: string }> {
  const trimmedExpansion = expansionText?.trim();
  const texts = trimmedExpansion ? [text, trimmedExpansion] : [text];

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
  const embeddings = Array.isArray(data.embeddings) ? data.embeddings : [];
  const vectors = embeddings.map((embedding) =>
    Array.isArray(embedding) && embedding.every((value) => typeof value === "number")
      ? (embedding as number[])
      : null,
  );
  if (vectors.length === 0 || vectors.some((vector) => vector === null || vector.length === 0)) {
    throw new EmbedServiceError("埋め込みベクトルを取得できませんでした");
  }

  const model = typeof data.model === "string" ? data.model : profileId;

  if (vectors.length === 1) {
    return { vector: Float32Array.from(vectors[0] as number[]), model };
  }

  // 元の文を主、展開語を副として重み付き平均し、L2正規化する
  const weights = vectors.length === 2 ? [0.65, 0.35] : vectors.map(() => 1 / vectors.length);
  const dimension = (vectors[0] as number[]).length;
  const combined = new Float32Array(dimension);
  let normSquared = 0;

  vectors.forEach((vector, vectorIndex) => {
    const weight = weights[vectorIndex] ?? 0;
    const values = vector as number[];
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
