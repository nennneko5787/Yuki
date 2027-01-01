# -*- mode: python ; coding: utf-8 -*-
import sys

from PyInstaller.utils.hooks import collect_all

datas = [("worker_ui.html", "indexer")] if __import__("os").path.exists("worker_ui.html") else []
binaries = []
hiddenimports = [
    "uvicorn.logging",
    "uvicorn.loops",
    "uvicorn.loops.auto",
    "uvicorn.protocols",
    "uvicorn.protocols.http",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.websockets",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.lifespan",
    "uvicorn.lifespan.on",
    "fastapi",
    "starlette",
    "pydantic",
]

for package in (
    "sentence_transformers",
    "transformers",
    "onnxruntime",
    "onnx",
    "tokenizers",
    "safetensors",
    "huggingface_hub",
    "requests",
    "PIL",
):
    try:
        package_datas, package_binaries, package_hidden = collect_all(package)
        datas += package_datas
        binaries += package_binaries
        hiddenimports += package_hidden
    except Exception as exc:  # noqa: BLE001
        print(f"[spec] collect_all skipped for {package}: {exc}")

a = Analysis(
    ["worker_entry.py"],
    pathex=["."],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "tkinter",
        "matplotlib",
        "IPython",
        "jupyter",
        "notebook",
        "pytest",
        "torchvision",
        "torchaudio",
        "PySide6.QtWebEngineCore",
        "PySide6.QtWebEngineWidgets",
        "PySide6.QtMultimedia",
        "PySide6.Qt3DCore",
    ],
    noarchive=False,
    optimize=0,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="YukiWorker",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="YukiWorker",
)

if sys.platform == "darwin":
    app = BUNDLE(
        coll,
        name="YukiWorker.app",
        icon=None,
        bundle_identifier="dev.yuki.worker",
        info_plist={
            "NSHighResolutionCapable": True,
            "CFBundleDisplayName": "Yuki Worker",
            "LSApplicationCategoryType": "public.app-category.utilities",
        },
    )
