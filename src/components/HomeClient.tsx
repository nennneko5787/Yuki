"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";

import type {
  AgeFilter,
  GenderFilter,
  SearchPlan,
  SearchRequest,
  SearchResponse,
  SearchResultItem,
  SortOption,
  StatusResponse,
} from "@/lib/types";

import ImageCard from "./ImageCard";
import ImageModal from "./ImageModal";
import PlanCard from "./PlanCard";
import {
  ArrowDownIcon,
  CloseIcon,
  SearchIcon,
  SnowflakeIcon,
  SparklesIcon,
} from "./icons";

const EXAMPLES = [
  "夕暮れの海辺で猫が歩いているイラスト",
  "星空の下で笑う銀髪の女の子 アニメ風",
  "青いドレスを着た少女が森を歩いている",
  "桜が舞う教室で制服の少女が振り返る",
];

const FEATURES = [
  {
    step: "01",
    title: "文章から意味を理解",
    description:
      "「夕暮れの海辺で猫が歩いている」のように情景をそのまま書くだけ。単語の一致ではなく、意味の近さで探します。",
  },
  {
    step: "02",
    title: "ローカルAIで完結",
    description:
      "埋め込みモデルはこのマシン内で動作します。外部のAI APIへ文章や画像を送りません。",
  },
  {
    step: "03",
    title: "集めた特徴から検索",
    description:
      "定期クロールした作品のメタデータ、CLIP画像特徴量、画像タグ（髪色・服装・持ち物・動作など）をSQLiteに保存し、その中から検索します。画像そのものは保存しません。",
  },
];

const SKELETON_HEIGHTS = ["h-52", "h-64", "h-72", "h-60", "h-80", "h-56"];

function formatDateTime(value: string | null): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toLocaleString("ja-JP", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function CodeLine({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-baseline gap-2 overflow-x-auto rounded-lg bg-black/30 px-3 py-1.5 text-slate-200">
      <span className="select-none text-slate-600">$</span>
      <span className="whitespace-nowrap">{children}</span>
    </div>
  );
}

function SkeletonGrid() {
  return (
    <div className="mt-5 columns-2 gap-4 sm:columns-3 lg:columns-4 xl:columns-5">
      {Array.from({ length: 20 }, (_, index) => (
        <div
          key={index}
          className="mb-4 break-inside-avoid overflow-hidden rounded-2xl border border-white/[0.05] bg-white/[0.03]"
        >
          <div
            className={`animate-pulse bg-gradient-to-br from-white/[0.07] via-white/[0.04] to-transparent ${
              SKELETON_HEIGHTS[index % SKELETON_HEIGHTS.length]
            }`}
          />
          <div className="space-y-2 p-3">
            <div className="h-3 w-3/4 animate-pulse rounded bg-white/[0.07]" />
            <div className="h-2.5 w-1/2 animate-pulse rounded bg-white/[0.05]" />
          </div>
        </div>
      ))}
    </div>
  );
}

function SetupBanner({ status }: { status: StatusResponse }) {
  if (status.indexedCount === 0) {
    return (
      <div className="mx-auto mt-8 max-w-3xl rounded-2xl border border-amber-400/20 bg-amber-400/[0.06] p-4 text-left sm:p-5">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-amber-400/15 text-amber-200">
            <SparklesIcon className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold text-amber-100">
              まだ作品インデックスが空です
            </p>
            <p className="mt-1 text-xs leading-relaxed text-amber-100/70">
              ターミナルで以下を実行すると、Pixiv作品の収集と画像特徴量の保存が始まります。初回はローカルAIモデルのダウンロードがあります。
            </p>
            <div className="mt-3 space-y-1.5 font-mono text-[11px]">
              <CodeLine>pnpm indexer:setup</CodeLine>
              <CodeLine>pnpm crawl</CodeLine>
              <CodeLine>
                pnpm embed:serve{" "}
                <span className="font-sans text-slate-500">
                  # 起動したままにする
                </span>
              </CodeLine>
            </div>
            {status.engineOnline && (
              <p className="mt-2 text-[11px] text-emerald-200/80">
                AIエンジンは起動済みです。クロール後にそのまま検索できます。
              </p>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (!status.engineOnline) {
    return (
      <div className="mx-auto mt-8 max-w-3xl rounded-2xl border border-sky-400/20 bg-sky-400/[0.06] p-4 text-left sm:p-5">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-sky-400/15 text-sky-200">
            <SparklesIcon className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold text-sky-100">
              ローカルAIエンジンが起動していません
            </p>
            <p className="mt-1 text-xs leading-relaxed text-sky-100/70">
              検索文をベクトル化するために、別ターミナルで下のコマンドを実行してください（
              {status.indexedCount.toLocaleString("ja-JP")}
              作品はインデックス済みです）。
            </p>
            <div className="mt-3 font-mono text-[11px]">
              <CodeLine>pnpm embed:serve</CodeLine>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return null;
}

function EmptyState({ onExample }: { onExample: (text: string) => void }) {
  return (
    <div className="mx-auto mt-2 max-w-2xl rounded-2xl border border-white/[0.08] bg-white/[0.03] p-6 text-center sm:p-8">
      <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-br from-sky-500/20 via-violet-500/20 to-pink-500/20 text-sky-200">
        <SearchIcon className="h-5 w-5" />
      </div>
      <h2 className="mt-4 text-base font-bold text-white">
        条件に合う作品が見つかりませんでした
      </h2>
      <p className="mx-auto mt-2 max-w-md text-xs leading-relaxed text-slate-400">
        書い方を変えるか、要素を少し減らすと見つかりやすくなります。別の文章でも試してみてください。
      </p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        {EXAMPLES.slice(0, 3).map((example) => (
          <button
            key={example}
            type="button"
            onClick={() => onExample(example)}
            className="rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 text-[11px] text-slate-300 transition hover:border-pink-400/40 hover:bg-pink-500/10 hover:text-pink-100"
          >
            {example}
          </button>
        ))}
      </div>
    </div>
  );
}

export default function HomeClient() {
  const [query, setQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [plan, setPlan] = useState<SearchPlan | null>(null);
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [sort, setSort] = useState<SortOption>("relevance");
  const [excludeAi, setExcludeAi] = useState(false);
  const [includeR18, setIncludeR18] = useState(false);
  const [gender, setGender] = useState<GenderFilter>("any");
  const [ageGroup, setAgeGroup] = useState<AgeFilter>("any");
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [total, setTotal] = useState(0);
  const [searched, setSearched] = useState(false);
  const [selected, setSelected] = useState<SearchResultItem | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const refreshStatus = useCallback(async () => {
    try {
      const response = await fetch("/api/status", { cache: "no-store" });
      if (!response.ok) return;
      const data = (await response.json()) as StatusResponse;
      setStatus(data);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
    },
    [],
  );

  const runSearch = async (
    options: {
      queryOverride?: string;
      page?: number;
      append?: boolean;
      sortOverride?: SortOption;
      excludeAiOverride?: boolean;
      includeR18Override?: boolean;
      genderOverride?: GenderFilter;
      ageGroupOverride?: AgeFilter;
      scrollToResults?: boolean;
    } = {},
  ) => {
    const q = (options.queryOverride ?? query).trim();
    if (!q) {
      inputRef.current?.focus();
      return;
    }

    const append = Boolean(options.append);
    if (append && loadingMore) return;

    const pageToLoad = options.page ?? 1;
    const sortToUse = options.sortOverride ?? sort;
    const excludeToUse = options.excludeAiOverride ?? excludeAi;
    const includeR18ToUse = options.includeR18Override ?? includeR18;
    const genderToUse = options.genderOverride ?? gender;
    const ageGroupToUse = options.ageGroupOverride ?? ageGroup;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    if (append) {
      setLoadingMore(true);
      setLoadMoreError(null);
    } else {
      setLoading(true);
      setError(null);
      setLoadMoreError(null);
      setWarnings([]);
      setResults([]);
      setPlan(null);
      setSearched(true);
      setSubmittedQuery(q);
      setPage(1);
      setHasMore(false);
      setTotal(0);
      setSelected(null);
      if (options.scrollToResults) {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            document.getElementById("results")?.scrollIntoView({
              behavior: "smooth",
              block: "start",
            });
          });
        });
      }
    }

    try {
      const requestBody: SearchRequest = {
        query: q,
        sort: sortToUse,
        excludeAi: excludeToUse,
        includeR18: includeR18ToUse,
        gender: genderToUse,
        ageGroup: ageGroupToUse,
        page: pageToLoad,
      };
      const response = await fetch("/api/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });
      const data = (await response.json().catch(() => null)) as
        | (Partial<SearchResponse> & { error?: string })
        | null;
      if (!response.ok) {
        throw new Error(data?.error ?? `検索に失敗しました (HTTP ${response.status})`);
      }
      const payload = data as SearchResponse;

      if (append) {
        setResults((previous) => {
          const seen = new Set(previous.map((item) => item.id));
          return [
            ...previous,
            ...(payload.results ?? []).filter((item) => !seen.has(item.id)),
          ];
        });
        setWarnings((previous) => {
          const merged = [...previous];
          for (const warning of payload.warnings ?? []) {
            if (!merged.includes(warning)) merged.push(warning);
          }
          return merged;
        });
      } else {
        setResults(payload.results ?? []);
        setPlan(payload.plan ?? null);
        setWarnings(payload.warnings ?? []);
      }
      setPage(pageToLoad);
      setHasMore(Boolean(payload.hasMore));
      setTotal(payload.total ?? payload.results?.length ?? 0);
      void refreshStatus();
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === "AbortError") return;
      const message = caught instanceof Error ? caught.message : "検索に失敗しました";
      if (append) {
        setLoadMoreError(message);
      } else {
        setResults([]);
        setHasMore(false);
        setPlan(null);
        setError(message);
      }
      void refreshStatus();
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setLoading(false);
        setLoadingMore(false);
      }
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void runSearch({ scrollToResults: true });
  };

  const handleExample = (text: string) => {
    setQuery(text);
    void runSearch({ queryOverride: text, scrollToResults: true });
  };

  const handleSortChange = (nextSort: SortOption) => {
    if (nextSort === sort || loading) return;
    setSort(nextSort);
    if (searched && submittedQuery) {
      void runSearch({
        queryOverride: submittedQuery,
        sortOverride: nextSort,
        page: 1,
      });
    }
  };

  const handleExcludeAiToggle = () => {
    if (loading) return;
    const next = !excludeAi;
    setExcludeAi(next);
    if (searched && submittedQuery) {
      void runSearch({
        queryOverride: submittedQuery,
        excludeAiOverride: next,
        page: 1,
      });
    }
  };

  const handleIncludeR18Toggle = () => {
    if (loading) return;
    const next = !includeR18;
    setIncludeR18(next);
    if (searched && submittedQuery) {
      void runSearch({
        queryOverride: submittedQuery,
        includeR18Override: next,
        page: 1,
      });
    }
  };

  const handleGenderChange = (nextGender: GenderFilter) => {
    if (nextGender === gender || loading) return;
    setGender(nextGender);
    if (searched && submittedQuery) {
      void runSearch({
        queryOverride: submittedQuery,
        genderOverride: nextGender,
        page: 1,
      });
    }
  };

  const handleAgeGroupChange = (nextAgeGroup: AgeFilter) => {
    if (nextAgeGroup === ageGroup || loading) return;
    setAgeGroup(nextAgeGroup);
    if (searched && submittedQuery) {
      void runSearch({
        queryOverride: submittedQuery,
        ageGroupOverride: nextAgeGroup,
        page: 1,
      });
    }
  };

  const handleLoadMore = () => {
    if (!hasMore || loading || loadingMore) return;
    void runSearch({
      queryOverride: submittedQuery,
      page: page + 1,
      append: true,
      sortOverride: sort,
      excludeAiOverride: excludeAi,
      includeR18Override: includeR18,
      genderOverride: gender,
      ageGroupOverride: ageGroup,
    });
  };

  const handleTagSearch = (tag: string) => {
    setSelected(null);
    setQuery(tag);
    void runSearch({ queryOverride: tag, page: 1, scrollToResults: true });
  };

  const handleCloseModal = useCallback(() => setSelected(null), []);

  const lastCrawled = status ? formatDateTime(status.lastCrawledAt) : undefined;
  const showEmptyState =
    searched && !loading && !error && plan && plan.engine !== "未インデックス" && total === 0;

  return (
    <div className="flex min-h-screen flex-col">
      <header className="relative z-20 border-b border-white/[0.06]">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-4 sm:px-6 lg:px-8">
          <a
            href="/"
            onClick={(event) => {
              event.preventDefault();
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
            className="group flex items-center gap-2.5"
          >
            <span className="grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-br from-sky-400 via-violet-500 to-pink-500 text-white shadow-lg shadow-violet-500/25 transition group-hover:scale-105">
              <SnowflakeIcon className="h-5 w-5" />
            </span>
            <span className="leading-tight">
              <span className="block text-lg font-black tracking-tight text-white">
                Yuki
              </span>
              <span className="block text-[10px] font-medium tracking-[0.22em] text-slate-400">
                AI IMAGE SEARCH
              </span>
            </span>
          </a>

          <div className="flex items-center gap-2.5">
            {status ? (
              <div
                className="hidden items-center gap-2 rounded-full border border-white/[0.08] bg-white/[0.04] px-3 py-1.5 text-[11px] text-slate-300 backdrop-blur sm:flex"
                title={lastCrawled ? `最終クロール: ${lastCrawled}` : undefined}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    status.engineOnline
                      ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]"
                      : "bg-rose-400"
                  }`}
                />
                <span>{status.engineOnline ? "AIエンジン稼働中" : "AIエンジン停止中"}</span>
                <span className="h-3 w-px bg-white/10" />
                <span>{status.indexedCount.toLocaleString("ja-JP")}作品</span>
              </div>
            ) : (
              <div className="hidden h-7 w-40 animate-pulse rounded-full border border-white/[0.06] bg-white/[0.03] sm:block" />
            )}
            {status && (
              <span
                className={`h-2 w-2 rounded-full sm:hidden ${
                  status.engineOnline ? "bg-emerald-400" : "bg-rose-400"
                }`}
                aria-label={status.engineOnline ? "AIエンジン稼働中" : "AIエンジン停止中"}
              />
            )}
            <a
              href="#search"
              className="inline-flex items-center gap-1.5 rounded-full bg-white px-3.5 py-1.5 text-xs font-bold text-slate-950 transition hover:bg-pink-100"
            >
              検索する
            </a>
          </div>
        </div>
      </header>

      <section className="relative overflow-hidden">
        <div className="pointer-events-none absolute inset-0" aria-hidden="true">
          <SnowflakeIcon className="float-slow absolute left-[6%] top-16 hidden h-10 w-10 text-sky-300/30 lg:block" />
          <SnowflakeIcon className="float-slower absolute right-[8%] top-24 hidden h-14 w-14 text-pink-300/25 lg:block" />
          <div className="absolute left-1/2 top-0 h-64 w-[42rem] -translate-x-1/2 rounded-full bg-violet-600/20 blur-[110px]" />
        </div>

        <div className="relative mx-auto w-full max-w-7xl px-4 pb-4 pt-12 sm:px-6 sm:pt-16 lg:px-8">
          <div className="mx-auto max-w-3xl text-center">
            <p className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-[11px] font-medium text-slate-300 backdrop-blur">
              <SparklesIcon className="h-3.5 w-3.5 text-pink-300" />
              ローカルAIで動く、文章ベースの画像検索
            </p>
            <h1 className="mt-5 text-balance text-3xl font-black leading-tight tracking-tight text-white sm:text-5xl lg:text-6xl">
              言葉で探す、
              <span className="bg-gradient-to-r from-sky-300 via-violet-300 to-pink-300 bg-clip-text text-transparent">
                好きな一枚。
              </span>
            </h1>
            <p className="mx-auto mt-4 max-w-2xl text-sm leading-relaxed text-slate-400 sm:text-base">
              キーワードを考える必要はありません。見たい風景や人物を文章で書くだけ。
              <br className="hidden sm:block" />
              ローカルAIが画像の特徴と文章の意味を比べて、集めた作品から探します。
            </p>
          </div>

          <form id="search" onSubmit={handleSubmit} className="mx-auto mt-8 max-w-3xl scroll-mt-6">
            <div className="rounded-2xl bg-gradient-to-r from-sky-400/50 via-violet-400/50 to-pink-400/50 p-[1px] shadow-[0_18px_60px_-20px_rgba(139,92,246,0.55)] transition focus-within:shadow-[0_18px_70px_-18px_rgba(236,72,153,0.6)]">
              <div className="flex items-center gap-2 rounded-[15px] bg-[#0b1020]/95 p-2 backdrop-blur-xl">
                <span className="pl-2 text-slate-400">
                  <SearchIcon className="h-5 w-5" />
                </span>
                <input
                  ref={inputRef}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  type="text"
                  placeholder="例: 夕暮れの海辺で猫が歩いているイラスト"
                  aria-label="検索したい文章"
                  className="min-w-0 flex-1 bg-transparent px-1 py-2.5 text-sm text-white placeholder:text-slate-500 focus:outline-none sm:text-base"
                  autoComplete="off"
                  enterKeyHint="search"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery("");
                      inputRef.current?.focus();
                    }}
                    aria-label="入力をクリア"
                    className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-slate-400 transition hover:bg-white/10 hover:text-white"
                  >
                    <CloseIcon className="h-4 w-4" />
                  </button>
                )}
                <button
                  type="submit"
                  disabled={loading || !query.trim()}
                  className="inline-flex shrink-0 items-center gap-2 rounded-xl bg-gradient-to-r from-sky-500 via-violet-500 to-pink-500 px-4 py-2.5 text-sm font-bold text-white shadow-lg shadow-violet-500/25 transition hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 sm:px-5"
                >
                  {loading ? (
                    <>
                      <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                      <span className="hidden sm:inline">検索中…</span>
                    </>
                  ) : (
                    <>
                      <SparklesIcon className="h-4 w-4" />
                      検索
                    </>
                  )}
                </button>
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5 text-xs">
              <div className="flex items-center rounded-xl border border-white/[0.08] bg-white/[0.03] p-1 backdrop-blur">
                {(["relevance", "new"] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => handleSortChange(option)}
                    aria-pressed={sort === option}
                    disabled={loading}
                    className={`rounded-lg px-3 py-1.5 font-semibold transition disabled:cursor-wait ${
                      sort === option
                        ? "bg-gradient-to-r from-sky-500/90 to-violet-500/90 text-white shadow"
                        : "text-slate-400 hover:text-white"
                    }`}
                  >
                    {option === "relevance" ? "おすすめ順" : "新着順"}
                  </button>
                ))}
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={excludeAi}
                onClick={handleExcludeAiToggle}
                disabled={loading}
                className="inline-flex items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2 font-medium text-slate-300 backdrop-blur transition hover:border-white/20 hover:text-white disabled:cursor-wait"
              >
                <span
                  className={`relative h-4 w-7 rounded-full transition ${
                    excludeAi
                      ? "bg-gradient-to-r from-sky-500 to-violet-500"
                      : "bg-white/15"
                  }`}
                >
                  <span
                    className={`absolute top-0.5 h-3 w-3 rounded-full bg-white shadow transition-all ${
                      excludeAi ? "left-3.5" : "left-0.5"
                    }`}
                  />
                </span>
                AI生成作品を除外
              </button>

              <button
                type="button"
                role="switch"
                aria-checked={includeR18}
                onClick={handleIncludeR18Toggle}
                disabled={loading}
                title="データベースにR-18作品が含まれている場合のみ効果があります"
                className="inline-flex items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2 font-medium text-slate-300 backdrop-blur transition hover:border-rose-400/40 hover:text-rose-100 disabled:cursor-wait"
              >
                <span
                  className={`relative h-4 w-7 rounded-full transition ${
                    includeR18
                      ? "bg-gradient-to-r from-rose-500 to-pink-500"
                      : "bg-white/15"
                  }`}
                >
                  <span
                    className={`absolute top-0.5 h-3 w-3 rounded-full bg-white shadow transition-all ${
                      includeR18 ? "left-3.5" : "left-0.5"
                    }`}
                  />
                </span>
                R-18を含む
              </button>

              <label className="inline-flex items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2 font-medium text-slate-300 backdrop-blur transition hover:border-white/20">
                <span className="text-slate-500">性別</span>
                <select
                  value={gender}
                  onChange={(event) =>
                    handleGenderChange(event.target.value as GenderFilter)
                  }
                  disabled={loading}
                  aria-label="性別で絞り込む"
                  className="cursor-pointer appearance-none bg-transparent pr-0.5 text-slate-200 focus:outline-none disabled:cursor-wait [&>option]:bg-[#0d1324] [&>option]:text-slate-100"
                >
                  <option value="any">指定なし</option>
                  <option value="female">女性</option>
                  <option value="male">男性</option>
                </select>
              </label>

              <label className="inline-flex items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2 font-medium text-slate-300 backdrop-blur transition hover:border-white/20">
                <span className="text-slate-500">年齢</span>
                <select
                  value={ageGroup}
                  onChange={(event) =>
                    handleAgeGroupChange(event.target.value as AgeFilter)
                  }
                  disabled={loading}
                  aria-label="年齢層で絞り込む"
                  className="cursor-pointer appearance-none bg-transparent pr-0.5 text-slate-200 focus:outline-none disabled:cursor-wait [&>option]:bg-[#0d1324] [&>option]:text-slate-100"
                >
                  <option value="any">指定なし</option>
                  <option value="child">子ども</option>
                  <option value="teen">学生・10代</option>
                  <option value="adult">大人</option>
                </select>
              </label>
            </div>

            <div className="mx-auto mt-5 flex max-w-3xl flex-wrap items-center justify-center gap-2">
              <span className="text-[11px] text-slate-500">試してみる:</span>
              {EXAMPLES.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => handleExample(example)}
                  disabled={loading}
                  className="rounded-full border border-white/[0.08] bg-white/[0.03] px-3 py-1 text-[11px] text-slate-300 transition hover:border-pink-400/40 hover:bg-pink-500/10 hover:text-pink-100 disabled:opacity-50"
                >
                  {example}
                </button>
              ))}
            </div>
          </form>

          {status && <SetupBanner status={status} />}

          {!searched && !loading && (
            <div className="mx-auto mt-12 grid max-w-4xl gap-3 sm:grid-cols-3 sm:gap-4">
              {FEATURES.map((feature) => (
                <div
                  key={feature.step}
                  className="rounded-2xl border border-white/[0.07] bg-white/[0.025] p-5 backdrop-blur transition hover:border-white/[0.14] hover:bg-white/[0.04]"
                >
                  <span className="text-[11px] font-bold tracking-[0.2em] text-pink-300/80">
                    {feature.step}
                  </span>
                  <h2 className="mt-2 text-sm font-bold text-white">{feature.title}</h2>
                  <p className="mt-2 text-xs leading-relaxed text-slate-400">
                    {feature.description}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <main
        id="results"
        className="relative mx-auto w-full max-w-7xl flex-1 scroll-mt-4 px-4 pb-20 pt-6 sm:px-6 lg:px-8"
      >
        {loading && (
          <div>
            <div className="flex items-center justify-center gap-2 py-2 text-sm text-slate-300">
              <SparklesIcon className="h-4 w-4 animate-pulse text-pink-300" />
              文章をベクトル化して、意味が近い作品を探しています…
            </div>
            <SkeletonGrid />
          </div>
        )}

        {!loading && error && (
          <div
            role="alert"
            className="mx-auto max-w-2xl rounded-2xl border border-rose-400/25 bg-rose-500/10 p-5 text-center"
          >
            <p className="text-sm font-bold text-rose-100">検索できませんでした</p>
            <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-rose-100/80">
              {error}
            </p>
          </div>
        )}

        {!loading && !error && searched && plan && (
          <div className="space-y-5">
            {plan.engine !== "未インデックス" && <PlanCard plan={plan} />}

            {warnings.length > 0 && (
              <div
                role="status"
                className="rounded-2xl border border-amber-400/20 bg-amber-400/[0.06] px-4 py-3 text-xs leading-relaxed text-amber-100/90"
              >
                {warnings.map((warning) => (
                  <p key={warning}>・{warning}</p>
                ))}
              </div>
            )}

            {results.length > 0 && (
              <div>
                <div className="mb-5 flex flex-wrap items-end justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold text-white sm:text-lg">
                      「{submittedQuery}」の検索結果
                    </h2>
                    <p className="mt-1 text-xs text-slate-500">
                      {sort === "relevance" ? "意味が近い順" : "新着順"} ・{" "}
                      {total.toLocaleString("ja-JP")}件
                    </p>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    {results.length}件を表示中
                  </p>
                </div>

                <div className="columns-2 gap-4 sm:columns-3 lg:columns-4 xl:columns-5">
                  {results.map((item) => (
                    <ImageCard
                      key={item.id}
                      item={item}
                      onOpen={() => setSelected(item)}
                    />
                  ))}
                </div>

                {loadMoreError && (
                  <p role="alert" className="mt-4 text-center text-xs text-rose-300">
                    {loadMoreError}
                  </p>
                )}

                {hasMore && (
                  <div className="mt-8 flex justify-center">
                    <button
                      type="button"
                      onClick={handleLoadMore}
                      disabled={loadingMore}
                      className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.05] px-5 py-2.5 text-sm font-semibold text-slate-100 backdrop-blur transition hover:border-pink-400/40 hover:bg-pink-500/10 hover:text-pink-100 disabled:cursor-wait disabled:opacity-60"
                    >
                      {loadingMore ? (
                        <>
                          <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/25 border-t-white" />
                          読み込み中…
                        </>
                      ) : (
                        <>
                          もっと見る
                          <ArrowDownIcon className="h-4 w-4" />
                        </>
                      )}
                    </button>
                  </div>
                )}
              </div>
            )}

            {showEmptyState && <EmptyState onExample={handleExample} />}
          </div>
        )}
      </main>

      <footer className="relative z-10 border-t border-white/[0.06]">
        <div className="mx-auto flex max-w-7xl flex-col gap-2 px-4 py-6 text-[11px] leading-relaxed text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-6 lg:px-8">
          <p>
            画像の著作権は各投稿者に帰属します。Pixiv等の規約に従って利用してください。
            Yukiは画像データを保存せず、作品ページへのリンクと特徴量のみを保持します。
          </p>
          <p className="shrink-0">Yuki · local AI image search</p>
        </div>
      </footer>

      {selected && (
        <ImageModal
          item={selected}
          onClose={handleCloseModal}
          onTagClick={handleTagSearch}
        />
      )}
    </div>
  );
}
