import { NextResponse } from "next/server";

import { loadAllWorks } from "@/lib/db";
import { embedQuery, EmbedServiceError } from "@/lib/embedClient";
import { MODEL_PROFILES, getProfile, resolveProfileId } from "@/lib/models";
import {
  AGE_GROUP_LABELS,
  inferAttributes,
  matchesAge,
  matchesGender,
} from "@/lib/search/attributes";
import { getQueryExpansions } from "@/lib/search/expansions";
import { buildDisplayUrls } from "@/lib/search/images";
import { extractKeywords, normalizeText } from "@/lib/search/query";
import { normalizeTagBase, scoreWorks, sortScored } from "@/lib/search/score";
import type {
  AgeFilter,
  GenderFilter,
  SearchPlan,
  SearchResponse,
  SearchResultItem,
  SortOption,
  SourceId,
} from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PAGE_SIZE = 40;
// トップとの関連度スコア差がこの範囲内の作品を通常検索の結果として返す
const SIMILARITY_WINDOW = 0.06;
// タグ検索モードでこの件数を超えたらスコア上位に絞る
const MAX_TAG_QUERY_RESULTS = 120;

function parseGender(value: unknown): GenderFilter {
  return value === "female" || value === "male" ? value : "any";
}

function parseAge(value: unknown): AgeFilter {
  return value === "child" || value === "teen" || value === "adult" ? value : "any";
}

function dedupeKeywords(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const normalized = normalizeText(value);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(value);
  }
  return result;
}

function buildSummary(
  keywords: string[],
  expansions: string[],
  gender: GenderFilter,
  ageGroup: AgeFilter,
): string {
  const fragments: string[] = [];
  if (keywords.length > 0) {
    fragments.push(`「${keywords.slice(0, 5).join("・")}」`);
  }
  if (expansions.length > 0) {
    fragments.push(`関連タグ（${expansions.slice(0, 4).join("・")} など）`);
  }

  let summary =
    fragments.length > 0
      ? `${fragments.join("と")}を手がかりにしながら、文章全体の意味が近い作品を探します。`
      : "文章全体の意味が近い作品を探します。";

  const filterLabels: string[] = [];
  if (gender === "female") filterLabels.push("女性");
  if (gender === "male") filterLabels.push("男性");
  if (ageGroup !== "any") filterLabels.push(AGE_GROUP_LABELS[ageGroup]);
  if (filterLabels.length > 0) {
    summary += ` 属性フィルター: ${filterLabels.join(" / ")}（タグ推定）`;
  }
  return summary;
}

/** YUKI_SEARCH_MODELS で検索に使うモデルを制限できる（カンマ区切り）。 */
function getAllowedSearchModels(): Set<string> | null {
  const raw = process.env.YUKI_SEARCH_MODELS?.trim();
  if (!raw) return null;
  const allowed = new Set<string>();
  for (const part of raw.split(",")) {
    const resolved = resolveProfileId(part);
    if (resolved) allowed.add(resolved);
  }
  return allowed.size > 0 ? allowed : null;
}

function pickQueryModels(works: { embeddings: Record<string, Float32Array> }[]): string[] {
  const present = new Set<string>();
  for (const work of works) {
    for (const modelId of Object.keys(work.embeddings)) {
      if (getProfile(modelId)) present.add(modelId);
    }
  }
  const allowed = getAllowedSearchModels();
  return MODEL_PROFILES.map((profile) => profile.id).filter(
    (id) => present.has(id) && (!allowed || allowed.has(id)),
  );
}

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("invalid body");
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "リクエストの形式が不正です" }, { status: 400 });
  }

  const query = typeof body.query === "string" ? body.query.trim().slice(0, 500) : "";
  if (!query) {
    return NextResponse.json({ error: "検索したい文章を入力してください" }, { status: 400 });
  }

  const sort: SortOption = body.sort === "new" ? "new" : "relevance";
  const excludeAi = body.excludeAi === true;
  const includeR18 = body.includeR18 === true;
  const gender = parseGender(body.gender);
  const ageGroup = parseAge(body.ageGroup);
  const rawPage =
    typeof body.page === "number" && Number.isFinite(body.page) ? Math.floor(body.page) : 1;
  const page = Math.min(200, Math.max(1, rawPage));

  const keywords = extractKeywords(query);
  const rawQuery = query.trim();
  const rawQueryNormalized = normalizeText(rawQuery);
  const allWorks = loadAllWorks();

  if (allWorks.length === 0) {
    const plan: SearchPlan = {
      original: query,
      summary:
        "まだ作品がインデックスされていません。`pnpm indexer:setup` と `pnpm crawl` でPixiv作品を収集すると検索できるようになります。",
      keywords,
      expansions: [],
      engine: "未インデックス",
    };
    const payload: SearchResponse = {
      plan,
      results: [],
      hasMore: false,
      warnings: [
        "作品インデックスが空です。`pnpm crawl` を実行して作品を登録してください。",
      ],
      total: 0,
    };
    return NextResponse.json(payload);
  }

  // 入力文そのものがタグ（または「キャラ名(作品名)」の基本名）と完全一致するか
  const isTagQuery =
    rawQuery.length >= 2 &&
    rawQuery.length <= 40 &&
    allWorks.some((work) =>
      work.tags.some((tag) => {
        const normalizedTag = normalizeText(tag);
        return (
          normalizedTag === rawQueryNormalized ||
          normalizeTagBase(tag) === rawQueryNormalized
        );
      }),
    );

  let effectiveKeywords = keywords;
  if (isTagQuery) {
    effectiveKeywords = dedupeKeywords([
      rawQuery,
      ...keywords.filter((keyword) => !rawQueryNormalized.includes(normalizeText(keyword))),
    ]).slice(0, 12);
  }

  const rawExpansions = getQueryExpansions(query, [...keywords, ...effectiveKeywords]);
  const effectiveExpansions = dedupeKeywords(
    rawExpansions.filter(
      (expansion) =>
        !effectiveKeywords.some(
          (keyword) => normalizeText(keyword) === normalizeText(expansion),
        ),
    ),
  ).slice(0, 18);

  // タグ検索モードではタグ一致だけで絞るので、展開語で埋め込みを薄めない
  const expansionText =
    !isTagQuery && effectiveExpansions.length > 0
      ? effectiveExpansions.slice(0, 12).join(" ")
      : undefined;

  let filteredWorks = allWorks;
  if (excludeAi) {
    filteredWorks = filteredWorks.filter((work) => !work.isAiGenerated);
  }
  if (!includeR18) {
    // 既定ではR-18作品を検索結果に含めない
    filteredWorks = filteredWorks.filter((work) => !work.isR18);
  }

  if (gender !== "any" || ageGroup !== "any") {
    filteredWorks = filteredWorks.filter((work) => {
      const attributes = inferAttributes(work);
      return matchesGender(attributes, gender) && matchesAge(attributes, ageGroup);
    });
  }

  const buildPlan = (engine: string): SearchPlan => ({
    original: query,
    summary:
      buildSummary(effectiveKeywords, effectiveExpansions, gender, ageGroup) +
      (includeR18 ? " R-18作品を含む表示です。" : ""),
    keywords: effectiveKeywords,
    expansions: effectiveExpansions,
    engine,
  });

  const warnings: string[] = [];

  if (filteredWorks.length === 0) {
    const payload: SearchResponse = {
      plan: buildPlan("条件に合う作品なし"),
      results: [],
      hasMore: false,
      warnings: [
        "条件に合う作品がありませんでした。性別・年齢層フィルターや「AI生成作品を除外」「R-18を含む」の設定を変えてみてください。",
      ],
      total: 0,
    };
    return NextResponse.json(payload);
  }

  const queryModelIds = pickQueryModels(filteredWorks);
  if (queryModelIds.length === 0) {
    return NextResponse.json(
      {
        error:
          "検索に使える埋め込みモデルがインデックスにありません。YUKI_SEARCH_MODELS の設定を確認するか、`pnpm crawl` で再構築してください。",
      },
      { status: 500 },
    );
  }

  // インデックスに存在するモデルごとに検索文を埋め込む。
  // あるモデルが読み込めなくても、他のモデルで検索を続行する。
  const queryVectors: Record<string, Float32Array> = {};
  let connectionError: EmbedServiceError | null = null;
  for (const modelId of queryModelIds) {
    try {
      const embedded = await embedQuery(query, expansionText, modelId);
      const profile = getProfile(modelId);
      if (profile && embedded.vector.length !== profile.dimension) {
        warnings.push(
          `埋め込みモデル ${modelId} の次元が想定と一致しないため、このモデルを除外しました。`,
        );
        continue;
      }
      queryVectors[modelId] = embedded.vector;
    } catch (error) {
      if (error instanceof EmbedServiceError && error.connectionError) {
        connectionError = error;
        break;
      }
      warnings.push(
        `埋め込みモデル ${modelId} を利用できませんでした（${
          error instanceof Error ? error.message : String(error)
        }）。このモデルを除いて検索します。`,
      );
    }
  }

  if (Object.keys(queryVectors).length === 0) {
    if (connectionError) {
      return NextResponse.json({ error: connectionError.message }, { status: 503 });
    }
    return NextResponse.json(
      {
        error:
          "検索に使える埋め込みモデルのベクトルを取得できませんでした。`pnpm embed:serve` の状態と YUKI_SEARCH_MODELS を確認してください。",
        warnings,
      },
      { status: 500 },
    );
  }

  const activeQueryModels = Object.keys(queryVectors);
  const engineLabel = activeQueryModels
    .map((modelId) => {
      const profile = getProfile(modelId);
      return `${modelId} ×${(profile?.scoreMultiplier ?? 1).toFixed(2)}`;
    })
    .join(" + ");
  const plan = buildPlan(engineLabel);

  const compatibleWorks = filteredWorks.filter((work) =>
    activeQueryModels.some((modelId) => {
      const workVector = work.embeddings[modelId];
      const queryVector = queryVectors[modelId];
      return Boolean(workVector && workVector.length === queryVector.length);
    }),
  );
  if (compatibleWorks.length === 0) {
    return NextResponse.json(
      {
        error:
          "埋め込みモデルの次元がインデックスと一致しません。`pnpm crawl` で再構築するか、モデルプロファイルの設定を確認してください。",
        warnings,
      },
      { status: 500 },
    );
  }
  if (compatibleWorks.length !== filteredWorks.length) {
    warnings.push(
      `利用可能な埋め込みモデル（${activeQueryModels.join(", ")}）のベクトルがない作品が ${
        filteredWorks.length - compatibleWorks.length
      } 件あったため除外しました。`,
    );
  }

  const scoredAll = sortScored(scoreWorks(compatibleWorks, queryVectors, plan), "relevance");

  let scored: typeof scoredAll;
  if (isTagQuery) {
    const tagMatched = scoredAll.filter((item) => item.tagMatched);
    if (tagMatched.length > 0) {
      if (tagMatched.length > MAX_TAG_QUERY_RESULTS) {
        const topScore = tagMatched[0].score;
        scored = tagMatched.filter((item) => item.score >= topScore - SIMILARITY_WINDOW);
      } else {
        scored = tagMatched;
      }
    } else {
      // タグ検索モードで一致作品が0件（R-18除外や属性フィルターで消えた場合など）なら、
      // 無関係な作品を返さず空にする
      scored = [];
      warnings.push(
        "タグに一致する作品が見つかりませんでした。性別・年齢層フィルターや「AI生成作品を除外」「R-18を含む」の設定を確認してください。",
      );
    }
  } else {
    const topScore = scoredAll[0]?.score ?? 0;
    scored = scoredAll.filter((item) => item.score >= topScore - SIMILARITY_WINDOW);

    // キャラクター名などの短い語がインデックスに未登録な場合のヒント
    if (
      rawQuery.length <= 16 &&
      !/\s/.test(rawQuery) &&
      scoredAll.every((item) => !item.tagMatched)
    ) {
      warnings.push(
        `「${rawQuery}」にタグ一致する作品が見つかりませんでした。キャラクター名などの固有名詞は \`pnpm crawl --target "${rawQuery}"\` でクロール対象に追加すると検索しやすくなります。`,
      );
    }
  }

  const ordered = sort === "new" ? sortScored(scored, "new") : scored;
  const total = ordered.length;
  const start = (page - 1) * PAGE_SIZE;
  const slice = ordered.slice(start, start + PAGE_SIZE);

  const results: SearchResultItem[] = slice.map(({ work, score, matchedKeywords }) => {
    const urls = buildDisplayUrls({
      source: work.source,
      thumbUrl: work.thumbUrl,
      fullUrl: work.fullUrl,
    });
    const attributes = inferAttributes(work);
    return {
      id: work.id,
      source: work.source as SourceId,
      sourceId: work.sourceId,
      title: work.title,
      description: work.description || undefined,
      authorName: work.authorName,
      authorId: work.authorId,
      authorHandle: work.authorHandle,
      pageUrl: work.pageUrl,
      thumbUrl: urls.thumbUrl,
      fullUrl: urls.fullUrl,
      tags: work.tags,
      autoTags: work.autoTags.length > 0 ? work.autoTags : undefined,
      attributeLabels: attributes.labels.length > 0 ? attributes.labels : undefined,
      width: work.width,
      height: work.height,
      pageCount: work.pageCount,
      mediaType: work.mediaType,
      isAiGenerated: work.isAiGenerated,
      isR18: work.isR18 || undefined,
      createdAt: work.createdAt,
      score: Number(score.toFixed(4)),
      matchedKeywords,
    };
  });

  const payload: SearchResponse = {
    plan,
    results,
    hasMore: start + PAGE_SIZE < total,
    warnings,
    total,
  };
  return NextResponse.json(payload);
}
