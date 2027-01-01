const ALLOWED_HOSTS: Record<string, Set<string>> = {
  pixiv: new Set(["i.pximg.net"]),
  x: new Set(["pbs.twimg.com"]),
};

const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 画像は保存せず、許可したホストからブラウザ表示用に中継するだけのプロキシ。
 * Pixivはi.pximg.netにRefererが必要なので、ここで付与する。
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const source = searchParams.get("src") ?? "";
  const rawUrl = searchParams.get("url") ?? "";

  const allowedHosts = ALLOWED_HOSTS[source];
  if (!allowedHosts) {
    return new Response("Invalid source", { status: 400 });
  }

  let target: URL;
  try {
    target = new URL(rawUrl);
  } catch {
    return new Response("Invalid url", { status: 400 });
  }
  if (target.protocol !== "https:" || !allowedHosts.has(target.hostname)) {
    return new Response("Forbidden url", { status: 400 });
  }

  const headers: Record<string, string> = {
    "User-Agent": USER_AGENT,
    Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
  };
  if (target.hostname === "i.pximg.net") {
    headers.Referer = "https://www.pixiv.net/";
  }

  try {
    const upstream = await fetch(target, {
      headers,
      cache: "no-store",
      redirect: "follow",
      signal: AbortSignal.timeout(15000),
    });

    if (!upstream.ok) {
      return new Response("Upstream image error", { status: upstream.status === 404 ? 404 : 502 });
    }

    try {
      const finalHost = new URL(upstream.url).hostname;
      if (!allowedHosts.has(finalHost)) {
        return new Response("Unexpected redirect", { status: 502 });
      }
    } catch {
      return new Response("Unexpected redirect", { status: 502 });
    }

    const contentType = upstream.headers.get("content-type") ?? "";
    if (!contentType.startsWith("image/")) {
      return new Response("Upstream is not an image", { status: 502 });
    }

    return new Response(upstream.body, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return new Response("Image fetch timed out", { status: 504 });
  }
}
