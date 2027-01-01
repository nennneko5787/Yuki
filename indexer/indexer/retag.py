"""WD Tagger で画像の属性タグを推定し、works.auto_tags に保存する。

サムネイルをメモリ上で取得して推論し、画像自体は保存しない。
既存の auto_tags が未設定の作品だけを対象にする（--force で全件再計算）。
"""

from __future__ import annotations

import argparse
import gc
import io
import json
import os
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import requests
from PIL import Image

from .db import connect, get_db_path, init_db, now_iso, set_meta
from .image_tagger import WdTagger, format_auto_tags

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


def _load_image(row: Any) -> tuple[Any, Image.Image | None, str | None]:
    try:
        response = requests.get(
            row["thumb_url"], headers=_image_headers(str(row["source"])), timeout=20
        )
        if response.status_code != 200:
            return row, None, f"HTTP {response.status_code}"
        if len(response.content) > 4 * 1024 * 1024:
            return row, None, "image too large"
        image = Image.open(io.BytesIO(response.content))
        image.load()
        return row, image.convert("RGB"), None
    except Exception as exc:  # noqa: BLE001
        return row, None, str(exc)


def retag_works(
    conn,
    *,
    force: bool = False,
    limit: int = 0,
    batch_size: int = 4,
    workers: int = 4,
    threshold: float | None = None,
    model_dir: str | None = None,
) -> int:
    init_db(conn)
    where = "" if force else "WHERE auto_tags IS NULL"
    limit_sql = f" LIMIT {int(limit)}" if limit and limit > 0 else ""
    rows = conn.execute(
        "SELECT id, source, thumb_url, tags FROM works "
        f"{where} ORDER BY rowid{limit_sql}"
    ).fetchall()
    if not rows:
        log("属性タグを付与する対象はありません")
        return 0

    log(
        f"WD Tagger で {len(rows)} 件の属性タグを推定中 "
        f"(batch={batch_size}, threshold={threshold if threshold is not None else os.getenv('YUKI_TAGGER_THRESHOLD', '0.35')})"
    )
    tagger = WdTagger(model_dir=model_dir, threshold=threshold)

    updated = 0
    failed = 0
    started = time.time()
    total = len(rows)

    for batch_start in range(0, total, batch_size):
        batch = rows[batch_start : batch_start + batch_size]
        with ThreadPoolExecutor(max_workers=max(1, min(workers, len(batch)))) as executor:
            loaded = list(executor.map(_load_image, batch))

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

        if not images:
            continue

        predictions = tagger.predict_tags(images)
        updates: list[tuple[str, str]] = []
        for row, prediction in zip(valid_rows, predictions):
            try:
                existing = set(json.loads(row["tags"] or "[]"))
            except json.JSONDecodeError:
                existing = set()
            auto_tags = format_auto_tags(prediction, existing, limit=tagger.max_tags)
            updates.append((json.dumps(auto_tags, ensure_ascii=False), row["id"]))

        conn.executemany("UPDATE works SET auto_tags = ? WHERE id = ?", updates)
        conn.commit()
        updated += len(updates)

        processed = min(batch_start + len(batch), total)
        if processed == total or (batch_start // batch_size) % 10 == 0:
            elapsed = max(time.time() - started, 0.001)
            rate = processed / elapsed
            remaining = int((total - processed) / max(rate, 0.001))
            log(
                f"[tag] {processed}/{total} 件 (推定タグ付与 {updated} / 失敗 {failed}) "
                f"残り約 {remaining} 秒"
            )

    set_meta(conn, "auto_tagged_at", now_iso())
    set_meta(conn, "attribute_tagger", "wd-vit-tagger-v3")
    conn.commit()
    log(f"属性タグ付与完了: {updated} 件 (失敗 {failed})")
    return updated


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="WD Taggerで画像の属性タグを推定して保存する")
    parser.add_argument("--force", action="store_true", help="auto_tags が設定済みの作品も再計算する")
    parser.add_argument("--limit", type=int, default=0, help="処理する最大作品数 (0=無制限)")
    parser.add_argument("--batch-size", type=int, default=4, help="推論バッチサイズ")
    parser.add_argument("--workers", type=int, default=4, help="サムネイル取得の並列数")
    parser.add_argument("--threshold", type=float, default=None, help="タグ採用の信頼度しきい値")
    parser.add_argument("--model-dir", default=None, help="WD Taggerのモデルディレクトリ")
    parser.add_argument("--db", help="SQLite DB のパスを上書き")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if args.db:
        os.environ["YUKI_DB_PATH"] = args.db
    conn = connect()
    init_db(conn)
    retag_works(
        conn,
        force=args.force,
        limit=args.limit,
        batch_size=args.batch_size,
        workers=args.workers,
        threshold=args.threshold,
        model_dir=args.model_dir,
    )
    total = conn.execute("SELECT COUNT(*) AS c FROM works").fetchone()["c"]
    tagged = conn.execute(
        "SELECT COUNT(*) AS c FROM works WHERE auto_tags IS NOT NULL AND auto_tags != '[]'"
    ).fetchone()["c"]
    log(f"完了: 総作品数 {total} / 属性タグあり {tagged} (DB: {get_db_path()})")
    conn.close()
    gc.collect()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
