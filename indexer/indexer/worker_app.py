"""Yuki クロールワーカー（ローカルWeb GUI）。

ブラウザで検索ワード・検索順・ページ数などを指定してPixiv作品を取得し、
CLIP画像埋め込みとWD Taggerの元タグを計算してSQLiteへ保存する。
任意でJSONL書き出し、中央サーバーへの送信も行う。

起動: cd indexer && uv run python -m indexer.worker_app
→ http://127.0.0.1:8010
"""

from __future__ import annotations

import copy
import io
import json
import os
import socket
import threading
import time
import traceback
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import requests
import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, Response
from PIL import Image

from .crawl import PIXIV_HEADERS, PIXIV_USER_AGENT, SAFETY_MODES, fetch_pixiv_page, to_work
from .db import connect, existing_ids, get_data_dir, get_db_path, init_db, insert_work
from .embeddings import embed_images, embed_texts
from .image_tagger import WdTagger, format_auto_tags
from .model_profiles import (
    DEFAULT_MODEL_PROFILE,
    get_profile,
    profile_payload,
    resolve_profile_id,
)
from .records import build_worker_record, send_records_to_server

ROOT_DIR = get_data_dir()
UI_PATH = Path(__file__).resolve().parents[1] / "worker_ui.html"
CONFIG_PATH = Path(
    os.getenv("YUKI_WORKER_CONFIG")
    or (Path.home() / ".config" / "yuki" / "worker.json")
)
DEFAULT_CONFIG: dict[str, Any] = {
    "pixiv_cookie": "",
    "db_path": "",
    "export_dir": "",
    "server_url": "",
    "server_token": "",
    "tag_threshold": 0.35,
    "model_profile": DEFAULT_MODEL_PROFILE,
    "master_enabled": False,
    "worker_id": "",
    "worker_name": "",
}
ORIGINAL_ENV_DB = os.getenv("YUKI_DB_PATH")
MAX_PREVIEWS = 300
SEARCH_DELAY = 0.8

app = FastAPI(title="Yuki Worker")

_config_lock = threading.Lock()
_state_lock = threading.Lock()
_job_lock = threading.Lock()
_cancel_event = threading.Event()
_current_job: dict[str, Any] | None = None
_login_state: dict[str, Any] = {"logged_in": False, "message": "未確認", "checked": False}


# ---------------------------------------------------------------------------
# 設定
# ---------------------------------------------------------------------------

def load_config() -> dict[str, Any]:
    cfg = dict(DEFAULT_CONFIG)
    try:
        data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            for key in DEFAULT_CONFIG:
                if key in data:
                    cfg[key] = data[key]
    except FileNotFoundError:
        pass
    except Exception:  # noqa: BLE001
        pass
    return cfg


_config = load_config()


def save_config(cfg: dict[str, Any]) -> None:
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    payload = {key: cfg.get(key, DEFAULT_CONFIG[key]) for key in DEFAULT_CONFIG}
    CONFIG_PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    try:
        os.chmod(CONFIG_PATH, 0o600)
    except OSError:
        pass


def apply_db_path(cfg: dict[str, Any]) -> None:
    db_path = str(cfg.get("db_path") or "").strip()
    if db_path:
        os.environ["YUKI_DB_PATH"] = str(Path(db_path).expanduser())
    elif ORIGINAL_ENV_DB:
        os.environ["YUKI_DB_PATH"] = ORIGINAL_ENV_DB
    else:
        os.environ.pop("YUKI_DB_PATH", None)


apply_db_path(_config)


def get_config_snapshot() -> dict[str, Any]:
    with _config_lock:
        return dict(_config)


def get_worker_id(cfg: dict[str, Any] | None = None) -> str:
    """ワーカーをマスターサーバーに識別させる安定ID（初回に生成して設定へ保存）。"""
    if cfg is not None:
        existing = str(cfg.get("worker_id") or "").strip()
        if existing:
            return existing
    with _config_lock:
        existing = str(_config.get("worker_id") or "").strip()
        if existing:
            return existing
        worker_id = f"yuki-{uuid.uuid4().hex[:12]}"
        _config["worker_id"] = worker_id
        save_config(_config)
        return worker_id


def get_worker_name(cfg: dict[str, Any] | None = None) -> str:
    snapshot = cfg if cfg is not None else get_config_snapshot()
    name = str(snapshot.get("worker_name") or "").strip()
    return name or socket.gethostname()


def effective_export_dir(cfg: dict[str, Any]) -> Path:
    value = str(cfg.get("export_dir") or "").strip()
    return Path(value).expanduser() if value else ROOT_DIR / "data" / "exports"


def update_config_payload(payload: dict[str, Any]) -> None:
    """GUI/APIから渡された設定項目を検証して保存する。"""
    with _config_lock:
        if "db_path" in payload:
            _config["db_path"] = str(payload.get("db_path") or "").strip()
        if "export_dir" in payload:
            _config["export_dir"] = str(payload.get("export_dir") or "").strip()
        if "server_url" in payload:
            _config["server_url"] = str(payload.get("server_url") or "").strip().rstrip("/")
        if "clear_server_token" in payload and payload.get("clear_server_token"):
            _config["server_token"] = ""
        elif isinstance(payload.get("server_token"), str) and payload.get("server_token").strip():
            _config["server_token"] = payload["server_token"].strip()
        if "tag_threshold" in payload:
            try:
                value = float(payload.get("tag_threshold"))
                _config["tag_threshold"] = max(0.05, min(0.95, value))
            except (TypeError, ValueError):
                pass
        if "model_profile" in payload:
            resolved = resolve_profile_id(str(payload.get("model_profile") or ""))
            if resolved is None:
                raise ValueError("埋め込みモデルの指定が不正です")
            _config["model_profile"] = resolved
        if "master_enabled" in payload:
            raw_master = payload.get("master_enabled")
            if isinstance(raw_master, str):
                _config["master_enabled"] = raw_master.strip().lower() in ("1", "true", "yes", "on")
            else:
                _config["master_enabled"] = bool(raw_master)
        if "worker_name" in payload:
            _config["worker_name"] = str(payload.get("worker_name") or "").strip()[:120]
        save_config(_config)
        apply_db_path(_config)


def db_stats() -> dict[str, Any]:
    try:
        conn = connect()
        init_db(conn)
        total = int(conn.execute("SELECT COUNT(*) AS c FROM works").fetchone()["c"])
        tagged = int(
            conn.execute(
                "SELECT COUNT(*) AS c FROM works WHERE auto_tags IS NOT NULL"
            ).fetchone()["c"]
        )
        row = conn.execute("SELECT MAX(updated_at) AS t FROM works").fetchone()
        conn.close()
        return {"works": total, "tagged": tagged, "updatedAt": row["t"] if row else None}
    except Exception as exc:  # noqa: BLE001
        return {"works": 0, "tagged": 0, "updatedAt": None, "error": str(exc)}


# ---------------------------------------------------------------------------
# Pixiv ログイン確認（パスワードは扱わず、ブラウザのCookieを任意で利用）
# ---------------------------------------------------------------------------

def normalize_cookie(raw: str) -> str:
    value = str(raw or "").replace("\r", " ").replace("\n", " ").strip()
    if not value:
        return ""
    if "=" not in value:
        value = f"PHPSESSID={value}"
    return value


def check_pixiv_login(cookie: str) -> tuple[bool, str]:
    if not cookie:
        return False, "クッキーが未設定です"
    headers = dict(PIXIV_HEADERS)
    headers["Cookie"] = cookie
    headers["Accept"] = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
    try:
        response = requests.get(
            "https://www.pixiv.net/dashboard",
            headers=headers,
            timeout=15,
            allow_redirects=False,
        )
    except Exception as exc:  # noqa: BLE001
        return False, f"ログイン確認の通信に失敗しました: {exc}"
    if response.status_code == 200:
        return True, "ログイン中"
    if 300 <= response.status_code < 400:
        return False, "未ログイン（クッキーが無効か期限切れ）"
    return False, f"ログインを確認できませんでした (HTTP {response.status_code})"


def set_login_state(logged_in: bool, message: str) -> None:
    with _state_lock:
        _login_state.update({"logged_in": logged_in, "message": message, "checked": True})


def get_login_state() -> dict[str, Any]:
    with _state_lock:
        return dict(_login_state)


# ---------------------------------------------------------------------------
# ジョブ管理
# ---------------------------------------------------------------------------

class JobCanceled(Exception):
    pass


def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S")


def _new_job(params: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": uuid.uuid4().hex[:8],
        "status": "running",
        "mode": "dry_run" if params["dry_run"] else "crawl",
        "safetyMode": params["mode"],
        "startedAt": _now_iso(),
        "finishedAt": None,
        "params": {
            "targets": params["targets"],
            "order": params["order"],
            "mode": params["mode"],
            "model_profile": params["model_profile"],
            "pages": params["pages"],
            "max_new": params["max_new"],
            "dry_run": params["dry_run"],
            "export_jsonl": params["export_jsonl"],
            "send_server": params["send_server"],
        },
        "progress": {"stage": "search", "processed": 0, "total": 0, "detail": "検索中"},
        "summary": {
            "candidates": 0,
            "new": 0,
            "processed": 0,
            "failed": 0,
            "duplicateExisting": 0,
            "duplicateRun": 0,
            "tagged": 0,
        },
        "logs": [],
        "previews": [],
        "error": None,
        "exportPath": None,
        "serverResult": None,
    }


def _job_log(job: dict[str, Any], message: str) -> None:
    line = f"{time.strftime('%H:%M:%S')} {message}"
    with _job_lock:
        logs = job["logs"]
        logs.append(line)
        if len(logs) > 600:
            del logs[: len(logs) - 600]


def _job_update(job: dict[str, Any], **updates: Any) -> None:
    with _job_lock:
        job.update(updates)


def _job_progress(job: dict[str, Any], **updates: Any) -> None:
    with _job_lock:
        job["progress"].update(updates)


def _sync_summary(job: dict[str, Any], summary: dict[str, int]) -> None:
    with _job_lock:
        job["summary"] = dict(summary)


def _add_preview(
    job: dict[str, Any],
    preview_rows: dict[str, dict[str, Any]],
    work: dict[str, Any],
    status: str,
    message: str,
) -> None:
    existing = preview_rows.get(work["id"])
    if existing is not None:
        with _job_lock:
            existing["status"] = status
            existing["message"] = message
        return
    row = {
        "id": work["id"],
        "title": work.get("title") or "",
        "authorName": work.get("author_name") or "",
        "pageUrl": work.get("page_url") or "",
        "thumbUrl": work.get("thumb_url") or "",
        "tags": list(work.get("tags") or [])[:6],
        "isAiGenerated": bool(work.get("is_ai_generated")),
        "isR18": bool(work.get("is_r18")),
        "status": status,
        "message": message,
        "autoTagCount": None,
    }
    preview_rows[work["id"]] = row
    with _job_lock:
        if len(job["previews"]) < MAX_PREVIEWS:
            job["previews"].append(row)


def _update_preview(
    job: dict[str, Any],
    preview_rows: dict[str, dict[str, Any]],
    work_id: str,
    status: str,
    message: str,
    auto_tag_count: int | None = None,
) -> None:
    row = preview_rows.get(work_id)
    if row is None:
        return
    with _job_lock:
        row["status"] = status
        row["message"] = message
        if auto_tag_count is not None:
            row["autoTagCount"] = auto_tag_count


def _sleep_cancelable(seconds: float) -> bool:
    """キャンセルされたらTrueを返す。"""
    deadline = time.time() + seconds
    while time.time() < deadline:
        if _cancel_event.is_set():
            return True
        time.sleep(min(0.15, deadline - time.time()))
    return _cancel_event.is_set()


def _parse_job_params(payload: dict[str, Any]) -> dict[str, Any]:
    raw_targets = payload.get("targets")
    if isinstance(raw_targets, list):
        items = [str(item) for item in raw_targets]
    else:
        items = str(raw_targets or "").splitlines()
    targets: list[str] = []
    seen: set[str] = set()
    for item in items:
        target = item.strip()
        if not target or target.startswith("#"):
            continue
        target = target[:80]
        if target in seen:
            continue
        seen.add(target)
        targets.append(target)
        if len(targets) >= 30:
            break
    if not targets:
        raise HTTPException(status_code=400, detail="検索ワードを1つ以上入力してください")

    order = str(payload.get("order") or "date_d")
    if order not in ("date_d", "popular_d"):
        raise HTTPException(status_code=400, detail="検索順の指定が不正です")
    safety_mode = str(payload.get("mode") or "safe")
    if safety_mode not in SAFETY_MODES:
        raise HTTPException(status_code=400, detail="安全設定の指定が不正です")
    try:
        pages = int(payload.get("pages") or 1)
    except (TypeError, ValueError):
        pages = 1
    pages = max(1, min(10, pages))
    try:
        max_new = int(payload.get("max_new") or 0)
    except (TypeError, ValueError):
        max_new = 0
    max_new = max(0, min(2000, max_new))
    raw_profile = payload.get("modelProfile") or payload.get("model_profile")
    if raw_profile is None or str(raw_profile).strip() == "":
        profile_id = DEFAULT_MODEL_PROFILE
    else:
        resolved = resolve_profile_id(str(raw_profile))
        if resolved is None:
            raise HTTPException(status_code=400, detail="埋め込みモデルの指定が不正です")
        profile_id = resolved
    return {
        "targets": targets,
        "order": order,
        "mode": safety_mode,
        "model_profile": profile_id,
        "pages": pages,
        "max_new": max_new,
        "dry_run": bool(payload.get("dry_run")),
        "export_jsonl": bool(payload.get("export_jsonl")),
        "send_server": bool(payload.get("send_server")),
    }


def _fetch_thumb(work: dict[str, Any]) -> tuple[dict[str, Any], Image.Image | None, str | None]:
    headers = {
        "User-Agent": PIXIV_USER_AGENT,
        "Referer": "https://www.pixiv.net/",
        "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
    }
    try:
        response = requests.get(work["thumb_url"], headers=headers, timeout=20)
        if response.status_code != 200:
            return work, None, f"HTTP {response.status_code}"
        if len(response.content) > 4 * 1024 * 1024:
            return work, None, "画像サイズが大きすぎます"
        image = Image.open(io.BytesIO(response.content))
        image.load()
        return work, image.convert("RGB"), None
    except Exception as exc:  # noqa: BLE001
        return work, None, str(exc)


def _build_record(
    work: dict[str, Any],
    vector: Any,
    auto_tags: list[str],
    threshold: float,
    profile_id: str = DEFAULT_MODEL_PROFILE,
) -> dict[str, Any]:
    return build_worker_record(work, vector, auto_tags, profile_id, threshold)


def _send_records_to_server(
    server_url: str,
    token: str,
    records: list[dict[str, Any]],
    log_fn,
) -> dict[str, Any]:
    return send_records_to_server(server_url, token, records, log_fn)


def _run_job(job: dict[str, Any], params: dict[str, Any], cfg: dict[str, Any]) -> None:
    started = time.time()
    conn = None
    export_file = None
    preview_rows: dict[str, dict[str, Any]] = {}
    summary = {
        "candidates": 0,
        "new": 0,
        "processed": 0,
        "failed": 0,
        "duplicateExisting": 0,
        "duplicateRun": 0,
        "tagged": 0,
    }

    try:
        apply_db_path(cfg)
        conn = connect()
        init_db(conn)

        targets: list[str] = params["targets"]
        pages: int = params["pages"]
        order: str = params["order"]
        safety_mode: str = params["mode"]
        profile = get_profile(params["model_profile"])
        max_new: int = params["max_new"]
        dry: bool = params["dry_run"]
        cookie = str(cfg.get("pixiv_cookie") or "") or None

        mode_label = "重複チェックのみ" if dry else "クロール"
        _job_log(
            job,
            f"ジョブ開始: {mode_label} / 検索順={order} / 安全設定={safety_mode} / "
            f"埋め込み={profile.id}（{profile.label} ×{profile.score_multiplier:.2f}） / "
            f"{len(targets)}ワード × {pages}ページ"
            + (f" / 1ワード上限 {max_new}件" if max_new > 0 else ""),
        )

        seen_run: set[str] = set()
        new_works: list[dict[str, Any]] = []

        for target_index, target in enumerate(targets):
            new_for_query = 0
            for page in range(1, pages + 1):
                if _cancel_event.is_set():
                    raise JobCanceled()
                _job_progress(job, stage="search", detail=f"{target} p{page}")
                try:
                    entries = fetch_pixiv_page(
                        target, page, order=order, cookie=cookie, mode=safety_mode
                    )
                except Exception as exc:  # noqa: BLE001
                    _job_log(job, f"[warn] 検索失敗 {target!r} p{page}: {exc}")
                    break

                page_works: list[dict[str, Any]] = []
                for entry in entries:
                    work = to_work(entry)
                    if work["id"] in seen_run:
                        summary["duplicateRun"] += 1
                        continue
                    seen_run.add(work["id"])
                    page_works.append(work)

                summary["candidates"] += len(page_works)
                known = (
                    existing_ids(conn, [work["id"] for work in page_works], model=profile.id)
                    if page_works
                    else set()
                )
                existing_in_page = 0
                queued_in_page = 0
                for work in page_works:
                    if work["id"] in known:
                        existing_in_page += 1
                        summary["duplicateExisting"] += 1
                        _add_preview(
                            job, preview_rows, work, "duplicate_existing", f"DBに存在（{profile.id}）"
                        )
                        continue
                    if max_new > 0 and new_for_query >= max_new:
                        continue
                    new_for_query += 1
                    new_works.append(work)
                    queued_in_page += 1
                    _add_preview(job, preview_rows, work, "queued", "新規候補")

                _sync_summary(job, summary)
                _job_log(
                    job,
                    f"[search] {target!r} p{page} ({order}): {len(entries)}件取得 / "
                    f"新規候補 {queued_in_page} / 重複(DB内) {existing_in_page}",
                )

                if max_new > 0 and new_for_query >= max_new:
                    if page < pages:
                        _job_log(
                            job,
                            f"[plan] {target!r}: 新規 {max_new} 件の上限に達したため以降のページはスキップ",
                        )
                    break
                if page < pages and _sleep_cancelable(SEARCH_DELAY):
                    raise JobCanceled()

            if target_index < len(targets) - 1 and _sleep_cancelable(SEARCH_DELAY):
                raise JobCanceled()

        summary["new"] = len(new_works)
        _sync_summary(job, summary)
        _job_log(
            job,
            f"[plan] 候補 {summary['candidates']} / 新規 {summary['new']} / "
            f"重複(DB) {summary['duplicateExisting']} / 重複(検索内) {summary['duplicateRun']}",
        )

        if dry:
            _job_log(job, "重複チェックのみモードのため処理を終了します")
            _job_update(job, finishedAt=_now_iso(), status="done")
            return

        if not new_works:
            _job_log(job, "新規作品がないため処理を終了します")
            _job_update(job, finishedAt=_now_iso(), status="done")
            return

        if params["export_jsonl"]:
            export_dir = effective_export_dir(cfg)
            export_dir.mkdir(parents=True, exist_ok=True)
            export_path = export_dir / f"worker_{job['id']}_{time.strftime('%Y%m%d_%H%M%S')}.jsonl"
            export_file = export_path.open("w", encoding="utf-8")
            _job_update(job, exportPath=str(export_path))
            _job_log(job, f"JSONL出力先: {export_path}")

        threshold = float(cfg.get("tag_threshold", 0.35) or 0.35)
        _job_progress(job, stage="model", detail="モデル読み込み中")
        _job_log(job, f"モデルを読み込み中 ({profile.id}: {profile.label} / WD Tagger)...")
        tagger = WdTagger(threshold=threshold)
        _job_log(
            job,
            f"モデル準備完了: {profile.id} ({profile.image_model}) / "
            f"WD Tagger ({tagger.provider}) / しきい値 {threshold}",
        )

        server_records: list[dict[str, Any]] = []
        total_new = len(new_works)
        batch_size = 8
        _job_progress(job, stage="process", processed=0, total=total_new, detail="画像取得中")

        for start in range(0, total_new, batch_size):
            if _cancel_event.is_set():
                raise JobCanceled()
            batch = new_works[start : start + batch_size]
            with ThreadPoolExecutor(max_workers=min(4, len(batch))) as executor:
                fetched = list(executor.map(_fetch_thumb, batch))

            valid_works: list[dict[str, Any]] = []
            images: list[Image.Image] = []
            for work, image, error in fetched:
                if image is None:
                    summary["failed"] += 1
                    _update_preview(job, preview_rows, work["id"], "failed", f"画像取得失敗: {error}")
                    _job_log(job, f"[warn] 画像取得失敗 {work['id']}: {error}")
                    continue
                valid_works.append(work)
                images.append(image)
            _sync_summary(job, summary)

            if images:
                _job_progress(job, stage="embed", detail=f"画像埋め込み計算中（{profile.id}）")
                vectors = embed_images(images, profile.id)
                if _cancel_event.is_set():
                    raise JobCanceled()
                _job_progress(job, stage="tag", detail="WD Tagger タグ推定中")
                predictions = tagger.predict_tags(images)

                records_batch: list[dict[str, Any]] = []
                for work, vector, prediction in zip(valid_works, vectors, predictions):
                    existing_tags = set(work.get("tags") or [])
                    auto_tags = format_auto_tags(
                        prediction, existing_tags, limit=tagger.max_tags
                    )
                    insert_work(conn, work, vector, profile.id)
                    conn.execute(
                        "UPDATE works SET auto_tags = ? WHERE id = ?",
                        (json.dumps(auto_tags, ensure_ascii=False), work["id"]),
                    )
                    record = _build_record(work, vector, auto_tags, threshold, profile.id)
                    records_batch.append(record)
                    if export_file is not None:
                        export_file.write(json.dumps(record, ensure_ascii=False) + "\n")
                        export_file.flush()
                    summary["processed"] += 1
                    summary["tagged"] += 1
                    _update_preview(
                        job,
                        preview_rows,
                        work["id"],
                        "done",
                        f"取込済み（属性タグ {len(auto_tags)}件）",
                        len(auto_tags),
                    )
                conn.commit()
                if params["send_server"]:
                    server_records.extend(records_batch)
                _sync_summary(job, summary)
                done_count = min(start + batch_size, total_new)
                _job_progress(job, processed=summary["processed"], total=total_new)
                _job_log(
                    job,
                    f"[embed/tag] {done_count}/{total_new} 件処理 "
                    f"(成功 {summary['processed']} / 失敗 {summary['failed']})",
                )

        if params["send_server"]:
            if _cancel_event.is_set():
                raise JobCanceled()
            _job_progress(
                job,
                stage="send",
                processed=summary["processed"],
                total=total_new,
                detail="サーバーへ送信中",
            )
            result = _send_records_to_server(
                str(cfg["server_url"]),
                str(cfg["server_token"]),
                server_records,
                lambda message: _job_log(job, message),
            )
            _job_update(job, serverResult=result)
            _job_log(
                job,
                f"[server] 送信結果: 登録 {result['inserted']} / 新規作品 {result.get('insertedWorks', 0)} / "
                f"重複 {result['duplicates']} / エラー {result['errors']}",
            )

        _job_log(
            job,
            f"ジョブ完了: 処理 {summary['processed']} 件 / 失敗 {summary['failed']} 件 / "
            f"経過 {time.time() - started:.1f} 秒",
        )
        _job_update(job, finishedAt=_now_iso(), status="done")
    except JobCanceled:
        _job_log(job, "ジョブをキャンセルしました")
        _job_update(job, finishedAt=_now_iso(), status="canceled")
    except Exception as exc:  # noqa: BLE001
        try:
            if conn is not None:
                conn.commit()
        except Exception:  # noqa: BLE001
            pass
        _job_log(job, f"エラー: {exc}")
        traceback.print_exc()
        _job_update(job, error=str(exc), finishedAt=_now_iso(), status="error")
    finally:
        if export_file is not None:
            try:
                export_file.close()
            except Exception:  # noqa: BLE001
                pass
        if conn is not None:
            try:
                conn.close()
            except Exception:  # noqa: BLE001
                pass


def _job_snapshot() -> dict[str, Any] | None:
    with _job_lock:
        if _current_job is None:
            return None
        return copy.deepcopy(_current_job)


# ---------------------------------------------------------------------------
# API
# ---------------------------------------------------------------------------

@app.get("/", response_class=HTMLResponse)
def index() -> HTMLResponse:
    try:
        html = UI_PATH.read_text(encoding="utf-8")
    except FileNotFoundError:
        return HTMLResponse("<h1>worker_ui.html が見つかりません</h1>", status_code=500)
    return HTMLResponse(
        html, headers={"Cache-Control": "no-store", "Content-Type": "text/html; charset=utf-8"}
    )


@app.get("/api/status")
def api_status() -> dict[str, Any]:
    cfg = get_config_snapshot()
    stats = db_stats()
    login = get_login_state()
    snapshot = _job_snapshot()
    return {
        "dbPath": str(get_db_path()),
        "exportDir": str(effective_export_dir(cfg)),
        "serverUrl": cfg.get("server_url") or "",
        "hasServerToken": bool(cfg.get("server_token")),
        "tagThreshold": cfg.get("tag_threshold", 0.35),
        "modelProfile": resolve_profile_id(str(cfg.get("model_profile") or "")) or DEFAULT_MODEL_PROFILE,
        "modelProfiles": profile_payload(),
        "dbPathOverride": cfg.get("db_path") or "",
        "exportDirOverride": cfg.get("export_dir") or "",
        "stats": stats,
        "hasCookie": bool(cfg.get("pixiv_cookie")),
        "login": login,
        "running": bool(snapshot and snapshot.get("status") == "running"),
        "masterEnabled": bool(cfg.get("master_enabled")),
        "workerId": get_worker_id(cfg),
        "workerName": get_worker_name(cfg),
        "master": get_master_state(),
    }


@app.post("/api/config")
async def api_config(request: Request) -> dict[str, Any]:
    try:
        payload = await request.json()
        if not isinstance(payload, dict):
            raise ValueError()
    except Exception:  # noqa: BLE001
        raise HTTPException(status_code=400, detail="リクエスト形式が不正です")
    try:
        update_config_payload(payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True}


@app.post("/api/pixiv/login")
async def api_pixiv_login(request: Request) -> dict[str, Any]:
    try:
        payload = await request.json()
        if not isinstance(payload, dict):
            raise ValueError()
    except Exception:  # noqa: BLE001
        raise HTTPException(status_code=400, detail="リクエスト形式が不正です")
    cookie = normalize_cookie(payload.get("cookie") or "")
    if not cookie:
        raise HTTPException(status_code=400, detail="クッキーが入力されていません")
    logged_in, message = check_pixiv_login(cookie)
    set_login_state(logged_in, message)
    if not logged_in:
        raise HTTPException(
            status_code=400,
            detail=f"ログインを確認できませんでした: {message}",
        )
    with _config_lock:
        _config["pixiv_cookie"] = cookie
        save_config(_config)
    return {"loggedIn": True, "message": message}


@app.post("/api/pixiv/check")
def api_pixiv_check() -> dict[str, Any]:
    cfg = get_config_snapshot()
    cookie = str(cfg.get("pixiv_cookie") or "")
    if not cookie:
        set_login_state(False, "クッキー未設定")
        return {"loggedIn": False, "message": "クッキー未設定"}
    logged_in, message = check_pixiv_login(cookie)
    set_login_state(logged_in, message)
    return {"loggedIn": logged_in, "message": message}


@app.post("/api/pixiv/logout")
def api_pixiv_logout() -> dict[str, Any]:
    with _config_lock:
        _config["pixiv_cookie"] = ""
        save_config(_config)
    set_login_state(False, "ログアウトしました")
    return {"ok": True}


def save_pixiv_cookie(cookie: str) -> None:
    with _config_lock:
        _config["pixiv_cookie"] = cookie
        save_config(_config)


def clear_pixiv_cookie() -> None:
    save_pixiv_cookie("")
    set_login_state(False, "ログアウトしました")


def start_job_from_payload(payload: dict[str, Any]) -> dict[str, Any]:
    """GUI/API共通のジョブ開始処理。失敗時は HTTPException(400/409) を送出する。"""
    global _current_job
    with _job_lock:
        if _current_job is not None and _current_job.get("status") == "running":
            raise HTTPException(status_code=409, detail="別のジョブが実行中です")

    cfg = get_config_snapshot()
    payload = dict(payload)
    if not payload.get("modelProfile") and not payload.get("model_profile"):
        payload["modelProfile"] = str(cfg.get("model_profile") or DEFAULT_MODEL_PROFILE)
    params = _parse_job_params(payload)

    if params["order"] == "popular_d" or params["mode"] != "safe":
        cookie = str(cfg.get("pixiv_cookie") or "")
        reason = (
            "R-18作品を含む検索（mode=all / r18）にはPixivログイン（PHPSESSIDクッキー）が必要です"
            if params["mode"] != "safe"
            else "人気順検索にはPixivログイン（PHPSESSIDクッキー）が必要です"
        )
        if not cookie:
            raise HTTPException(status_code=400, detail=reason)
        logged_in, message = check_pixiv_login(cookie)
        set_login_state(logged_in, message)
        if not logged_in:
            raise HTTPException(
                status_code=400,
                detail=f"{reason} ログイン確認: {message}",
            )

    if params["send_server"]:
        if not str(cfg.get("server_url") or "").strip():
            raise HTTPException(status_code=400, detail="送信先サーバーURLを設定してください")
        if not str(cfg.get("server_token") or "").strip():
            raise HTTPException(status_code=400, detail="サーバー認証トークンを設定してください")

    job = _new_job(params)
    _cancel_event.clear()
    with _job_lock:
        _current_job = job

    thread = threading.Thread(
        target=_run_job, args=(job, params, cfg), daemon=True, name=f"yuki-job-{job['id']}"
    )
    thread.start()
    return {"jobId": job["id"]}


def cancel_current_job() -> bool:
    with _job_lock:
        running = _current_job is not None and _current_job.get("status") == "running"
    if running:
        _cancel_event.set()
        return True
    return False


def job_snapshot() -> dict[str, Any] | None:
    return _job_snapshot()


@app.post("/api/jobs/start")
async def api_jobs_start(request: Request) -> dict[str, Any]:
    try:
        payload = await request.json()
        if not isinstance(payload, dict):
            raise ValueError()
    except Exception:  # noqa: BLE001
        raise HTTPException(status_code=400, detail="リクエスト形式が不正です")
    return start_job_from_payload(payload)


@app.post("/api/jobs/cancel")
def api_jobs_cancel() -> dict[str, Any]:
    canceled = cancel_current_job()
    return {"ok": True, "canceled": canceled}


@app.get("/api/jobs/current")
def api_jobs_current() -> dict[str, Any]:
    return {"job": job_snapshot()}


@app.get("/api/thumb")
def api_thumb(url: str) -> Response:
    from urllib.parse import urlparse

    try:
        parsed = urlparse(url)
    except Exception:  # noqa: BLE001
        raise HTTPException(status_code=400, detail="URLが不正です")
    if parsed.scheme != "https" or parsed.hostname != "i.pximg.net":
        raise HTTPException(status_code=400, detail="許可されていないURLです")
    headers = {
        "User-Agent": PIXIV_USER_AGENT,
        "Referer": "https://www.pixiv.net/",
        "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
    }
    try:
        upstream = requests.get(url, headers=headers, timeout=15)
    except Exception:  # noqa: BLE001
        raise HTTPException(status_code=504, detail="サムネイル取得に失敗しました")
    if upstream.status_code != 200:
        raise HTTPException(status_code=404, detail="サムネイルが見つかりません")
    content_type = upstream.headers.get("content-type", "")
    if not content_type.startswith("image/"):
        raise HTTPException(status_code=502, detail="画像レスポンスではありません")
    return Response(
        content=upstream.content,
        media_type=content_type,
        headers={"Cache-Control": "public, max-age=1800"},
    )


# ---------------------------------------------------------------------------
# マスターサーバー登録・ジョブワーカー
# ---------------------------------------------------------------------------

_master_thread_lock = threading.Lock()
_master_thread: threading.Thread | None = None
_master_state_lock = threading.Lock()
_master_state: dict[str, Any] = {
    "started": False,
    "enabled": False,
    "registered": False,
    "connected": False,
    "serverUrl": "",
    "workerId": "",
    "lastError": None,
    "lastMessage": "",
    "lastPollAt": None,
    "lastJobAt": None,
    "lastJobType": None,
    "lastJobStatus": None,
    "lastJobError": None,
    "currentJobId": None,
    "currentJobType": None,
    "jobsCompleted": 0,
    "jobsFailed": 0,
}


def _master_now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S")


def _master_update(**updates: Any) -> None:
    with _master_state_lock:
        _master_state.update(updates)


def get_master_state() -> dict[str, Any]:
    with _master_state_lock:
        return dict(_master_state)


def _master_supported_profiles() -> list[str]:
    return [str(item["id"]) for item in profile_payload()]


def _master_info(cfg: dict[str, Any]) -> dict[str, Any]:
    login = get_login_state()
    return {
        "hostname": socket.gethostname(),
        "version": "0.1.0",
        "modelProfile": resolve_profile_id(str(cfg.get("model_profile") or ""))
        or DEFAULT_MODEL_PROFILE,
        "pixivLoggedIn": bool(login.get("logged_in")),
        "hasCookie": bool(cfg.get("pixiv_cookie")),
    }


def _master_headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}


def _master_error_text(exc: Exception) -> str:
    if isinstance(exc, HTTPException):
        return str(exc.detail)
    return str(exc)


def _master_execute_embed(payload: dict[str, Any]) -> dict[str, Any]:
    raw_profile = (
        payload.get("profile")
        or payload.get("modelProfile")
        or payload.get("model_profile")
        or DEFAULT_MODEL_PROFILE
    )
    profile_id = resolve_profile_id(str(raw_profile))
    if profile_id is None:
        raise ValueError(f"不明な埋め込みモデルです: {raw_profile}")
    raw_texts = payload.get("texts")
    if isinstance(raw_texts, str):
        raw_texts = [raw_texts]
    if not isinstance(raw_texts, list):
        raise ValueError("texts が文字列配列ではありません")
    texts = [
        str(item).strip()
        for item in raw_texts
        if isinstance(item, str) and str(item).strip()
    ][:16]
    if not texts:
        return {
            "profile": profile_id,
            "dimension": get_profile(profile_id).dimension,
            "vectors": [],
        }
    vectors = embed_texts(texts, profile_id)
    dimension = (
        int(vectors.shape[1])
        if getattr(vectors, "shape", (0, 0))[0] > 0
        else get_profile(profile_id).dimension
    )
    return {
        "profile": profile_id,
        "dimension": dimension,
        "vectors": [[round(float(value), 7) for value in row] for row in vectors],
    }


def _master_execute_crawl(
    *,
    server_url: str,
    headers: dict[str, str],
    worker_id: str,
    worker_profiles: list[str],
    master_job_id: str,
    job_payload: dict[str, Any],
    cfg: dict[str, Any],
) -> dict[str, Any]:
    def _int(value: Any, default: int) -> int:
        try:
            return int(value)
        except (TypeError, ValueError):
            return default

    request_payload = {
        "targets": job_payload.get("targets") or [],
        "order": job_payload.get("order") or "date_d",
        "mode": job_payload.get("mode") or "safe",
        "pages": _int(job_payload.get("pages"), 1),
        "max_new": _int(job_payload.get("maxNew", job_payload.get("max_new", 0)), 0),
        "modelProfile": (
            job_payload.get("modelProfile")
            or job_payload.get("model_profile")
            or cfg.get("model_profile")
            or DEFAULT_MODEL_PROFILE
        ),
        "dry_run": bool(job_payload.get("dryRun", job_payload.get("dry_run", False))),
        "export_jsonl": bool(
            job_payload.get("exportJsonl", job_payload.get("export_jsonl", False))
        ),
        "send_server": bool(
            job_payload.get("sendServer", job_payload.get("send_server", True))
        ),
    }
    started = start_job_from_payload(request_payload)
    local_job_id = str(started.get("jobId") or "")

    while True:
        snapshot = job_snapshot()
        if not snapshot or snapshot.get("id") != local_job_id:
            raise RuntimeError(f"ローカルジョブ {local_job_id} の状態を取得できませんでした")
        status = snapshot.get("status")
        if status != "running":
            summary = snapshot.get("summary")
            if status == "done":
                return {
                    "jobId": local_job_id,
                    "status": status,
                    "summary": summary,
                    "serverResult": snapshot.get("serverResult"),
                    "exportPath": snapshot.get("exportPath"),
                    "logs": list(snapshot.get("logs") or [])[-12:],
                }
            error = snapshot.get("error") or f"ローカルジョブが {status} で終了しました"
            raise RuntimeError(f"{error} (job {local_job_id})")

        # 実行中もマスターへ生存とリース延長を通知（探索ワーカーとしては一時的に利用不可にする）
        try:
            heartbeat = requests.post(
                f"{server_url}/api/worker/heartbeat",
                headers=headers,
                json={
                    "workerId": worker_id,
                    "capabilities": [],
                    "profiles": worker_profiles,
                    "jobId": master_job_id,
                },
                timeout=10,
            )
            if heartbeat.status_code == 401:
                raise RuntimeError("認証に失敗しました（WORKER_TOKEN不一致）")
        except RuntimeError:
            raise
        except Exception:
            pass
        time.sleep(1.5)


def _master_handle_job(
    job: dict[str, Any],
    cfg: dict[str, Any],
    *,
    server_url: str,
    headers: dict[str, str],
    worker_id: str,
    worker_profiles: list[str],
) -> None:
    job_id = str(job.get("id") or "")
    job_type = str(job.get("type") or "")
    raw_payload = job.get("payload")
    job_payload = raw_payload if isinstance(raw_payload, dict) else {}
    _master_update(
        currentJobId=job_id,
        currentJobType=job_type,
        lastJobAt=_master_now(),
        lastJobType=job_type,
        lastJobStatus="running",
        lastJobError=None,
        lastMessage=f"{job_type} ジョブ {job_id} を実行中",
    )

    result: Any = None
    error: str | None = None
    try:
        if job_type == "embed":
            result = _master_execute_embed(job_payload)
        elif job_type == "crawl":
            result = _master_execute_crawl(
                server_url=server_url,
                headers=headers,
                worker_id=worker_id,
                worker_profiles=worker_profiles,
                master_job_id=job_id,
                job_payload=job_payload,
                cfg=cfg,
            )
        else:
            raise ValueError(f"未対応のジョブ種別です: {job_type}")
    except Exception as exc:  # noqa: BLE001
        error = _master_error_text(exc)

    completion: dict[str, Any] = {"workerId": worker_id, "jobId": job_id}
    if error:
        completion["error"] = error[:8000]
    else:
        completion["result"] = result
    try:
        response = requests.post(
            f"{server_url}/api/worker/jobs/complete",
            headers=headers,
            json=completion,
            timeout=20,
        )
        if response.status_code == 401:
            raise RuntimeError("認証に失敗しました（WORKER_TOKEN不一致）")
        response.raise_for_status()
    except Exception as exc:  # noqa: BLE001
        _master_update(lastError=f"完了報告に失敗しました: {exc}")

    state = get_master_state()
    if error:
        _master_update(
            currentJobId=None,
            currentJobType=None,
            lastJobStatus="error",
            lastJobError=error,
            jobsFailed=int(state.get("jobsFailed") or 0) + 1,
            lastMessage=f"{job_type} ジョブ {job_id} 失敗: {error[:200]}",
        )
    else:
        _master_update(
            currentJobId=None,
            currentJobType=None,
            lastJobStatus="done",
            lastJobError=None,
            jobsCompleted=int(state.get("jobsCompleted") or 0) + 1,
            lastMessage=f"{job_type} ジョブ {job_id} 完了",
        )


def _master_loop() -> None:
    registered_key: tuple[str, str, str] | None = None
    last_register_at = 0.0
    worker_profiles = _master_supported_profiles()

    while True:
        cfg = get_config_snapshot()
        server_url = str(cfg.get("server_url") or "").strip().rstrip("/")
        token = str(cfg.get("server_token") or "").strip()
        enabled = bool(cfg.get("master_enabled"))
        if not enabled or not server_url or not token:
            registered_key = None
            reason = (
                "マスターサーバーURLと認証トークンを設定してください"
                if enabled and (not server_url or not token)
                else None
            )
            _master_update(
                started=True,
                enabled=enabled,
                registered=False,
                connected=False,
                serverUrl=server_url,
                workerId=str(cfg.get("worker_id") or ""),
                lastError=reason,
                currentJobId=None,
                currentJobType=None,
            )
            time.sleep(1.0)
            continue

        worker_id = get_worker_id(cfg)
        headers = _master_headers(token)
        info = _master_info(cfg)
        key = (server_url, token, worker_id)
        try:
            snapshot = job_snapshot()
            local_busy = bool(snapshot and snapshot.get("status") == "running")

            if registered_key != key or time.time() - last_register_at > 30.0:
                reg = requests.post(
                    f"{server_url}/api/worker/register",
                    headers=headers,
                    json={
                        "workerId": worker_id,
                        "name": get_worker_name(cfg),
                        "capabilities": ["crawl", "embed"],
                        "profiles": worker_profiles,
                        "info": info,
                    },
                    timeout=15,
                )
                if reg.status_code == 401:
                    _master_update(
                        started=True,
                        enabled=True,
                        registered=False,
                        connected=False,
                        serverUrl=server_url,
                        workerId=worker_id,
                        lastError="認証に失敗しました（WORKER_TOKEN不一致）",
                    )
                    time.sleep(5.0)
                    continue
                reg.raise_for_status()
                registered_key = key
                last_register_at = time.time()
                _master_update(
                    started=True,
                    enabled=True,
                    registered=True,
                    connected=True,
                    serverUrl=server_url,
                    workerId=worker_id,
                    lastError=None,
                )

            if local_busy:
                # ローカルGUIジョブ実行中はマスターの重いジョブを取りに行かず生存だけ通知
                hb_payload: dict[str, Any] = {
                    "workerId": worker_id,
                    "capabilities": [],
                    "profiles": worker_profiles,
                    "info": info,
                }
                hb = requests.post(
                    f"{server_url}/api/worker/heartbeat",
                    headers=headers,
                    json=hb_payload,
                    timeout=10,
                )
                if hb.status_code == 404:
                    registered_key = None
                    continue
                if hb.status_code == 401:
                    raise RuntimeError("認証に失敗しました（WORKER_TOKEN不一致）")
                hb.raise_for_status()
                _master_update(
                    enabled=True,
                    registered=True,
                    connected=True,
                    lastPollAt=_master_now(),
                    lastError=None,
                )
                time.sleep(1.5)
                continue

            poll = requests.post(
                f"{server_url}/api/worker/jobs/poll",
                headers=headers,
                json={
                    "workerId": worker_id,
                    "capabilities": ["crawl", "embed"],
                    "profiles": worker_profiles,
                    "info": info,
                    "waitSeconds": 8,
                },
                timeout=20,
            )
            if poll.status_code == 404:
                registered_key = None
                time.sleep(0.5)
                continue
            if poll.status_code == 401:
                _master_update(
                    enabled=True,
                    registered=True,
                    connected=False,
                    lastError="認証に失敗しました（WORKER_TOKEN不一致）",
                )
                time.sleep(5.0)
                continue
            poll.raise_for_status()
            data = poll.json() if poll.content else {}
            job = data.get("job")
            _master_update(
                enabled=True,
                registered=True,
                connected=True,
                lastPollAt=_master_now(),
                lastError=None,
            )
            if not job:
                continue
            snapshot = job_snapshot()
            if snapshot and snapshot.get("status") == "running":
                # ロングポーリング中にローカルジョブが始まった場合の競合を避ける
                requests.post(
                    f"{server_url}/api/worker/jobs/complete",
                    headers=headers,
                    json={
                        "workerId": worker_id,
                        "jobId": str(job.get("id") or ""),
                        "error": "ワーカーが別のローカルジョブを実行中のため受付できませんでした",
                    },
                    timeout=15,
                )
                continue
            _master_handle_job(
                job,
                cfg,
                server_url=server_url,
                headers=headers,
                worker_id=worker_id,
                worker_profiles=worker_profiles,
            )
        except Exception as exc:  # noqa: BLE001
            _master_update(
                started=True,
                enabled=True,
                connected=False,
                lastError=_master_error_text(exc),
            )
            time.sleep(2.0)


def start_master_loop() -> None:
    """マスターサーバー登録・ジョブポーリング用のバックグラウンドスレッドを開始する。"""
    global _master_thread
    with _master_thread_lock:
        if _master_thread is not None and _master_thread.is_alive():
            return
        _master_update(started=True)
        _master_thread = threading.Thread(
            target=_master_loop,
            daemon=True,
            name="yuki-master-worker",
        )
        _master_thread.start()


if __name__ == "__main__":
    start_master_loop()
    uvicorn.run(
        app,
        host=os.getenv("YUKI_WORKER_HOST", "127.0.0.1"),
        port=int(os.getenv("YUKI_WORKER_PORT", "8010")),
        log_level="info",
    )
