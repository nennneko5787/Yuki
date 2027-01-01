"""Yuki Worker ネイティブデスクトップGUI (PySide6 / Qt)。

JavaScript/ブラウザを使わず、Qtウィジェットだけで完結するデスクトップアプリ。
起動: cd indexer && uv run python -m indexer.worker_desktop
パッケージ: PyInstaller (worker_entry.py + YukiWorker.spec)
"""

from __future__ import annotations

import html as html_lib
import sys
from typing import Any

from fastapi import HTTPException
from PySide6.QtCore import QSize, Qt, QTimer, QUrl
from PySide6.QtGui import QColor, QDesktopServices, QFont, QFontDatabase, QIcon, QPixmap
from PySide6.QtNetwork import QNetworkAccessManager, QNetworkReply, QNetworkRequest
from PySide6.QtWidgets import (
    QAbstractItemView,
    QApplication,
    QCheckBox,
    QComboBox,
    QDialog,
    QDialogButtonBox,
    QDoubleSpinBox,
    QFormLayout,
    QFrame,
    QGridLayout,
    QHBoxLayout,
    QHeaderView,
    QLabel,
    QLineEdit,
    QMainWindow,
    QMessageBox,
    QPlainTextEdit,
    QProgressBar,
    QPushButton,
    QScrollArea,
    QSizePolicy,
    QSpinBox,
    QTableWidget,
    QTableWidgetItem,
    QVBoxLayout,
    QWidget,
)

from . import worker_app as backend
from .db import get_db_path
from .model_profiles import profile_payload

APP_STYLE = """
QMainWindow, QWidget#Root {
  background-color: #070912;
  color: #e9edf8;
}
QScrollArea { background: transparent; border: none; }
QScrollArea > QWidget > QWidget { background: transparent; }
QFrame#Card {
  background-color: #0e1424;
  border: 1px solid #27324a;
  border-radius: 16px;
}
QLabel { color: #e9edf8; background: transparent; }
QLabel#Muted { color: #94a3b8; font-size: 11px; }
QLabel#Faint { color: #64748b; font-size: 10px; }
QLabel#SectionBadge {
  color: #ddd6fe; background-color: #171738; border: 1px solid #4c3d8f;
  border-radius: 9px; padding: 3px 9px; font-size: 10px; font-weight: 700;
}
QLabel#CardTitle { font-size: 15px; font-weight: 800; color: #f8fafc; }
QLabel#Pill {
  color: #cbd5e1; background-color: #111a2e; border: 1px solid #2b3954;
  border-radius: 12px; padding: 5px 11px; font-size: 11px;
}
QLabel#Logo {
  background: qlineargradient(x1:0, y1:0, x2:1, y2:1, stop:0 #38bdf8, stop:0.55 #8b5cf6, stop:1 #ec4899);
  color: white; border-radius: 10px; font-size: 19px; font-weight: 900; padding: 5px 9px;
}
QLabel#BrandTitle { font-size: 18px; font-weight: 900; color: #ffffff; }
QLabel#BrandSub { font-size: 9px; letter-spacing: 2px; color: #94a3b8; }
QLabel#StatLabel { color: #64748b; font-size: 10px; }
QLabel#StatValue { font-size: 19px; font-weight: 900; color: #f8fafc; }
QLineEdit, QPlainTextEdit, QComboBox, QSpinBox, QDoubleSpinBox {
  background-color: #090d1a; border: 1px solid #27324a; border-radius: 9px;
  padding: 7px 9px; color: #f8fafc; selection-background-color: #7c3aed;
  font-size: 12px;
}
QLineEdit:focus, QPlainTextEdit:focus, QComboBox:focus, QSpinBox:focus, QDoubleSpinBox:focus {
  border: 1px solid #8b5cf6;
}
QComboBox QAbstractItemView {
  background-color: #0d1324; color: #f1f5f9; border: 1px solid #27324a;
  selection-background-color: #3b2a6b;
}
QSpinBox::up-button, QSpinBox::down-button, QDoubleSpinBox::up-button, QDoubleSpinBox::down-button {
  width: 16px; border: none; background-color: #111a2e;
}
QPushButton {
  background-color: #182038; border: 1px solid #2d3a56; border-radius: 9px;
  padding: 8px 13px; color: #f1f5f9; font-weight: 600; font-size: 12px;
}
QPushButton:hover { background-color: #222d4d; border-color: #44557a; }
QPushButton:pressed { background-color: #131b30; }
QPushButton:disabled { color: #5b6b84; background-color: #101728; border-color: #1e2a40; }
QPushButton[kind="primary"] {
  background: qlineargradient(x1:0, y1:0, x2:1, y2:0, stop:0 #0ea5e9, stop:0.52 #8b5cf6, stop:1 #ec4899);
  border: none; color: white; font-weight: 800; padding: 10px 17px;
}
QPushButton[kind="primary"]:hover {
  background: qlineargradient(x1:0, y1:0, x2:1, y2:0, stop:0 #38bdf8, stop:0.52 #a78bfa, stop:1 #f472b6);
}
QPushButton[kind="primary"]:disabled { background: #2a3045; color: #7c8aa3; }
QPushButton[kind="danger"] { background-color: #3a1420; border-color: #7f3344; color: #fecdd3; }
QCheckBox { color: #cbd5e1; spacing: 7px; font-size: 12px; }
QCheckBox::indicator {
  width: 16px; height: 16px; border-radius: 4px; border: 1px solid #475569; background-color: #0a0f1d;
}
QCheckBox::indicator:checked { background-color: #8b5cf6; border-color: #a78bfa; }
QProgressBar {
  background-color: #1a2238; border: none; border-radius: 5px; height: 9px;
  text-align: center; color: transparent;
}
QProgressBar::chunk {
  border-radius: 5px;
  background: qlineargradient(x1:0, y1:0, x2:1, y2:0, stop:0 #38bdf8, stop:0.5 #8b5cf6, stop:1 #ec4899);
}
QTableWidget {
  background-color: #0a0f1d; border: 1px solid #27324a; border-radius: 10px;
  gridline-color: #1b2438; color: #e2e8f0; selection-background-color: #1e2a47;
  selection-color: #ffffff; font-size: 12px;
}
QHeaderView::section {
  background-color: #101729; color: #94a3b8; border: none;
  border-bottom: 1px solid #27324a; padding: 8px; font-size: 10px; font-weight: 700;
}
QTableWidget::item { padding: 6px; border-bottom: 1px solid #182136; }
QGroupBox {
  border: 1px solid #263049; border-radius: 12px; margin-top: 10px;
  padding-top: 10px; color: #cbd5e1;
}
QGroupBox::title { subcontrol-origin: margin; left: 10px; padding: 0 4px; }
QScrollBar:vertical { background: transparent; width: 10px; }
QScrollBar::handle:vertical { background: #334155; border-radius: 5px; min-height: 24px; }
QScrollBar::add-line:vertical, QScrollBar::sub-line:vertical { height: 0; }
QStatusBar { background-color: #0b1120; color: #94a3b8; font-size: 11px; }
"""

STATUS_LABEL = {
    "queued": "新規候補",
    "done": "取込済み",
    "failed": "失敗",
    "duplicate_existing": "重複（DB内）",
}
STATUS_COLOR = {
    "queued": "#7dd3fc",
    "done": "#86efac",
    "failed": "#fda4af",
    "duplicate_existing": "#cbd5e1",
}


def pick_app_font() -> QFont:
    families = set(QFontDatabase.families())
    for name in (
        "Noto Sans JP",
        "Noto Sans CJK JP",
        "Hiragino Sans",
        "Yu Gothic UI",
        "Meiryo",
        "Segoe UI",
        "DejaVu Sans",
    ):
        if name in families:
            return QFont(name, 10)
    return QFont()


def _label(text: str, object_name: str = "", word_wrap: bool = False) -> QLabel:
    label = QLabel(text)
    if object_name:
        label.setObjectName(object_name)
    if word_wrap:
        label.setWordWrap(True)
    return label


def _set_badge(label: QLabel, text: str, kind: str) -> None:
    styles = {
        "idle": "color:#cbd5e1;background-color:#1e293b;border:1px solid #3b4a61;",
        "running": "color:#bae6fd;background-color:#0c2a3f;border:1px solid #1e5a86;",
        "done": "color:#bbf7d0;background-color:#0d2e24;border:1px solid #1f6b52;",
        "error": "color:#fecdd3;background-color:#3b111d;border:1px solid #8a3347;",
        "canceled": "color:#e2e8f0;background-color:#2a3345;border:1px solid #55657e;",
    }
    label.setText(text)
    label.setStyleSheet(
        "QLabel { border-radius: 10px; padding: 3px 10px; font-size: 10px; font-weight: 800; "
        + styles.get(kind, styles["idle"])
        + " }"
    )


class AdvancedDialog(QDialog):
    def __init__(
        self,
        parent: QWidget,
        advanced: dict[str, Any],
        db_placeholder: str,
        export_placeholder: str,
    ) -> None:
        super().__init__(parent)
        self.setWindowTitle("詳細設定")
        self.setMinimumWidth(480)
        self.result_values: dict[str, Any] | None = None

        layout = QVBoxLayout(self)
        form = QFormLayout()
        form.setLabelAlignment(Qt.AlignLeft | Qt.AlignVCenter)

        self.db_input = QLineEdit(str(advanced.get("db_path") or ""))
        self.db_input.setPlaceholderText(f"既定: {db_placeholder}")
        self.export_input = QLineEdit(str(advanced.get("export_dir") or ""))
        self.export_input.setPlaceholderText(f"既定: {export_placeholder}")
        self.threshold_spin = QDoubleSpinBox()
        self.threshold_spin.setRange(0.05, 0.95)
        self.threshold_spin.setSingleStep(0.01)
        self.threshold_spin.setDecimals(2)
        self.threshold_spin.setValue(float(advanced.get("threshold") or 0.35))

        form.addRow("ローカルSQLite DB パス", self.db_input)
        form.addRow("JSONL出力先ディレクトリ", self.export_input)
        form.addRow("WD Tagger しきい値", self.threshold_spin)
        layout.addLayout(form)

        note = _label(
            "空欄の項目は既定の場所を使います。変更は「設定を保存」で反映されます。",
            "Faint",
            True,
        )
        layout.addWidget(note)

        buttons = QDialogButtonBox(QDialogButtonBox.Ok | QDialogButtonBox.Cancel)
        buttons.button(QDialogButtonBox.Ok).setText("保存")
        buttons.button(QDialogButtonBox.Cancel).setText("キャンセル")
        buttons.accepted.connect(self._accept)
        buttons.rejected.connect(self.reject)
        layout.addWidget(buttons)

    def _accept(self) -> None:
        self.result_values = {
            "db_path": self.db_input.text().strip(),
            "export_dir": self.export_input.text().strip(),
            "threshold": float(self.threshold_spin.value()),
        }
        self.accept()


class WorkerWindow(QMainWindow):
    def __init__(self) -> None:
        super().__init__()
        self.setWindowTitle("Yuki Worker — Pixiv クロールワーカー")
        self.resize(1280, 1020)
        self.setMinimumSize(1040, 720)

        self.network = QNetworkAccessManager(self)
        self.timer = QTimer(self)
        self.timer.setInterval(400)
        self.timer.timeout.connect(self._poll_job)

        self.advanced: dict[str, Any] = {
            "db_path": "",
            "export_dir": "",
            "threshold": 0.35,
        }
        self.row_items: dict[str, dict[str, Any]] = {}
        self.rendered_job_id: str | None = None
        self.last_log_text = ""
        self.last_status_poll_job_id: str | None = None
        self.last_job_status: str | None = None

        self._build_ui()
        backend.start_master_loop()
        self._load_config_into_form()
        self.refresh_status()
        self._poll_job()
        self.timer.start()

    # ------------------------------------------------------------------ UI
    def _build_ui(self) -> None:
        central = QWidget()
        central.setObjectName("Root")
        self.setCentralWidget(central)
        outer = QVBoxLayout(central)
        outer.setContentsMargins(0, 0, 0, 0)
        scroll = QScrollArea()
        scroll.setWidgetResizable(True)
        scroll.setFrameShape(QFrame.NoFrame)
        scroll.setHorizontalScrollBarPolicy(Qt.ScrollBarAlwaysOff)
        content = QWidget()
        content.setObjectName("Root")
        scroll.setWidget(content)
        outer.addWidget(scroll)
        root = QVBoxLayout(content)
        root.setContentsMargins(20, 14, 20, 10)
        root.setSpacing(14)

        # header
        header = QHBoxLayout()
        logo = QLabel("❄")
        logo.setObjectName("Logo")
        logo.setAlignment(Qt.AlignCenter)
        logo.setFixedSize(40, 40)
        header.addWidget(logo)
        brand_box = QVBoxLayout()
        brand_box.setSpacing(0)
        brand_box.addWidget(_label("Yuki Worker", "BrandTitle"))
        brand_box.addWidget(_label("PIXIV CRAWL & TAG WORKER", "BrandSub"))
        header.addLayout(brand_box)
        header.addStretch(1)
        self.pill_db = _label("DB 読み込み中…", "Pill")
        self.pill_tagged = _label("タグ済 —", "Pill")
        self.pill_login = _label("Pixiv 未確認", "Pill")
        header.addWidget(self.pill_db)
        header.addWidget(self.pill_tagged)
        header.addWidget(self.pill_login)
        root.addLayout(header)

        # top row: login card + settings card
        top_row = QHBoxLayout()
        top_row.setSpacing(14)
        top_row.addWidget(self._build_login_card(), 1)
        top_row.addWidget(self._build_settings_card(), 1)
        root.addLayout(top_row)

        root.addWidget(self._build_job_card())
        root.addWidget(self._build_results_card(), 1)
        self.statusBar().showMessage("準備完了")

    def _card(self) -> tuple[QFrame, QVBoxLayout]:
        frame = QFrame()
        frame.setObjectName("Card")
        layout = QVBoxLayout(frame)
        layout.setContentsMargins(18, 16, 18, 16)
        layout.setSpacing(8)
        return frame, layout

    def _build_login_card(self) -> QFrame:
        frame, layout = self._card()
        badge = _label("PIXIV LOGIN（任意）", "SectionBadge")
        badge.setSizePolicy(QSizePolicy.Maximum, QSizePolicy.Fixed)
        layout.addWidget(badge, 0, Qt.AlignLeft)
        layout.addWidget(_label("人気順検索を使うためのログイン", "CardTitle"))
        lead = _label(
            "パスワードは保存しません。ブラウザでログイン済みのPixivの PHPSESSID クッキーを設定すると、"
            "「人気順（popular_d）」での検索が使えます。クッキーはこのPCの設定ファイルにのみ保存され、中央サーバーには送信されません。",
            "Muted",
            True,
        )
        layout.addWidget(lead)

        status_row = QHBoxLayout()
        self.login_status_title = QLabel("未設定")
        self.login_status_title.setStyleSheet("font-weight: 800; font-size: 12px; color: #cbd5e1;")
        self.login_status_msg = _label("クッキー未設定", "Faint")
        self.login_status_msg.setAlignment(Qt.AlignRight | Qt.AlignVCenter)
        status_row.addWidget(self.login_status_title)
        status_row.addStretch(1)
        status_row.addWidget(self.login_status_msg)
        layout.addLayout(status_row)

        layout.addWidget(_label("PHPSESSID クッキー", "Muted"))
        self.cookie_input = QLineEdit()
        self.cookie_input.setEchoMode(QLineEdit.Password)
        self.cookie_input.setPlaceholderText("PHPSESSID=xxxxxxxx または xxxxxxxx")
        layout.addWidget(self.cookie_input)
        hint = _label(
            "取得方法: Pixivにログインした状態で DevTools → Application → Cookies → https://www.pixiv.net → PHPSESSID の値をコピー",
            "Faint",
            True,
        )
        layout.addWidget(hint)

        buttons = QHBoxLayout()
        self.btn_login_save = QPushButton("保存してログイン確認")
        self.btn_login_save.setProperty("kind", "primary")
        self.btn_login_check = QPushButton("ログイン確認")
        self.btn_logout = QPushButton("クッキーを削除")
        buttons.addWidget(self.btn_login_save)
        buttons.addWidget(self.btn_login_check)
        buttons.addWidget(self.btn_logout)
        buttons.addStretch(1)
        layout.addLayout(buttons)
        layout.addWidget(
            _label(
                "※ 自分のアカウントで通常のWeb閲覧と同じように検索するためのものです。利用規約の範囲内で、リクエスト間隔を空けて利用してください。",
                "Faint",
                True,
            )
        )
        layout.addStretch(1)

        self.btn_login_save.clicked.connect(self._on_login_save)
        self.btn_login_check.clicked.connect(self._on_login_check)
        self.btn_logout.clicked.connect(self._on_logout)
        frame.setMinimumHeight(420)
        return frame

    def _field_column(self, label_text: str, widget: QWidget, hint: str = "") -> QVBoxLayout:
        col = QVBoxLayout()
        col.setSpacing(3)
        col.addWidget(_label(label_text, "Muted"))
        col.addWidget(widget)
        if hint:
            col.addWidget(_label(hint, "Faint"))
        return col

    def _build_settings_card(self) -> QFrame:
        frame, layout = self._card()
        badge = _label("CRAWL SETTINGS", "SectionBadge")
        badge.setSizePolicy(QSizePolicy.Maximum, QSizePolicy.Fixed)
        layout.addWidget(badge, 0, Qt.AlignLeft)
        layout.addWidget(_label("検索ワードと取得条件", "CardTitle"))
        layout.addWidget(
            _label(
                "1行に1つの検索ワード（Pixivタグ）を入力します。安全設定は既定で全年齢のみ（safe）です。",
                "Muted",
                True,
            )
        )

        layout.addWidget(_label("検索ワード（1行1ワード・最大30）", "Muted"))
        self.targets_input = QPlainTextEdit()
        self.targets_input.setPlaceholderText("猫耳\n夕暮れ\n銀髪")
        self.targets_input.setFixedHeight(76)
        layout.addWidget(self.targets_input)

        sample_row = QHBoxLayout()
        self.btn_sample = QPushButton("サンプルを入力")
        self.btn_sample.clicked.connect(self._on_fill_sample)
        sample_row.addWidget(self.btn_sample)
        sample_row.addStretch(1)
        layout.addLayout(sample_row)

        cond_row = QHBoxLayout()
        cond_row.setSpacing(10)
        self.order_combo = QComboBox()
        self.order_combo.addItem("新着順（date_d）", "date_d")
        self.order_combo.addItem("人気順（popular_d・要ログイン）", "popular_d")
        cond_row.addLayout(self._field_column("検索順", self.order_combo), 2)
        self.pages_spin = QSpinBox()
        self.pages_spin.setRange(1, 10)
        self.pages_spin.setValue(1)
        cond_row.addLayout(self._field_column("ページ数", self.pages_spin), 1)
        self.max_new_spin = QSpinBox()
        self.max_new_spin.setRange(0, 2000)
        self.max_new_spin.setValue(0)
        cond_row.addLayout(self._field_column("1ワードの上限", self.max_new_spin, "0 = 無制限（新規のみ処理）"), 1)
        layout.addLayout(cond_row)

        safety_row = QHBoxLayout()
        safety_row.setSpacing(10)
        self.mode_combo = QComboBox()
        self.mode_combo.addItem("全年齢のみ（safe）", "safe")
        self.mode_combo.addItem("R-18を含む（all）", "all")
        self.mode_combo.addItem("R-18のみ（r18）", "r18")
        safety_row.addLayout(self._field_column("安全設定", self.mode_combo), 1)
        self.model_combo = QComboBox()
        for item in profile_payload():
            self.model_combo.addItem(
                f"{item['label']} ×{float(item['scoreMultiplier']):.2f}", item["id"]
            )
            self.model_combo.setItemData(
                self.model_combo.count() - 1,
                str(item.get("description") or ""),
                Qt.ToolTipRole,
            )
        safety_row.addLayout(self._field_column("埋め込みモデル", self.model_combo), 1)
        layout.addLayout(safety_row)
        self.mode_combo.currentIndexChanged.connect(self._update_safety_hint)
        self.model_combo.currentIndexChanged.connect(self._update_model_hint)

        self.model_hint = _label("", "", True)
        self.model_hint.setStyleSheet(
            "QLabel { color:#cbd5e1; background-color:#111a2e; border:1px solid #2b3954; border-radius:8px; padding:6px 9px; font-size:11px; }"
        )
        layout.addWidget(self.model_hint)

        self.r18_hint = _label(
            "R-18作品を含む検索（all / r18）は18歳以上・自己責任で利用してください。Pixivログイン（PHPSESSID）が必要で、検索サイト側では既定でR-18を除外します。",
            "",
            True,
        )
        self.r18_hint.setStyleSheet(
            "QLabel { color:#fecdd3; background-color:#2c121c; border:1px solid #743042; border-radius:8px; padding:6px 9px; font-size:11px; }"
        )
        self.r18_hint.setVisible(False)
        layout.addWidget(self.r18_hint)

        self.popular_hint = _label(
            "人気順検索を使うには、左のログイン設定で有効なPHPSESSIDを保存してください。",
            "",
            True,
        )
        self.popular_hint.setStyleSheet(
            "QLabel { color:#fde68a; background-color:#2f2610; border:1px solid #6a5420; border-radius:8px; padding:6px 9px; font-size:11px; }"
        )
        self.popular_hint.setVisible(False)
        layout.addWidget(self.popular_hint)
        self.order_combo.currentIndexChanged.connect(self._update_popular_hint)

        checks = QHBoxLayout()
        self.export_checkbox = QCheckBox("JSONLを書き出す")
        self.export_checkbox.setChecked(True)
        self.send_server_checkbox = QCheckBox("サーバーへ送信する")
        checks.addWidget(self.export_checkbox)
        checks.addWidget(self.send_server_checkbox)
        checks.addStretch(1)
        layout.addLayout(checks)

        server_row = QHBoxLayout()
        server_row.setSpacing(10)
        self.server_url_input = QLineEdit()
        self.server_url_input.setPlaceholderText("http://localhost:3000")
        server_row.addLayout(
            self._field_column("マスター／送信先サーバーURL（任意）", self.server_url_input), 1
        )
        self.server_token_input = QLineEdit()
        self.server_token_input.setEchoMode(QLineEdit.Password)
        server_row.addLayout(
            self._field_column("サーバー認証トークン（WORKER_TOKEN）", self.server_token_input), 1
        )
        layout.addLayout(server_row)

        master_row = QHBoxLayout()
        self.master_checkbox = QCheckBox(
            "マスターサーバーに登録してジョブを受け取る（クロール指示・検索埋め込み）"
        )
        master_row.addWidget(self.master_checkbox)
        master_row.addStretch(1)
        layout.addLayout(master_row)
        self.master_status_label = _label("マスター登録: 無効", "", True)
        self.master_status_label.setStyleSheet(
            "QLabel { color:#cbd5e1; background-color:#111a2e; border:1px solid #2b3954; border-radius:8px; padding:5px 9px; font-size:10px; }"
        )
        layout.addWidget(self.master_status_label)

        action_row = QHBoxLayout()
        self.btn_advanced = QPushButton("詳細設定...")
        self.btn_save = QPushButton("設定を保存")
        self.btn_dry_run = QPushButton("重複チェックのみ")
        self.btn_start = QPushButton("クロール開始")
        self.btn_start.setProperty("kind", "primary")
        action_row.addWidget(self.btn_advanced)
        action_row.addWidget(self.btn_save)
        action_row.addStretch(1)
        action_row.addWidget(self.btn_dry_run)
        action_row.addWidget(self.btn_start)
        layout.addLayout(action_row)
        layout.addWidget(
            _label(
                "クロール実行時: 検索結果取得 → 重複チェック（ローカルDB・同一実行内） → サムネイル取得 → CLIP画像埋め込み＋WD Tagger元タグ推定 → SQLite保存 → 任意でJSONL書き出し／サーバー送信。画像ファイルは保存しません。",
                "Faint",
                True,
            )
        )
        layout.addStretch(1)

        self.btn_advanced.clicked.connect(self._on_open_advanced)
        self.btn_save.clicked.connect(self._on_save_clicked)
        self.btn_dry_run.clicked.connect(lambda: self._start_job(True))
        self.btn_start.clicked.connect(lambda: self._start_job(False))
        frame.setMinimumHeight(520)
        return frame

    def _build_job_card(self) -> QFrame:
        frame, layout = self._card()
        top = QHBoxLayout()
        top.addWidget(_label("実行状況", "CardTitle"))
        self.job_badge = QLabel("待機中")
        _set_badge(self.job_badge, "待機中", "idle")
        top.addWidget(self.job_badge)
        self.job_id_label = _label("", "Faint")
        top.addWidget(self.job_id_label)
        top.addStretch(1)
        self.btn_cancel_job = QPushButton("キャンセル")
        self.btn_cancel_job.setProperty("kind", "danger")
        self.btn_cancel_job.setVisible(False)
        self.btn_cancel_job.clicked.connect(self._on_cancel_job)
        top.addWidget(self.btn_cancel_job)
        layout.addLayout(top)

        self.progress_bar = QProgressBar()
        self.progress_bar.setRange(0, 100)
        self.progress_bar.setValue(0)
        self.progress_bar.setTextVisible(False)
        self.progress_bar.setFixedHeight(9)
        layout.addWidget(self.progress_bar)

        prog_row = QHBoxLayout()
        self.progress_text = _label("待機中", "Muted")
        self.progress_detail = _label("", "Faint")
        prog_row.addWidget(self.progress_text)
        prog_row.addStretch(1)
        prog_row.addWidget(self.progress_detail)
        layout.addLayout(prog_row)

        stats_grid = QGridLayout()
        stats_grid.setHorizontalSpacing(8)
        self.stat_values: dict[str, QLabel] = {}
        stat_defs = [
            ("candidates", "検索候補", "#f8fafc"),
            ("new", "新規候補", "#7dd3fc"),
            ("processed", "処理済み", "#86efac"),
            ("duplicateExisting", "重複（DB内）", "#fcd34d"),
            ("duplicateRun", "重複（検索内）", "#fcd34d"),
            ("failed", "失敗", "#fda4af"),
        ]
        for index, (key, caption, color) in enumerate(stat_defs):
            box = QFrame()
            box.setStyleSheet(
                "QFrame { background-color:#0b1120; border:1px solid #1e2a40; border-radius:10px; }"
            )
            box_layout = QVBoxLayout(box)
            box_layout.setContentsMargins(9, 6, 9, 6)
            box_layout.setSpacing(1)
            box_layout.addWidget(_label(caption, "StatLabel"))
            value = QLabel("0")
            value.setStyleSheet(f"font-size:19px;font-weight:900;color:{color};")
            box_layout.addWidget(value)
            self.stat_values[key] = value
            stats_grid.addWidget(box, 0, index)
        layout.addLayout(stats_grid)

        self.job_error_label = QLabel("")
        self.job_error_label.setWordWrap(True)
        self.job_error_label.setStyleSheet(
            "QLabel { color:#fecdd3; background-color:#3b111d; border:1px solid #8a3347; border-radius:8px; padding:7px 10px; font-size:11px; }"
        )
        self.job_error_label.setVisible(False)
        layout.addWidget(self.job_error_label)

        self.export_label = _label("", "Muted", True)
        self.export_label.setVisible(False)
        layout.addWidget(self.export_label)
        self.server_label = _label("", "Muted", True)
        self.server_label.setVisible(False)
        layout.addWidget(self.server_label)

        self.log_view = QPlainTextEdit()
        self.log_view.setReadOnly(True)
        self.log_view.setFixedHeight(132)
        self.log_view.setStyleSheet(
            "QPlainTextEdit { background-color:#020612; border:1px solid #27324a; border-radius:9px; "
            "color:#cbd5e1; font-family: ui-monospace, Menlo, Consolas, monospace; font-size:10px; }"
        )
        self.log_view.setPlainText("ログはここに表示されます。")
        layout.addWidget(self.log_view)
        frame.setMinimumHeight(250)
        return frame

    def _build_results_card(self) -> QFrame:
        frame, layout = self._card()
        header = QHBoxLayout()
        header.addWidget(_label("取得結果", "CardTitle"))
        self.results_badge = QLabel("0件")
        _set_badge(self.results_badge, "0件", "idle")
        header.addWidget(self.results_badge)
        header.addStretch(1)
        self.results_note = _label("", "Faint")
        header.addWidget(self.results_note)
        layout.addLayout(header)

        self.results_empty = _label(
            "まだ結果はありません。検索ワードを入力して「重複チェックのみ」または「クロール開始」を押してください。",
            "Faint",
            True,
        )
        self.results_empty.setAlignment(Qt.AlignCenter)
        self.results_empty.setMinimumHeight(48)
        layout.addWidget(self.results_empty)

        self.results_table = QTableWidget(0, 4)
        self.results_table.setHorizontalHeaderLabels(["画像", "作品", "タグ", "状態"])
        self.results_table.verticalHeader().setVisible(False)
        self.results_table.setShowGrid(False)
        self.results_table.setEditTriggers(QAbstractItemView.NoEditTriggers)
        self.results_table.setSelectionBehavior(QAbstractItemView.SelectRows)
        self.results_table.setSelectionMode(QAbstractItemView.SingleSelection)
        self.results_table.setWordWrap(True)
        self.results_table.verticalHeader().setDefaultSectionSize(58)
        header_view = self.results_table.horizontalHeader()
        header_view.setSectionResizeMode(0, QHeaderView.Fixed)
        header_view.setSectionResizeMode(1, QHeaderView.Stretch)
        header_view.setSectionResizeMode(2, QHeaderView.Stretch)
        header_view.setSectionResizeMode(3, QHeaderView.Fixed)
        self.results_table.setColumnWidth(0, 64)
        self.results_table.setColumnWidth(3, 180)
        self.results_table.setMinimumHeight(300)
        self.results_table.cellDoubleClicked.connect(self._on_row_double_clicked)
        layout.addWidget(self.results_table, 1)
        frame.setMinimumHeight(380)
        return frame

    # -------------------------------------------------------------- config/status
    def _load_config_into_form(self) -> None:
        cfg = backend.get_config_snapshot()
        self.server_url_input.setText(str(cfg.get("server_url") or ""))
        self.master_checkbox.setChecked(bool(cfg.get("master_enabled")))
        model_id = str(cfg.get("model_profile") or "fast")
        index = self.model_combo.findData(model_id)
        if index >= 0:
            self.model_combo.setCurrentIndex(index)
        self.advanced = {
            "db_path": str(cfg.get("db_path") or ""),
            "export_dir": str(cfg.get("export_dir") or ""),
            "threshold": float(cfg.get("tag_threshold") or 0.35),
        }
        has_token = bool(cfg.get("server_token"))
        self.server_token_input.clear()
        self.server_token_input.setPlaceholderText(
            "保存済み（変更する場合のみ入力）" if has_token else "サーバーで設定した WORKER_TOKEN"
        )

    def refresh_status(self) -> None:
        cfg = backend.get_config_snapshot()
        stats = backend.db_stats()
        login = backend.get_login_state()
        has_cookie = bool(cfg.get("pixiv_cookie"))
        self.pill_db.setText(f"{stats.get('works', 0):,}作品")
        self.pill_tagged.setText(f"タグ済 {stats.get('tagged', 0):,}")

        if not has_cookie:
            title, msg, color, pill = "未設定", "クッキー未設定", "#cbd5e1", "Pixiv 未設定"
        elif not login.get("checked"):
            title, msg, color, pill = "クッキー保存済み（未確認）", "「ログイン確認」を押してください", "#fcd34d", "Pixiv 未確認"
        elif login.get("logged_in"):
            title, msg, color, pill = "ログイン中", str(login.get("message") or "人気順検索が使えます"), "#86efac", "Pixiv ログイン中"
        else:
            title, msg, color, pill = "ログイン未確認", str(login.get("message") or "クッキーを確認してください"), "#fcd34d", "Pixiv 未ログイン"
        self.pill_login.setText(pill)
        self.login_status_title.setText(title)
        self.login_status_title.setStyleSheet(f"font-weight: 800; font-size: 12px; color: {color};")
        self.login_status_msg.setText(msg)

        self.has_server_token = bool(cfg.get("server_token"))
        if not self.server_token_input.text():
            self.server_token_input.setPlaceholderText(
                "保存済み（変更する場合のみ入力）" if self.has_server_token else "サーバーで設定した WORKER_TOKEN"
            )
        self._update_popular_hint()
        self._update_safety_hint()
        self._update_model_hint()
        self._update_master_status_label()

    def _update_master_status_label(self) -> None:
        if not hasattr(self, "master_status_label"):
            return
        cfg = backend.get_config_snapshot()
        state = backend.get_master_state()
        enabled = bool(cfg.get("master_enabled"))
        has_config = bool(str(cfg.get("server_url") or "").strip()) and bool(
            str(cfg.get("server_token") or "").strip()
        )
        if not enabled:
            text = "マスター登録: 無効（チェックを入れて設定を保存すると登録します）"
        elif not has_config:
            text = "マスター登録: URLと認証トークンを設定して保存してください"
        elif state.get("currentJobId"):
            text = (
                f"マスター登録: {state.get('workerId') or cfg.get('worker_id') or ''} / "
                f"実行中: {state.get('currentJobType')} ({state.get('currentJobId')})"
            )
        elif state.get("registered") and state.get("connected"):
            text = (
                f"マスター登録: {state.get('workerId') or cfg.get('worker_id') or ''} / "
                f"待機中（{state.get('lastMessage') or 'ジョブ受付中'}）"
            )
        elif state.get("registered"):
            text = (
                f"マスター登録: {state.get('workerId') or cfg.get('worker_id') or ''} / "
                f"再接続中（{state.get('lastError') or '接続待ち'}）"
            )
        else:
            text = "マスター登録: 接続待ち"
            if state.get("lastError"):
                text += f"（{state.get('lastError')}）"
        self.master_status_label.setText(text)

    def _update_popular_hint(self) -> None:
        login = backend.get_login_state()
        show = self.order_combo.currentData() == "popular_d" and not bool(login.get("logged_in"))
        self.popular_hint.setVisible(show)

    def _update_safety_hint(self) -> None:
        self.r18_hint.setVisible(self.mode_combo.currentData() != "safe")

    def _update_model_hint(self) -> None:
        model_id = str(self.model_combo.currentData() or "fast")
        profile = next(
            (item for item in profile_payload() if item["id"] == model_id),
            None,
        )
        if profile is None:
            self.model_hint.setText("")
            return
        recommend = "CPU向け" if profile.get("recommended") == "cpu" else "GPU推奨"
        self.model_hint.setText(
            f"{profile['id']}（{recommend}・{profile['dimension']}次元・スコア倍率 ×{float(profile['scoreMultiplier']):.2f}）: "
            f"{profile['description']} 検索側（pnpm embed:serve）でも同じモデルを読み込める必要があります。"
        )

    def _save_settings(self, show_message: bool = True) -> None:
        payload: dict[str, Any] = {
            "db_path": self.advanced.get("db_path", ""),
            "export_dir": self.advanced.get("export_dir", ""),
            "tag_threshold": self.advanced.get("threshold", 0.35),
            "server_url": self.server_url_input.text().strip(),
            "model_profile": str(self.model_combo.currentData() or "fast"),
            "master_enabled": bool(self.master_checkbox.isChecked()),
        }
        token = self.server_token_input.text().strip()
        if token:
            payload["server_token"] = token
        backend.update_config_payload(payload)
        if token:
            self.server_token_input.clear()
        self.refresh_status()
        if show_message:
            self.statusBar().showMessage("設定を保存しました", 4000)

    # -------------------------------------------------------------- login actions
    def _on_login_save(self) -> None:
        cookie = backend.normalize_cookie(self.cookie_input.text())
        if not cookie:
            QMessageBox.warning(self, "ログイン", "PHPSESSIDクッキーを入力してください。")
            return
        QApplication.setOverrideCursor(Qt.WaitCursor)
        try:
            logged_in, message = backend.check_pixiv_login(cookie)
            backend.set_login_state(logged_in, message)
            if logged_in:
                backend.save_pixiv_cookie(cookie)
                self.cookie_input.clear()
                self.statusBar().showMessage("ログインを確認しました", 5000)
            else:
                QMessageBox.warning(
                    self, "ログイン確認", f"ログインを確認できませんでした: {message}"
                )
        finally:
            QApplication.restoreOverrideCursor()
            self.refresh_status()

    def _on_login_check(self) -> None:
        cfg = backend.get_config_snapshot()
        cookie = str(cfg.get("pixiv_cookie") or "")
        if not cookie:
            backend.set_login_state(False, "クッキー未設定")
            self.refresh_status()
            QMessageBox.information(self, "ログイン確認", "クッキーが設定されていません。")
            return
        QApplication.setOverrideCursor(Qt.WaitCursor)
        try:
            logged_in, message = backend.check_pixiv_login(cookie)
            backend.set_login_state(logged_in, message)
            if not logged_in:
                QMessageBox.warning(self, "ログイン確認", message)
            else:
                self.statusBar().showMessage("ログイン中です", 4000)
        finally:
            QApplication.restoreOverrideCursor()
            self.refresh_status()

    def _on_logout(self) -> None:
        backend.clear_pixiv_cookie()
        self.refresh_status()
        self.statusBar().showMessage("クッキーを削除しました", 4000)

    # ------------------------------------------------------------- settings actions
    def _on_fill_sample(self) -> None:
        current = self.targets_input.toPlainText().strip()
        sample = "猫耳\n夕暮れ\n銀髪"
        self.targets_input.setPlainText((current + "\n" + sample).strip() if current else sample)

    def _on_open_advanced(self) -> None:
        cfg = backend.get_config_snapshot()
        dialog = AdvancedDialog(
            self,
            self.advanced,
            str(get_db_path()),
            str(backend.effective_export_dir(cfg)),
        )
        if dialog.exec() == QDialog.Accepted and dialog.result_values:
            self.advanced = dialog.result_values
            try:
                self._save_settings(False)
                self.statusBar().showMessage("詳細設定を保存しました", 4000)
            except Exception as exc:  # noqa: BLE001
                QMessageBox.warning(self, "設定", str(exc))

    def _on_save_clicked(self) -> None:
        try:
            self._save_settings(True)
        except Exception as exc:  # noqa: BLE001
            QMessageBox.warning(self, "設定", str(exc))

    # ------------------------------------------------------------- job actions
    def _start_job(self, dry_run: bool) -> None:
        targets = [
            line.strip()
            for line in self.targets_input.toPlainText().splitlines()
            if line.strip() and not line.strip().startswith("#")
        ]
        if not targets:
            QMessageBox.warning(self, "検索ワード", "検索ワードを1つ以上入力してください。")
            return

        order = str(self.order_combo.currentData())
        safety_mode = str(self.mode_combo.currentData() or "safe")
        login_state = backend.get_login_state()
        has_cookie = bool(backend.get_config_snapshot().get("pixiv_cookie"))
        login_ready = bool(login_state.get("logged_in")) or has_cookie
        if order == "popular_d" and not login_ready:
            QMessageBox.warning(
                self, "人気順", "人気順検索にはPixivログイン（PHPSESSID）が必要です。"
            )
            return
        if safety_mode != "safe" and not login_ready:
            QMessageBox.warning(
                self,
                "安全設定",
                "R-18作品を含む検索（all / r18）にはPixivログイン（PHPSESSID）が必要です。",
            )
            return
        if not dry_run and self.send_server_checkbox.isChecked():
            cfg = backend.get_config_snapshot()
            url = self.server_url_input.text().strip() or str(cfg.get("server_url") or "")
            has_token = bool(cfg.get("server_token")) or bool(self.server_token_input.text().strip())
            if not url or not has_token:
                QMessageBox.warning(
                    self,
                    "サーバー送信",
                    "サーバーへ送信するには、送信先URLと認証トークンを設定してください。",
                )
                return

        payload = {
            "targets": targets,
            "order": order,
            "mode": safety_mode,
            "modelProfile": str(self.model_combo.currentData() or "fast"),
            "pages": int(self.pages_spin.value()),
            "max_new": int(self.max_new_spin.value()),
            "dry_run": bool(dry_run),
            "export_jsonl": False if dry_run else self.export_checkbox.isChecked(),
            "send_server": False if dry_run else self.send_server_checkbox.isChecked(),
        }
        QApplication.setOverrideCursor(Qt.WaitCursor)
        try:
            self._save_settings(False)
            backend.start_job_from_payload(payload)
            self.statusBar().showMessage(
                "重複チェックを開始しました" if dry_run else "クロールを開始しました", 5000
            )
            self.last_job_status = "running"
            self._poll_job()
        except HTTPException as exc:
            QMessageBox.warning(self, "実行できません", str(exc.detail))
        except Exception as exc:  # noqa: BLE001
            QMessageBox.warning(self, "実行できません", str(exc))
        finally:
            QApplication.restoreOverrideCursor()
            self.refresh_status()

    def _on_cancel_job(self) -> None:
        canceled = backend.cancel_current_job()
        self.statusBar().showMessage(
            "キャンセルを要求しました。現在のバッチ完了後に停止します"
            if canceled
            else "実行中のジョブはありません",
            5000,
        )

    def _poll_job(self) -> None:
        snapshot = backend.job_snapshot()
        self._apply_job(snapshot)
        self._update_master_status_label()
        current_status = snapshot.get("status") if snapshot else None
        if self.last_job_status == "running" and current_status != "running":
            self.refresh_status()
        self.last_job_status = current_status

    def _apply_job(self, job: dict[str, Any] | None) -> None:
        running = bool(job and job.get("status") == "running")
        self.btn_start.setEnabled(not running)
        self.btn_dry_run.setEnabled(not running)
        self.btn_cancel_job.setVisible(running)
        self.btn_cancel_job.setEnabled(running)

        if not job:
            _set_badge(self.job_badge, "待機中", "idle")
            self.job_id_label.setText("")
            self.progress_bar.setRange(0, 100)
            self.progress_bar.setValue(0)
            self.progress_text.setText("待機中")
            self.progress_detail.setText("")
            self.job_error_label.setVisible(False)
            self.export_label.setVisible(False)
            self.server_label.setVisible(False)
            self.results_note.setText("")
            return

        if self.rendered_job_id != job.get("id"):
            self.rendered_job_id = job.get("id")
            self._clear_results()
        job_id = job.get("id", "")
        mode = "重複チェックのみ" if job.get("mode") == "dry_run" else "クロール"
        self.job_id_label.setText(f"#{job_id} · {mode} · {job.get('startedAt', '')}")

        status = job.get("status")
        status_map = {
            "running": ("実行中", "running"),
            "done": ("完了", "done"),
            "error": ("エラー", "error"),
            "canceled": ("キャンセル", "canceled"),
        }
        label, kind = status_map.get(status, ("待機中", "idle"))
        _set_badge(self.job_badge, label, kind)

        progress = job.get("progress") or {}
        total = int(progress.get("total") or 0)
        processed = int(progress.get("processed") or 0)
        if running and total <= 0:
            self.progress_bar.setRange(0, 0)
        else:
            self.progress_bar.setRange(0, 100)
            if not running:
                percent = 100 if status == "done" else 0
            elif total > 0:
                percent = max(0, min(100, round((processed / total) * 100)))
            else:
                percent = 0
            self.progress_bar.setValue(percent)

        stage_names = {
            "search": "検索中",
            "model": "モデル読み込み中",
            "process": "画像取得・処理中",
            "embed": "CLIP埋め込み計算中",
            "tag": "タグ推定中",
            "send": "サーバー送信中",
        }
        if running:
            text = stage_names.get(str(progress.get("stage")), "処理中")
            if total > 0:
                text += f" ({processed}/{total})"
            elif processed:
                text += f" ({processed})"
            detail = str(progress.get("detail") or "")
        else:
            text = {"done": "完了", "error": "エラーで終了", "canceled": "キャンセルしました"}.get(
                str(status), ""
            )
            detail = ""
        self.progress_text.setText(text)
        self.progress_detail.setText(detail)

        summary = job.get("summary") or {}
        for key, label_widget in self.stat_values.items():
            label_widget.setText(str(summary.get(key, 0)))

        error = job.get("error")
        if error:
            self.job_error_label.setText(str(error))
            self.job_error_label.setVisible(True)
        else:
            self.job_error_label.setVisible(False)

        export_path = job.get("exportPath")
        if export_path:
            self.export_label.setText(f"JSONL出力: {export_path}")
            self.export_label.setVisible(True)
        else:
            self.export_label.setVisible(False)

        server_result = job.get("serverResult")
        if server_result:
            self.server_label.setText(
                f"サーバー送信: 登録 {server_result.get('inserted', 0)} / "
                f"重複 {server_result.get('duplicates', 0)} / エラー {server_result.get('errors', 0)}"
            )
            self.server_label.setVisible(True)
        else:
            self.server_label.setVisible(False)

        logs = job.get("logs") or []
        log_text = "\n".join(logs) if logs else "ログはまだありません。"
        if log_text != self.last_log_text:
            scrollbar = self.log_view.verticalScrollBar()
            was_bottom = scrollbar.value() >= scrollbar.maximum() - 12
            self.log_view.setPlainText(log_text)
            if was_bottom:
                scrollbar.setValue(scrollbar.maximum())
            self.last_log_text = log_text

        self._render_previews(job.get("previews") or [])
        if not running:
            self.results_note.setText("重複チェックのみ（未実行）" if job.get("mode") == "dry_run" else "クロール結果")
        else:
            self.results_note.setText("クロール実行中…")

    # ------------------------------------------------------------- results table
    def _clear_results(self) -> None:
        self.row_items.clear()
        self.results_table.setRowCount(0)
        self.results_empty.setVisible(True)
        self.results_empty.setText(
            "まだ結果はありません。検索ワードを入力して「重複チェックのみ」または「クロール開始」を押してください。"
        )
        _set_badge(self.results_badge, "0件", "idle")

    def _render_previews(self, previews: list[dict[str, Any]]) -> None:
        for row in previews:
            work_id = str(row.get("id"))
            entry = self.row_items.get(work_id)
            if entry is None:
                entry = self._create_result_row(row)
                self.row_items[work_id] = entry
            self._update_result_row(entry, row)
        has_rows = bool(self.row_items)
        self.results_empty.setVisible(not has_rows)
        _set_badge(self.results_badge, f"{len(previews)}件", "running" if previews else "idle")

    def _create_result_row(self, row: dict[str, Any]) -> dict[str, Any]:
        table = self.results_table
        index = table.rowCount()
        table.insertRow(index)
        table.setRowHeight(index, 58)

        thumb_item = QTableWidgetItem("")
        table.setItem(index, 0, thumb_item)

        title = str(row.get("title") or "無題")
        author = str(row.get("authorName") or "作者不明")
        page_url = str(row.get("pageUrl") or "")
        safe_url = html_lib.escape(page_url, quote=True)
        work_label = QLabel()
        work_label.setTextFormat(Qt.RichText)
        work_label.setOpenExternalLinks(True)
        work_label.setWordWrap(True)
        work_label.setStyleSheet("QLabel { background: transparent; padding: 4px 6px; }")
        work_label.setText(
            f'<a href="{safe_url}" style="color:#f1f5f9;font-weight:700;text-decoration:none;">'
            f"{html_lib.escape(title)}</a><br>"
            f'<span style="color:#64748b;font-size:10px;">{html_lib.escape(author)}</span>'
        )
        table.setCellWidget(index, 1, work_label)

        tags = [str(tag) for tag in (row.get("tags") or [])[:5]]
        if row.get("isR18"):
            tags.append("R-18")
        if row.get("isAiGenerated"):
            tags.append("AI")
        tags_label = QLabel(" / ".join(tags))
        tags_label.setWordWrap(True)
        tags_label.setStyleSheet("QLabel { color:#94a3b8; background:transparent; padding:4px 6px; font-size:10px; }")
        table.setCellWidget(index, 2, tags_label)

        status_item = QTableWidgetItem("")
        status_item.setTextAlignment(Qt.AlignLeft | Qt.AlignVCenter)
        table.setItem(index, 3, status_item)

        url = str(row.get("thumbUrl") or "")
        if url:
            self._request_thumb(work_id=str(row.get("id")), url=url, row_index=index)

        return {"row": index, "status_item": status_item, "pageUrl": page_url}

    def _update_result_row(self, entry: dict[str, Any], row: dict[str, Any]) -> None:
        status = str(row.get("status") or "")
        label = STATUS_LABEL.get(status, status or "不明")
        message = str(row.get("message") or "")
        item: QTableWidgetItem = entry["status_item"]
        item.setText(label + ("\n" + message if message else ""))
        item.setForeground(QColor(STATUS_COLOR.get(status, "#e2e8f0")))

    def _request_thumb(self, work_id: str, url: str, row_index: int) -> None:
        request = QNetworkRequest(QUrl(url))
        request.setRawHeader(b"Referer", b"https://www.pixiv.net/")
        request.setRawHeader(
            b"User-Agent",
            b"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
        )
        reply = self.network.get(request)
        reply.finished.connect(lambda wid=work_id, idx=row_index, r=reply: self._on_thumb_finished(wid, idx, r))

    def _on_thumb_finished(self, work_id: str, row_index: int, reply: QNetworkReply) -> None:
        try:
            if reply.error() != QNetworkReply.NoError:
                return
            data = reply.readAll()
            pixmap = QPixmap()
            if not pixmap.loadFromData(bytes(data)):
                return
            scaled = pixmap.scaled(46, 46, Qt.KeepAspectRatioByExpanding, Qt.SmoothTransformation)
            entry = self.row_items.get(work_id)
            target_row = entry["row"] if entry else row_index
            item = self.results_table.item(target_row, 0)
            if item is not None and target_row < self.results_table.rowCount():
                item.setIcon(QIcon(scaled))
        finally:
            reply.deleteLater()

    def _on_row_double_clicked(self, row: int, _column: int) -> None:
        for entry in self.row_items.values():
            if entry.get("row") == row and entry.get("pageUrl"):
                QDesktopServices.openUrl(QUrl(str(entry["pageUrl"])))
                return

    def closeEvent(self, event) -> None:  # noqa: N802
        snapshot = backend.job_snapshot()
        if snapshot and snapshot.get("status") == "running":
            answer = QMessageBox.question(
                self,
                "終了確認",
                "ジョブが実行中です。キャンセルして終了しますか？\n（処理済みの作品はSQLiteに保存されています）",
                QMessageBox.Yes | QMessageBox.No,
                QMessageBox.No,
            )
            if answer != QMessageBox.Yes:
                event.ignore()
                return
            backend.cancel_current_job()
        event.accept()


def main() -> int:
    app = QApplication(sys.argv)
    app.setApplicationName("Yuki Worker")
    app.setOrganizationName("Yuki")
    app.setStyle("Fusion")
    app.setFont(pick_app_font())
    app.setStyleSheet(APP_STYLE)
    window = WorkerWindow()
    window.show()
    return app.exec()


if __name__ == "__main__":
    raise SystemExit(main())
