"use client";

import { useEffect, useState } from "react";

import type { SearchResultItem } from "@/lib/types";

import { CloseIcon, ExternalLinkIcon, ImageOffIcon } from "./icons";

interface ImageModalProps {
  item: SearchResultItem;
  onClose: () => void;
  onTagClick: (tag: string) => void;
}

function formatDate(value?: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("ja-JP", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export default function ImageModal({ item, onClose, onTagClick }: ImageModalProps) {
  const primarySrc = item.fullUrl ?? item.thumbUrl;
  const [imgSrc, setImgSrc] = useState(primarySrc);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setImgSrc(primarySrc);
    setFailed(false);
  }, [primarySrc]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose]);

  const handleImageError = () => {
    if (imgSrc !== item.thumbUrl) {
      setImgSrc(item.thumbUrl);
    } else {
      setFailed(true);
    }
  };

  const uploaded = formatDate(item.createdAt);
  const dimensions =
    item.width && item.height ? `${item.width} × ${item.height} px` : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 backdrop-blur-sm sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={item.title || "作品の詳細"}
      onClick={onClose}
    >
      <div
        className="relative flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-3xl border border-white/10 bg-[#0a0f1d] shadow-2xl shadow-black/60 md:grid md:grid-cols-[minmax(0,1fr)_330px]"
        onClick={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="閉じる"
          className="absolute right-3 top-3 z-20 grid h-9 w-9 place-items-center rounded-full border border-white/15 bg-black/55 text-slate-200 backdrop-blur transition hover:bg-white/15 hover:text-white"
        >
          <CloseIcon className="h-4 w-4" />
        </button>

        <div className="relative flex min-h-[220px] items-center justify-center overflow-hidden bg-black/60 md:min-h-[420px]">
          {failed ? (
            <div className="flex flex-col items-center gap-2 p-6 text-slate-600">
              <ImageOffIcon className="h-10 w-10" />
              <span className="text-xs">画像を読み込めませんでした</span>
            </div>
          ) : (
            <img
              src={imgSrc}
              alt={item.title || "作品画像"}
              onError={handleImageError}
              className="max-h-[42vh] w-auto max-w-full object-contain md:max-h-[90vh]"
            />
          )}
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5 md:max-h-[92vh] md:flex-none">
          <div className="flex flex-wrap items-center gap-1.5 pr-10">
            <span className="rounded-full bg-sky-500/95 px-2.5 py-0.5 text-[10px] font-bold text-white">
              {item.source === "pixiv" ? "Pixiv" : "X"}
            </span>
            {item.isR18 && (
              <span className="rounded-full bg-rose-600/95 px-2.5 py-0.5 text-[10px] font-bold text-white">
                R-18
              </span>
            )}
            {item.isAiGenerated && (
              <span className="rounded-full bg-amber-400/95 px-2.5 py-0.5 text-[10px] font-bold text-amber-950">
                AI生成
              </span>
            )}
            {item.mediaType === "ugoira" && (
              <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-[10px] text-slate-200">
                うごイラ
              </span>
            )}
            {item.mediaType === "manga" && (
              <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-[10px] text-slate-200">
                漫画
              </span>
            )}
          </div>

          <div>
            <h2 className="text-base font-bold leading-snug text-white">
              {item.title || "無題"}
            </h2>
            <p className="mt-1.5 text-sm text-slate-400">
              {item.authorName || "作者不明"}
              {item.authorHandle ? ` (@${item.authorHandle})` : ""}
            </p>
          </div>

          {item.description && (
            <p className="line-clamp-6 whitespace-pre-wrap text-xs leading-relaxed text-slate-300/90">
              {item.description}
            </p>
          )}

          {item.tags.length > 0 && (
            <div>
              <p className="mb-2 text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">
                Tags
              </p>
              <div className="flex flex-wrap gap-1.5">
                {item.tags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => onTagClick(tag)}
                    className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[11px] text-slate-300 transition hover:border-pink-400/50 hover:bg-pink-500/10 hover:text-pink-100"
                    title={`「${tag}」で検索`}
                  >
                    #{tag}
                  </button>
                ))}
              </div>
            </div>
          )}

          {item.autoTags && item.autoTags.length > 0 && (
            <div>
              <p className="mb-2 text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">
                画像から推定したタグ
                <span className="ml-1.5 font-mono text-[9px] font-normal normal-case tracking-normal text-slate-600">
                  WD Tagger
                </span>
              </p>
              <div className="flex max-h-44 flex-wrap gap-1.5 overflow-y-auto pr-1">
                {item.autoTags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded-full border border-sky-400/15 bg-sky-500/[0.07] px-2.5 py-0.5 font-mono text-[10px] leading-relaxed text-sky-100/90"
                  >
                    {tag}
                  </span>
                ))}
              </div>
            </div>
          )}

          {item.matchedKeywords && item.matchedKeywords.length > 0 && (
            <div>
              <p className="mb-2 text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">
                文章と一致した要素
              </p>
              <div className="flex flex-wrap gap-1.5">
                {item.matchedKeywords.map((keyword) => (
                  <span
                    key={keyword}
                    className="rounded-full bg-pink-500/15 px-2.5 py-1 text-[11px] text-pink-100 ring-1 ring-inset ring-pink-400/25"
                  >
                    {keyword}
                  </span>
                ))}
              </div>
            </div>
          )}

          {(dimensions ||
            uploaded ||
            (item.pageCount && item.pageCount > 1) ||
            (item.attributeLabels && item.attributeLabels.length > 0)) && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[11px]">
              {dimensions && (
                <>
                  <dt className="text-slate-500">サイズ</dt>
                  <dd className="text-slate-300">{dimensions}</dd>
                </>
              )}
              {item.pageCount && item.pageCount > 1 && (
                <>
                  <dt className="text-slate-500">ページ数</dt>
                  <dd className="text-slate-300">{item.pageCount}枚</dd>
                </>
              )}
              {uploaded && (
                <>
                  <dt className="text-slate-500">投稿日</dt>
                  <dd className="text-slate-300">{uploaded}</dd>
                </>
              )}
              {item.attributeLabels && item.attributeLabels.length > 0 && (
                <>
                  <dt className="text-slate-500">属性（タグ推定）</dt>
                  <dd className="text-slate-300">{item.attributeLabels.join(" / ")}</dd>
                </>
              )}
            </dl>
          )}

          <div className="mt-auto flex flex-col gap-2 pt-1">
            <a
              href={item.pageUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-sky-500 via-violet-500 to-pink-500 px-4 py-2.5 text-sm font-bold text-white shadow-lg shadow-violet-500/20 transition hover:brightness-110"
            >
              <ExternalLinkIcon className="h-4 w-4" />
              {item.source === "pixiv" ? "Pixivで見る" : "Xで見る"}
            </a>
            <a
              href={item.fullUrl ?? item.thumbUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/10 bg-white/[0.04] px-4 py-2.5 text-xs font-medium text-slate-300 transition hover:border-white/20 hover:bg-white/[0.08] hover:text-white"
            >
              <ExternalLinkIcon className="h-3.5 w-3.5" />
              画像だけ開く
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
