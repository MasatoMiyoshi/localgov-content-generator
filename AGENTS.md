# 自治体公式サイト向け記事データ生成ツール — プロジェクト規約

自治体公式サイト向けサンプル記事データ生成ツール群の規約です。
スクリプトを修正・追加する際はここを参照してください。

---

## スクリプト一覧と役割

| スクリプト | 役割 | 入力 | 出力 |
|---|---|---|---|
| `build_master.js` | CSV → master/ JSON を構築 + 手動管理JSONを自動補完 | `categories_*.csv`, `groups_*.csv` | `master/categories.json`, `master/groups.json`（自動補完: `group_cat_map.json`, `topic_by_category.json`） |
| `generate_articles.js` | 記事 MD を一括生成 | `master/*.json`, `config.json` | `output/article_NNNN.md` |
| `generate_stats.js` | 統計 MD を生成 | `output/*.md`, `master/*.json`, `config.json` | `stats/*.md` |
| `dist_output.js` | 配布用 ZIP を作成 | `output/*.md` | `dist/articles_YYYYMMDD_HHmmss.zip` |
| `test.js` | 全出力物を検証 | 上記すべての出力 | 終了コード (0=合格, 1=失敗) |

スクリプトを追加する場合はこの表を更新し、役割・入力・出力を明記してください。

---

## 言語・ランタイム

- **Node.js v18 以上**（`package.json` なし、外部 npm パッケージ禁止）
- 使用可能な組み込みモジュール: `fs`, `path`, `zlib`, `assert`, `child_process`
- `require()` は **CommonJS** のみ（ES modules / `import` 構文は使用しない）

---

## config.json 経由のパラメータ管理

スクリプト内に定数として埋め込まない値はすべて `config.json` に置く。

```
config.localgov.*       — 自治体名・URL
config.masterData.*     — マスター CSV ファイルパス・出力先ディレクトリ
config.generation.*     — 生成件数・シード・日付範囲・スタイル重み
config.stats.*          — 集計基準日・多様性指標の重み
```

新しいパラメータを追加するときは:
1. `config.json` に適切なセクションへ追記する
2. スクリプト冒頭の `config` 読み込みブロック直下で変数に展開する
3. `README.md` の「設定ファイル（config.json）」セクションに説明を追記する

---

## マスターデータの更新フロー

```
CSV（ソース・手動管理）
  └─▶ build_master.js ─▶ master/categories.json
                       └─▶ master/groups.json
                       └─▶ master/group_cat_map.json   ← 自動補完（未登録分のみ追記）
                       └─▶ master/topic_by_category.json ← 自動補完（未登録分のみ追記）
```

- `categories.json` / `groups.json` は **`build_master.js` が生成するため直接編集しない**
- CSV に同じ ID が複数行存在する場合は first-wins で排除し、警告を出す（`build_master.js` の動作）
- `group_cat_map.json` / `topic_by_category.json` は **`build_master.js` が未登録エントリのみ自動補完する**（既存エントリは変更しない）
- 自動補完された内容は汎用的なため、**必ず確認して適宜修正してください**
- `group_cat_map.json` の `_comment` キーなど `_` 始まりのキーはメタ情報扱い（処理対象外）
- `topic_by_category.json` の `__generic_topics` キーはフォールバックトピック

### group_cat_map.json の編集指針

**目的:** 組織（グループ）が所管する業務に関連するカテゴリ ID を列挙する。
記事生成時に、その組織へ関連カテゴリから優先的にカテゴリが割り当てられる。

**自動補完の動作:**
`build_master.js` 実行時に、`groups.json` にあって `group_cat_map.json` にないグループへカテゴリを推定・追記する。
推定ロジック: (1) グループ英語名にカテゴリ ID が含まれる、(2) 親グループ（部レベル）のエントリを継承。
いずれも一致しない場合は空配列 `[]` を設定し警告を出す。**自動補完後は内容を必ず確認してください。**

**フォーマット:**
```json
"グループID": ["カテゴリID", "カテゴリID", ...]
```

**編集ルール:**
- 各グループに必ず 1 件以上のカテゴリを割り当てる
- カテゴリ ID は `master/categories.json` に存在するものだけを使う（`node build_master.js` 後に確認）
- 繋がりの弱いカテゴリより、組織の主要業務に直接対応するカテゴリを優先する
- `root` キーは市全体に関わるエントリ（市長室・広報等）用
- 新しい組織を CSV に追加したら `node build_master.js` を再実行し、自動補完された内容を確認する

**更新タイミング:**
- CSV に新しい組織を追加したとき（`node build_master.js` → 自動補完 → 内容確認・修正）
- 組織の所管業務が変わったとき
- 新カテゴリを追加して特定組織に割り当てたいとき

### topic_by_category.json の編集指針

**目的:** カテゴリごとに、記事本文のトピック（担当業務の具体的な内容）の候補文字列を定義する。
記事生成時に、割り当てられたカテゴリのトピック候補からランダムに 1 件選ばれ、タイトル・本文に使われる。

**自動補完の動作:**
`build_master.js` 実行時に、`categories.json` にあって `topic_by_category.json` にないカテゴリへトピックを自動追記する。
自動生成トピックは `"{カテゴリ名}のご案内"` / `"{カテゴリ名}に関するお知らせ"` / `"{カテゴリ名}の申請・手続き"` の 3 件。
**自動補完後は内容を必ず確認し、より具体的なトピックに書き換えてください。**

**フォーマット:**
```json
"カテゴリID": ["トピック文字列", "トピック文字列", ...]
```

**編集ルール:**
- 各カテゴリに少なくとも 3 件以上のトピックを列挙する（多いほど多様性が高まる）
- トピックは「更新・申請の具体的内容」を表す 10〜25 字程度の文字列にする
  - 良い例: `"保育所入所申請手続き"` `"防災訓練の実施情報"`
  - 悪い例: `"保育"` （短すぎる）、`"保育所入所に関する市民向けの各種連絡方法のご案内"` （長すぎる）
- `__generic_topics` はどのカテゴリにも該当トピックがない場合のフォールバック。内容を少なくするほど多様性が下がる
- カテゴリを新設したときは必ず対応エントリを追加する（未登録カテゴリは `__generic_topics` から自動フォールバックされるが適切性が低下する）

**更新タイミング:**
- CSV に新しいカテゴリを追加したとき（`node build_master.js` → 自動補完 → 内容確認・修正）
- 生成記事の内容が単調すぎると感じたとき（トピック候補を増やす）

---

## 疑似乱数 (LCG)

再現性のある出力を保証するため、全スクリプトで共通の LCG を使う。

```js
let seed = config.generation.seed;
function rand() {
  seed = (seed * 1664525 + 1013904223) & 0x7fffffff;
  return seed / 0x7fffffff;
}
```

- `Math.random()` は使用しない
- seed は `config.generation.seed` から取得する
- 生成順序を変えると全出力が変わるため、既存のロジックの呼び出し順を変更する場合は意図的な変更であることをコメントで明記する

---

## 記事フォーマット (output/*.md)

```
---
title: "タイトル文字列"
published: YYYY-MM-DD
updated:   YYYY-MM-DD
categories:
  - カテゴリID
  - カテゴリID
group: "グループID"  # 組織名
---
本文（Markdown）
```

**禁止事項:**
- 本文冒頭に `# タイトル` 見出しを含めない
- `## お問い合わせ` セクションを含めない
- フロントマターの `published > updated` になる日付組み合わせ

---

## ZIPフォーマット (dist_output.js)

- 圧縮: DEFLATE (`zlib.deflateRawSync`)
- CRC-32: 独自実装（`makeCrcTable()` + `crc32()`）
- 文字コードフラグ: `0x0800`（UTF-8）
- ファイル名: `{prefix}_{YYYYMMDD}_{HHmmss}.zip`
- `dist_output.js` に依存するロジック（CRC-32, ZIP バイナリ構造）と同一実装を `test.js` にコピーして独立テストする

---

## テスト規約 (test.js)

- テストランナーは `test.js` 内のミニマル実装を使う（外部ライブラリ不要）
- テスト追加手順:
  1. 対象スイートの `suite(...)` ブロック内に `test('説明', () => { ... })` を追加する
  2. 前提条件が満たされない場合は `skip('理由')` を呼ぶ（テスト失敗ではなくスキップ扱い）
  3. アサーションは Node.js 組み込みの `assert` モジュールを使う
- **スクリプトの主要ロジックを変更したら `node test.js` を実行し全テスト合格を確認する**
- `process.exit(1)` で終了するため CI パイプラインの終了コードでも判定できる

---

## コーディングスタイル

- インデント: **スペース 2 つ**
- 文字列リテラル: テンプレートリテラルまたはシングルクォート（ダブルクォートは YAML フロントマター内のみ）
- セクション区切り: `// ---- セクション名 ----` の形式
- 関数: 宣言形式（`function foo() {}`）をトップレベルに置く
- 変数: `const` を基本とし、再代入が必要な場合のみ `let`（`var` 禁止）
- エラー時は `console.error()` → `process.exit(1)` で明示的に終了する

---

## ディレクトリ構成の規則

| パス | 用途 | git 管理 |
|---|---|---|
| `output/` | 生成記事（再生成可能） | `.gitignore` 対象 |
| `dist/` | 配布 ZIP（再生成可能） | `.gitignore` 対象 |
| `original/` | 参照用原本データ | `.gitignore` 対象 |
| `master/` | 構築済みマスター JSON | **git 管理対象** |
| `stats/` | 統計 MD（再生成可能） | 必要に応じて管理 |

`output/`, `dist/`, `original/` は再生成可能なため git にコミットしない。
