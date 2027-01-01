"""ローカル埋め込みサービス（文章 → 各モデルプロファイルの埋め込み）。

Next.js から 127.0.0.1:8001 にだけ公開する想定。外部サービスは使わない。
起動: cd indexer && uv run python -m indexer.service

環境変数:
- YUKI_MODEL_PROFILE: 既定プロファイル（fast / balanced / quality、既定 fast）
- YUKI_EMBED_PRELOAD=0: 起動時の既定テキストモデル事前読み込みを無効化
"""

from __future__ import annotations

import os
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

from .embeddings import (
    embed_texts,
    ensure_text_model,
    loaded_profile_ids,
)
from .model_profiles import (
    DEFAULT_MODEL_PROFILE,
    get_profile,
    list_profiles,
    profile_payload,
    resolve_profile_id,
)


class EmbedRequest(BaseModel):
    texts: list[str]
    # プロファイルID（fast / balanced / quality）。旧クライアントは未指定で既定へ。
    profile: str | None = None
    # 旧フィールド名互換（model にプロファイルIDが入る場合）
    model: str | None = None


class EmbedResponse(BaseModel):
    embeddings: list[list[float]]
    model: str
    hfModel: str
    dimension: int


@asynccontextmanager
async def lifespan(_app: FastAPI):
    default_id = resolve_profile_id(os.getenv("YUKI_MODEL_PROFILE")) or DEFAULT_MODEL_PROFILE
    if os.getenv("YUKI_EMBED_PRELOAD", "1") != "0":
        profile = get_profile(default_id)
        print(
            f"テキスト埋め込みモデルを読み込み中: {profile.id} ({profile.text_model}) "
            "(初回はダウンロードあり)",
            flush=True,
        )
        ensure_text_model(profile.id)
    print("埋め込みサービスの準備完了", flush=True)
    yield


app = FastAPI(title="Yuki Embedding Service", lifespan=lifespan)


@app.get("/health")
def health() -> dict[str, Any]:
    default_id = resolve_profile_id(os.getenv("YUKI_MODEL_PROFILE")) or DEFAULT_MODEL_PROFILE
    loaded = loaded_profile_ids()
    profiles = profile_payload()
    for item in profiles:
        item["loaded"] = item["id"] in loaded
    return {
        "ok": True,
        "model": default_id,
        "profile": default_id,
        "profiles": profiles,
        "loaded": loaded,
    }


@app.post("/embed", response_model=EmbedResponse)
def embed(request: EmbedRequest) -> EmbedResponse:
    raw_profile = request.profile or request.model
    if raw_profile:
        profile_id = resolve_profile_id(raw_profile)
        if profile_id is None:
            raise HTTPException(status_code=400, detail=f"不明な埋め込みモデルです: {raw_profile}")
    else:
        profile_id = resolve_profile_id(os.getenv("YUKI_MODEL_PROFILE")) or DEFAULT_MODEL_PROFILE
    profile = get_profile(profile_id)

    texts = [text.strip() for text in request.texts if text and text.strip()][:16]
    if not texts:
        return EmbedResponse(
            embeddings=[],
            model=profile.id,
            hfModel=profile.text_model,
            dimension=profile.dimension,
        )
    try:
        vectors = embed_texts(texts, profile.id)
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    return EmbedResponse(
        embeddings=vectors.tolist(),
        model=profile.id,
        hfModel=profile.text_model,
        dimension=profile.dimension,
    )


@app.get("/profiles")
def profiles() -> dict[str, Any]:
    return {
        "default": resolve_profile_id(os.getenv("YUKI_MODEL_PROFILE")) or DEFAULT_MODEL_PROFILE,
        "loaded": loaded_profile_ids(),
        "profiles": [
            {**item, "loaded": item["id"] in loaded_profile_ids()} for item in profile_payload()
        ],
    }


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        app,
        host=os.getenv("YUKI_EMBED_HOST", "127.0.0.1"),
        port=int(os.getenv("YUKI_EMBED_PORT", "8001")),
        log_level="info",
    )
