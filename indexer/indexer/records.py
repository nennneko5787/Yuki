"""ワーカー / CLI が共通で使うレコード生成とサーバー送信。"""

from __future__ import annotations

from typing import Any, Callable, Sequence

import requests

from .model_profiles import DEFAULT_MODEL_PROFILE, resolve_profile_id


def build_worker_record(
    work: dict[str, Any],
    vector: Any,
    auto_tags: Sequence[str],
    embed_model: str,
    threshold: float = 0.35,
) -> dict[str, Any]:
    """取り込みAPI / JSONL 用の1レコードを組み立てる。"""
    embedding = [round(float(value), 7) for value in vector]
    model_id = resolve_profile_id(str(embed_model)) or str(embed_model).strip() or DEFAULT_MODEL_PROFILE
    return {
        "id": work["id"],
        "source": work["source"],
        "sourceId": work["source_id"],
        "title": work.get("title") or "",
        "description": work.get("description") or "",
        "authorName": work.get("author_name") or "",
        "authorId": work.get("author_id"),
        "authorHandle": work.get("author_handle"),
        "pageUrl": work["page_url"],
        "thumbUrl": work["thumb_url"],
        "fullUrl": work.get("full_url"),
        "tags": list(work.get("tags") or []),
        "autoTags": list(auto_tags),
        "width": work.get("width"),
        "height": work.get("height"),
        "pageCount": work.get("page_count"),
        "mediaType": work.get("media_type"),
        "isAiGenerated": bool(work.get("is_ai_generated")),
        "isR18": bool(work.get("is_r18")),
        "createdAt": work.get("created_at"),
        "embedding": embedding,
        "embeddingDim": len(embedding),
        "embedModel": model_id,
        "autoTagger": "wd-vit-tagger-v3",
        "autoTagThreshold": threshold,
    }


def send_records_to_server(
    server_url: str,
    token: str,
    records: Sequence[dict[str, Any]],
    log_fn: Callable[[str], None] | None = None,
    *,
    chunk_size: int = 25,
    timeout: float = 90.0,
) -> dict[str, Any]:
    """結果レコードを POST /api/worker/ingest へ分割送信する。"""
    log = log_fn or (lambda _message: None)
    endpoint = f"{server_url.rstrip('/')}/api/worker/ingest"
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    }
    inserted = inserted_works = inserted_embeddings = duplicates = errors = chunks = 0
    total = len(records)
    for start in range(0, total, chunk_size):
        chunk = list(records[start : start + chunk_size])
        try:
            response = requests.post(
                endpoint,
                headers=headers,
                json={"workerId": "yuki-worker", "results": chunk},
                timeout=timeout,
            )
            if response.status_code == 200:
                data = response.json()
                inserted += int(data.get("inserted") or 0)
                inserted_works += int(data.get("insertedWorks") or 0)
                inserted_embeddings += int(
                    data.get("insertedEmbeddings") if data.get("insertedEmbeddings") is not None else data.get("inserted") or 0
                )
                duplicates += int(data.get("duplicates") or 0)
                chunks += 1
                log(
                    f"[server] {min(start + len(chunk), total)}/{total} 件送信 "
                    f"(登録 {inserted} / 新規作品 {inserted_works} / 重複 {duplicates})"
                )
            else:
                message = ""
                try:
                    body = response.json()
                    message = str(body.get("error") or body.get("detail") or body)
                    error_items = body.get("errors")
                    if isinstance(error_items, list) and error_items:
                        message += " (" + "; ".join(str(item) for item in error_items[:3]) + ")"
                except Exception:  # noqa: BLE001
                    message = response.text[:200]
                errors += len(chunk)
                log(f"[server] 送信失敗 HTTP {response.status_code}: {message}")
        except Exception as exc:  # noqa: BLE001
            errors += len(chunk)
            log(f"[server] 送信エラー: {exc}")
    result = {
        "inserted": inserted,
        "insertedWorks": inserted_works,
        "insertedEmbeddings": inserted_embeddings,
        "duplicates": duplicates,
        "errors": errors,
        "chunks": chunks,
        "sent": total,
    }
    if log_fn is not None and total > 0:
        log(
            f"[server] 送信完了: 登録 {inserted} / 新規作品 {inserted_works} / "
            f"重複 {duplicates} / エラー {errors}"
        )
    return result
