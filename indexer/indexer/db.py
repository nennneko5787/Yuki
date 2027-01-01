"""SQLite への作品メタデータ＋埋め込みベクトル保存。"""

from __future__ import annotations

import json
import os
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

import numpy as np

from .model_profiles import DEFAULT_MODEL_PROFILE, resolve_profile_id


def is_frozen() -> bool:
    return bool(getattr(sys, "frozen", False))


def get_project_root() -> Path:
    # indexer/indexer/db.py -> parents[2] がプロジェクトルート (Yuki/)
    return Path(__file__).resolve().parents[2]


def get_data_dir() -> Path:
    """データ置き場。配布アプリ（frozen）ではOSのユーザーデータディレクトリを使う。"""
    override = os.getenv("YUKI_DATA_DIR")
    if override:
        return Path(override).expanduser()
    if is_frozen():
        if sys.platform.startswith("win"):
            base = Path(os.getenv("APPDATA") or (Path.home() / "AppData" / "Roaming"))
            return base / "Yuki"
        if sys.platform == "darwin":
            return Path.home() / "Library" / "Application Support" / "Yuki"
        base = Path(os.getenv("XDG_DATA_HOME") or (Path.home() / ".local" / "share"))
        return base / "yuki"
    return get_project_root()


def get_default_db_path() -> Path:
    return get_data_dir() / "data" / "yuki.db"


DEFAULT_DB_PATH = get_default_db_path()


def get_db_path() -> Path:
    override = os.getenv("YUKI_DB_PATH")
    return Path(override).expanduser() if override else get_default_db_path()


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


SCHEMA = """
CREATE TABLE IF NOT EXISTS works (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  source_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  author_name TEXT NOT NULL DEFAULT '',
  author_id TEXT,
  author_handle TEXT,
  page_url TEXT NOT NULL,
  thumb_url TEXT NOT NULL,
  full_url TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  auto_tags TEXT,
  width INTEGER,
  height INTEGER,
  page_count INTEGER,
  media_type TEXT,
  is_ai_generated INTEGER NOT NULL DEFAULT 0,
  is_r18 INTEGER NOT NULL DEFAULT 0,
  created_at TEXT,
  crawled_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  embedding BLOB NOT NULL,
  embedding_dim INTEGER NOT NULL,
  embed_model TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_works_created_at ON works(created_at);
CREATE INDEX IF NOT EXISTS idx_works_source ON works(source);

-- 作品×埋め込みモデルプロファイルごとのベクトル。
-- works.embedding / embed_model は旧クライアント互換のため最初の埋め込みを残す。
CREATE TABLE IF NOT EXISTS work_embeddings (
  work_id TEXT NOT NULL,
  model TEXT NOT NULL,
  embedding BLOB NOT NULL,
  embedding_dim INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (work_id, model)
);
CREATE INDEX IF NOT EXISTS idx_work_embeddings_model ON work_embeddings(model);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
"""


def connect() -> sqlite3.Connection:
    path = get_db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    return conn


def init_db(conn: sqlite3.Connection) -> None:
    conn.executescript(SCHEMA)
    # 既存DB向けマイグレーション
    columns = {row["name"] for row in conn.execute("PRAGMA table_info(works)").fetchall()}
    if "auto_tags" not in columns:
        conn.execute("ALTER TABLE works ADD COLUMN auto_tags TEXT")
    if "is_r18" not in columns:
        conn.execute("ALTER TABLE works ADD COLUMN is_r18 INTEGER NOT NULL DEFAULT 0")
    _backfill_work_embeddings(conn)
    conn.commit()


def _normalize_model_id(value: Any) -> str:
    text = str(value or "").strip()
    if not text:
        return DEFAULT_MODEL_PROFILE
    return resolve_profile_id(text) or text


def _backfill_work_embeddings(conn: sqlite3.Connection) -> None:
    """旧スキーマの works.embedding を work_embeddings テーブルへ移す。"""
    rows = conn.execute(
        """
        SELECT w.id, w.embedding, w.embedding_dim, w.embed_model, w.crawled_at, w.updated_at
        FROM works w
        WHERE w.embedding_dim > 0
          AND NOT EXISTS (
            SELECT 1 FROM work_embeddings e WHERE e.work_id = w.id
          )
        """
    ).fetchall()
    for row in rows:
        model = _normalize_model_id(row["embed_model"])
        conn.execute(
            """
            INSERT OR IGNORE INTO work_embeddings
              (work_id, model, embedding, embedding_dim, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                row["id"],
                model,
                row["embedding"],
                row["embedding_dim"],
                row["crawled_at"],
                row["updated_at"],
            ),
        )


def existing_ids(
    conn: sqlite3.Connection,
    ids: Iterable[str],
    model: str | None = None,
) -> set[str]:
    """既存IDを返す。

    model を指定した場合は、その埋め込みモデルで処理済みの作品だけを既存とみなす
    （別モデルでの再埋め込み・高品質モデルへの移行を可能にする）。
    """
    id_list = list(ids)
    found: set[str] = set()
    chunk_size = 400
    normalized_model = _normalize_model_id(model) if model else None
    for start in range(0, len(id_list), chunk_size):
        chunk = id_list[start : start + chunk_size]
        placeholders = ",".join("?" * len(chunk))
        if normalized_model is None:
            rows = conn.execute(
                f"SELECT id FROM works WHERE id IN ({placeholders})", chunk
            ).fetchall()
        else:
            rows = conn.execute(
                f"""
                SELECT DISTINCT w.id
                FROM works w
                JOIN work_embeddings e ON e.work_id = w.id
                WHERE e.model = ? AND w.id IN ({placeholders})
                """,
                [normalized_model, *chunk],
            ).fetchall()
        found.update(row["id"] for row in rows)
    return found


def insert_work(
    conn: sqlite3.Connection,
    work: dict[str, Any],
    embedding: np.ndarray,
    embed_model: str,
) -> None:
    """作品メタデータと埋め込みを保存する。

    作品が既存でも、別のモデルプロファイルの埋め込みは追加できる。
    """
    vector = np.asarray(embedding, dtype="<f4")
    timestamp = now_iso()
    model = _normalize_model_id(embed_model)
    payload = vector.tobytes()
    dimension = int(vector.shape[0])
    conn.execute(
        """
        INSERT INTO works (
          id, source, source_id, title, description, author_name, author_id,
          author_handle, page_url, thumb_url, full_url, tags, width, height,
          page_count, media_type, is_ai_generated, is_r18, created_at, crawled_at,
          updated_at, embedding, embedding_dim, embed_model
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO NOTHING
        """,
        (
            work["id"],
            work["source"],
            work["source_id"],
            work.get("title") or "",
            work.get("description") or "",
            work.get("author_name") or "",
            work.get("author_id"),
            work.get("author_handle"),
            work["page_url"],
            work["thumb_url"],
            work.get("full_url"),
            json.dumps(work.get("tags") or [], ensure_ascii=False),
            work.get("width"),
            work.get("height"),
            work.get("page_count"),
            work.get("media_type"),
            int(bool(work.get("is_ai_generated"))),
            int(bool(work.get("is_r18"))),
            work.get("created_at"),
            timestamp,
            timestamp,
            payload,
            dimension,
            model,
        ),
    )
    conn.execute(
        """
        INSERT INTO work_embeddings (
          work_id, model, embedding, embedding_dim, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(work_id, model) DO UPDATE SET
          embedding = excluded.embedding,
          embedding_dim = excluded.embedding_dim,
          updated_at = excluded.updated_at
        """,
        (work["id"], model, payload, dimension, timestamp, timestamp),
    )


def upsert_work_embedding(
    conn: sqlite3.Connection,
    work_id: str,
    embedding: np.ndarray,
    embed_model: str,
) -> None:
    """作品×モデルの埋め込みだけを追加・更新する（作品メタデータは変更しない）。"""
    vector = np.asarray(embedding, dtype="<f4")
    timestamp = now_iso()
    model = _normalize_model_id(embed_model)
    conn.execute(
        """
        INSERT INTO work_embeddings (
          work_id, model, embedding, embedding_dim, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(work_id, model) DO UPDATE SET
          embedding = excluded.embedding,
          embedding_dim = excluded.embedding_dim,
          updated_at = excluded.updated_at
        """,
        (
            work_id,
            model,
            vector.tobytes(),
            int(vector.shape[0]),
            timestamp,
            timestamp,
        ),
    )


def get_embedding(
    conn: sqlite3.Connection, work_id: str, model: str
) -> np.ndarray | None:
    """作品×モデルの埋め込みを取得する（旧スキーマのレガシー列にもフォールバック）。"""
    normalized = _normalize_model_id(model)
    row = conn.execute(
        "SELECT embedding, embedding_dim FROM work_embeddings WHERE work_id = ? AND model = ?",
        (work_id, normalized),
    ).fetchone()
    if row is None:
        legacy = conn.execute(
            "SELECT embedding, embedding_dim, embed_model FROM works WHERE id = ?",
            (work_id,),
        ).fetchone()
        if legacy is None or _normalize_model_id(legacy["embed_model"]) != normalized:
            return None
        row = legacy
    if not row["embedding"]:
        return None
    return np.frombuffer(row["embedding"], dtype="<f4").copy()


def set_meta(conn: sqlite3.Connection, key: str, value: str) -> None:
    conn.execute(
        "INSERT INTO meta(key, value) VALUES(?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (key, value),
    )
