"""WD Tagger (SmilingWolf/wd-vit-tagger-v3) によるアニメ画像のタグ推定。

Danbooru の元タグ（英語・アンダースコア区切り）をそのまま取得する。
例: blue_eyes, silver_hair, school_uniform, holding_sword, hatsune_miku など。
ONNX Runtime (CPU) で動く。model-int8.onnx があれば優先して使う。
"""

from __future__ import annotations

import csv
import os
from pathlib import Path
from typing import Sequence

import numpy as np
from PIL import Image

DEFAULT_MODEL_REPO = "SmilingWolf/wd-vit-tagger-v3"
DEFAULT_MODEL_DIR = Path.home() / ".cache" / "yuki" / "wd-vit-tagger-v3"


class WdTagger:
    def __init__(
        self,
        model_dir: str | os.PathLike[str] | None = None,
        threshold: float | None = None,
    ):
        directory = (
            Path(model_dir)
            if model_dir
            else Path(os.getenv("YUKI_WD_TAGGER_DIR") or DEFAULT_MODEL_DIR)
        )
        self.threshold = (
            threshold
            if threshold is not None
            else float(os.getenv("YUKI_TAGGER_THRESHOLD", "0.35"))
        )
        self.max_tags = int(os.getenv("YUKI_TAGGER_MAX_TAGS", "64"))

        base_model_path = directory / "model.onnx"
        tags_path = directory / "selected_tags.csv"
        if not base_model_path.exists() or not tags_path.exists():
            self._download(directory, base_model_path, tags_path)

        import onnxruntime as ort

        options = ort.SessionOptions()
        options.intra_op_num_threads = int(os.getenv("YUKI_TAGGER_THREADS", "4"))
        options.inter_op_num_threads = 1
        options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

        explicit_model = os.getenv("YUKI_WD_TAGGER_MODEL")
        available_providers = ort.get_available_providers()
        device_setting = os.getenv("YUKI_TAGGER_DEVICE", "auto")
        prefer_cuda = (
            device_setting != "cpu" and "CUDAExecutionProvider" in available_providers
        )

        self.session = None
        self.provider = "cpu"
        model_path = base_model_path

        if prefer_cuda:
            cuda_candidate = directory / (explicit_model or "model.onnx")
            if not cuda_candidate.exists():
                cuda_candidate = base_model_path
            try:
                self.session = ort.InferenceSession(
                    str(cuda_candidate),
                    sess_options=options,
                    providers=["CUDAExecutionProvider", "CPUExecutionProvider"],
                )
                self.provider = "cuda"
                model_path = cuda_candidate
                print(
                    f"WD Tagger: CUDAExecutionProvider で実行します ({model_path.name})",
                    flush=True,
                )
            except Exception as exc:  # noqa: BLE001
                print(
                    f"[warn] CUDA実行に失敗したためCPUにフォールバックします: {exc}",
                    flush=True,
                )

        if self.session is None:
            quantized_path = directory / "model-int8.onnx"
            if (
                not explicit_model
                and not quantized_path.exists()
                and os.getenv("YUKI_WD_TAGGER_QUANTIZE", "1") != "0"
            ):
                try:
                    print("WD Tagger: INT8量子化モデルを生成中...", flush=True)
                    from onnxruntime.quantization import QuantType, quantize_dynamic

                    quantize_dynamic(
                        str(base_model_path), str(quantized_path), weight_type=QuantType.QUInt8
                    )
                except Exception as exc:  # noqa: BLE001
                    print(
                        f"[warn] INT8量子化に失敗したため通常モデルを使います: {exc}",
                        flush=True,
                    )
                    if quantized_path.exists():
                        quantized_path.unlink()

            if explicit_model:
                model_name = explicit_model
            elif quantized_path.exists():
                model_name = "model-int8.onnx"
            else:
                model_name = "model.onnx"
            model_path = directory / model_name
            if not model_path.exists():
                model_path = base_model_path
            self.session = ort.InferenceSession(
                str(model_path), sess_options=options, providers=["CPUExecutionProvider"]
            )
            self.provider = "cpu"

        self.input_name = self.session.get_inputs()[0].name
        self.output_name = self.session.get_outputs()[0].name
        shape = self.session.get_inputs()[0].shape
        size_candidates = [value for value in shape[1:3] if isinstance(value, int)]
        self.target_size = int(size_candidates[0]) if size_candidates else 448

        self.names: list[str] = []
        self.categories: list[int] = []
        with tags_path.open("r", encoding="utf-8", newline="") as handle:
            reader = csv.DictReader(handle)
            for row in reader:
                self.names.append(row["name"])
                self.categories.append(int(row["category"]))
        # category: 0=general, 4=character, 9=rating。評価タグ以外の元タグをすべて残す
        self.tag_indexes = [
            index for index, category in enumerate(self.categories) if category in (0, 4)
        ]

    @staticmethod
    def _download(directory: Path, model_path: Path, tags_path: Path) -> None:
        from huggingface_hub import hf_hub_download

        repo_id = os.getenv("YUKI_WD_TAGGER_REPO", DEFAULT_MODEL_REPO)
        directory.mkdir(parents=True, exist_ok=True)
        targets = [("model.onnx", model_path), ("selected_tags.csv", tags_path)]
        for filename, destination in targets:
            if destination.exists():
                continue
            downloaded = hf_hub_download(repo_id=repo_id, filename=filename)
            if not destination.exists():
                import shutil

                shutil.copyfile(downloaded, destination)

    def prepare_images(self, images: Sequence[Image.Image]) -> np.ndarray:
        arrays: list[np.ndarray] = []
        for source in images:
            image = source.convert("RGBA")
            canvas = Image.new("RGBA", image.size, (255, 255, 255))
            canvas.alpha_composite(image)
            rgb = canvas.convert("RGB")
            width, height = rgb.size
            max_dim = max(width, height)
            padded = Image.new("RGB", (max_dim, max_dim), (255, 255, 255))
            padded.paste(rgb, ((max_dim - width) // 2, (max_dim - height) // 2))
            if max_dim != self.target_size:
                padded = padded.resize((self.target_size, self.target_size), Image.BICUBIC)
            # WD Tagger は BGR 入力
            array = np.asarray(padded, dtype=np.float32)[:, :, ::-1]
            arrays.append(array)
        return np.stack(arrays, axis=0)

    def predict_probabilities(self, images: Sequence[Image.Image]) -> np.ndarray:
        if not images:
            return np.zeros((0, len(self.names)), dtype=np.float32)
        batch = self.prepare_images(images)
        output = self.session.run([self.output_name], {self.input_name: batch})[0]
        probabilities = np.asarray(output, dtype=np.float32)
        if probabilities.size and (probabilities.max() > 1.0 or probabilities.min() < 0.0):
            probabilities = 1.0 / (1.0 + np.exp(-probabilities))
        return probabilities

    def predict_tags(self, images: Sequence[Image.Image]) -> list[list[tuple[str, float]]]:
        """各画像について、しきい値以上の元タグを信頼度降順で返す。"""
        probabilities = self.predict_probabilities(images)
        results: list[list[tuple[str, float]]] = []
        for row in probabilities:
            selected: list[tuple[str, float]] = []
            for index in self.tag_indexes:
                value = float(row[index])
                if value >= self.threshold:
                    selected.append((self.names[index], value))
            selected.sort(key=lambda item: item[1], reverse=True)
            results.append(selected[: self.max_tags])
        return results


def format_auto_tags(
    tag_scores: Sequence[tuple[str, float]],
    existing_tags: set[str] | None = None,
    limit: int = 64,
) -> list[str]:
    """推定タグ（元の英語タグ）をそのまま文字列配列に整形する。"""
    result: list[str] = []
    seen = set(existing_tags or set())
    for tag, _score in tag_scores:
        if tag in seen:
            continue
        seen.add(tag)
        result.append(tag)
        if len(result) >= limit:
            break
    return result
