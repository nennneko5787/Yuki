"""ローカル埋め込みモデルの読み込みと推論（複数プロファイル対応）。

プロファイルは ``model_profiles.py`` で定義する。

- ``fast``     : CLIP ViT-B/32 画像 + 多言語テキスト (512次元)
- ``balanced`` : SigLIP2 Base 224（画像・テキスト同一マルチモーダルモデル, 768次元）
- ``quality``  : SigLIP2 SO400M 384（同, 1152次元）

画像と文章は同じプロファイルの空間に埋め込む。異なるプロファイルの
ベクトル同士は次元・意味空間が異なるため直接比較できない。
"""

from __future__ import annotations

import os
import threading
from typing import Any, Sequence

import numpy as np
from PIL import Image

from .model_profiles import (
    DEFAULT_MODEL_PROFILE,
    ModelProfile,
    get_profile,
    resolve_profile_id,
)

DEFAULT_PROFILE = get_profile(os.getenv("YUKI_MODEL_PROFILE") or DEFAULT_MODEL_PROFILE)
# 旧コードとの互換用エイリアス（既定プロファイルのHFモデル名）
IMAGE_MODEL = DEFAULT_PROFILE.image_model
TEXT_MODEL = DEFAULT_PROFILE.text_model

_lock = threading.RLock()
_clip_image_models: dict[tuple[str, str], Any] = {}
_clip_text_models: dict[tuple[str, str], Any] = {}
_siglip_runtimes: dict[tuple[str, str], dict[str, Any]] = {}
# 検索サービスは文章埋め込みしかしないため、SigLIP2 はテキスト塔だけを読み込める。
_siglip_text_runtimes: dict[tuple[str, str], dict[str, Any]] = {}


def resolve_device() -> str:
    """CUDAが使える環境では自動でGPUを使う（CPU環境では従来どおりCPU）。"""
    explicit = os.getenv("YUKI_DEVICE")
    if explicit:
        return explicit
    try:
        import torch

        if torch.cuda.is_available():
            return "cuda"
    except Exception:  # noqa: BLE001
        pass
    return "cpu"


def _require_clip(profile: ModelProfile) -> None:
    if profile.backend != "clip":
        raise ValueError(f"プロファイル {profile.id} は CLIP バックエンドではありません")


def _require_siglip(profile: ModelProfile) -> None:
    if profile.backend != "siglip2":
        raise ValueError(f"プロファイル {profile.id} は SigLIP2 バックエンドではありません")


def _get_clip_image_model(profile: ModelProfile):
    _require_clip(profile)
    device = resolve_device()
    key = (profile.image_model, device)
    model = _clip_image_models.get(key)
    if model is None:
        with _lock:
            model = _clip_image_models.get(key)
            if model is None:
                from sentence_transformers import SentenceTransformer

                model = SentenceTransformer(profile.image_model, device=device)
                _clip_image_models[key] = model
    return model


def _get_clip_text_model(profile: ModelProfile):
    _require_clip(profile)
    device = resolve_device()
    key = (profile.text_model, device)
    model = _clip_text_models.get(key)
    if model is None:
        with _lock:
            model = _clip_text_models.get(key)
            if model is None:
                from sentence_transformers import SentenceTransformer

                model = SentenceTransformer(profile.text_model, device=device)
                _clip_text_models[key] = model
    return model


def _get_siglip_runtime(profile: ModelProfile) -> dict[str, Any]:
    _require_siglip(profile)
    device = resolve_device()
    key = (profile.image_model, device)
    runtime = _siglip_runtimes.get(key)
    if runtime is None:
        with _lock:
            runtime = _siglip_runtimes.get(key)
            if runtime is None:
                from transformers import AutoModel, AutoProcessor

                model = AutoModel.from_pretrained(profile.image_model)
                processor = AutoProcessor.from_pretrained(profile.image_model)
                model.to(device)
                model.eval()
                runtime = {"model": model, "processor": processor, "device": device}
                _siglip_runtimes[key] = runtime
    return runtime


def _get_siglip_text_runtime(profile: ModelProfile) -> dict[str, Any]:
    """文章埋め込み用の SigLIP2 実行環境。

    画像埋め込みが必要ない検索サービスではテキスト塔のみを読み込み、
    ビジョン塔の重みをメモリに載せない（貧弱な検索サーバー向けの省メモリ化）。
    すでに同じモデルのフル実行環境が読み込まれている場合はそれを再利用する。
    """
    _require_siglip(profile)
    device = resolve_device()
    key = (profile.text_model, device)
    runtime = _siglip_text_runtimes.get(key)
    if runtime is not None:
        return runtime
    full_key = (profile.image_model, device)
    full_runtime = _siglip_runtimes.get(full_key)
    if full_runtime is not None:
        runtime = {**full_runtime, "text_only": False}
        _siglip_text_runtimes[key] = runtime
        return runtime
    with _lock:
        runtime = _siglip_text_runtimes.get(key)
        if runtime is not None:
            return runtime
        full_runtime = _siglip_runtimes.get(full_key)
        if full_runtime is not None:
            runtime = {**full_runtime, "text_only": False}
        else:
            import transformers
            from transformers import AutoConfig, AutoProcessor

            config = AutoConfig.from_pretrained(profile.text_model)
            model_type = str(getattr(config, "model_type", ""))
            class_name = (
                "Siglip2TextModel" if "siglip2" in model_type else "SiglipTextModel"
            )
            text_cls = getattr(transformers, class_name, None)
            if text_cls is None:
                raise RuntimeError(
                    f"テキスト塔クラス {class_name} が見つかりません"
                    f"（transformers {transformers.__version__}）"
                )
            model = text_cls.from_pretrained(profile.text_model)
            processor = AutoProcessor.from_pretrained(profile.text_model)
            model.to(device)
            model.eval()
            runtime = {
                "model": model,
                "processor": processor,
                "device": device,
                "text_only": True,
            }
        _siglip_text_runtimes[key] = runtime
    return runtime


def _extract_pooled(features: Any) -> Any:
    """transformers の戻り値（Tensor / ModelOutput）から埋め込みを取得する。"""
    if isinstance(features, (tuple, list)) and features:
        features = features[0]
    pooled = getattr(features, "pooler_output", None)
    if pooled is None:
        pooled = getattr(features, "last_hidden_state", None)
        if pooled is not None and pooled.ndim == 3:
            pooled = pooled[:, 0]
    if pooled is None:
        if hasattr(features, "ndim"):
            pooled = features
        else:
            raise RuntimeError("SigLIP2 の埋め込みを取得できませんでした")
    return pooled


def _normalize_numpy(vectors: Any, expected_dim: int, model_name: str) -> np.ndarray:
    array = np.asarray(vectors, dtype=np.float32)
    if array.ndim == 1:
        array = array.reshape(1, -1)
    if array.size == 0:
        return np.zeros((0, expected_dim), dtype=np.float32)
    if array.shape[1] != expected_dim:
        raise RuntimeError(
            f"埋め込みモデル {model_name} の次元がプロファイルと一致しません"
            f"（実際 {array.shape[1]} / 期待 {expected_dim}）。"
            "モデル設定を確認するか、モデルを変更した場合は再インデックスしてください。"
        )
    norms = np.linalg.norm(array, axis=1, keepdims=True)
    norms = np.where(norms > 0, norms, 1.0)
    return (array / norms).astype(np.float32)


def _siglip_text_embeddings(profile: ModelProfile, texts: list[str]) -> np.ndarray:
    import torch

    runtime = _get_siglip_text_runtime(profile)
    model = runtime["model"]
    processor = runtime["processor"]
    device = runtime["device"]
    processed = processor(
        text=texts,
        padding="max_length",
        truncation=True,
        max_length=64,
        return_tensors="pt",
    )
    processed = {
        key: value.to(device) if hasattr(value, "to") else value
        for key, value in processed.items()
    }
    with torch.no_grad():
        if runtime.get("text_only"):
            features = model(**processed)
        else:
            features = model.get_text_features(**processed)
        pooled = _extract_pooled(features)
        if hasattr(pooled, "float"):
            pooled = torch.nn.functional.normalize(pooled.float(), dim=-1)
            vectors = pooled.detach().cpu().numpy()
        else:
            vectors = np.asarray(pooled)
    return _normalize_numpy(vectors, profile.dimension, profile.text_model)


def _siglip_image_embeddings(profile: ModelProfile, images: Sequence[Image.Image]) -> np.ndarray:
    import torch

    runtime = _get_siglip_runtime(profile)
    model = runtime["model"]
    processor = runtime["processor"]
    device = runtime["device"]
    batch_size = 4 if profile.dimension >= 1024 else 8
    chunks: list[np.ndarray] = []
    for start in range(0, len(images), batch_size):
        batch = list(images[start : start + batch_size])
        processed = processor(images=batch, return_tensors="pt")
        processed = {
            key: value.to(device) if hasattr(value, "to") else value
            for key, value in processed.items()
        }
        with torch.no_grad():
            features = model.get_image_features(**processed)
            pooled = _extract_pooled(features)
            if hasattr(pooled, "float"):
                pooled = torch.nn.functional.normalize(pooled.float(), dim=-1)
                vectors = pooled.detach().cpu().numpy()
            else:
                vectors = np.asarray(pooled)
        chunks.append(_normalize_numpy(vectors, profile.dimension, profile.image_model))
    if not chunks:
        return np.zeros((0, profile.dimension), dtype=np.float32)
    return np.concatenate(chunks, axis=0)


def embed_images(images: Sequence[Image.Image], profile_id: str | None = None) -> np.ndarray:
    """PIL画像のリストを正規化済み Float32 ベクトル配列に変換する。"""
    profile = get_profile(profile_id)
    if not images:
        return np.zeros((0, profile.dimension), dtype=np.float32)
    if profile.backend == "clip":
        model = _get_clip_image_model(profile)
        vectors = model.encode(
            list(images),
            batch_size=8,
            convert_to_numpy=True,
            normalize_embeddings=True,
            show_progress_bar=False,
        )
        return _normalize_numpy(vectors, profile.dimension, profile.image_model)
    if profile.backend == "siglip2":
        return _siglip_image_embeddings(profile, images)
    raise ValueError(f"未対応の埋め込みバックエンドです: {profile.backend}")


def embed_texts(texts: Sequence[str], profile_id: str | None = None) -> np.ndarray:
    """文章のリストを正規化済み Float32 ベクトル配列に変換する。"""
    profile = get_profile(profile_id)
    cleaned = [text for text in texts if text and text.strip()]
    if not cleaned:
        return np.zeros((0, profile.dimension), dtype=np.float32)
    if profile.backend == "clip":
        model = _get_clip_text_model(profile)
        vectors = model.encode(
            list(cleaned),
            batch_size=8,
            convert_to_numpy=True,
            normalize_embeddings=True,
            show_progress_bar=False,
        )
        return _normalize_numpy(vectors, profile.dimension, profile.text_model)
    if profile.backend == "siglip2":
        return _siglip_text_embeddings(profile, cleaned)
    raise ValueError(f"未対応の埋め込みバックエンドです: {profile.backend}")


def ensure_text_model(profile_id: str | None = None) -> ModelProfile:
    """テキストモデルを事前読み込みする（起動時用）。"""
    profile = get_profile(profile_id)
    if profile.backend == "clip":
        _get_clip_text_model(profile)
    else:
        _get_siglip_text_runtime(profile)
    return profile


def ensure_image_model(profile_id: str | None = None) -> ModelProfile:
    """画像モデルを事前読み込みする。"""
    profile = get_profile(profile_id)
    if profile.backend == "clip":
        _get_clip_image_model(profile)
    else:
        _get_siglip_runtime(profile)
    return profile


# 旧APIとの互換（既定プロファイル）
def get_image_model(profile_id: str | None = None):
    profile = get_profile(profile_id)
    if profile.backend == "clip":
        return _get_clip_image_model(profile)
    return _get_siglip_runtime(profile)


def get_text_model(profile_id: str | None = None):
    profile = get_profile(profile_id)
    if profile.backend == "clip":
        return _get_clip_text_model(profile)
    return _get_siglip_text_runtime(profile)


def clear_models() -> None:
    """読み込み済みモデルをメモリから解放する（WD Tagger 読み込み前など）。"""
    import gc

    with _lock:
        _clip_image_models.clear()
        _clip_text_models.clear()
        _siglip_runtimes.clear()
        _siglip_text_runtimes.clear()
    gc.collect()


def loaded_profile_ids() -> list[str]:
    """現在メモリに読み込まれているプロファイルIDの一覧（状態表示用）。"""
    from .model_profiles import list_profiles

    loaded: list[str] = []
    for profile in list_profiles():
        if profile.backend == "clip":
            image_loaded = any(key[0] == profile.image_model for key in _clip_image_models)
            text_loaded = any(key[0] == profile.text_model for key in _clip_text_models)
            if image_loaded or text_loaded:
                loaded.append(profile.id)
        else:
            image_loaded = any(key[0] == profile.image_model for key in _siglip_runtimes)
            text_loaded = any(key[0] == profile.text_model for key in _siglip_text_runtimes)
            if image_loaded or text_loaded:
                loaded.append(profile.id)
    return loaded


__all__ = [
    "DEFAULT_PROFILE",
    "IMAGE_MODEL",
    "TEXT_MODEL",
    "clear_models",
    "embed_images",
    "embed_texts",
    "ensure_image_model",
    "ensure_text_model",
    "get_image_model",
    "get_text_model",
    "loaded_profile_ids",
    "resolve_device",
    "resolve_profile_id",
]
