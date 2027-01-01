# Google Colab の結果をサーバーへ送る

GPU を持っていない PC でも、クロール・画像埋め込み・WD Tagger の属性タグ付けだけを
Google Colab の GPU ランタイム（無料枠の T4 16GB クラスなど）で実行し、
処理結果をサーバーの `POST /api/worker/ingest` へ直接送信するための手順です。

画像そのものは保存・送信しません。送るのは作品メタデータ、タグ、埋め込みベクトルだけです。

> ローカル PC に GPU がある場合や、通常のワーカー GUI から送る場合も同じ取り込み API を使います。
> この文書は「Colab をワーカー代わりにする」手順に絞って説明します。

## 送り方の全体像

| 方法 | 向いている用途 | サーバー DB | Colab の DB |
| --- | --- | --- | --- |
| **A. サーバーへ直接送信**（この文書のメイン） | 新規作品を GPU で処理してサーバーへ追加 / 既存作品を高品質モデルで再埋め込み | 取り込み API 経由で更新される | 作業用。Drive へ保存すると次回の再開が楽 |
| B. DB ごと持ち帰り | サーバーが別マシンではなく、手元の DB をそのまま差し替えたい場合 | 手動でコピー | Drive に `data/yuki.db` を置いて読み書き |

A では、Colab 上で動く `indexer.crawl` が処理済みレコードを
`YUKI_SERVER_URL` の `/api/worker/ingest` に POST します。
サーバー側は `(作品ID, 埋め込みモデルプロファイル)` の組み合わせで重複を判定するため、
- 同じ作品・同じモデルの再送 → スキップ
- 同じ作品でも別モデル（例: `fast` 済みの作品に `balanced` を追加） → 追加
- 新規作品は作品メタデータ＋埋め込みを追加

という動きになります。検索は従来どおりサーバーのローカル AI エンジン（`pnpm embed:serve`）だけで完結し、
Colab は検索時には使いません。外部の AI API も使いません。

---

## 1. サーバー側の準備

### 1-1. 共有トークンを設定する

Next.js サーバーのプロジェクトルートにある `.env.local`（無ければ作成）に、
推測できない長いトークンを設定します。

```bash
openssl rand -hex 24
# 出力例: 3f2c...（この値を WORKER_TOKEN にする）
```

```dotenv
# .env.local
WORKER_TOKEN=ここに生成したトークン
```

設定後に Next.js サーバーを再起動します（`pnpm dev` 中なら停止して再起動、
本番なら `pnpm build && pnpm start`）。

```bash
pnpm build
pnpm start
```

`WORKER_TOKEN` はサーバープロセスの環境変数からリクエストごとに読まれます。
未設定のまま取り込み API を呼ぶと `503` になります。

### 1-2. Colab から届く HTTPS URL を用意する

Colab から見える `http://localhost:3000` は Colab 自身の localhost なので使えません。
サーバー（Next.js の 3000 番ポート）を外部から HTTPS で到達できるようにします。
埋め込みサービス（8001 番）は公開不要です。

例:

- **Cloudflare Tunnel（アカウントなしでも試せるクイックトンネル）**
  ```bash
  cloudflared tunnel --url http://localhost:3000
  # ログに https://xxxxx.trycloudflare.com のような URL が表示される
  ```
  クイックトンネルの URL は起動のたびに変わります。固定ドメインにしたい場合は
  Cloudflare の名前付きトンネル＋独自ドメインを使います。
- **Tailscale Funnel**
  ```bash
  tailscale funnel 3000
  # https://<マシン名>.<tailnet>.ts.net のような URL
  ```
- **ngrok**
  ```bash
  ngrok http 3000
  ```
- **VPS 等のリバースプロキシ**: Caddy / Nginx で HTTPS 終端して
  Next.js の 3000 番へ転送（Next.js は既定で `0.0.0.0:3000` を待ち受けます）。

公開 URL は `https://...` の形で控えておきます（末尾スラッシュなし）。

### 1-3. サーバーの作品DBを用意する

取り込み API は、サーバー側の作品 DB（既定: プロジェクトルートの `data/yuki.db`）が
まだ存在しない状態では `500`（`サーバーの作品DBがまだ作成されていません`）を返します。
すでに通常のクロールで DB がある場合は不要ですが、新規環境で Colab から最初にデータを入れたい場合は、
空の DB を先に作っておきます（`YUKI_DB_PATH` をサーバーに設定している場合は同じ値を指定してください）。

```bash
cd indexer
uv run python -c "from indexer.db import connect, init_db; c=connect(); init_db(c); c.close()"
```

またはサーバー側で一度 `pnpm crawl --max-new 1` などを実行するか、既存の `data/yuki.db` を配置します。
DB を作成したら、Next.js サーバーはそのまま次のリクエストで新しい DB を開けます
（サーバー起動時に DB をキャッシュしている場合だけ再起動してください）。

### 1-4. 疎通確認

公開 URL とトークンが正しいか、手元のターミナルから確認できます。

```bash
curl -sS -i -X POST "https://<公開URL>/api/worker/ingest" \
  -H "Authorization: Bearer <WORKER_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"workerId":"smoke","results":[]}'
```

- `400` で `{"error":"results が空です"}` → 認証と経路は OK（中身が空なだけ）
- `401` → トークン不一致（サーバーの `.env.local` と送信側の値を確認）
- `503` → サーバープロセスに `WORKER_TOKEN` が読み込まれていない（再起動漏れ）
- `404` / 接続失敗 → URL の誤り・トンネル停止・HTTPS 化されていない

検索サーバーの状態は次でも確認できます。

```bash
curl -sS "https://<公開URL>/api/status"
```

`indexedCount` や `embeddingModels` にモデルプロファイルごとの件数が出ていれば、
取り込み後に検索側の DB へ入っていることも確認できます。

> **注意**: インターネットに公開するため、トンネル URL と `WORKER_TOKEN` は他人に共有しないでください。
> 漏れた可能性がある場合は `.env.local` の `WORKER_TOKEN` を変更して再起動し、古いトークンを無効化します。
> 取り込み API 自体は Bearer 認証・入力検証・サイズ上限（1 リクエスト最大 100 件 / 約 6MB）を備えていますが、
> 公開 URL を第三者に知られない運用を基本にしてください。

---

## 2. Colab 側の準備

### 2-1. 必要なファイルを置く

既存の `notebooks/yuki_colab_batch.ipynb` は、Google Drive の
`MyDrive/Yuki/` に置いたファイルを使う前提です。

```
MyDrive/Yuki/
├─ indexer/
│  ├─ indexer/           (Python パッケージ一式)
│  └─ targets.txt        (クロール対象クエリ)
└─ data/
   └─ yuki.db            (任意。既存 DB の再埋め込みやタグ再利用をしたい場合)
```

- 新規作品だけをサーバーへ送るなら `data/yuki.db` は不要です（空 DB から始まります）。
- 既存作品を高品質モデルで再埋め込みしたい場合は、きれいに checkpoint された
  `data/yuki.db` を Drive に置いておくと、処理済み状態を保持できます。
- リポジトリを GitHub 等に置いている場合は、Drive へアップロードする代わりに
  Colab で `!git clone` しても構いません（非公開リポジトリの認証情報は Secret に置く）。

### 2-2. Colab Secrets に登録する

Colab の左サイドバーにある **鍵アイコン（Secrets）** を開き、次の名前で登録します。

| Secret 名 | 値 | 必須 |
| --- | --- | --- |
| `YUKI_SERVER_URL` | `https://xxxxx.trycloudflare.com` のような公開 URL | 必須 |
| `YUKI_WORKER_TOKEN` | サーバーの `.env.local` に設定した `WORKER_TOKEN` | 必須 |
| `YUKI_PIXIV_COOKIE` | `PHPSESSID=...`（`--mode all` / `r18` を使う場合のみ・18歳以上） | 任意 |

それぞれの Secret の「Notebook access」をこのノートブックに対してオンにしてください。
オフのままだと `userdata.get()` で取得できません。

値をセルに直接書いたり、出力に表示したりしないでください。
ノートブックを共有・公開するときは保存済みの出力にも注意してください。

### 2-3. ランタイム

Colab のメニュー「ランタイム」→「ランタイムのタイプを変更」で **T4 GPU** などを選びます。
CPU ランタイムでも動きますが、SigLIP2（`balanced` / `quality`）や WD Tagger の処理は大幅に遅くなります。

---

## 3. ノートブックのセルを実行する

`notebooks/yuki_colab_batch.ipynb` を開き、上から順に実行します。
主な流れは次のとおりです。

1. Google Drive をマウント
2. `MyDrive/Yuki` から `/content/Yuki` へ `indexer/` と（あれば）`data/yuki.db` をコピー
3. Colab Secrets から環境変数 `YUKI_SERVER_URL` / `YUKI_WORKER_TOKEN`（任意で `YUKI_PIXIV_COOKIE`）を読み込む
4. GPU 確認と依存関係のインストール
   ```bash
   pip -q uninstall -y onnxruntime onnxruntime-gpu
   pip -q install "sentence-transformers>=3.0" "transformers>=4.52" \
     onnxruntime-gpu huggingface-hub onnx pillow requests fastapi uvicorn
   ```
   （Colab 同梱の CUDA 対応 PyTorch はそのまま使います）
5. 必要なら `python -m indexer.retag ...` で未処理作品の属性タグ付け
6. **`python -m indexer.crawl ...` でクロール＋埋め込み＋属性タグ付け＋サーバー送信**
7. 必要なら DB を Drive へ書き戻して終了

### 3-1. 新規作品を処理してサーバーへ送る

`YUKI_SERVER_URL` と `YUKI_WORKER_TOKEN` を環境変数に入れておけば、
`indexer.crawl` が処理後に自動で送信します。

```bash
cd /content/Yuki/indexer
YUKI_DB_PATH=/content/Yuki/data/yuki.db \
python -m indexer.crawl --model-profile balanced --pages 1 --max-new 120
```

- `--model-profile fast|balanced|quality`（別名 `--model`）: 画像埋め込みに使うモデル。
  環境変数 `YUKI_MODEL_PROFILE` でも既定値を指定できます。
- `--max-new N`: 1 回の実行で追加する上限（0 は無制限）。Colab のセッション時間制限を考えて
  小さめ（例: 60〜120）に区切るのがおすすめです。
- `--skip-attributes`: クロール後の WD Tagger タグ付けを省略（DB に既に `auto_tags` がある場合の短縮用。
  新規作品にタグを付けたくない場合は送信レコードの `autoTags` が空になります）。
- `--target "夕暮れ" --target "猫耳"` / `--targets-file ...`: 対象クエリの指定。
  省略時は `indexer/targets.txt`。
- `--mode all` / `--mode r18`: R-18 作品を含める／R-18 のみ。
  `YUKI_PIXIV_COOKIE` の設定と 18 歳以上・自己責任が条件です。既定は `safe`（全年齢のみ）。

送信部分だけを無効にしたい場合は、環境変数か CLI 引数の両方を外します（片方だけだと起動時にエラー）。
ローカルで送信せず DB だけ更新したい場合は `python -m indexer.crawl ...` から
`YUKI_SERVER_URL` / `YUKI_WORKER_TOKEN` を外して実行します。

実行ログの例:

```
[model] 埋め込みプロファイル: balanced（高品質（SigLIP2 Base 224） / 倍率 ×1.06 / google/siglip2-base-patch16-224）
[plan] 候補 60 件 / 新規(balanced) 60 件 / 既存(balanced) 0 件
[embed] 60/60 件処理 (追加 60 / 失敗 0 / モデル balanced)
[server] 25/60 件送信 (登録 25 / 新規作品 25 / 重複 0)
[server] 50/60 件送信 (登録 50 / 新規作品 50 / 重複 0)
[server] 60/60 件送信 (登録 60 / 新規作品 60 / 重複 0)
[done] 追加 60 件 / 失敗 0 件 / 総作品数 60 件 / モデル balanced
```

`records.py` が 25 件ずつに分けて送信します。サーバー側は 1 リクエスト最大 100 件・約 6MB です。

### 3-2. 既存作品を別モデルで再埋め込みして送る（`indexer.reembed`）

Drive から既存の `data/yuki.db` を `/content/Yuki/data/yuki.db` にコピーしている場合、
`indexer.reembed` を使うと、クロール検索結果に依存せず **DB内の全作品** を対象に
`balanced` / `quality` の埋め込みを追加できます。

```bash
cd /content/Yuki/indexer
YUKI_DB_PATH=/content/Yuki/data/yuki.db \
python -m indexer.reembed --model-profile balanced --limit 200
```

- 保存済みの `thumb_url` からサムネイルをメモリ上に取得して推論し、画像ファイルは保存しません。
  `works` のメタデータと既存の `auto_tags` は維持され、`work_embeddings` に指定モデルの埋め込みだけを追加・更新します。
- 既定では、そのプロファイルの埋め込みをまだ持たない作品だけを処理します。
  `--limit N` で 1 セッションの処理件数を区切り、DB を Drive へ書き戻せば次回は続きから再開できます。
  同じ作品を上書き再計算したい場合は `--force`、`--batch-size` / `--workers` で GPU メモリや速度を調整できます。
- 既存の `fast` 埋め込みは残るので、全件の移行が終わるまで検索は従来どおり `fast` で継続できます。
- 送信レコードには作品のメタデータ、既存の `auto_tags`、新しいモデルの埋め込みが入ります。
  サーバーには新しいモデルの埋め込みが追加され（`insertedWorks` は 0、`inserted` は追加件数）、
  既存の `fast` 埋め込みは残ります。
- 実行ログの最後に `{profile.id} カバレッジ x/総作品数`（例: `balanced カバレッジ 1389/1389 件`）が表示されます。
  `/api/status` の `embeddingModels` でもプロファイル別の保存件数を確認できます。
- 作品の `auto_tags` がまだ空の場合は、先に `python -m indexer.retag ...` を実行するか、
  新規作品は通常どおり `indexer.crawl` で処理してください。
- 既存DBからサムネイルを取得するため、Pixiv 側で作品が削除されている場合は失敗としてスキップされます
  （`--force` で再実行すると再試行できます）。

> `YUKI_DB_PATH` の DB が手元のサーバーの `data/yuki.db` と同じ場所なら、reembed の結果はそのままサーバーDBに反映されます。
> Colab から送る場合は `YUKI_SERVER_URL` / `YUKI_WORKER_TOKEN` を環境変数に入れておくと自動送信されます。
> 本番サーバーの `data/yuki.db` を直接書き換える前にバックアップを取ってください。

### 3-3. レコードの内容と重複判定

送信される 1 レコードの主な項目:

| フィールド | 内容 |
| --- | --- |
| `id` / `source` / `sourceId` | `pixiv:<作品ID>` など |
| `title` / `description` / `authorName` / `pageUrl` / `thumbUrl` など | 作品メタデータ・画像URL（画像ファイルは送らない） |
| `tags` / `autoTags` | Pixiv の元タグ / WD Tagger が推定した Danbooru 元タグ |
| `embedding` / `embeddingDim` | 画像埋め込みベクトルと次元数 |
| `embedModel` | プロファイルID（`fast` / `balanced` / `quality`）。旧名 `clip-ViT-B-32` は `fast` に正規化 |

モデルプロファイルと次元・スコア倍率:

| プロファイル | 画像/テキストモデル | 次元 | スコア倍率 | 目安 |
| --- | --- | --- | --- | --- |
| `fast`（既定） | CLIP ViT-B/32 + multilingual-v1 | 512 | ×1.00 | CPU向け・軽量。モデル合計 約1.2GB |
| `balanced` | SigLIP2 Base 224 | 768 | ×1.06 | 多言語（日本語対応）。約1.5GB。GPU推奨 |
| `quality` | SigLIP2 SO400M 384 | 1152 | ×1.12 | 最高品質・高解像度。約4.5GB。GPU強く推奨 |

取り込み API は `embedModel` と次元数（512 / 768 / 1152）の組み合わせを検証します。
1 件でも検証エラーがあるとリクエスト全体が `400` で拒否され、`errors` に理由が返ります。

返却値:

```json
{
  "ok": true,
  "received": 25,
  "accepted": 25,
  "inserted": 25,
  "insertedWorks": 25,
  "insertedEmbeddings": 25,
  "duplicates": 0
}
```

- `inserted` = 新しく保存された埋め込みの数（`insertedEmbeddings` と同じ）
- `insertedWorks` = 新しく追加された作品の数
- 同じ作品に別モデルの埋め込みを追加した場合 → `insertedWorks: 0`, `inserted: 1`
- 同じ作品×同じモデルを再送した場合 → `inserted: 0`, `duplicates: 1`

---

## 4. サーバー側で検索できるようにする

### 4-1. 検索対象のモデル

サーバー（Next.js）は、サーバーの DB に存在する埋め込みモデルのうち、
環境変数 `YUKI_SEARCH_MODELS` で許可されたものを検索に使います（未設定なら存在する全部）。

```dotenv
# .env.local 例: balanced と quality は重いので fast と balanced だけ使う
YUKI_SEARCH_MODELS=fast,balanced
```

各モデルについて検索文を埋め込み、作品ごとに利用可能なモデルの類似度へプロファイルのスコア倍率を掛けて平均します
（`fast ×1.00`、`balanced ×1.06`、`quality ×1.12`）。検索結果画面の「エンジン」表示が
`fast ×1.00 + balanced ×1.06` のようになっていれば複数モデルで検索できています。

**劣化させずに高品質モデルへ切り替えるには**、既存作品も含めて移行先モデルの埋め込みを揃えてから、
検索で使うモデルをそのプロファイルだけに限定します。異なるモデルのベクトルを相互変換する劣化のない方法はないため、
画像を新しいモデルで再エンコードする必要があります（3-2 の `indexer.reembed`）。

1. `reembed` で全作品へ `balanced` / `quality` の埋め込みを追加する
   （カバレッジが全作品数と同じになるまで。`/api/status` の `embeddingModels` で確認）
2. サーバーの `.env.local`（Next.js 用）を次のように設定し、Next.js を再起動する。
   埋め込みサービスは `.env.local` を読まないので、起動時の環境変数で既定プロファイルを渡して再起動する
   ```dotenv
   # .env.local
   YUKI_SEARCH_MODELS=balanced
   ```
   ```bash
   # 埋め込みサービス（起動時に balanced をプリロード）
   YUKI_MODEL_PROFILE=balanced pnpm embed:serve
   ```
   検索は `balanced ×1.06` のみになり、`fast` との平均による影響を受けません。
   `fast` 埋め込みはDBに残るので、環境変数を戻して再起動すれば `fast` 検索へフォールバックできます。
3. 全件移行が終わるまでは `YUKI_SEARCH_MODELS` を未設定（または `fast,balanced`）にしておきます。
   先に `balanced` だけへ制限すると、`balanced` 埋め込みがまだ無い既存作品が結果から除外されます。
   `fast` と `balanced` が混在している間も、両方を許可していれば `fast` のみの作品は `fast` で評価されて検索結果に残ります。

- あるモデルの埋め込みサービス呼び出しに失敗しても、他のモデルだけで検索を続行し、
  `warnings` にその旨を表示します。
- 検索に使えたモデルの埋め込みを持たない作品は、警告付きで結果から除外されます。

### 4-2. 嵌入サービス（`pnpm embed:serve`）の注意

サーバー側の `pnpm embed:serve` は、検索文をモデルごとに埋め込むローカルサービスです。
コード更新後は再起動してください。

- 既定プロファイルのテキストモデルは起動時に読み込まれます（`YUKI_EMBED_PRELOAD=0` で無効化）。
  `YUKI_MODEL_PROFILE=balanced pnpm embed:serve` のようにすると、`balanced` を既定・起動時読み込みにできます。
- `balanced` / `quality` は初回リクエスト時にモデルをダウンロードします（約1.5GB / 約4.5GB）。
  サーバーの CPU では初回読み込みや推論に時間がかかり、検索リクエストがタイムアウトして
  そのモデルが一時的に除外されることがあります。ダウンロード完了後に再検索すると使われます。
  GPU のあるマシンをサーバーにするか、`YUKI_SEARCH_MODELS` で CPU では重いモデルを外すと安定します。
- 検索時の埋め込みクライアントのタイムアウトは `fast` が 30 秒、その他のプロファイルが 120 秒です。

### 4-3. 検索サーバーが貧弱な場合

- 検索サービスの SigLIP2 は**テキスト塔だけ**を読み込む実装なので、画像埋め込み用のビジョン塔は検索サーバーのメモリに載りません。さらに検索対象を1モデルに限定する場合は、起動時に既定プロファイルをそのモデルにして（例: `YUKI_MODEL_PROFILE=balanced pnpm embed:serve`）不要な `fast` モデルも読み込まないようにすると省メモリです（`YUKI_EMBED_PRELOAD=0` でも可）。
- `indexer.reembed` は Colab/GPU 側で実行してサーバーへ送信すれば、検索サーバーの CPU は使いません。サーバー側は受け取った埋め込みを SQLite に保存するだけです。
- クエリ埋め込みが重い場合は、埋め込みサービスだけを GPU のある別 PC に置けます。検索サーバー（Next.js）は `YUKI_EMBED_URL` でそのサービスを参照します。
  ```bash
  # GPU PC 側（例: Tailscale/LAN。認証はないので公開しない）
  YUKI_EMBED_HOST=0.0.0.0 YUKI_MODEL_PROFILE=balanced pnpm embed:serve
  ```
  ```dotenv
  # 検索サーバーの .env.local
  YUKI_EMBED_URL=http://<GPU PCのIP>:8001
  YUKI_SEARCH_MODELS=balanced
  ```
  インターネットには公開せず、LAN/Tailscale 内か SSH トンネル
  （GPU PC 側は既定の `127.0.0.1` 待受のまま、検索サーバーから
  `ssh -N -L 8001:127.0.0.1:8001 user@gpu-pc`）を使ってください。
- CPU のみで `quality` は非常に重いので、まずは `balanced` を推奨します。全作品を `balanced` へ移行した後は
  `YUKI_SEARCH_MODELS=balanced` で `fast` を外すと検索が軽くなります。
- **ワーカーへ分散する構成**: ワーカーGUI（または Web ワーカー）で「マスターサーバーに登録してジョブを受け取る」を有効にして保存すると、
  マスターサーバーの `/master` から登録状況を確認し、クロール指示を送れます。検索文の埋め込みも、対応プロファイルを扱えるオンラインワーカーがいれば
  そちらへ自動で依頼し（`YUKI_WORKER_EMBED_MODE=auto`）、いない・タイムアウト時はローカルへフォールバックします。
  ワーカーがクロール中は探索埋め込みを処理しないため、その間はローカル側にフォールバックします。
  詳細は `README.md` の「マスター・ワーカー分散構成」を参照してください。

### 4-4. DB の場所について

取り込み API が書き込むのは **Next.js サーバーが開いている DB**（既定: プロジェクトルートの `data/yuki.db`）です。

- サーバーを同じ PC で動かしている場合: 普段の `data/yuki.db` に取り込まれ、そのまま検索画面に反映されます。
- サーバーを別マシン（VPS など）で動かしている場合: 検索画面が見えるのはサーバー側の DB です。
  手元の `data/yuki.db` は自動では更新されません。
- Colab の作業用 DB を Drive へ書き戻しても、サーバー側 DB とは別物です。
  必要に応じてどちらを使うか整理してください。

取り込み中も SQLite の WAL モードで動きます。別のタイミングで DB ファイルをそのままコピーすると
WAL の内容が抜けることがあるため、コピーするときは `sqlite3` の backup 機能を使ってください
（ノートブックの DB 保存セルも backup を使っています）。

---

## 5. トラブルシューティング

| 症状 | 確認すること |
| --- | --- |
| `Colab SecretNotFoundError` / Secret が空 | 鍵アイコンで名前が `YUKI_SERVER_URL` / `YUKI_WORKER_TOKEN` と一致しているか、対象ノートブックの「Notebook access」がオンか |
| 送信ログに `HTTP 401` | トークン不一致。末尾の空白・改行、サーバーの `.env.local` と Colab Secret の値、サーバー再起動の有無を確認 |
| `HTTP 503`（`WORKER_TOKEN が設定されていません`） | サーバーの `.env.local` の場所と内容を確認し、Next.js サーバーを再起動 |
| `HTTP 404` / 接続エラー | 公開 URL の誤り、トンネル停止、Next.js が起動していない。クイックトンネルは URL が変わっていないか確認 |
| `HTTP 400` の `検証エラー` | 例: `embedding: 次元数が一致しません（モデル balanced: 期待 768 / 実際 512）` → `embedModel` とベクトル長の不一致。送信元のコード更新・再埋め込みで解消。`embedModel` 不明ならプロファイル ID を確認 |
| `HTTP 500`（`サーバーの作品DBがまだ作成されていません`） | サーバーに `data/yuki.db` がまだありません。`docs/colab.md` の 1-3 の `init_db` コマンドで空 DB を作るか、`data/yuki.db` を配置 / `pnpm crawl --max-new 1` を一度実行 |
| `HTTP 413` | 1 リクエストの件数（100 件）またはサイズ（約 6MB）超過。CLI の送信は 25 件ずつなので通常は起きません。独自スクリプトから送る場合は分割する |
| Colab でモデルのダウンロードが遅い・失敗する | セッションごとに再ダウンロード。ネットワーク状況を確認し再実行。`HF_HOME` を Drive に向ける方法もあるが Drive の I/O は遅い |
| GPU メモリ不足（CUDA out of memory） | `quality` は T4 では重い場合があります。`--batch-size 2 --tag-batch-size 4` のように下げる、または `balanced` / `fast` に切り替える |
| 取り込みは成功したのに検索結果が変わらない | `/api/status` の `embeddingModels` を確認。検索側の `pnpm embed:serve` を新コードで再起動したか、`YUKI_SEARCH_MODELS` にそのモデルが含まれているか、初回モデル読み込みが終わっているかを確認 |
| 検索でモデルが除外される警告が出る | サーバー側の埋め込みサービスがそのプロファイルを読み込めていない（ダウンロード未完了・メモリ不足など）。ログを確認して再起動・再検索 |
| `--mode all / r18` でエラー | `YUKI_PIXIV_COOKIE` が設定されているか（`PHPSESSID=...` 形式）、18歳以上か。既定の `safe` なら不要 |
| 再実行で同じ作品を何度も処理してしまう | 作業用 DB を Drive へ書き戻していないと、セッションごとに処理済み状態が消えます。送信側の重複はサーバーでスキップされますが、画像取得・埋め込みは再計算になります |

---

## 6. 安全面・運用メモ

- Colab の GPU ランタイムは無料枠だと切断・時間制限があります。`--max-new` で区切り、
  作業用 DB を Drive に保存して再開できるようにしておくと便利です。
- `auto_tags` は WD Tagger の推定結果であり、誤判定を含みます。元の Danbooru タグをそのまま保存します。
- 画像ファイルは Colab でもサーバーでも保存しません。表示は作品ページへのリンクと
  画像プロキシ中継のみです。
- Pixiv の利用規約・著作権に従って利用し、リクエスト間隔（`--delay`、既定 0.8 秒）を詰めすぎないでください。
- R-18 を含める設定（`--mode all` / `r18`）は 18 歳以上・自己責任で利用してください。
  サーバー側の検索画面は既定で R-18 作品を除外し、「R-18を含む」をオンにした場合のみ表示します。
- 公開 URL と `WORKER_TOKEN` は認証情報です。ノートブックの出力・スクリーンショット・Git 履歴に残さないでください。
