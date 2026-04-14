# 自治体公式サイト向け記事データ生成ツール

自治体公式サイト向けのサンプル記事データ（Markdown ファイル）を生成し、統計情報を出力するツール群です。カテゴリ・組織のマスターを CSV で管理でき、別の自治体の設定にも流用できます。

> サンプル設定： じょうるり市。`config.json` の `localgov` を変更することで別の自治体に切り替え可能。

---

## ファイル構成

```
.
├── config.json               # 生成・統計パラメータ設定ファイル
├── build_master.js           # マスターデータ構築スクリプト（CSV → master/ JSON）
├── generate_articles.js      # 記事データ生成スクリプト
├── generate_stats.js         # 統計データ生成スクリプト
├── dist_output.js            # 配布パッケージ生成スクリプト（output/ → dist/*.zip）
├── test.js                   # 全出力物の検証スクリプト
├── categories_YYYYMMDD.csv   # カテゴリマスター CSV（ソース）
├── categories_YYYYMMDD.md    # カテゴリマスター（参照用）
├── groups_YYYYMMDD.csv       # 組織（グループ）マスター CSV（ソース）
├── groups_YYYYMMDD.md        # 組織（グループ）マスター（参照用）
├── master/                   # 構築済みマスター（build_master.js が生成・管理）
│   ├── categories.json       # CSV から生成（生成スクリプトが読み込む）
│   ├── groups.json           # CSV から生成（生成スクリプトが読み込む）
│   ├── group_cat_map.json    # 組織↔関連カテゴリのマッピング（手動管理）
│   ├── group_topic_map.json  # 組織↔固有トピック候補（手動管理・カテゴリ別より優先）
│   └── topic_by_category.json# カテゴリ→トピック候補（手動管理・フォールバック）
├── output/                   # 生成された記事 MD ファイル（グループIDサブディレクトリ配下）
│   └── <グループID>/         # 例: 110001/, 230000/ など
│       └── article_NNNN.md   # 記事ファイル
├── dist/                     # 配布用パッケージ（articles_YYYYMMDD_HHmmss.zip）
└── stats/                    # 生成された統計 MD ファイル
    ├── summary.md            # 全体サマリー
    ├── by_group.md           # 組織別記事数
    ├── by_category.md        # カテゴリ別記事数
    ├── by_date.md            # 公開年月別記事数
    ├── distribution.md       # 各指標の分布統計
    └── diversity.md          # 多様性指標スコア
```

---

## 必要環境

- **Node.js** v18 以上
- 外部 npm パッケージ不要（組み込みモジュールのみ使用）

---

## クイックスタート

```powershell
# ステップ1: CSV からマスター JSON を構築（初回および CSV 更新時）
node build_master.js

# ステップ2: 記事 MD を生成（output/ に article_0001.md ～ article_1000.md）
node generate_articles.js

# ステップ3: 統計 MD を生成（stats/ 以下に出力）
node generate_stats.js

# ステップ4: 配布用 ZIP を作成（dist/ 以下に出力）
node dist_output.js

# 検証: 全出力物のテストを実行
node test.js
```

---

## 設定ファイル（config.json）

| キー | 説明 |
|---|---|
| `localgov.name` | 自治体名（記事内に埋め込まれる） |
| `localgov.url` | 自治体サイト URL |
| `masterData.categoriesCsv` | カテゴリ CSV のファイルパス |
| `masterData.groupsCsv` | 組織（グループ）CSV のファイルパス |
| `masterData.dir` | マスター JSON の出力先ディレクトリ |
| `generation.total` | 生成する記事数 |
| `generation.seed` | 疑似乱数シード（同じ値なら同じ出力が得られる） |
| `generation.dateRange.start` | 公開日の範囲（開始） |
| `generation.dateRange.end` | 公開日の範囲（終了） |
| `generation.bodyStyleWeights` | 本文スタイルの出現率重み |
| `generation.titleStyleWeights` | タイトルスタイルの出現率重み |
| `generation.catCountDist` | 1 記事あたりのカテゴリ数の分布（値を重複させて確率を調整） |
| `stats.asOf` | 統計の基準日 |
| `stats.diversityWeights` | 多様性指標の各要素の重み（alpha/beta/gamma/delta） |

### 多様性指標（Diversity Score）

```
V = α * title_len_var + β * body_len_var + γ * cat_count_var + δ * topic_entropy
```

各値のばらつき（分散・エントロピー）が大きいほどスコアが高くなります。

---

## マスターデータの更新手順

```
CSV（手動管理）
  └─▶ build_master.js ─▶ master/categories.json
                       └─▶ master/groups.json
                       └─▶ master/group_cat_map.json     ← 未登録分のみ自動補完
                       └─▶ master/topic_by_category.json ← 未登録分のみ自動補完
                       └─▶ master/group_topic_map.json   ← 未登録分のみ自動補完
```

1. `categories_YYYYMMDD.csv` または `groups_YYYYMMDD.csv` を編集
2. `config.json` の `masterData.categoriesCsv` / `masterData.groupsCsv` を更新
3. `node build_master.js` を実行
4. 自動補完された `group_cat_map.json`・`topic_by_category.json`・`group_topic_map.json` の内容を確認・修正
5. `node generate_articles.js` で記事を再生成

> **注意:** `master/categories.json` と `master/groups.json` は `build_master.js` が生成するため直接編集しないでください。

### コマンドライン引数で CSV を指定する場合

```powershell
node build_master.js --categories categories_20270101.csv --groups groups_20270101.csv
```

---

## 記事フォーマット（output/*.md）

```markdown
---
タイトル: タイトル文字列
公開日: YYYY-MM-DD
更新日: YYYY-MM-DD
カテゴリ名:
  - カテゴリ名1
  - カテゴリ名2
カテゴリID:
  - カテゴリID1
  - カテゴリID2
組織名: 組織名
組織ID: グループID
---
本文（Markdown）
```

- 本文冒頭に `# タイトル` 見出しは含まれません
- `## お問い合わせ` セクションは含まれません

---

## 配布パッケージ（dist_output.js）

`output/` 以下の Markdown ファイルを DEFLATE 圧縮して ZIP にまとめます。

- 出力先: `dist/articles_YYYYMMDD_HHmmss.zip`
- 文字コード: UTF-8（フラグ `0x0800`）

---

## テスト（test.js）

```powershell
node test.js
```

- 終了コード `0`: 全テスト合格
- 終了コード `1`: テスト失敗あり

スクリプトの主要ロジックを変更した場合は必ず実行してください。

---

## ディレクトリの git 管理

| パス | git 管理 |
|---|---|
| `master/` | 管理対象 |
| `output/` | `.gitignore`（再生成可能） |
| `dist/` | `.gitignore`（再生成可能） |
| `stats/` | 必要に応じて管理 |
