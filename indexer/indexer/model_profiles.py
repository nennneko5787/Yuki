"""埋め込みモデルのプロファイル定義（高速〜高品質）。

ワーカー（画像埋め込み）と検索サービス（文章埋め込み）で同じ ID を使う。
サーバー側（Next.js）の ``src/lib/models.ts`` と内容を揃えている。

新しいプロファイルを追加する場合は、ここ・``src/lib/models.ts``・README を更新する。
"""

from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class ModelProfile:
    id: str
    label: str
    description: str
    backend: str  # "clip" | "siglip2"
    image_model: str
    text_model: str
    dimension: int
    # 検索スコアの倍率。複数モデルの類似度を統合するときの「モデルの重み」と、
    # 意味類似度に掛ける倍率の両方に使う（高品質モデルほど大きい）。
    score_multiplier: float
    aliases: tuple[str, ...] = ()
    recommended: str = "cpu"


def _fast_profile() -> ModelProfile:
    # 既存の環境変数（YUKI_IMAGE_MODEL / YUKI_TEXT_MODEL）は fast プロファイルの
    # モデル名上書きとして引き続き利用できる。
    image_model = os.getenv("YUKI_IMAGE_MODEL", "clip-ViT-B-32")
    text_model = os.getenv("YUKI_TEXT_MODEL", "clip-ViT-B-32-multilingual-v1")
    aliases = tuple(
        dict.fromkeys(
            [
                "fast",
                "clip-ViT-B-32",
                "sentence-transformers/clip-ViT-B-32",
                "clip-ViT-B-32-multilingual-v1",
                image_model,
                text_model,
            ]
        )
    )
    return ModelProfile(
        id="fast",
        label="高速（CLIP ViT-B/32）",
        description="軽量・CPU向けの既定モデル。512次元、初回ダウンロード約0.6GB。",
        backend="clip",
        image_model=image_model,
        text_model=text_model,
        dimension=512,
        score_multiplier=1.0,
        aliases=aliases,
        recommended="cpu",
    )


PROFILES: tuple[ModelProfile, ...] = (
    _fast_profile(),
    ModelProfile(
        id="balanced",
        label="高品質（SigLIP2 Base 224）",
        description="多言語（日本語対応）の SigLIP2 Base。768次元、約1.5GB。CPUでも利用可、GPU推奨。",
        backend="siglip2",
        image_model="google/siglip2-base-patch16-224",
        text_model="google/siglip2-base-patch16-224",
        dimension=768,
        score_multiplier=1.06,
        aliases=(
            "balanced",
            "google/siglip2-base-patch16-224",
            "siglip2-base",
        ),
        recommended="gpu",
    ),
    ModelProfile(
        id="quality",
        label="最高品質（SigLIP2 SO400M 384）",
        description="高解像度・大容量の SigLIP2 SO400M。1152次元、約4.5GB。GPU強く推奨（CPUでは低速）。",
        backend="siglip2",
        image_model="google/siglip2-so400m-patch14-384",
        text_model="google/siglip2-so400m-patch14-384",
        dimension=1152,
        score_multiplier=1.12,
        aliases=(
            "quality",
            "high",
            "google/siglip2-so400m-patch14-384",
            "siglip2-so400m",
        ),
        recommended="gpu",
    ),
)

PROFILE_BY_ID: dict[str, ModelProfile] = {profile.id: profile for profile in PROFILES}

DEFAULT_MODEL_PROFILE = "fast"


def list_profiles() -> tuple[ModelProfile, ...]:
    return PROFILES


def get_profile(profile_id: str | None = None) -> ModelProfile:
    """ID（別名含む）からプロファイルを返す。未指定は環境変数または fast。"""
    value = (profile_id or os.getenv("YUKI_MODEL_PROFILE") or DEFAULT_MODEL_PROFILE).strip()
    resolved = resolve_profile_id(value)
    if resolved is None:
        raise ValueError(f"不明な埋め込みモデルです: {value}")
    return PROFILE_BY_ID[resolved]


def resolve_profile_id(value: str | None) -> str | None:
    if value is None:
        return None
    key = value.strip()
    if not key:
        return None
    if key in PROFILE_BY_ID:
        return key
    lowered = key.lower()
    for profile in PROFILES:
        if lowered == profile.id.lower():
            return profile.id
        for alias in profile.aliases:
            if lowered == alias.lower():
                return profile.id
    # sentence-transformers/... 形式の HF リポジトリ名も許容する
    leaf = key.rstrip("/").split("/")[-1].lower()
    for profile in PROFILES:
        for alias in profile.aliases:
            if leaf == alias.rstrip("/").split("/")[-1].lower():
                return profile.id
    return None


def profile_payload() -> list[dict[str, object]]:
    """GUI/API/JSON 用のプロファイル一覧（スコア倍率を含む）。"""
    return [
        {
            "id": profile.id,
            "label": profile.label,
            "description": profile.description,
            "backend": profile.backend,
            "imageModel": profile.image_model,
            "textModel": profile.text_model,
            "dimension": profile.dimension,
            "scoreMultiplier": profile.score_multiplier,
            "recommended": profile.recommended,
        }
        for profile in PROFILES
    ]
