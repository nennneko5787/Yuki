"use client";

import { useState } from "react";

import type { SearchResultItem } from "@/lib/types";

import { ImageOffIcon } from "./icons";

const SOURCE_CLASS: Record<string, string> = {
  pixiv: "bg-sky-500/95 text-white",
  x: "bg-slate-950/90 text-white ring-1 ring-white/20",
};

const SOURCE_LABEL: Record<string, string> = {
  pixiv: "Pixiv",
  x: "X",
};

export default function ImageCard({
  item,
  onOpen,
}: {
  item: SearchResultItem;
  onOpen: () => void;
}) {
  const [failed, setFailed] = useState(false);

  const extraBadge =
    item.mediaType === "ugoira"
      ? "うごイラ"
      : item.mediaType === "manga"
        ? "漫画"
        : item.pageCount && item.pageCount > 1
          ? `${item.pageCount}枚`
          : null;

  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`${item.title || "無題"} を開く`}
      className="group mb-4 block w-full break-inside-avoid overflow-hidden rounded-2xl border border-white/[0.07] bg-white/[0.03] text-left transition duration-300 hover:-translate-y-0.5 hover:border-pink-400/40 hover:shadow-[0_20px_55px_-22px_rgba(236,72,153,0.55)] focus:outline-none focus-visible:ring-2 focus-visible:ring-pink-400"
    >
      <div className="relative w-full overflow-hidden bg-[#0e1426]">
        {failed ? (
          <div className="flex aspect-square w-full flex-col items-center justify-center gap-2 p-4 text-slate-600">
            <ImageOffIcon className="h-8 w-8" />
            <span className="line-clamp-2 text-center text-[11px]">
              画像を読み込めませんでした
            </span>
          </div>
        ) : (
          <img
            src={item.thumbUrl}
            alt={item.title || "作品画像"}
            loading="lazy"
            decoding="async"
            onError={() => setFailed(true)}
            className="block h-auto w-full transition duration-500 ease-out group-hover:scale-[1.035]"
          />
        )}

        <div className="pointer-events-none absolute left-2.5 top-2.5 flex max-w-[calc(100%-1.25rem)] flex-wrap gap-1.5">
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-bold shadow-sm backdrop-blur ${
              SOURCE_CLASS[item.source] ?? "bg-slate-800 text-white"
            }`}
          >
            {SOURCE_LABEL[item.source] ?? item.source}
          </span>
          {item.isR18 && (
            <span className="rounded-full bg-rose-600/95 px-2 py-0.5 text-[10px] font-bold text-white shadow-sm">
              R-18
            </span>
          )}
          {item.isAiGenerated && (
            <span className="rounded-full bg-amber-400/95 px-2 py-0.5 text-[10px] font-bold text-amber-950 shadow-sm">
              AI
            </span>
          )}
          {extraBadge && (
            <span className="rounded-full bg-black/65 px-2 py-0.5 text-[10px] font-medium text-white shadow-sm backdrop-blur">
              {extraBadge}
            </span>
          )}
        </div>

        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-transparent opacity-0 transition duration-300 group-hover:opacity-100" />
      </div>

      <div className="px-3 py-2.5">
        <p className="line-clamp-1 text-[13px] font-semibold text-slate-100">
          {item.title || "無題"}
        </p>
        <p className="mt-1 line-clamp-1 text-[11px] text-slate-400">
          {item.authorName || "作者不明"}
        </p>
        {item.matchedKeywords && item.matchedKeywords.length > 0 && (
          <p className="mt-1.5 line-clamp-1 text-[10px] text-pink-200/70">
            一致: {item.matchedKeywords.slice(0, 3).join("・")}
          </p>
        )}
      </div>
    </button>
  );
}
