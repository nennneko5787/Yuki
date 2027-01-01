import type { IndexedWork } from "@/lib/db";
import { getProfile } from "@/lib/models";
import type { SearchPlan } from "@/lib/types";

import { normalizeText } from "./query";

export interface ScoredWork {
  work: IndexedWork;
  semantic: number;
  score: number;
  matchedKeywords: string[];
  /** ユーザータグ・タイトル・推定属性タグのいずれかにキーワードが一致したか */
  tagMatched: boolean;
  /** 類似度計算に使えたモデルプロファイルID */
  usedModels: string[];
  createdAtMs: number;
}

// CLIPのコサイン類似度は 0.15〜0.35 程度の狭い範囲に収まりやすいので、
// キーワード一致ボーナスは意味類似度を壊さない程度の小さめの値にする。
const EXACT_TAG_BOOST = 0.045;
const SINGLE_TAG_BOOST = 0.08;
const PARTIAL_TAG_BOOST = 0.022;
const AUTO_TAG_BOOST = 0.028;
const AUTO_TAG_PARTIAL_BOOST = 0.012;
const TITLE_BOOST = 0.012;
const DESCRIPTION_BOOST = 0.006;
const MAX_KEYWORD_BOOST = 0.1;

export function normalizeTagBase(tag: string): string {
  const normalized = normalizeText(tag).trim();
  // 「猫猫(薬屋のひとりごと)」のようなキャラ名タグから作品名の括弧を除いた基本名
  const withoutWorkName = normalized.replace(/\s*\([^()]*\)\s*$/, "").trim();
  return withoutWorkName || normalized;
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const length = Math.min(a.length, b.length);
  let dot = 0;
  for (let i = 0; i < length; i += 1) {
    dot += a[i] * b[i];
  }
  return dot;
}

function includesTerm(haystack: string, term: string): boolean {
  if (!term) return false;
  if (/^[a-z0-9][a-z0-9 _-]*$/.test(term)) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`).test(haystack);
  }
  return haystack.includes(term);
}

export function scoreWorks(
  works: IndexedWork[],
  queryVectors: Record<string, Float32Array>,
  plan: SearchPlan,
): ScoredWork[] {
  const queryModels = Object.entries(queryVectors);
  const keywordTerms: { raw: string; normalized: string }[] = [];
  const keywordSeen = new Set<string>();
  for (const raw of [...plan.keywords, ...plan.expansions]) {
    const normalized = normalizeText(raw);
    if (!normalized || keywordSeen.has(normalized)) continue;
    keywordSeen.add(normalized);
    keywordTerms.push({ raw, normalized });
  }

  const rawQuery = plan.original.trim();
  const rawQueryNormalized = normalizeText(rawQuery);

  // 単一キーワード、または入力文そのものが最初のキーワードになっている場合
  // （タグクリック・キャラクター名検索など）は、タグ完全一致を強めに評価する
  const preferTagBoost =
    keywordTerms.length > 0 &&
    (keywordTerms.length === 1 ||
      keywordTerms[0].normalized === rawQueryNormalized);
  const exactTagBoost = preferTagBoost ? SINGLE_TAG_BOOST : EXACT_TAG_BOOST;

  return works.map((work) => {
    // 利用可能なモデルごとにコサイン類似度を計算し、プロファイルのスコア倍率を
    // 掛けた値の平均を意味類似度とする（高品質モデルの埋め込みほど重く評価）。
    let semanticSum = 0;
    let semanticCount = 0;
    const usedModels: string[] = [];
    for (const [modelId, queryVector] of queryModels) {
      const workVector = work.embeddings[modelId];
      if (!workVector || workVector.length === 0) continue;
      if (workVector.length !== queryVector.length) continue;
      const similarity = cosineSimilarity(queryVector, workVector);
      const multiplier = getProfile(modelId)?.scoreMultiplier ?? 1;
      semanticSum += similarity * multiplier;
      semanticCount += 1;
      usedModels.push(modelId);
    }
    const semantic = semanticCount > 0 ? semanticSum / semanticCount : -Infinity;

    const normalizedTags = work.tags.map(normalizeText);
    const exactTags = new Set(normalizedTags);
    const baseTags = new Set(work.tags.map(normalizeTagBase));
    const tagText = normalizedTags.join(" ");

    const normalizedAutoTags = work.autoTags.map(normalizeText);
    const exactAutoTags = new Set(normalizedAutoTags);
    const autoTagText = normalizedAutoTags.join(" ");

    const titleText = normalizeText(`${work.title} ${work.authorName}`);
    const descriptionText = normalizeText(work.description);

    let boost = 0;
    const matchedKeywords: string[] = [];
    const matchedSeen = new Set<string>();
    let tagMatched = false;

    const addMatched = (raw: string) => {
      if (matchedSeen.has(raw)) return;
      matchedSeen.add(raw);
      matchedKeywords.push(raw);
    };

    for (const { raw, normalized } of keywordTerms) {
      const exactTag = exactTags.has(normalized) || baseTags.has(normalized);
      // 1文字キーワードはキャラ名などの部分一致で誤爆しやすいので完全一致のみ
      const partialTag =
        !exactTag && normalized.length >= 2 && includesTerm(tagText, normalized);
      const inTags = exactTag || partialTag;
      const inTitle = includesTerm(titleText, normalized);
      const inDescription = includesTerm(descriptionText, normalized);

      const exactAutoTag = exactAutoTags.has(normalized);
      const partialAutoTag =
        !exactAutoTag && normalized.length >= 2 && includesTerm(autoTagText, normalized);

      if (exactTag) {
        boost += exactTagBoost;
      } else if (inTags) {
        boost += PARTIAL_TAG_BOOST;
      } else if (inTitle) {
        boost += TITLE_BOOST;
      } else if (inDescription) {
        boost += DESCRIPTION_BOOST;
      }

      if (exactAutoTag) {
        boost += AUTO_TAG_BOOST;
      } else if (partialAutoTag) {
        boost += AUTO_TAG_PARTIAL_BOOST;
      }

      if (inTags || inTitle || inDescription || exactAutoTag || partialAutoTag) {
        addMatched(raw);
      }
      if (inTags || inTitle || exactAutoTag || partialAutoTag) {
        tagMatched = true;
      }
    }

    boost = Math.min(boost, MAX_KEYWORD_BOOST);

    const createdAtMs = work.createdAt ? Date.parse(work.createdAt) || 0 : 0;

    return {
      work,
      semantic,
      score: semantic + boost,
      matchedKeywords: matchedKeywords.slice(0, 8),
      tagMatched,
      usedModels,
      createdAtMs,
    };
  });
}

export function sortScored(items: ScoredWork[], sort: "relevance" | "new"): ScoredWork[] {
  const copy = [...items];
  if (sort === "new") {
    copy.sort((a, b) => b.createdAtMs - a.createdAtMs || b.score - a.score);
  } else {
    copy.sort((a, b) => b.score - a.score || b.createdAtMs - a.createdAtMs);
  }
  return copy;
}
