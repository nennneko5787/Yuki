"""既存作品を別の埋め込みモデルプロファイルで再埋め込みする。

クロール検索結果に依存せず、DBに保存済みのサムネイルURLから画像を再取得して
指定プロファイルの埋め込みを計算し、work_embeddings へ追加・更新する。
画像ファイル自体は保存しない。auto_tags は既存の値をそのまま使う。

例:
    python -m indexer.reembed --model-profile balanced --limit 200
    YUKI_SERVER_URL=https://... YUKI_WORKER_TOKEN=... \
        python -m indexer.reembed --model-profile balanced
"""

from __future__ import annotations

import argparse
import gc
import io
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import requests
from PIL import Image

from .crawl import _records_for_server
from .db import (
    connect,
    get_db_path,
    init_db,
    now_iso,
    set_meta,
    upsert_work_embedding,
)
from .embeddings import embed_images
from .model_profiles import DEFAULT_MODEL_PROFILE, get_profile, list_profiles
from .records import send_records_to_server

USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0 Safari/537.36"
)


def log(message: str) -> None:
    print(f"{time.strftime('%H:%M:%S')} {message}", flush=True)


def _image_headers(source: str) -> dict[str, str]:
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
    }
    if source == "pixiv":
        headers["Referer"] = "https://www.pixiv.net/"
    return headers


def _load_thumbnail(row: Any) -> tuple[Any, Image.Image | None, str | None]:
    try:
        thumb_url = str(row["thumb_url"] or "")
        if not thumb_url:
            return row, None, "thumb_url が空です"
        response = requests.get(
            thumb_url, headers=_image_headers(str(row["source"])), timeout=20
        )
        if response.status_code != 200:
            return row, None, f"HTTP {response.status_code}"
        content_type = response.headers.get("content-type", "")
        if not content_type.startswith("image/"):
            return row, None, f"not an image ({content_type})"
        if len(response.content) > 4 * 1024 * 1024:
            return row, None, "image too large"
        image = Image.open(io.BytesIO(response.content))
        image.load()
        return row, image.convert("RGB"), None
    except Exception as exc:  # noqa: BLE001 - 1枚の失敗でバッチを止めない
        return row, None, str(exc)


def _resolve_server_settings(args: argparse.Namespace) -> tuple[str, str]:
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


def _select_targets(
    conn,
    profile_id: str,
    *,
    force: bool,
    limit: int,
    source: str | None,
) -> list[Any]:
    where: list[str] = []
    params: list[Any] = []
    if not force:
        where.append(
            "NOT EXISTS (SELECT 1 FROM work_embeddings e "
            "WHERE e.work_id = w.id AND e.model = ?)"
        )
        params.append(profile_id)
    if source:
        where.append("w.source = ?")
        params.append(source)
    where_sql = f"WHERE {' AND '.join(where)}" if where else ""
    limit_sql = f" LIMIT {int(limit)}" if limit and limit > 0 else ""
    return conn.execute(
        f"""
        SELECT w.id, w.source, w.thumb_url
        FROM works w
        {where_sql}
        ORDER BY w.rowid{limit_sql}
        """,
        params,
    ).fetchall()


def _coverage(conn, profile_id: str) -> tuple[int, int]:
    total = int(conn.execute("SELECT COUNT(*) AS c FROM works").fetchone()["c"])
    covered = int(
        conn.execute(
            """
            SELECT COUNT(*) AS c FROM works w
            JOIN work_embeddings e ON e.work_id = w.id AND e.model = ?
            """,
            (profile_id,),
        ).fetchone()["c"]
    )
    return covered, total


def reembed_works(
    conn,
    profile_id: str,
    *,
    force: bool = False,
    limit: int = 0,
    batch_size: int = 8,
    workers: int = 4,
    source: str | None = None,
) -> tuple[int, list[str], int]:
    """指定プロファイルの埋め込みが無い（または全）作品を再埋め込みする。

    戻り値: (処理成功件数, 処理成功した作品ID, 失敗件数)
    """
    init_db(conn)
    profile = get_profile(profile_id)
    rows = _select_targets(
        conn, profile.id, force=force, limit=limit, source=source
    )
    if not rows:
        log(f"{profile.id} の再埋め込み対象はありません")
        return 0, [], 0

    log(
        f"既存作品 {len(rows)} 件を {profile.id} ({profile.image_model}) で再埋め込み中 "
        f"(batch={batch_size}, workers={workers}, force={force})"
    )
    log("画像埋め込みモデルを読み込み中（初回はダウンロードあり）")

    updated = 0
    failed = 0
    processed_ids: list[str] = []
    started = time.time()
    total = len(rows)

    for batch_start in range(0, total, batch_size):
        batch = rows[batch_start : batch_start + batch_size]
        with ThreadPoolExecutor(max_workers=max(1, min(workers, len(batch)))) as executor:
            loaded = list(executor.map(_load_thumbnail, batch))

        valid_rows: list[Any] = []
        images: list[Image.Image] = []
        for row, image, error in loaded:
            if image is None:
                failed += 1
                if failed <= 5:
                    log(f"[warn] 画像取得失敗 {row['id']}: {error}")
                continue
            valid_rows.append(row)
            images.append(image)

        if images:
            vectors = embed_images(images, profile.id)
            for row, vector in zip(valid_rows, vectors):
                upsert_work_embedding(conn, row["id"], vector, profile.id)
                updated += 1
                processed_ids.append(row["id"])
            conn.commit()

        processed = min(batch_start + len(batch), total)
        if processed == total or (batch_start // batch_size) % 5 == 0:
            elapsed = max(time.time() - started, 0.001)
            rate = processed / elapsed
            remaining = int((total - processed) / max(rate, 0.001))
            log(
                f"[reembed] {processed}/{total} 件 (追加・更新 {updated} / 失敗 {failed}) "
                f"残り約 {remaining} 秒"
            )

    return updated, processed_ids, failed


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "DB内の既存作品を保存済みサムネイルURLから再取得し、"
            "指定した埋め込みモデルプロファイルで再埋め込みする"
        )
    )
    parser.add_argument(
        "--model-profile",
        "--model",
        dest="model_profile",
        choices=[profile.id for profile in list_profiles()],
        default=os.getenv("YUKI_MODEL_PROFILE") or DEFAULT_MODEL_PROFILE,
        help=(
            "再埋め込みするモデルプロファイル（既定: YUKI_MODEL_PROFILE または fast）。"
            "fast=高速CLIP / balanced=SigLIP2 Base / quality=SigLIP2 SO400M"
        ),
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="既に同じプロファイルの埋め込みがある作品も上書き再計算する",
    )
    parser.add_argument(
        "--limit", type=int, default=0, help="処理する最大作品数 (0=無制限)"
    )
    parser.add_argument("--batch-size", type=int, default=8, help="埋め込み計算のバッチサイズ")
    parser.add_argument("--workers", type=int, default=4, help="サムネイル取得の並列数")
    parser.add_argument(
        "--source",
        choices=["pixiv", "x"],
        default=None,
        help="特定の source のみ処理する",
    )
    parser.add_argument(
        "--server-url",
        default=None,
        help="結果の送信先サーバーURL。未指定時は YUKI_SERVER_URL",
    )
    parser.add_argument(
        "--server-token",
        default=None,
        help="サーバーの WORKER_TOKEN。未指定時は YUKI_WORKER_TOKEN または YUKI_SERVER_TOKEN",
    )
    parser.add_argument("--db", help="SQLite DB のパスを上書き (YUKI_DB_PATH と同じ)")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.db:
        os.environ["YUKI_DB_PATH"] = str(Path(args.db).expanduser())
    if args.limit < 0:
        print("--limit は 0 以上の整数で指定してください", file=sys.stderr)
        return 2
    try:
        profile = get_profile(args.model_profile)
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 2

    server_url, server_token = _resolve_server_settings(args)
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
    send_enabled = bool(server_url and server_token)

    conn = connect()
    init_db(conn)

    before_covered, total = _coverage(conn, profile.id)
    log(
        f"[model] 再埋め込みプロファイル: {profile.id}（{profile.label} / "
        f"倍率 ×{profile.score_multiplier:.2f} / {profile.image_model}） "
        f"現在のカバレッジ {before_covered}/{total}"
    )

    updated, processed_ids, failed = reembed_works(
        conn,
        profile.id,
        force=args.force,
        limit=args.limit,
        batch_size=max(1, args.batch_size),
        workers=args.workers,
        source=args.source,
    )
    covered_after, _ = _coverage(conn, profile.id)

    if updated:
        set_meta(conn, "last_reembed_at", now_iso())
        set_meta(
            conn,
            "last_reembed_status",
            f"ok updated={updated} failed={failed} profile={profile.id}",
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

    log(
        f"[done] 再埋め込み {updated} 件 / 失敗 {failed} 件 / "
        f"{profile.id} カバレッジ {covered_after}/{total} 件 (DB: {get_db_path()})"
    )
    conn.close()
    gc.collect()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
