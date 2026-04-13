// 統計データ生成スクリプト
// outputフォルダの記事mdファイルを読み込み、stats以下にmdファイルで出力する

const fs = require('fs');
const path = require('path');

const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));

const CITY = config.localgov.name;

const OUTPUT_DIR = path.join(__dirname, 'output');
const STATS_DIR = path.join(__dirname, 'stats');
if (!fs.existsSync(STATS_DIR)) fs.mkdirSync(STATS_DIR, { recursive: true });

// ---- グループ・カテゴリのマスター（master/ JSON から読み込み） ----

const MASTER_DIR = path.join(__dirname, config.masterData.dir);
function loadMaster(file) {
  return JSON.parse(fs.readFileSync(path.join(MASTER_DIR, file), 'utf8'));
}

const _groups = loadMaster('groups.json');
const GROUP_NAMES = Object.fromEntries(_groups.map(g => [g.id, g.name]));
GROUP_NAMES['root'] = CITY;

const _cats = loadMaster('categories.json');
const CAT_NAMES = Object.fromEntries(_cats.map(c => [c.id, c.name]));

// ---- フロントマターパース ----

function parseFrontmatter(content) {
  const match = content.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return null;
  const fm = match[1];

  const titleMatch     = fm.match(/^タイトル:\s*(.+)/m);
  const publishedMatch = fm.match(/^公開日:\s*(\S+)/m);
  const updatedMatch   = fm.match(/^更新日:\s*(\S+)/m);
  const groupIdMatch   = fm.match(/^組織ID:\s*(\S+)/m);

  // カテゴリID: 複数行リスト
  const catSection = fm.match(/^カテゴリID:\n((?:\s+- .+\n?)*)/m);
  const categories = [];
  if (catSection) {
    const lines = catSection[1].match(/- (\S+)/g) || [];
    lines.forEach(l => categories.push(l.replace('- ', '')));
  }

  // 本文（フロントマター除去後）
  const body = content.replace(/^---\n[\s\S]*?\n---\n?/, '').trim();

  return {
    title:       titleMatch     ? titleMatch[1]     : '',
    titleLength: titleMatch     ? titleMatch[1].length : 0,
    published:   publishedMatch ? publishedMatch[1] : '',
    updated:     updatedMatch   ? updatedMatch[1]   : '',
    group:       groupIdMatch   ? groupIdMatch[1]   : '',
    categories,
    bodyLength:  body.length,
  };
}

// ---- 記事読み込み（output/ 以下を再帰的に収集） ----

function collectMdFiles(dir) {
  const result = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...collectMdFiles(full));
    else if (entry.name.endsWith('.md')) result.push(full);
  }
  return result.sort();
}

const mdFiles = collectMdFiles(OUTPUT_DIR);
const articles = [];

for (const filePath of mdFiles) {
  const content = fs.readFileSync(filePath, 'utf8');
  const parsed = parseFrontmatter(content);
  if (parsed) {
    parsed.file = path.relative(OUTPUT_DIR, filePath);
    articles.push(parsed);
  }
}

const total = articles.length;
console.log(`記事数: ${total}`);

// ---- 集計 ----

// グループ別記事数
const byGroup = {};
for (const a of articles) {
  const key = a.group;
  if (!byGroup[key]) byGroup[key] = [];
  byGroup[key].push(a);
}

// カテゴリ別記事数（延べ）
const byCat = {};
for (const a of articles) {
  for (const c of a.categories) {
    if (!byCat[c]) byCat[c] = [];
    byCat[c].push(a);
  }
}

// 公開年別記事数
const byYear = {};
for (const a of articles) {
  const y = a.published.slice(0, 4);
  if (!byYear[y]) byYear[y] = [];
  byYear[y].push(a);
}

// 公開月別記事数（YYYY-MM）
const byMonth = {};
for (const a of articles) {
  const ym = a.published.slice(0, 7);
  if (!byMonth[ym]) byMonth[ym] = [];
  byMonth[ym].push(a);
}

// カテゴリ数分布
const byCatCount = {};
for (const a of articles) {
  const n = a.categories.length;
  if (!byCatCount[n]) byCatCount[n] = 0;
  byCatCount[n]++;
}

// 本文字数分布
function bodyLenLabel(len) {
  if (len < 100)  return '〜99字';
  if (len < 300)  return '100〜299字';
  if (len < 600)  return '300〜599字';
  if (len < 1000) return '600〜999字';
  if (len < 2000) return '1000〜1999字';
  return '2000字以上';
}
const BODY_LEN_ORDER = ['〜99字', '100〜299字', '300〜599字', '600〜999字', '1000〜1999字', '2000字以上'];
const byBodyLen = {};
for (const a of articles) {
  const label = bodyLenLabel(a.bodyLength);
  if (!byBodyLen[label]) byBodyLen[label] = 0;
  byBodyLen[label]++;
}

// 更新日と公開日の差（日数）分布
function daysDiff(a, b) {
  return Math.round((new Date(b) - new Date(a)) / (1000 * 60 * 60 * 24));
}
const diffBuckets = { '0日（同日更新）': 0, '1〜30日': 0, '31〜180日': 0, '181〜365日': 0, '366日以上': 0 };
for (const a of articles) {
  const d = daysDiff(a.published, a.updated);
  if (d === 0) diffBuckets['0日（同日更新）']++;
  else if (d <= 30)  diffBuckets['1〜30日']++;
  else if (d <= 180) diffBuckets['31〜180日']++;
  else if (d <= 365) diffBuckets['181〜365日']++;
  else               diffBuckets['366日以上']++;
}

// ---- ヘルパー ----

function pct(n) {
  return ((n / total) * 100).toFixed(1) + '%';
}

function now() {
  const d = new Date(config.stats.asOf);
  return `${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日`;
}

// ---- 多様性指標（Diversity Score） ----
// V = α*tanh(CV_title) + β*tanh(CV_body) + γ*tanh(CV_cats) + δ*H_norm
// CV = std/mean（変動係数）、H_norm = 正規化シャノンエントロピー [0,1]

const { alpha, beta, gamma, delta } = config.stats.diversityWeights;

function arrMean(arr) {
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}
function arrStd(arr) {
  const m = arrMean(arr);
  return Math.sqrt(arr.reduce((s, x) => s + (x - m) ** 2, 0) / arr.length);
}
function cvOf(arr) {
  const m = arrMean(arr);
  return m > 0 ? arrStd(arr) / m : 0;
}
function shannonEntropyNorm(counts) {
  const tot = counts.reduce((a, b) => a + b, 0);
  const n = counts.filter(c => c > 0).length;
  if (n <= 1) return 0;
  const H = -counts
    .filter(c => c > 0)
    .reduce((s, c) => s + (c / tot) * Math.log2(c / tot), 0);
  return H / Math.log2(n);
}

const _titleLens = articles.map(a => a.titleLength);
const _bodyLens  = articles.map(a => a.bodyLength);
const _catCounts = articles.map(a => a.categories.length);
const _catFreqs  = Object.values(byCat).map(a => a.length);

const cvTitle = cvOf(_titleLens);
const cvBody  = cvOf(_bodyLens);
const cvCats  = cvOf(_catCounts);
const hCats   = shannonEntropyNorm(_catFreqs);

// tanhはCVを滑らかに [0,1] に写す（V大 → 1に近づく）
const sTitle = Math.tanh(cvTitle);
const sBody  = Math.tanh(cvBody);
const sCats  = Math.tanh(cvCats);
const sH     = hCats;

const V = alpha * sTitle + beta * sBody + gamma * sCats + delta * sH;

// ---- 出力: グループ別記事数 ----

{
  const sorted = Object.entries(byGroup).sort((a, b) => b[1].length - a[1].length);
  const lines = [];
  lines.push(`# グループ別 記事数`);
  lines.push(``);
  lines.push(`集計日: ${now()}　対象記事数: ${total}件`);
  lines.push(``);
  lines.push(`| 順位 | グループID | グループ名 | 記事数 | 割合 |`);
  lines.push(`|---:|---|---|---:|---:|`);
  sorted.forEach(([gid, arts], i) => {
    const name = GROUP_NAMES[gid] || gid;
    lines.push(`| ${i + 1} | \`${gid}\` | ${name} | ${arts.length} | ${pct(arts.length)} |`);
  });
  lines.push(``);
  lines.push(`## サマリー`);
  lines.push(``);
  lines.push(`- グループ数: ${sorted.length}`);
  lines.push(`- 最多: ${GROUP_NAMES[sorted[0][0]] || sorted[0][0]}（${sorted[0][1].length}件）`);
  lines.push(`- 最少: ${GROUP_NAMES[sorted[sorted.length-1][0]] || sorted[sorted.length-1][0]}（${sorted[sorted.length-1][1].length}件）`);
  const avg = (total / sorted.length).toFixed(1);
  lines.push(`- 平均: ${avg}件/グループ`);
  lines.push(``);

  fs.writeFileSync(path.join(STATS_DIR, 'by_group.md'), lines.join('\n'), 'utf8');
  console.log('by_group.md 出力完了');
}

// ---- 出力: カテゴリ別記事数 ----

{
  const sorted = Object.entries(byCat).sort((a, b) => b[1].length - a[1].length);
  const lines = [];
  lines.push(`# カテゴリ別 記事数`);
  lines.push(``);
  lines.push(`集計日: ${now()}　対象記事数: ${total}件（カテゴリは複数付与可のため延べ数）`);
  lines.push(``);
  lines.push(`| 順位 | カテゴリID | カテゴリ名 | 記事数（延べ） | 割合 |`);
  lines.push(`|---:|---|---|---:|---:|`);
  sorted.forEach(([cid, arts], i) => {
    const name = CAT_NAMES[cid] || cid;
    lines.push(`| ${i + 1} | \`${cid}\` | ${name} | ${arts.length} | ${pct(arts.length)} |`);
  });
  lines.push(``);
  lines.push(`## サマリー`);
  lines.push(``);
  const totalCatAssigned = Object.values(byCat).reduce((s, a) => s + a.length, 0);
  lines.push(`- 使用カテゴリ数: ${sorted.length}`);
  lines.push(`- カテゴリ延べ割当数: ${totalCatAssigned}`);
  lines.push(`- 平均カテゴリ数/記事: ${(totalCatAssigned / total).toFixed(2)}`);
  lines.push(`- 最多カテゴリ: ${CAT_NAMES[sorted[0][0]] || sorted[0][0]}（${sorted[0][1].length}件）`);
  lines.push(`- 最少カテゴリ: ${CAT_NAMES[sorted[sorted.length-1][0]] || sorted[sorted.length-1][0]}（${sorted[sorted.length-1][1].length}件）`);
  lines.push(``);

  fs.writeFileSync(path.join(STATS_DIR, 'by_category.md'), lines.join('\n'), 'utf8');
  console.log('by_category.md 出力完了');
}

// ---- 出力: 公開年別・月別記事数 ----

{
  const lines = [];
  lines.push(`# 公開日別 記事数`);
  lines.push(``);
  lines.push(`集計日: ${now()}　対象記事数: ${total}件`);
  lines.push(``);

  // 年別
  lines.push(`## 年別`);
  lines.push(``);
  lines.push(`| 年 | 記事数 | 割合 |`);
  lines.push(`|---|---:|---:|`);
  Object.keys(byYear).sort().forEach(y => {
    lines.push(`| ${y}年 | ${byYear[y].length} | ${pct(byYear[y].length)} |`);
  });
  lines.push(``);

  // 月別
  lines.push(`## 年月別`);
  lines.push(``);
  lines.push(`| 年月 | 記事数 | 棒グラフ |`);
  lines.push(`|---|---:|---|`);
  const maxMonth = Math.max(...Object.values(byMonth).map(a => a.length));
  Object.keys(byMonth).sort().forEach(ym => {
    const cnt = byMonth[ym].length;
    const bar = '█'.repeat(Math.round((cnt / maxMonth) * 20));
    lines.push(`| ${ym} | ${cnt} | ${bar} |`);
  });
  lines.push(``);

  fs.writeFileSync(path.join(STATS_DIR, 'by_date.md'), lines.join('\n'), 'utf8');
  console.log('by_date.md 出力完了');
}

// ---- 出力: カテゴリ数・本文字数・更新差分布 ----

{
  const lines = [];
  lines.push(`# 記事属性 分布統計`);
  lines.push(``);
  lines.push(`集計日: ${now()}　対象記事数: ${total}件`);
  lines.push(``);

  // カテゴリ数分布
  lines.push(`## カテゴリ付与数の分布`);
  lines.push(``);
  lines.push(`| カテゴリ数 | 記事数 | 割合 |`);
  lines.push(`|---:|---:|---:|`);
  Object.keys(byCatCount).map(Number).sort((a, b) => a - b).forEach(n => {
    lines.push(`| ${n} | ${byCatCount[n]} | ${pct(byCatCount[n])} |`);
  });
  lines.push(``);

  // 本文字数分布
  lines.push(`## 本文字数の分布`);
  lines.push(``);
  lines.push(`| 本文字数 | 記事数 | 割合 |`);
  lines.push(`|---|---:|---:|`);
  BODY_LEN_ORDER.forEach(label => {
    const cnt = byBodyLen[label] || 0;
    lines.push(`| ${label} | ${cnt} | ${pct(cnt)} |`);
  });
  const lens = articles.map(a => a.bodyLength);
  const avgLen = (lens.reduce((a, b) => a + b, 0) / lens.length).toFixed(0);
  const maxLen = Math.max(...lens);
  const minLen = Math.min(...lens);
  lines.push(``);
  lines.push(`- 最短: ${minLen}字`);
  lines.push(`- 最長: ${maxLen}字`);
  lines.push(`- 平均: ${avgLen}字`);
  lines.push(``);

  // 更新差分布
  lines.push(`## 公開日〜更新日の日数差 分布`);
  lines.push(``);
  lines.push(`| 差分 | 記事数 | 割合 |`);
  lines.push(`|---|---:|---:|`);
  Object.keys(diffBuckets).forEach(label => {
    lines.push(`| ${label} | ${diffBuckets[label]} | ${pct(diffBuckets[label])} |`);
  });
  lines.push(``);

  fs.writeFileSync(path.join(STATS_DIR, 'distribution.md'), lines.join('\n'), 'utf8');
  console.log('distribution.md 出力完了');
}

// ---- 出力: 多様性指標（diversity.md） ----

{
  const lines = [];
  lines.push(`# 多様性指標（Diversity Score）`);
  lines.push(``);
  lines.push(`集計日: ${now()}　対象記事数: ${total}件`);
  lines.push(``);
  lines.push(`## 定義`);
  lines.push(``);
  lines.push(`多様性指標 V は、各要素の分散度・エントロピーを重み付き合成した [0, 1] のスコアです。`);
  lines.push(``);
  lines.push(`\`\`\``);
  lines.push(`V = α · tanh(CV_title) + β · tanh(CV_body) + γ · tanh(CV_cats) + δ · H_norm`);
  lines.push(``);
  lines.push(`  CV      = 標準偏差 / 平均（変動係数）`);
  lines.push(`  tanh()  = CV を [0,1] に写す（大きいほど 1 に近づく）`);
  lines.push(`  H_norm  = カテゴリ分布の正規化シャノンエントロピー ∈ [0,1]`);
  lines.push(`\`\`\``);
  lines.push(``);
  lines.push(`## 重み設定（config.json: stats.diversityWeights）`);
  lines.push(``);
  lines.push(`| パラメータ | 値 | 対応要素 |`);
  lines.push(`|---|---:|---|`);
  lines.push(`| α (alpha) | ${alpha} | タイトル文字数の分散 |`);
  lines.push(`| β (beta)  | ${beta} | 本文字数の分散 |`);
  lines.push(`| γ (gamma) | ${gamma} | カテゴリ数の分散 |`);
  lines.push(`| δ (delta) | ${delta} | カテゴリ分布のエントロピー |`);
  lines.push(`| 合計 | ${(alpha+beta+gamma+delta).toFixed(2)} | |`);
  lines.push(``);
  lines.push(`## 各要素の計算結果`);
  lines.push(``);
  lines.push(`| 要素 | 導出値 | tanh/H_norm | 重み | 寄与スコア |`);
  lines.push(`|---|---:|---:|---:|---:|`);
  lines.push(`| タイトル文字数 CV | ${cvTitle.toFixed(4)} | ${sTitle.toFixed(4)} | ${alpha} | ${(alpha*sTitle).toFixed(4)} |`);
  lines.push(`| 本文字数 CV | ${cvBody.toFixed(4)} | ${sBody.toFixed(4)} | ${beta} | ${(beta*sBody).toFixed(4)} |`);
  lines.push(`| カテゴリ数 CV | ${cvCats.toFixed(4)} | ${sCats.toFixed(4)} | ${gamma} | ${(gamma*sCats).toFixed(4)} |`);
  lines.push(`| カテゴリ分布 H_norm | ${hCats.toFixed(4)} | ${sH.toFixed(4)} | ${delta} | ${(delta*sH).toFixed(4)} |`);
  lines.push(``);
  lines.push(`## **多様性指標 V = ${V.toFixed(4)}**`);
  lines.push(``);
  lines.push(`> V は 0 ∈ 1 の範囲。重み合計が 1.0 のとき、V = 1 が最大多様性。`);
  lines.push(``);
  lines.push(`## 参考: 各要素の記述統計`);
  lines.push(``);
  lines.push(`| 指標 | 平均 | 標準偏差 | 最小 | 最大 | CV |`);
  lines.push(`|---|---:|---:|---:|---:|---:|`);
  const tlMean = arrMean(_titleLens);
  const tlStd  = arrStd(_titleLens);
  const blMean = arrMean(_bodyLens);
  const blStd  = arrStd(_bodyLens);
  const ccMean = arrMean(_catCounts);
  const ccStd  = arrStd(_catCounts);
  lines.push(`| タイトル文字数 | ${tlMean.toFixed(1)} | ${tlStd.toFixed(1)} | ${Math.min(..._titleLens)} | ${Math.max(..._titleLens)} | ${cvTitle.toFixed(4)} |`);
  lines.push(`| 本文字数 | ${blMean.toFixed(1)} | ${blStd.toFixed(1)} | ${Math.min(..._bodyLens)} | ${Math.max(..._bodyLens)} | ${cvBody.toFixed(4)} |`);
  lines.push(`| カテゴリ数 | ${ccMean.toFixed(2)} | ${ccStd.toFixed(2)} | ${Math.min(..._catCounts)} | ${Math.max(..._catCounts)} | ${cvCats.toFixed(4)} |`);
  lines.push(``);

  fs.writeFileSync(path.join(STATS_DIR, 'diversity.md'), lines.join('\n'), 'utf8');
  console.log('diversity.md 出力完了');
}

// ---- 出力: サマリー ----

{
  const groupSorted = Object.entries(byGroup).sort((a, b) => b[1].length - a[1].length);
  const catSorted   = Object.entries(byCat).sort((a, b) => b[1].length - a[1].length);
  const yearSorted  = Object.keys(byYear).sort();

  const lines = [];
  lines.push(`# 記事データ 統計サマリー`);
  lines.push(``);
  lines.push(`集計日: ${now()}`);
  lines.push(``);
  lines.push(`## 基本情報`);
  lines.push(``);
  lines.push(`| 項目 | 値 |`);
  lines.push(`|---|---|`);
  lines.push(`| 総記事数 | ${total}件 |`);
  lines.push(`| グループ数 | ${groupSorted.length} |`);
  lines.push(`| 使用カテゴリ数 | ${catSorted.length} |`);
  lines.push(`| 公開年範囲 | ${yearSorted[0]}年〜${yearSorted[yearSorted.length-1]}年 |`);
  const lens = articles.map(a => a.bodyLength);
  lines.push(`| 本文平均字数 | ${(lens.reduce((a,b)=>a+b,0)/lens.length).toFixed(0)}字 |`);
  lines.push(`| 本文最短字数 | ${Math.min(...lens)}字 |`);
  lines.push(`| 本文最長字数 | ${Math.max(...lens)}字 |`);
  const totalCatAssigned = Object.values(byCat).reduce((s, a) => s + a.length, 0);
  lines.push(`| 平均カテゴリ数/記事 | ${(totalCatAssigned / total).toFixed(2)} |`);
  lines.push(`| **多様性指標 V** | **${V.toFixed(4)}** |`);
  lines.push(``);
  lines.push(`> V = α·tanh(CV_title) + β·tanh(CV_body) + γ·tanh(CV_cats) + δ·H_norm ∈ [0, 1]。詳細は [diversity.md](diversity.md) 参照。`);
  lines.push(``);
  lines.push(`## グループ別 TOP 10`);
  lines.push(``);
  lines.push(`| 順位 | グループ名 | 記事数 |`);
  lines.push(`|---:|---|---:|`);
  groupSorted.slice(0, 10).forEach(([gid, arts], i) => {
    lines.push(`| ${i+1} | ${GROUP_NAMES[gid] || gid} | ${arts.length} |`);
  });
  lines.push(``);
  lines.push(`## カテゴリ別 TOP 10`);
  lines.push(``);
  lines.push(`| 順位 | カテゴリ名 | 記事数（延べ） |`);
  lines.push(`|---:|---|---:|`);
  catSorted.slice(0, 10).forEach(([cid, arts], i) => {
    lines.push(`| ${i+1} | ${CAT_NAMES[cid] || cid} | ${arts.length} |`);
  });
  lines.push(``);
  lines.push(`## 年別 記事数`);
  lines.push(``);
  lines.push(`| 年 | 記事数 |`);
  lines.push(`|---|---:|`);
  yearSorted.forEach(y => {
    lines.push(`| ${y}年 | ${byYear[y].length} |`);
  });
  lines.push(``);
  lines.push(`## 詳細ファイル一覧`);
  lines.push(``);
  lines.push(`| ファイル | 内容 |`);
  lines.push(`|---|---|`);
  lines.push(`| [by_group.md](by_group.md) | グループ別記事数（全グループ） |`);
  lines.push(`| [by_category.md](by_category.md) | カテゴリ別記事数（全カテゴリ） |`);
  lines.push(`| [by_date.md](by_date.md) | 公開年別・年月別記事数 |`);
  lines.push(`| [distribution.md](distribution.md) | カテゴリ数・本文字数・更新差分の分布 |`);
  lines.push(`| [diversity.md](diversity.md) | 多様性指標スコア（計算値・内訳） |`);
  lines.push(``);

  fs.writeFileSync(path.join(STATS_DIR, 'summary.md'), lines.join('\n'), 'utf8');
  console.log('summary.md 出力完了');
}

console.log(`\n統計出力完了 -> ${STATS_DIR}`);
