"""Pixivの公開検索結果を定期クロールし、画像のCLIP埋め込みをSQLiteに保存する。

画像そのものは保存せず、サムネイルをメモリ上で取得して特徴量を計算したら破棄する。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path
from typing import Any
from urllib.parse import quote

import requests
from PIL import Image

from .db import (
    connect,
    existing_ids,
    get_db_path,
    get_embedding,
    init_db,
    insert_work,
    now_iso,
    set_meta,
)
from .embeddings import clear_models, embed_images
from .model_profiles import (
    DEFAULT_MODEL_PROFILE,
    get_profile,
    list_profiles,
)
from .records import build_worker_record, send_records_to_server

DEFAULT_TARGETS_FILE = Path(__file__).resolve().parent.parent / "targets.txt"

PIXIV_USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0 Safari/537.36"
)
PIXIV_HEADERS = {
    "User-Agent": PIXIV_USER_AGENT,
    "Referer": "https://www.pixiv.net/",
    "Accept": "application/json",
}
IMAGE_HEADERS = {
    "User-Agent": PIXIV_USER_AGENT,
    "Referer": "https://www.pixiv.net/",
    "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
}

MEDIA_TYPES = {0: "illust", 1: "manga", 2: "ugoira"}


def log(message: str) -> None:
    print(f"{time.strftime('%H:%M:%S')} {message}", flush=True)


def load_targets(args: argparse.Namespace) -> list[str]:
    raw: list[str] = []
    if args.target:
        raw.extend(args.target)
    else:
        path = Path(args.targets_file).expanduser()
        if not path.exists():
            raise FileNotFoundError(f"targets file not found: {path}")
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            raw.append(line)

    seen: set[str] = set()
    targets: list[str] = []
    for value in raw:
        value = re.sub(r"\s+", " ", value).strip()
        if value and value not in seen:
            seen.add(value)
            targets.append(value)
    return targets


SAFETY_MODES = ("safe", "all", "r18")


def entry_is_r18(entry: dict[str, Any]) -> bool:
    return (
        (entry.get("xRestrict") or 0) != 0
        or (entry.get("restrict") or 0) != 0
        or bool(entry.get("isMasked"))
    )


def fetch_pixiv_page(
    query: str,
    page: int,
    *,
    order: str = "date_d",
    cookie: str | None = None,
    mode: str = "safe",
) -> list[dict[str, Any]]:
    if mode not in SAFETY_MODES:
        raise ValueError(f"不正な安全設定です: {mode}")
    url = (
        "https://www.pixiv.net/ajax/search/illustrations/"
        f"{quote(query, safe='')}"
    )
    params = {
        "word": query,
        "order": order,
        "mode": mode,
        "p": str(page),
        "s_mode": "s_tag",
        "type": "illust_and_ugoira",
        "lang": "ja",
    }
    headers = dict(PIXIV_HEADERS)
    if cookie:
        headers["Cookie"] = cookie
    response = requests.get(url, params=params, headers=headers, timeout=25)
    if response.status_code != 200:
        raise RuntimeError(f"Pixiv search HTTP {response.status_code}")
    payload = response.json()
    if payload.get("error"):
        raise RuntimeError(payload.get("message") or "Pixiv search returned an error")

    entries = (((payload.get("body") or {}).get("illust") or {}).get("data")) or []
    results: list[dict[str, Any]] = []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        if not entry.get("id") or not isinstance(entry.get("illustType"), int):
            continue
        if not entry.get("url"):
            continue
        r18 = entry_is_r18(entry)
        # mode=safe ではR-18・マスク作品を除外。mode=r18 ではR-18のみ残す。
        if mode == "safe" and r18:
            continue
        if mode == "r18" and not r18:
            continue
        results.append(entry)
    return results


def derive_full_url(thumb_url: str) -> str:
    """検索サムネイルURLから等倍寄りの表示用URLを組み立てる。"""
    url = re.sub(r"/c/[^/]+/", "/", thumb_url, count=1)
    if "/img-master/" in url:
        url = re.sub(r"_square1200(\.[A-Za-z0-9]+)$", r"_master1200\1", url)
    return url


def to_work(entry: dict[str, Any]) -> dict[str, Any]:
    pixiv_id = str(entry["id"])
    thumb_url = str(entry["url"])
    tags = [str(tag).strip() for tag in (entry.get("tags") or []) if str(tag).strip()]
    return {
        "id": f"pixiv:{pixiv_id}",
        "source": "pixiv",
        "source_id": pixiv_id,
        "title": str(entry.get("title") or "").strip(),
        "description": str(entry.get("description") or "").strip(),
        "author_name": str(entry.get("userName") or "").strip(),
        "author_id": str(entry.get("userId") or "") or None,
        "author_handle": None,
        "page_url": f"https://www.pixiv.net/artworks/{pixiv_id}",
        "thumb_url": thumb_url,
        "full_url": derive_full_url(thumb_url),
        "tags": tags,
        "width": entry.get("width") if isinstance(entry.get("width"), int) else None,
        "height": entry.get("height") if isinstance(entry.get("height"), int) else None,
        "page_count": entry.get("pageCount") if isinstance(entry.get("pageCount"), int) else None,
        "media_type": MEDIA_TYPES.get(entry.get("illustType")),
        # Pixivの aiType は 1=非AI / 2=AI生成（0は未設定扱い）
        "is_ai_generated": int(entry.get("aiType") or 0) >= 2,
        "is_r18": entry_is_r18(entry),
        "created_at": entry.get("createDate"),
    }


def load_image(work: dict[str, Any]) -> tuple[dict[str, Any], Image.Image | None, str | None]:
    try:
        response = requests.get(work["thumb_url"], headers=IMAGE_HEADERS, timeout=20)
        if response.status_code != 200:
            return work, None, f"HTTP {response.status_code}"
        content_type = response.headers.get("content-type", "")
        if not content_type.startswith("image/"):
            return work, None, f"not an image ({content_type})"
        if len(response.content) > 4 * 1024 * 1024:
            return work, None, "image too large"
        image = Image.open(BytesIO(response.content))
        image.load()
        return work, image.convert("RGB"), None
    except Exception as exc:  # noqa: BLE001 - 1枚の失敗でバッチを止めない
        return work, None, str(exc)


def download_batch(
    works: list[dict[str, Any]], workers: int
) -> list[tuple[dict[str, Any], Image.Image | None, str | None]]:
    if not works:
        return []
    with ThreadPoolExecutor(max_workers=max(1, min(workers, len(works)))) as executor:
        return list(executor.map(load_image, works))


def _run_attribute_tagging(conn, args: argparse.Namespace) -> None:
    """新規・未処理作品に WD Tagger で属性タグを付与する。"""
    if args.skip_attributes:
        log("属性タグ付与をスキップ (--skip-attributes)")
        return
    try:
        # 画像エンコーダをメモリから解放してから WD Tagger を読み込む
        clear_models()

        from .retag import retag_works

        retag_works(
            conn,
            force=False,
            batch_size=max(1, args.tag_batch_size),
            workers=args.workers,
        )
    except Exception as exc:  # noqa: BLE001
        log(f"[warn] 属性タグ付与に失敗（次回再試行）: {exc}")


def _records_for_server(
    conn,
    work_ids: list[str],
    profile_id: str,
    threshold: float = 0.35,
) -> list[dict[str, Any]]:
    """ローカルDBの作品と埋め込みからサーバー送信用レコードを組み立てる。"""
    unique_ids = list(dict.fromkeys(work_ids))
    if not unique_ids:
        return []
    rows: dict[str, Any] = {}
    chunk_size = 400
    for start in range(0, len(unique_ids), chunk_size):
        chunk = unique_ids[start : start + chunk_size]
        placeholders = ",".join("?" * len(chunk))
        for row in conn.execute(
            f"""
            SELECT id, source, source_id, title, description, author_name, author_id,
                   author_handle, page_url, thumb_url, full_url, tags, auto_tags,
                   width, height, page_count, media_type, is_ai_generated, is_r18,
                   created_at
            FROM works WHERE id IN ({placeholders})
            """,
            chunk,
        ).fetchall():
            rows[row["id"]] = row

    records: list[dict[str, Any]] = []
    for work_id in unique_ids:
        row = rows.get(work_id)
        if row is None:
            continue
        vector = get_embedding(conn, work_id, profile_id)
        if vector is None:
            continue
        try:
            tags = json.loads(row["tags"] or "[]")
            if not isinstance(tags, list):
                tags = []
        except json.JSONDecodeError:
            tags = []
        try:
            auto_tags = json.loads(row["auto_tags"] or "[]")
            if not isinstance(auto_tags, list):
                auto_tags = []
        except json.JSONDecodeError:
            auto_tags = []
        work = {
            "id": row["id"],
            "source": row["source"],
            "source_id": row["source_id"],
            "title": row["title"],
            "description": row["description"],
            "author_name": row["author_name"],
            "author_id": row["author_id"],
            "author_handle": row["author_handle"],
            "page_url": row["page_url"],
            "thumb_url": row["thumb_url"],
            "full_url": row["full_url"],
            "tags": tags,
            "width": row["width"],
            "height": row["height"],
            "page_count": row["page_count"],
            "media_type": row["media_type"],
            "is_ai_generated": bool(row["is_ai_generated"]),
            "is_r18": bool(row["is_r18"]),
            "created_at": row["created_at"],
        }
        records.append(
            build_worker_record(work, vector, auto_tags, profile_id, threshold)
        )
    return records


def resolve_server_settings(args: argparse.Namespace) -> tuple[str, str]:
    server_url = str(
        getattr(args, "server_url", None) or os.getenv("YUKI_SERVER_URL") or ""
    ).strip().rstrip("/")
    token = str(
        getattr(args, "server_token", None)
        or os.getenv("YUKI_WORKER_TOKEN")
        or os.getenv("YUKI_SERVER_TOKEN")
        or ""
    ).strip()
    return server_url, token


def run_once(args: argparse.Namespace) -> int:
    targets = load_targets(args)
    if not targets:
        log("クロール対象が空です")
        return 0

    profile = get_profile(getattr(args, "model_profile", None))
    server_url, server_token = resolve_server_settings(args)
    if server_url and not server_token:
        log("[warn] 送信先サーバーURLは指定されていますが認証トークンが未設定のため送信しません")
    if server_token and not server_url:
        log("[warn] 認証トークンは指定されていますが送信先サーバーURLが未設定のため送信しません")
    send_enabled = bool(server_url and server_token)

    conn = connect()
    init_db(conn)

    mode = getattr(args, "mode", "safe")
    cookie = getattr(args, "cookie", None) or os.getenv("YUKI_PIXIV_COOKIE") or None
    if mode != "safe":
        log(f"[mode] 安全設定: {mode}（R-18作品を含む取得モード。18歳以上・自己責任で利用してください）")
    else:
        log("[mode] 安全設定: safe（全年齢のみ）")
    log(
        f"[model] 埋め込みプロファイル: {profile.id}（{profile.label} / "
        f"倍率 ×{profile.score_multiplier:.2f} / {profile.image_model}）"
    )

    candidates: list[dict[str, Any]] = []
    seen: set[str] = set()
    for query in targets:
        for page in range(1, args.pages + 1):
            try:
                entries = fetch_pixiv_page(query, page, mode=mode, cookie=cookie)
            except Exception as exc:  # noqa: BLE001
                log(f"[warn] 検索失敗 {query!r} p{page}: {exc}")
                break
            log(f"[search] {query!r} p{page}: {len(entries)} 件")
            for entry in entries:
                work = to_work(entry)
                if work["id"] in seen:
                    continue
                seen.add(work["id"])
                candidates.append(work)
            if page < args.pages:
                time.sleep(args.delay)
        time.sleep(args.delay)

    known = existing_ids(
        conn, [work["id"] for work in candidates], model=profile.id
    )
    new_works = [work for work in candidates if work["id"] not in known]
    if args.max_new > 0:
        new_works = new_works[: args.max_new]

    log(
        f"[plan] 候補 {len(candidates)} 件 / 新規({profile.id}) {len(new_works)} 件 / "
        f"既存({profile.id}) {len(known)} 件"
    )
    if not new_works:
        _run_attribute_tagging(conn, args)
        set_meta(conn, "last_crawl_at", now_iso())
        set_meta(conn, "image_model", profile.id)
        set_meta(
            conn,
            "last_crawl_status",
            f"ok inserted=0 failed=0 candidates={len(candidates)} profile={profile.id}",
        )
        conn.commit()
        total = conn.execute("SELECT COUNT(*) AS c FROM works").fetchone()["c"]
        log(f"[done] 追加 0 件 / 総作品数 {total} 件")
        conn.close()
        return 0

    log(f"画像埋め込みモデルを読み込み中: {profile.id} ({profile.image_model}) (初回はダウンロードあり)")
    inserted = 0
    failed = 0
    total_new = len(new_works)
    processed_ids: list[str] = []

    for batch_start in range(0, total_new, args.batch_size):
        batch = new_works[batch_start : batch_start + args.batch_size]
        loaded = download_batch(batch, args.workers)
        images: list[Image.Image] = []
        valid_works: list[dict[str, Any]] = []
        for work, image, error in loaded:
            if image is None:
                failed += 1
                log(f"[warn] 画像取得失敗 {work['id']}: {error}")
                continue
            images.append(image)
            valid_works.append(work)

        if images:
            vectors = embed_images(images, profile.id)
            for work, vector in zip(valid_works, vectors):
                insert_work(conn, work, vector, profile.id)
                inserted += 1
                processed_ids.append(work["id"])
            conn.commit()

        done = min(batch_start + len(batch), total_new)
        if done == total_new or (batch_start // args.batch_size) % 5 == 0:
            log(
                f"[embed] {done}/{total_new} 件処理 (追加 {inserted} / 失敗 {failed} / "
                f"モデル {profile.id})"
            )

    _run_attribute_tagging(conn, args)

    set_meta(conn, "last_crawl_at", now_iso())
    set_meta(conn, "image_model", profile.id)
    set_meta(
        conn,
        "last_crawl_status",
        f"ok inserted={inserted} failed={failed} candidates={len(candidates)} profile={profile.id}",
    )
    conn.commit()

    if send_enabled and processed_ids:
        threshold = float(os.getenv("YUKI_TAGGER_THRESHOLD", "0.35") or 0.35)
        records = _records_for_server(conn, processed_ids, profile.id, threshold)
        log(
            f"[server] {len(records)} 件を {server_url} へ送信中 "
            f"(モデル {profile.id} / 重複はサーバー側でスキップ)"
        )
        result = send_records_to_server(server_url, server_token, records, log)
        set_meta(conn, "last_ingest_at", now_iso())
        set_meta(
            conn,
            "last_ingest_status",
            f"inserted={result['inserted']} insertedWorks={result.get('insertedWorks', 0)} "
            f"duplicates={result['duplicates']} errors={result['errors']}",
        )
        conn.commit()
        log(
            f"[server] 結果: 登録 {result['inserted']} / 新規作品 {result.get('insertedWorks', 0)} / "
            f"重複 {result['duplicates']} / エラー {result['errors']}"
        )

    total = conn.execute("SELECT COUNT(*) AS c FROM works").fetchone()["c"]
    log(
        f"[done] 追加 {inserted} 件 / 失敗 {failed} 件 / 総作品数 {total} 件 "
        f"/ モデル {profile.id} (DB: {get_db_path()})"
    )
    conn.close()
    return inserted


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Pixiv作品をクロールしてCLIP埋め込みをSQLiteに保存する"
    )
    parser.add_argument(
        "--targets-file",
        default=str(DEFAULT_TARGETS_FILE),
        help="クロール対象クエリを1行ずつ書いたファイル",
    )
    parser.add_argument(
        "--target",
        action="append",
        help="クロール対象クエリを直接指定（複数回指定可。指定時はtargets-fileを無視）",
    )
    parser.add_argument(
        "--pages", type=int, default=1, help="1クエリあたり取得する検索ページ数 (1ページ=最大60件)"
    )
    parser.add_argument("--delay", type=float, default=0.8, help="検索リクエスト間の待ち秒数")
    parser.add_argument("--workers", type=int, default=4, help="サムネイル取得の並列数")
    parser.add_argument("--batch-size", type=int, default=8, help="埋め込み計算のバッチサイズ")
    parser.add_argument("--max-new", type=int, default=0, help="1回の実行で追加する最大件数 (0=無制限)")
    parser.add_argument(
        "--skip-attributes",
        action="store_true",
        help="クロール後にWD Taggerで画像の属性タグを付与しない",
    )
    parser.add_argument("--tag-batch-size", type=int, default=8, help="WD Tagger推論のバッチサイズ")
    parser.add_argument(
        "--mode",
        choices=SAFETY_MODES,
        default="safe",
        help="安全設定: safe=全年齢のみ(既定) / all=R-18を含む / r18=R-18のみ（all/r18はPixivログインCookieが必要）",
    )
    parser.add_argument(
        "--cookie",
        default=None,
        help="PixivのCookie（例: PHPSESSID=...）。未指定時は環境変数 YUKI_PIXIV_COOKIE を使用",
    )
    parser.add_argument(
        "--model-profile",
        "--model",
        dest="model_profile",
        choices=[profile.id for profile in list_profiles()],
        default=os.getenv("YUKI_MODEL_PROFILE") or DEFAULT_MODEL_PROFILE,
        help=(
            "画像埋め込みモデルのプロファイル（既定: fast）。"
            "fast=高速CLIP / balanced=SigLIP2 Base / quality=SigLIP2 SO400M"
        ),
    )
    parser.add_argument(
        "--server-url",
        default=None,
        help="結果の送信先サーバーURL（例: https://yuki.example.com）。未指定時は YUKI_SERVER_URL",
    )
    parser.add_argument(
        "--server-token",
        default=None,
        help="サーバーの WORKER_TOKEN。未指定時は YUKI_WORKER_TOKEN または YUKI_SERVER_TOKEN",
    )
    parser.add_argument("--watch", action="store_true", help="定期的に繰り返し実行する")
    parser.add_argument("--interval", type=int, default=21600, help="--watch 時の実行間隔秒 (既定6時間)")
    parser.add_argument("--db", help="SQLite DB のパスを上書き (YUKI_DB_PATH と同じ)")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.db:
        os.environ["YUKI_DB_PATH"] = str(Path(args.db).expanduser())
    if args.pages < 1 or args.pages > 10:
        print("--pages は 1〜10 の範囲で指定してください", file=sys.stderr)
        return 2
    if args.mode != "safe" and not (args.cookie or os.getenv("YUKI_PIXIV_COOKIE")):
        print(
            "--mode all / r18 を使うには --cookie または環境変数 YUKI_PIXIV_COOKIE にPixivのCookieを指定してください",
            file=sys.stderr,
        )
        return 2
    try:
        get_profile(args.model_profile)
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    server_url, server_token = resolve_server_settings(args)
    if bool(server_url) != bool(server_token):
        if server_url and not server_token:
            print(
                "サーバーへ送信するには --server-token または環境変数 YUKI_WORKER_TOKEN を指定してください",
                file=sys.stderr,
            )
        else:
            print(
                "サーバーへ送信するには --server-url または環境変数 YUKI_SERVER_URL を指定してください",
                file=sys.stderr,
            )
        return 2

    if not args.watch:
        run_once(args)
        return 0

    log(f"定期クロールを開始（間隔 {args.interval} 秒）。Ctrl+C で停止")
    try:
        while True:
            try:
                run_once(args)
            except Exception as exc:  # noqa: BLE001
                log(f"[error] クロール実行に失敗: {exc}")
            log(f"次回実行まで {args.interval} 秒待機")
            time.sleep(args.interval)
    except KeyboardInterrupt:
        log("定期クロールを停止しました")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
