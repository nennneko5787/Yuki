# Yuki — 文章で探すローカルAI画像検索

キーワード検索ではなく、**文章を書くとローカルAIが意味の近い画像を探してくれる**画像検索サイトです。

- 定期的に Pixiv の公開検索結果をクロールし、作品メタデータ・画像埋め込み・画像タグ(WD Tagger)を SQLite に保存
- 埋め込みモデルは高速な `fast`（CLIP ViT-B/32・512次元・スコア倍率 ×1.00）から、高品質な `balanced`（SigLIP2 Base 224・768次元・×1.06）／`quality`（SigLIP2 SO400M 384・1152次元・×1.12）を選択可能。複数モデルの埋め込みが揃っている作品は、各モデルのコサイン類似度にスコア倍率を掛けて平均する
- 検索時は入力文をインデックスに存在するモデルごとのベクトルに変換し、全作品とのコサイン類似度×モデル倍率の平均＋タグ一致ボーナス＋類義語展開で並べ替え
- 画像から **WD Tagger で元の Danbooru タグをそのまま推定**（`blue_eyes`, `silver_hair`, `school_uniform`, `holding_sword`, キャラクタータグなど）して検索に活用
- キーワード抽出は `猫耳`/`巨乳`/`初音ミク` のような複合語・固有名詞を崩さず、`猫猫(薬屋のひとりごと)` のようなキャラ名タグは括弧を除いた基本名でも完全一致判定
- 口語表現（`胸がでかい` → `巨乳`/`large_breasts`、`ぽっちゃり` → `chubby`/`むっちり` など）を日本語タグ・元タグへ展開
- 検索画面ではR-18作品は既定で除外。「R-18を含む」をオンにした場合のみ、`is_r18` フラグ付き作品も検索結果に表示
- 性別（女性/男性）・年齢層（子ども/学生・10代/大人）のフィルター（タグと画像タグからの推定）
- 埋め込みモデル・タグ推定モデルはすべてローカル実行。外部のAI APIには送信しない
- 画像そのものは保存しない（サムネイルをメモリ上で取得して特徴量・タグを計算したら破棄。表示は作品ページへのリンクとプロキシ中継のみ）

## 構成

```
Yuki/
├─ src/                      Next.js 16 (App Router) のWebアプリ
│  ├─ app/api/search        文章→モデルごとにベクトル化→SQLite全件と類似度×倍率＋タグスコア→ページング
│  ├─ app/api/status        インデックス件数・モデル別埋め込み件数・AIエンジン稼働確認
│  ├─ app/api/image         画像プロキシ（i.pximg.net / pbs.twimg.com のみ許可、保存なし）
│  ├─ app/api/worker/ingest ワーカー/Colabからの取り込みAPI（Bearer認証・検証・作品×モデル単位の重複スキップ）
│  ├─ app/api/worker/*      ワーカー登録・ハートビート・ジョブpoll/complete
│  ├─ app/api/master/*      マスター管理（登録ワーカー一覧・クロール指示ジョブ投入・状態確認）
│  ├─ app/master            マスターコンソール画面 (/master)
│  ├─ lib/models.ts         埋め込みモデルプロファイル定義（Python側と同期）
│  ├─ lib/db.ts             作品DB＋workers/worker_jobs（ジョブキュー）
│  ├─ lib/search/query.ts   複合語を結合する簡易トークナイザ
│  ├─ lib/search/expansions.ts 類義語・日本語タグ・Danbooruタグへの展開辞書
│  ├─ lib/search/score.ts   モデル別コサイン類似度×倍率＋タグ/画像タグボーナス
│  ├─ lib/search/attributes.ts 性別・年齢層のタグ推定
│  └─ components/           検索画面・結果グリッド・モーダル
├─ indexer/                  Python のローカルAI・クローラ
│  ├─ indexer/crawl.py      Pixivクロール → 画像埋め込み → SQLite保存 → 属性タグ付け → 任意でサーバー送信
│  ├─ indexer/model_profiles.py モデルプロファイル（fast/balanced/quality・次元・スコア倍率）
│  ├─ indexer/service.py    文章埋め込みサービス (FastAPI, 127.0.0.1:8001)。プロファイルごとに遅延読み込み
│  ├─ indexer/worker_desktop.py QtネイティブGUIワーカー (PySide6)
│  ├─ worker_entry.py / YukiWorker.spec PyInstallerビルド用
│  ├─ indexer/worker_app.py 旧Web GUIワーカー (FastAPI, 127.0.0.1:8010 / pnpm worker:web)
│  ├─ worker_ui.html        旧Webワーカー画面（HTML/CSS/JS）
│  ├─ indexer/embeddings.py 埋め込みモデルの読み込み（CLIP / SigLIP2）
│  ├─ indexer/records.py    ワーカー・CLI共通のレコード生成とサーバー送信
│  ├─ indexer/image_tagger.py WD Tagger (ONNX) による元タグ推定
│  ├─ indexer/retag.py      未処理作品へ属性タグを付与（単独実行も可能）
│  ├─ indexer/reembed.py    既存作品を別モデルで再埋め込み（全件移行用）
│  ├─ indexer/db.py         SQLiteスキーマ・マイグレーション（work_embeddings対応）
│  └─ targets.txt           クロール対象クエリ（1行1クエリ）
├─ notebooks/yuki_colab_batch.ipynb  Colabで処理してサーバー送信／DB持ち帰り用
├─ docs/colab.md            Colabの結果をサーバーへ送る手順
└─ data/yuki.db             生成されるSQLite DB（Git管理外）
```

### 使っているローカルモデル（プロファイル）

| プロファイル | 用途 | モデル | 次元 | スコア倍率 | 備考 |
| --- | --- | --- | --- | --- | --- |
| `fast`（既定） | 画像の特徴量抽出 | `sentence-transformers/clip-ViT-B-32` | 512 | ×1.00 | CPU向け・軽量 |
| `fast` | 検索文のベクトル化 | `sentence-transformers/clip-ViT-B-32-multilingual-v1` | 512 | ×1.00 | 日本語の文章をCLIP空間へ |
| `balanced` | 画像・検索文の両方 | `google/siglip2-base-patch16-224` | 768 | ×1.06 | 多言語（日本語対応）SigLIP2 Base。約1.5GB・GPU推奨 |
| `quality` | 画像・検索文の両方 | `google/siglip2-so400m-patch14-384` | 1152 | ×1.12 | 高解像度 SigLIP2 SO400M。約4.5GB・GPU強く推奨 |
| 共通 | 画像タグ推定 | `SmilingWolf/wd-vit-tagger-v3` (ONNX) | - | - | アニメ絵特化。Danbooru元タグをそのまま保存 |

どれも事前学習済みモデルを推論に使うだけで、追加学習はしていません。初回実行時に Hugging Face からモデルをダウンロードします（`fast` のCLIP合計 約1.2GB / WD Tagger 約380MB / `balanced` 約1.5GB / `quality` 約4.5GB）。WD Tagger は初回に INT8 量子化版 (`model-int8.onnx`) を自動生成して使います（CPU推論を高速化するため）。

> CPUのみでも `fast` は動作します。このリポジトリの検証環境（4コアCPU / GPUなし）では CLIP埋め込みが1枚あたり約0.3秒、WD Taggerが1枚あたり約1.5〜2秒でした。`balanced`/`quality` は GPU（ColabのT4など）での利用を推奨します。詳細は [docs/colab.md](docs/colab.md) を参照してください。

## セットアップ

必要条件: Node.js 20+ / pnpm / uv（Python管理）

```bash
# 1. Webアプリの依存関係
pnpm install

# 2. Pythonインデクサの環境構築（初回のみ）
pnpm indexer:setup

# 3. Pixiv作品をクロールしてインデックス作成（画像埋め込み＋WD Taggerの属性タグ付与）
#    対象は indexer/targets.txt のクエリ。既定は fast（CLIP ViT-B/32）。初回はモデルのダウンロードあり
pnpm crawl

#    高品質モデルで埋め込みたい場合はプロファイルを指定（balanced=SigLIP2 Base / quality=SigLIP2 SO400M）
pnpm crawl --model-profile balanced

# 4. 既存作品へ属性タグをまとめて付与したい場合（未処理の作品だけ処理。-f で全件再計算）
#    この環境では1268件で約30分かかるため、バックグラウンド実行推奨
pnpm retag

# 5. ローカルAIエンジン（文章のベクトル化サービス）を起動したままにする
pnpm embed:serve

# 6. 別ターミナルでWebアプリ起動
pnpm dev
# → http://localhost:3000
```

検索画面のヘッダーに「AIエンジン稼働中」「N作品」と出ていれば準備完了です。

## クロール・タグ付けの調整

```bash
# 対象を直接指定（指定時は targets.txt を無視）
pnpm crawl --target "夕暮れ" --target "初音ミク" --pages 2 --max-new 120

# モデルプロファイルを指定（--model も別名。環境変数 YUKI_MODEL_PROFILE でも指定可）
# fast=CLIP ViT-B/32(512d・×1.00) / balanced=SigLIP2 Base 224(768d・×1.06) / quality=SigLIP2 SO400M 384(1152d・×1.12)
pnpm crawl --model-profile balanced --target "猫耳" --pages 1
pnpm crawl --model-profile quality --skip-attributes --target "猫耳" --pages 1

# クロール結果をサーバーへ送信（CLIから直接取り込み。環境変数でも可）
pnpm crawl --model-profile balanced \
  --server-url "http://localhost:3000" --server-token "$WORKER_TOKEN"
# または環境変数:
# YUKI_SERVER_URL=http://localhost:3000 YUKI_WORKER_TOKEN=... pnpm crawl --model-profile balanced
# Colab から送る場合の詳細は docs/colab.md を参照

# 安全設定を変更（既定は safe=全年齢のみ。all / r18 はPixivログインCookieが必要・18歳以上）
pnpm crawl --mode all --cookie "PHPSESSID=..." --target "猫耳" --pages 1
pnpm crawl --mode r18 --cookie "PHPSESSID=..." --target "猫耳" --pages 1

# 属性タグ付けだけ実行（既定は auto_tags が NULL の作品のみ）
pnpm retag
pnpm retag --force --batch-size 8 --workers 4 --threshold 0.35

# 既存作品を別モデルプロファイルで再埋め込み（検索結果に依存せずDB全件が対象。
# 保存済みサムネイルURLから画像を再取得し、画像自体は保存しない）
# 既定は指定モデルの埋め込みが無い作品だけ処理するので、--limit で区切って再開可能
pnpm reembed --model-profile balanced --limit 200
pnpm reembed --model-profile quality --force --limit 200   # 既存の同モデル埋め込みも上書き

# reembed も crawl と同じ --server-url / --server-token（または YUKI_SERVER_URL / YUKI_WORKER_TOKEN）で
# サーバーへ結果を送信できる。既存作品には別モデルの埋め込みが追加される（insertedWorks=0）

# ヘルプ
pnpm crawl --help
pnpm reembed --help
```

- `pnpm crawl` はクロール後に、未処理の作品へ WD Tagger の属性タグを自動付与します（`--skip-attributes` で無効化）。
- `indexer/targets.txt` にキャラクター名や属性タグを追加すれば、次回の `pnpm crawl` からその検索結果の新着作品が追加されます（既存IDはスキップ）。
- 重複判定は **作品×モデルプロファイル単位** です。`fast` で埋め込み済みの作品でも、`--model-profile balanced` で実行すると未処理として扱われ、別モデルの埋め込みが `work_embeddings` に追加されます（`works` の作品メタデータは既存のものを維持）。
- `--server-url` と `--server-token`（または環境変数 `YUKI_SERVER_URL` と `YUKI_WORKER_TOKEN`／`YUKI_SERVER_TOKEN`）を両方指定した場合だけ、処理した新規レコードをサーバーの `POST /api/worker/ingest` へ送信します。片方だけの場合は起動時にエラーになります。送信レコードには `embedModel`（プロファイルID）と対応する次元の埋め込みが入ります。
- `pnpm reembed` はクロールし直さずに、**既存DBの全作品**へ指定モデルの埋め込みを追加します。サムネイルURLから画像を再取得して推論するだけで、`works` のメタデータや `auto_tags` はそのまま維持され、`work_embeddings` にだけ追加・更新されます。既存の `fast` 埋め込みは残るので、再埋め込み中も検索は継続できます。CPUで `balanced`/`quality` を回すと時間がかかるため、Colab の GPU 実行がおすすめです（[docs/colab.md](docs/colab.md)）。
- モデルは日本語化した限定辞書ではなく、**元のDanbooruタグをすべて `auto_tags` に保存**します。表示も検索も元タグ名 (`blue_eyes` 等) のままです。

### 定期実行（クローラ）

`--watch` を付けると指定間隔（秒）で繰り返しクロール＋新規作品の属性タグ付けを行います。

```bash
cd indexer
uv run python -m indexer.crawl --watch --interval 21600   # 6時間ごと
# サーバーへも送る場合（環境変数 YUKI_SERVER_URL / YUKI_WORKER_TOKEN でも可）
uv run python -m indexer.crawl --watch --interval 21600 --model-profile balanced \
  --server-url "http://localhost:3000" --server-token "<WORKER_TOKEN>"
```

cron を使う場合は例えば：

```cron
0 */6 * * * cd /path/to/Yuki && pnpm crawl >> data/crawl.log 2>&1
```

- 既定では検索リクエスト間に 0.8 秒の待ちを入れています（`--delay` で変更可）。相手サイトに負荷をかけない範囲で使ってください。
- 安全設定は既定で全年齢のみ（`safe`）です。R-18作品を含めたい場合のみ、ワーカーGUI/CLIの `--mode all`（R-18を含む）または `--mode r18`（R-18のみ）を指定します（要PixivログインCookie、18歳以上・自己責任）。検索サイト側は既定でR-18作品を除外し、「R-18を含む」をオンにした場合だけ表示します。
- 画像ファイルは保存しません。保存するのはメタデータ・タグ・元URL・画像埋め込み・WD Taggerの元タグだけです。

### マルチモデル検索とスコア倍率

- サーバーの `works` と別に `work_embeddings(work_id, model, embedding, embedding_dim, ...)` テーブルを持ち、同じ作品に複数モデルの埋め込みを追加できます。旧 `works.embedding` / `works.embed_model` は互換用に残し、初回マイグレーション時に `fast` として `work_embeddings` へ自動バックフィルされます。
- 検索時はサーバーの DB に存在するモデルのうち、環境変数 `YUKI_SEARCH_MODELS` で許可されたプロファイル（未設定なら存在する全部）について、入力文をそれぞれのテキスト空間へ埋め込みます。関連タグによる展開文の重み付き平均（元の文 65% + 展開語 35%）もモデルごとに行います。
- 作品ごとに、その作品が持つ埋め込みのうち利用可能なモデルすべてについてコサイン類似度を計算し、**`類似度 × プロファイルのスコア倍率`（`fast` ×1.00 / `balanced` ×1.06 / `quality` ×1.12）の平均**を意味類似度とします。タグ一致ボーナスはその後に加算されます。検索結果画面の「エンジン」欄には `fast ×1.00 + balanced ×1.06` のように実際に使ったモデルと倍率が表示されます。
- あるモデルの埋め込みサービスが失敗しても、他のモデルだけで検索を続行し、`warnings` に除外理由を表示します。利用可能なモデルの埋め込みを持たない作品は警告付きで結果から除外されます。
- モデルの埋め込みは同じプロファイル同士でのみ比較します（512次元 / 768次元 / 1152次元で空間が異なるため）。CLIPのベクトルをSigLIP2空間へ変換するような劣化のない方法はなく、別モデルへ移行する場合は画像を新しいモデルで再エンコードする必要があります（そのための `pnpm reembed` です）。
- **劣化させずに高品質モデルへ移行する手順**:
  1. `pnpm reembed --model-profile balanced`（または `quality`）で既存作品全件に新高品質モデルの埋め込みを追加する。`work_embeddings` に指定プロファイルの件数が全作品数と同じになれば移行完了（`/api/status` の `embeddingModels` でも確認可能）。途中は既存の `fast` 埋め込みで従来どおり検索できる。
  2. サーバーの `.env.local` に `YUKI_SEARCH_MODELS=balanced`（quality なら `quality`）を設定し、
     埋め込みサービスは `YUKI_MODEL_PROFILE=balanced pnpm embed:serve` のように既定プロファイルを指定して再起動する
     （`.env.local` は Python の埋め込みサービスには読み込まれないため、こちらは起動時の環境変数で渡す）。
     これで検索は高品質モデル単体（例: `balanced ×1.06`）だけを使い、`fast` との平均によるスコアの薄まりを避けられる。
     `fast` 埋め込みはDBに予備として残るので、必要なら環境変数を戻して再起動するだけで `fast` 検索に復帰できる。
  3. 全件移行が終わるまでは `YUKI_SEARCH_MODELS` を未設定（または `fast,balanced`）にしておく。`balanced` だけに制限すると、まだ `balanced` 埋め込みが無い既存作品が結果から除外されるので注意。

## 検索の仕組み

1. 入力文をローカルAIエンジン（`pnpm embed:serve`）で、インデックスに存在する各モデルプロファイルのベクトルに変換。関連タグがある場合は、各モデル空間で展開語のベクトルと重み付き平均（元の文 65% + 展開語 35%）
2. SQLite 保存済みの全作品について、モデルごとのコサイン類似度を計算し、モデルのスコア倍率を掛けた平均を意味類似度にする
3. トークナイザでキーワード抽出（`猫耳` を `猫`+`耳` に割らず結合。`ぽっちゃり` 等のひらがな語も保持）
4. タグ一致ボーナス
   - 入力文がタグ（またはキャラ名タグの基本名 `猫猫(薬屋のひとりごと)` → `猫猫`）と完全一致する場合は **タグ検索モード** にし、タグ一致作品だけに絞る
   - 完全一致タグ・部分一致タグ・タイトル・説明文・**画像から推定した元タグ (`auto_tags`)** にボーナス
   - 類義語辞書（`朝焼け`→`夕焼け`、`胸がでかい`→`巨乳`/`large_breasts`、`猫耳`→`cat_ears` など）で日本語タグと元タグの両方へ展開
5. 検索結果は、関連度スコアがトップと大きく離れすぎた作品を除外して表示（タグ検索モードでは一致作品を優先）
6. 性別・年齢層フィルターは、ユーザータグ・タイトル・説明文・元タグ（`1girl`, `1boy`, `child`, `school_uniform`, `mature_female` 等）から推定して絞り込み

### キャラクター名・身体特徴の検索について

- キャラクター名は、画像埋め込みだけでは固有名詞を理解できないため、**Pixivのユーザータグ完全一致/基本名一致**を主な手がかりにしています。そのため検索できるのはインデックス済みの作品だけです。未登録の名前は `pnpm crawl --target "キャラ名"` で追加してください（検索画面にもヒントを表示します）。
- `胸がでかい` `尻がでかい` `ぽっちゃり` などは、日本語の類義語展開＋WD Taggerの `large_breasts` `wide_hips` `chubby` などの元タグ＋画像埋め込みの類似度を組み合わせています。該当タグの作品を増やすには `indexer/targets.txt` に `巨乳` `デカ尻` `ぽっちゃり` などを追加してクロールしてください（既定で追加済み）。

## 環境変数（任意）

`.env.example` を参照。すべて未設定でも既定値で動きます。

| 変数 | 既定値 | 説明 |
| --- | --- | --- |
| `YUKI_DB_PATH` | `./data/yuki.db` | SQLiteの場所 |
| `YUKI_MODEL_PROFILE` | `fast` | クロール・ワーカー・埋め込みサービスの既定モデルプロファイル（`fast` / `balanced` / `quality`、旧HF名も可） |
| `YUKI_SEARCH_MODELS` | 未設定（DBにある全プロファイル） | 検索に使うプロファイルをカンマ区切りで制限（例: `fast,balanced`） |
| `YUKI_EMBED_URL` | `http://127.0.0.1:8001` | 埋め込みサービスのURL（別マシンのGPU PC等に置く場合はそのURLに変更） |
| `YUKI_EMBED_HOST` | `127.0.0.1` | 埋め込みサービスの待受ホスト（LAN/Tailscaleで外部に出す場合のみ変更。認証なしなので公開しない） |
| `YUKI_EMBED_PORT` | `8001` | 埋め込みサービスの待受ポート |
| `YUKI_EMBED_PRELOAD` | `1` | 埋め込みサービス起動時に既定プロファイルのテキストモデルを事前読み込み（`0`で無効） |
| `YUKI_DEVICE` | 自動（CUDAがあれば `cuda`） | 画像・テキスト埋め込みの実行デバイス（`cpu` / `cuda`） |
| `YUKI_IMAGE_MODEL` | `clip-ViT-B-32` | `fast` プロファイルの画像側モデル名の上書き |
| `YUKI_TEXT_MODEL` | `clip-ViT-B-32-multilingual-v1` | `fast` プロファイルのテキスト側モデル名の上書き（画像側と同じCLIP空間のもの） |
| `YUKI_SERVER_URL` | 未設定 | CLIクロールの送信先サーバーURL（`--server-url` と同じ） |
| `YUKI_WORKER_TOKEN` / `YUKI_SERVER_TOKEN` | 未設定 | CLIクロールの送信トークン（`--server-token` と同じ。サーバー側の `WORKER_TOKEN` と同値） |
| `WORKER_TOKEN` | 未設定（未設定時は取り込みAPIが503） | サーバー（Next.js）側で取り込みAPI・ワーカーAPI・マスターAPIを認証する共有トークン |
| `YUKI_WORKER_EMBED_MODE` | `auto` | 検索文埋め込みの取得方法。`auto`=オンラインワーカー優先→ローカルfallback / `local`=ローカルのみ / `workers`=ワーカーのみ |
| `YUKI_WORKER_EMBED_TIMEOUT_MS` | 未設定（プロファイル別: fast 2500 / balanced 8000 / quality 12000ms） | 検索文埋め込みをワーカーに依頼して待つ最大時間 |
| `YUKI_PIXIV_COOKIE` | 未設定 | CLIクロールで `--mode all` / `r18` を使う場合のPixiv Cookie（`PHPSESSID=...`） |
| `YUKI_WD_TAGGER_DIR` | `~/.cache/yuki/wd-vit-tagger-v3` | WD Taggerモデルの保存先 |
| `YUKI_WD_TAGGER_MODEL` | 自動（`model-int8.onnx` 優先） | 使用するONNXファイル名 |
| `YUKI_TAGGER_THRESHOLD` | `0.35` | タグ採用の信頼度しきい値 |
| `YUKI_TAGGER_MAX_TAGS` | `64` | 1作品あたり保存する最大タグ数 |
| `YUKI_TAGGER_THREADS` | `4` | ONNX推論スレッド数 |
| `YUKI_WD_TAGGER_QUANTIZE` | `1` | 初回にINT8量子化モデルを自動生成 |

## クロールワーカーアプリ（ネイティブGUI: PySide6 / Qt）

`pnpm worker` で、ブラウザやローカルサーバーを使わない **Qtネイティブデスクトップアプリ** が起動します。

```bash
pnpm worker
# デスクトップウィンドウが開く（旧Web版は pnpm worker:web → http://127.0.0.1:8010）
```

### できること
- **検索ワードをGUIで指定**（1行1ワード、最大30ワード / 1〜10ページ / 1ワードあたりの新規取込上限）
- **埋め込みモデルの選択**: GUIのプルダウンで `fast`（高速・CLIP ViT-B/32・×1.00）、`balanced`（SigLIP2 Base 224・×1.06）、`quality`（SigLIP2 SO400M 384・×1.12）を選択。選択したプロファイルは設定ファイルに保存され、実行ジョブの `modelProfile` として使われる
- **検索順**: 新着順（`date_d`）／人気順（`popular_d`・要Pixivログイン）
- **Pixivログイン（任意）**: パスワードは扱わず、ブラウザでログイン済みの `PHPSESSID` クッキーをGUIから設定。`/dashboard` で有効性を確認し、ローカル設定ファイル（`~/.config/yuki/worker.json`、権限600）にのみ保存。人気順はログイン確認が取れた場合のみ実行可
- **重複チェック**: 実行前にローカルSQLite DBの同一モデルプロファイルでの既存ID、同一実行内の重複IDを照合。「重複チェックのみ」ボタンで取得と照合だけ（モデル読み込みなし）も可能。結果一覧に「新規候補／重複（DB内）／取込済み／失敗」を表示。別モデルプロファイルの埋め込みしかない作品は新規候補になる
- **取り込み処理**: 新規候補のみサムネイル取得 → 選択プロファイルでの画像埋め込み＋WD Tagger元タグ推定 → SQLite保存（`work_embeddings` に作品×モデルで保存）。安全設定は既定で全年齢のみ（`safe`）。GUIで「R-18を含む（all）」「R-18のみ（r18）」も選択可（要Pixivログイン、18歳以上・自己責任、成果物には `is_r18` フラグを保存）。画像ファイルは保存しない
- **JSONL書き出し**: 処理結果を `data/exports/worker_<jobid>_<日時>.jsonl` に保存（埋め込み・元タグ・メタデータ含む。`embedModel` にプロファイルID）
- **サーバーへ送信**: 送信先URLと `WORKER_TOKEN` を設定すると、処理結果を `POST /api/worker/ingest` へ送信し、サーバー側DBへ登録。サーバー側でも `(作品ID, モデルプロファイル)` 単位で重複をスキップする
- **マスターサーバー登録・ジョブ受付**: 「マスターサーバーに登録してジョブを受け取る」をオンにしてURL・トークンを保存すると、ワーカーがマスターに自動登録（workerId・名前・対応プロファイル・稼働状態）し、マスターのジョブキューを長押しポーリングで受け取る。クロール指示（検索ワード・ページ数・検索順・安全設定・モデルプロファイル・上限）と、検索文埋め込みジョブを実行して結果を報告する。ワーカーGUI/Webのローカル手動ジョブと、マスターからのクロール指示は同じクロール処理を使う（実行中は探索埋め込みジョブを受け付けない）
- **キャンセル**: 実行中のジョブを次のバッチ/検索の区切りで停止
- 進捗・ログ・統計（候補数、新規、処理済み、重複DB内、重複検索内、失敗）・結果一覧（最大300件、サムネイル付き）をQtウィジェットでリアルタイム表示

### 配布用ビルド（.exe / .app / .AppImage）

PyInstallerで各OS用のネイティブアプリを生成できます。モデル（CLIP / SigLIP2 / WD Tagger）は初回起動時にユーザーのキャッシュへダウンロードされます（アプリ本体には同梱しません）。

**Linux（AppImageをローカルでビルド）**
```bash
bash scripts/build_worker_appimage.sh
# → dist-appimage/YukiWorker-x86_64.AppImage
```
PyInstaller onedir を作成し、`AppRun` / `.desktop` / アイコンをまとめて `appimagetool` で `.AppImage` 化します。

**Windows（.exe）**
```powershell
cd indexer
uv sync --extra build
uv run pyinstaller --noconfirm --clean YukiWorker.spec
# → indexer/dist/YukiWorker/YukiWorker.exe（フォルダごと配布。ZIP圧縮推奨）
```
GitHub Actionsでは `YukiWorker-windows-x64.zip` としてアップロードされます。

**macOS（.app）**
```bash
cd indexer
uv sync --extra build
uv run pyinstaller --noconfirm --clean YukiWorker.spec
# → indexer/dist/YukiWorker.app
```
未署名・未公証のため、初回起動時は右クリック→「開く」または `xattr -cr YukiWorker.app` が必要になる場合があります。GitHub Actionsでは `YukiWorker-macos-arm64.zip` としてアップロードされます。

**GitHub Actions（3OSまとめてビルド）**
`.github/workflows/build-worker.yml` を追加済み。GitHubにリポジトリを置けば、
Actionsの「Run workflow」または `worker-v*` タグのpushで
`YukiWorker-windows-x64.zip` / `YukiWorker-macos-arm64.zip` / `YukiWorker-x86_64.AppImage` がArtifactsに出力されます。

> 配布アプリ（frozen）では既定のデータ置き場がOSのユーザーデータディレクトリになります:
> Windows `%APPDATA%\Yuki\data\yuki.db` / macOS `~/Library/Application Support/Yuki/data/yuki.db` / Linux `~/.local/share/yuki/data/yuki.db`。
> 既存のDBを使いたい場合はGUIの「詳細設定...」でDBパスを指定するか、環境変数 `YUKI_DATA_DIR` / `YUKI_DB_PATH` を設定してください。
> 設定ファイル（クッキー・送信先URLなど）は従来どおり `~/.config/yuki/worker.json`（`YUKI_WORKER_CONFIG` で変更可）です。

### サーバー側の受け入れ設定

サーバー（Next.js）の `.env.local` などに共有トークンを設定してから起動します。

```bash
# 例: ランダムなトークンを生成
openssl rand -hex 24
# .env.local に追記
# WORKER_TOKEN=<生成したトークン>
```

ワーカーGUIの「送信先サーバーURL」（例: `http://localhost:3000`）と「サーバー認証トークン」に同じトークンを入力して保存します。

サーバー側 `/api/worker/ingest` は以下を検証してからSQLiteに保存（作品は `ON CONFLICT DO NOTHING`、埋め込みは `(work_id, model)` 単位で重複スキップ）します。

- `Authorization: Bearer <WORKER_TOKEN>`（定数時間比較）／`WORKER_TOKEN` 未設定時は503
- 1リクエスト最大100件・最大約6MB
- ID形式（`source:sourceId`）、URLホスト（Pixiv: `www.pixiv.net` / `i.pximg.net`、X: `x.com` / `pbs.twimg.com` のみ）
- タグ・属性タグの型・長さ、数値範囲
- `embedModel` が組み込みプロファイル（`fast` / `balanced` / `quality`、旧HF名 `clip-ViT-B-32` などは正規化）として解決できること
- 埋め込みがプロファイルの期待次元（`fast`: 512 / `balanced`: 768 / `quality`: 1152）と一致し、有限値・正規化されていること（サーバー側で再正規化）
- 検証エラーが1件でもあればリクエスト全体を400で拒否し、`errors` に理由（例: 次元不一致）を返す

返却値は `{ ok, received, accepted, inserted, insertedWorks, insertedEmbeddings, duplicates }`。

- `inserted` は新しく保存された埋め込みの数（`insertedEmbeddings` と同じ）
- 新規作品を追加した場合: `insertedWorks: 1`, `inserted: 1`
- 同じ作品に別モデルの埋め込みを追加した場合: `insertedWorks: 0`, `inserted: 1`（`duplicates: 0`）
- 同じ作品×同じモデルを再送した場合: `inserted: 0`, `duplicates: 1`

Colab など外部のワーカーから HTTPS 経由で送る手順は [docs/colab.md](docs/colab.md) を参照してください。
まだ作品DBが無い新規サーバーでは取り込みAPIが500を返すため、先に空DBを作成するか一度通常のクロールを実行してください
（`docs/colab.md` の 1-3 参照）。インターネットに公開する場合は必ず HTTPS リバースプロキシ等の後ろに置いてください。

### ワーカーの設定ファイル
- 既定: `~/.config/yuki/worker.json`（`YUKI_WORKER_CONFIG` で変更可、権限600）
- 保存内容: Pixivクッキー、送信先／マスターサーバーURL・トークン、DBパス上書き、JSONL出力先、WD Taggerしきい値、埋め込みモデルプロファイル（`model_profile`）、マスター登録有効化（`master_enabled`）、安定ワーカーID（`worker_id`）、表示名（`worker_name`）
- クッキー・サーバートークンは中央サーバーには送信されません（クッキーはPixivへの検索リクエストにのみ使用）

## マスター・ワーカー分散構成

マスターサーバー（Next.js）がワーカーを登録・管理し、クロール指示や検索文埋め込みをジョブとして配信します。
ワーカー側からサーバーへ長押しポーリング（long-poll）するので、NAT内の自宅PCやGPU PCでも外から接続させずに参加できます。

```
┌────────────── マスターサーバー (Next.js + SQLite) ──────────────┐
│  /master 管理画面・/api/master/*・/api/search                    │
│  workers（登録ワーカー） / worker_jobs（キュー）                  │
└───────────────▲───────────────────────────────┬────────────────┘
      登録・heartbeat・poll・完了報告           │ クロール指示 / 検索文埋め込みジョブ
      （すべてワーカー発のHTTP）                 ▼
┌────────────── ワーカー (worker_desktop / worker_app) ───────────┐
│  画像埋め込み・WD Tagger・クロール（ローカルPixivクッキー使用）    │
│  検索文埋め込み（テキスト塔。fast/balanced/quality）              │
│  結果は既存の POST /api/worker/ingest で作品DBへ送信              │
└───────────────────────────────────────────────────────────────┘
```

### セットアップ

1. サーバーの `.env.local` に `WORKER_TOKEN` を設定し、Next.js を再起動する
2. ワーカーGUI（`pnpm worker`）または Web ワーカー（`pnpm worker:web`）で、
   - 「マスター／送信先サーバーURL」に `http://localhost:3000` など
   - 「サーバー認証トークン」に `WORKER_TOKEN`
   - 「マスターサーバーに登録してジョブを受け取る」をオン
   にして「設定を保存」を押す（Web版は設定保存ボタン）
3. ブラウザで `http://localhost:3000/master` を開き、`WORKER_TOKEN` を入力して接続する
   - 登録ワーカーの状態（online/offline）・対応ジョブ/プロファイル・最終応答が表示される
   - 30〜45秒応答がないワーカーは offline 表示になる
4. `/master` の「クロール指示を送る」から検索ワード・ページ数・検索順・安全設定・モデルプロファイル・1ワード上限・実行ワーカー（自動/指定）を入力して送信する
   - ワーカーが受付次第、既存のクロール処理（重複チェック→画像埋め込み→WD Tagger→SQLite→取り込みAPIへ送信）を実行する
   - 人気順（`popular_d`）や R-18（`all`/`r18`）は、そのワーカー自身に有効なPixivログインCookieが必要
   - 実行結果（処理件数・サーバー登録件数など）とエラーは `/master` のジョブ一覧に表示される
5. ジョブはSQLiteの `worker_jobs` に保存され、同じジョブは1ワーカーのみが取得（`claimed`）。ワーカーが落ちた場合、リース切れ後に最大3回まで再キューされる

CLIからクロール指示を投入する例:

```bash
curl -sS -X POST http://localhost:3000/api/master/jobs \
  -H "Authorization: Bearer $WORKER_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"type":"crawl","payload":{"targets":["猫耳","夕暮れ"],"pages":1,"mode":"safe","modelProfile":"balanced","maxNew":60,"sendServer":true}}'
```

主なAPI（すべて `Authorization: Bearer <WORKER_TOKEN>`）:

| エンドポイント | 用途 |
| --- | --- |
| `POST /api/worker/register` | ワーカー登録・更新（workerId, name, capabilities, profiles, info） |
| `POST /api/worker/heartbeat` | 稼働通知・利用可能ケイパビリティ更新・実行中ジョブのリース延長 |
| `POST /api/worker/jobs/poll` | ジョブ取得（`waitSeconds` 秒までlong-poll。crawl/embed） |
| `POST /api/worker/jobs/complete` | ジョブ結果・エラー報告 |
| `GET /api/master/state` | 登録ワーカー、直近ジョブ、分散埋め込み設定の取得 |
| `POST /api/master/jobs` | クロールジョブ投入（`workerId` 省略で空きワーカー自動） |
| `POST /api/master/jobs/<id>` | 未実行（queued）ジョブのキャンセル |

### 検索文埋め込みの分散

- マスターの `/api/search` は、検索に必要な各プロファイルの文章埋め込みをまず **登録ワーカー** に依頼します（`worker_jobs` に `type: embed` の一時ジョブを作成し、ワーカーがテキスト塔で推論してベクトルを返す）。検索リクエスト終了時にジョブは削除されます（検索文をDBに残さない）
- ワーカーが応答しない・タイムアウト・対応プロファイルなしの場合は、`YUKI_EMBED_URL` のローカル埋め込みサービスへフォールバックします（`YUKI_WORKER_EMBED_MODE=auto` 既定）。`local` で従来どおりローカルのみ、`workers` でワーカーのみにできます
- ワーカーがクロールジョブ実行中は探索埋め込みを受け付けず（`capabilities` が空になる）、検索はローカルフォールバックになります。クロール完了後に復帰します
- 同梱のワーカーは全プロファイル（`fast`/`balanced`/`quality`）対応として登録します。初回の検索でモデル読み込みが必要な場合はタイムアウトしてローカルへフォールバックし、ワーカー側でモデルが読み込まれた後の検索からワーカーが使われます
- 検索文は登録ワーカーPCへ送られるため、信頼できるPCだけを登録してください（`WORKER_TOKEN` は共有秘密）。トークンが漏れた場合は `.env.local` を変更してサーバー・ワーカー双方を更新します
- ワーカーが1台も登録されていない場合も、従来どおりローカル埋め込みサービスだけで検索できます

### 検索サーバーが貧弱な場合の構成

- **検索サービスはSigLIP2のテキスト塔だけを読み込む**ようにしてあります。画像埋め込みはワーカー/Colab側で行い、検索サーバーは検索文の埋め込みとSQLiteの総当たり計算だけを行います。`YUKI_SEARCH_MODELS=balanced` にする場合は `YUKI_EMBED_PRELOAD=0` にするか、埋め込みサービス起動時に `YUKI_MODEL_PROFILE=balanced` を指定して、使わない `fast` と `balanced` の両方をメモリに載せないようにしてください。
- `pnpm reembed` による全件再埋め込みはオフライン作業なので、Colab の GPU で実行してサーバーへ送信すれば、検索サーバーのCPUは使いません（送信された埋め込みは保存されるだけ）。
- 検索時のクエリ埋め込みが重い場合は、**埋め込みサービスだけをGPUのある別PCで動かせます**。検索サーバーはSQLite検索とNext.jsだけを担当します。
  ```bash
  # GPU PC（例: Tailscale/LAN内。認証がないのでインターネットには公開しない）
  YUKI_EMBED_HOST=0.0.0.0 YUKI_MODEL_PROFILE=balanced pnpm embed:serve
  # 検索サーバーの .env.local
  # YUKI_EMBED_URL=http://<GPU PCのIP>:8001
  # YUKI_SEARCH_MODELS=balanced
  ```
  SSHトンネル（`ssh -N -L 8001:127.0.0.1:8001 user@gpu-pc`）を使えば、GPU PC側は既定の `127.0.0.1` 待受のままで安全に利用できます。
- CPUのみで `balanced` を使う場合、初回のモデルダウンロード（約1.5GB）と初回クエリの読み込みに時間がかかります。ダウンロード完了後は検索できるようになります（`quality` は約4.5GB・CPUではさらに重いためGPU推奨）。
- 全作品が `balanced` などに移行済みなら `YUKI_SEARCH_MODELS=balanced` にして `fast` を検索対象から外すと、CPU・メモリ・速度の両面で軽くなります（`fast` 埋め込みはDBに残るので環境変数だけで戻せます）。

## Google Colab（無料枠）で重い処理だけ回す

GPUを持っていないPCでも、`balanced` / `quality`（SigLIP2）でのクロール・埋め込みや
WD Tagger の属性タグ付けだけを Google Colab の無料GPU枠（T4 16GBクラス）で実行できます。
検索自体は従来どおりサーバーのローカルAIエンジン（`pnpm embed:serve`）で動きます。

**A. サーバーへ直接送信（おすすめ）**
1. サーバーの `.env.local` に `WORKER_TOKEN` を設定し、Cloudflare Tunnel / Tailscale Funnel などで公開 HTTPS URL を用意
2. Colab の Secrets に `YUKI_SERVER_URL`、`YUKI_WORKER_TOKEN`（任意で `YUKI_PIXIV_COOKIE`）を登録
3. Drive に `indexer/`（と再埋め込み用の `data/yuki.db`）を置き、`notebooks/yuki_colab_batch.ipynb` を **T4 GPU** で上から実行
4. `indexer.crawl --model-profile balanced` などが処理結果を `/api/worker/ingest` へ自動送信し、サーバーDBに追加される

**B. DB を持ち帰る**
1. Google Drive の `MyDrive/Yuki/` に `indexer/` フォルダと `data/yuki.db` をアップロード
2. Colab で `notebooks/yuki_colab_batch.ipynb` を開き、ランタイムを **T4 GPU** に変更
3. セルを上から実行（DBをコピー → 依存関係インストール → `retag` → 必要なら `crawl` → DBをDriveへ書き戻し）
4. 書き戻された `data/yuki.db` を手元にコピーして `pnpm embed:serve` / `pnpm dev`

- 手順・Secret 設定・トラブルシューティングの詳細は [docs/colab.md](docs/colab.md)
- GPUがある環境では `embeddings.py` が自動で `cuda` を使い、WD Tagger は `CUDAExecutionProvider` を優先します（CPU環境では従来通り）
- 無料枠はセッション切断があり得るため、処理済み作品をスキップする仕組み（`retag` は `auto_tags IS NULL` のみ、`crawl` は作品×モデル単位の既存チェック、`reembed` は不足分のみ）で再開できます。全件を高品質モデルへ移行したい場合は `reembed --model-profile balanced --limit 200` をセッションごとに繰り返すのが確実です（[docs/colab.md](docs/colab.md) 3-2）。
- `reembed` は既存の `works` / `auto_tags` を保持したまま `work_embeddings` だけを追加するので、移行中も `fast` で検索を続けられます。全件の埋め込みが揃ったらサーバーの `YUKI_SEARCH_MODELS=balanced` に切り替えると、`fast` との平均による劣化なしで高品質モデル単体の検索になります。
- モデルはColabセッションごとに再ダウンロードになります（ネットが速いので数分程度）
- サーバー側で取り込んだモデルを検索に使うには、サーバーの `pnpm embed:serve` を新コードで再起動し、必要に応じて `YUKI_SEARCH_MODELS` を設定してください（初回検索時に SigLIP2 のダウンロードが走ることがあります）

## X（旧Twitter）について

Xの検索は現在、**ログインまたは公式API（有料枠）なしでは匿名クロールできません**（外部サービスを使わない方針とも矛盾するため、自動クロールは未実装です）。

- DBスキーマ・UI・画像プロキシは `source = "x"` を受け入れられるようにしてあります
- 将来対応する場合の候補: 公式API v2のBearerトークンを設定して取り込む / 自前で収集したツイートのメタデータ＋画像URLを `works` テーブルに投入する

## 注意

- クロール対象サイトの利用規約・著作権に従って利用してください。画像の著作権は各投稿者に帰属します。
- 公開されている検索結果ページを利用する非公式な取得方法です。サイト側の仕様変更で動かなくなる可能性があります。
- 学習済みモデルのダウンロード時のみネットワークを使います。検索時の外部送信は画像プロキシ（Pixiv画像の取得）だけです。
- 性別・年齢層の属性や自動タグは推定であり、誤判定を含みます。検索の補助として利用してください。
