import type { SourceId } from "@/lib/types";

/** Pixivの検索用サムネイルURLを一覧表示用の540pxに上げる */
export function upgradePixivThumb(url: string): string {
  return url.replace(/\/c\/[^/]+\//, "/c/540x540_70/");
}

/** Pixivの検索用サムネイルURLから拡大表示用の等倍寄りURLを組み立てる */
export function derivePixivFullUrl(thumbUrl: string): string {
  let url = thumbUrl.replace(/\/c\/[^/]+\//, "/");
  if (url.includes("/img-master/")) {
    url = url.replace(/_square1200(\.[A-Za-z0-9]+)$/, "_master1200$1");
  }
  return url;
}

function withNameParam(url: string, name: string): string {
  try {
    const parsed = new URL(url);
    parsed.searchParams.set("name", name);
    return parsed.toString();
  } catch {
    return url;
  }
}

/** 画像は保存せず、Next.jsのプロキシ経由でブラウザに表示する */
export function proxiedImageUrl(source: SourceId | string, upstreamUrl: string): string {
  return `/api/image?src=${encodeURIComponent(source)}&url=${encodeURIComponent(upstreamUrl)}`;
}

export function buildDisplayUrls(work: {
  source: SourceId;
  thumbUrl: string;
  fullUrl?: string;
}): { thumbUrl: string; fullUrl: string } {
  if (work.source === "pixiv") {
    const thumbUpstream = upgradePixivThumb(work.thumbUrl);
    const fullUpstream = work.fullUrl || derivePixivFullUrl(work.thumbUrl);
    return {
      thumbUrl: proxiedImageUrl("pixiv", thumbUpstream),
      fullUrl: proxiedImageUrl("pixiv", fullUpstream),
    };
  }

  return {
    thumbUrl: proxiedImageUrl(work.source, withNameParam(work.thumbUrl, "medium")),
    fullUrl: proxiedImageUrl(work.source, withNameParam(work.fullUrl || work.thumbUrl, "large")),
  };
}
