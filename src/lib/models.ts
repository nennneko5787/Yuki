/**
 * 埋め込みモデルプロファイル（高速〜高品質）。
 * Python 側の `indexer/indexer/model_profiles.py` と同じ定義を保つ。
 */

export type EmbeddingBackend = "clip" | "siglip2";

export interface ModelProfile {
  id: string;
  label: string;
  description: string;
  backend: EmbeddingBackend;
  imageModel: string;
  textModel: string;
  dimension: number;
  /** 意味類似度に掛けるスコア倍率（高品質モデルほど大きい） */
  scoreMultiplier: number;
  aliases: string[];
  recommended: "cpu" | "gpu";
}

export const DEFAULT_MODEL_PROFILE = "fast";

export const MODEL_PROFILES: ModelProfile[] = [
  {
    id: "fast",
    label: "高速（CLIP ViT-B/32）",
    description:
      "軽量・CPU向けの既定モデル。512次元、初回ダウンロード約0.6GB。",
    backend: "clip",
    imageModel: "clip-ViT-B-32",
    textModel: "clip-ViT-B-32-multilingual-v1",
    dimension: 512,
    scoreMultiplier: 1.0,
    aliases: [
      "fast",
      "clip-ViT-B-32",
      "sentence-transformers/clip-ViT-B-32",
      "clip-ViT-B-32-multilingual-v1",
    ],
    recommended: "cpu",
  },
  {
    id: "balanced",
    label: "高品質（SigLIP2 Base 224）",
    description:
      "多言語（日本語対応）の SigLIP2 Base。768次元、約1.5GB。CPUでも利用可、GPU推奨。",
    backend: "siglip2",
    imageModel: "google/siglip2-base-patch16-224",
    textModel: "google/siglip2-base-patch16-224",
    dimension: 768,
    scoreMultiplier: 1.06,
    aliases: ["balanced", "google/siglip2-base-patch16-224", "siglip2-base"],
    recommended: "gpu",
  },
  {
    id: "quality",
    label: "最高品質（SigLIP2 SO400M 384）",
    description:
      "高解像度・大容量の SigLIP2 SO400M。1152次元、約4.5GB。GPU強く推奨（CPUでは低速）。",
    backend: "siglip2",
    imageModel: "google/siglip2-so400m-patch14-384",
    textModel: "google/siglip2-so400m-patch14-384",
    dimension: 1152,
    scoreMultiplier: 1.12,
    aliases: [
      "quality",
      "high",
      "google/siglip2-so400m-patch14-384",
      "siglip2-so400m",
    ],
    recommended: "gpu",
  },
];

const PROFILE_BY_ID = new Map(MODEL_PROFILES.map((profile) => [profile.id, profile]));

/** プロファイルID・旧HFモデル名・別名から正規化したプロファイルIDを返す。 */
export function resolveProfileId(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const key = value.trim();
  if (!key) return null;
  if (PROFILE_BY_ID.has(key)) return key;
  const lowered = key.toLowerCase();
  for (const profile of MODEL_PROFILES) {
    if (lowered === profile.id.toLowerCase()) return profile.id;
    for (const alias of profile.aliases) {
      if (lowered === alias.toLowerCase()) return profile.id;
    }
  }
  // sentence-transformers/... 形式のリポジトリ名も許容する
  const leaf = key.replace(/\/+$/, "").split("/").pop()?.toLowerCase();
  if (!leaf) return null;
  for (const profile of MODEL_PROFILES) {
    for (const alias of profile.aliases) {
      const aliasLeaf = alias.replace(/\/+$/, "").split("/").pop()?.toLowerCase();
      if (leaf === aliasLeaf) return profile.id;
    }
  }
  return null;
}

export function getProfile(value: string | null | undefined): ModelProfile | undefined {
  const id = resolveProfileId(value);
  return id ? PROFILE_BY_ID.get(id) : undefined;
}

export function getScoreMultiplier(value: string | null | undefined): number {
  return getProfile(value)?.scoreMultiplier ?? 1;
}

export function profileSummary(profile: ModelProfile): {
  id: string;
  label: string;
  description: string;
  backend: EmbeddingBackend;
  imageModel: string;
  textModel: string;
  dimension: number;
  scoreMultiplier: number;
  recommended: "cpu" | "gpu";
} {
  return {
    id: profile.id,
    label: profile.label,
    description: profile.description,
    backend: profile.backend,
    imageModel: profile.imageModel,
    textModel: profile.textModel,
    dimension: profile.dimension,
    scoreMultiplier: profile.scoreMultiplier,
    recommended: profile.recommended,
  };
}
