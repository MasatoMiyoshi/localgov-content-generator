// test.js
// 各スクリプトの出力物が壊れていないことを確認する統合テスト + ユニットテスト
// 外部パッケージ不要 — Node.js 組み込みモジュール（fs / path / assert）のみ使用
//
// 使い方: node test.js

'use strict';

const fs     = require('fs');
const path   = require('path');
const assert = require('assert');

const ROOT   = __dirname;
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));

// ====================================================================
//  テストランナー
// ====================================================================

let passed = 0, failed = 0, skipped = 0;
const failures = [];
let currentSuite = '';

function suite(name) {
  currentSuite = name;
  console.log(`\n${name}`);
}

function test(name, fn) {
  try {
    fn();
    process.stdout.write(`  \x1b[32m✓\x1b[0m ${name}\n`);
    passed++;
  } catch (e) {
    if (e instanceof SkipError) {
      process.stdout.write(`  \x1b[33m–\x1b[0m ${name} [スキップ: ${e.message}]\n`);
      skipped++;
    } else {
      process.stdout.write(`  \x1b[31m✗\x1b[0m ${name}\n`);
      process.stdout.write(`      \x1b[33m${e.message}\x1b[0m\n`);
      failed++;
      failures.push({ suite: currentSuite, name, message: e.message });
    }
  }
}

class SkipError extends Error {}
function skip(reason) { throw new SkipError(reason); }

// ====================================================================
//  ユーティリティ（各スクリプトと同一実装で独立テスト可能）
// ====================================================================

// CRC-32 (dist_output.js と同一)
function makeCrcTable() {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
}
const CRC_TABLE = makeCrcTable();
function crc32(buf) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

// フロントマターパース (generate_stats.js と同一)
function parseFrontmatter(content) {
  const match = content.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return null;
  const fm = match[1];
  const titleMatch     = fm.match(/^タイトル:\s*(.+)/m);
  const publishedMatch = fm.match(/^公開日:\s*(\S+)/m);
  const updatedMatch   = fm.match(/^更新日:\s*(\S+)/m);
  const groupIdMatch   = fm.match(/^組織ID:\s*(\S+)/m);
  const catSection     = fm.match(/^カテゴリID:\n((?:\s+- .+\n?)*)/m);
  const categories     = [];
  if (catSection) {
    (catSection[1].match(/- (\S+)/g) || []).forEach(l => categories.push(l.replace('- ', '')));
  }
  const body = content.replace(/^---\n[\s\S]*?\n---\n?/, '').trim();
  return {
    title:      titleMatch     ? titleMatch[1]     : '',
    published:  publishedMatch ? publishedMatch[1] : '',
    updated:    updatedMatch   ? updatedMatch[1]   : '',
    group:      groupIdMatch   ? groupIdMatch[1]   : '',
    categories,
    body,
  };
}

// ZIP EOCD からエントリ総数を読む
function readZipEntryCount(buf) {
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return buf.readUInt16LE(i + 10);
  }
  return -1;
}

// LCG (generate_articles.js と同一)
function makeLcg(seed) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

// ====================================================================
//  1. ユニットテスト
// ====================================================================

suite('ユニットテスト: CRC-32');

test('空バッファの CRC-32 は 0x00000000', () => {
  assert.strictEqual(crc32(Buffer.alloc(0)), 0x00000000);
});

test('"123456789" の CRC-32 は 0xCBF43926 (IEEE 標準テストベクタ)', () => {
  assert.strictEqual(crc32(Buffer.from('123456789', 'ascii')), 0xCBF43926);
});

test('同じバッファで何度呼んでも同じ値を返す', () => {
  const buf = Buffer.from('テストデータ', 'utf8');
  assert.strictEqual(crc32(buf), crc32(buf));
});

suite('ユニットテスト: フロントマターパース');

test('正常なフロントマターをすべてのフィールドでパースできる', () => {
  const md = [
    '---',
    'タイトル: ごみの出し方について',
    '公開日: 2024-04-01',
    '更新日: 2024-06-15',
    'カテゴリ名:',
    '  - ごみ・リサイクル',
    '  - 生活環境',
    'カテゴリID:',
    '  - gomi',
    '  - kankyo',
    '組織名: 生活環境課',
    '組織ID: 140017',
    '---',
    '本文テキスト',
  ].join('\n');
  const r = parseFrontmatter(md);
  assert.strictEqual(r.title,     'ごみの出し方について');
  assert.strictEqual(r.published, '2024-04-01');
  assert.strictEqual(r.updated,   '2024-06-15');
  assert.strictEqual(r.group,     '140017');
  assert.deepStrictEqual(r.categories, ['gomi', 'kankyo']);
  assert.strictEqual(r.body,      '本文テキスト');
});

test('フロントマターのないコンテンツは null を返す', () => {
  assert.strictEqual(parseFrontmatter('フロントマターなし'), null);
});

test('フロントマターのみで本文なしでもパースできる', () => {
  const md = '---\nタイトル: タイトル\n公開日: 2024-01-01\n更新日: 2024-01-01\nカテゴリ名:\n  - 行政\nカテゴリID:\n  - gyosei\n組織名: 市\n組織ID: root\n---\n';
  const r = parseFrontmatter(md);
  assert.ok(r !== null);
  assert.strictEqual(r.body, '');
});

suite('ユニットテスト: LCG 疑似乱数');

test('同じシードで同じ数列を生成する（再現性）', () => {
  const seed = config.generation.seed;
  const lcg1 = makeLcg(seed);
  const lcg2 = makeLcg(seed);
  for (let i = 0; i < 100; i++) {
    assert.strictEqual(lcg1(), lcg2(), `${i} 番目の値が一致しない`);
  }
});

test('LCG の出力が [0, 1) の範囲にある', () => {
  const lcg = makeLcg(config.generation.seed);
  for (let i = 0; i < 1000; i++) {
    const v = lcg();
    assert.ok(v >= 0 && v < 1, `範囲外の値: ${v}`);
  }
});

// ====================================================================
//  2. マスターデータ (build_master.js の出力)
// ====================================================================

suite('master/ — build_master.js の出力');

const MASTER_DIR = path.join(ROOT, config.masterData.dir);
let masterCats   = null;
let masterGroups = null;
let groupCatMap  = null;
let topicData    = null;

test('master/ ディレクトリが存在する', () => {
  assert.ok(fs.existsSync(MASTER_DIR),
    `${MASTER_DIR} が見つかりません。node build_master.js を実行してください。`);
});

test('categories.json が存在し配列形式である', () => {
  const p = path.join(MASTER_DIR, 'categories.json');
  assert.ok(fs.existsSync(p), 'master/categories.json がありません');
  masterCats = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.ok(Array.isArray(masterCats), 'categories.json は配列であること');
  assert.ok(masterCats.length > 0, 'カテゴリが 0 件');
});

test('categories の各エントリに id と name (非空文字列) がある', () => {
  if (!masterCats) skip('categories.json 未読み込み');
  for (const c of masterCats) {
    assert.ok(typeof c.id   === 'string' && c.id,   `id が空: ${JSON.stringify(c)}`);
    assert.ok(typeof c.name === 'string' && c.name, `name が空: ${JSON.stringify(c)}`);
  }
});

test('categories の id が重複していない', () => {
  if (!masterCats) skip('categories.json 未読み込み');
  const ids = masterCats.map(c => c.id);
  const unique = new Set(ids);
  assert.strictEqual(unique.size, ids.length,
    `重複 ID: ${ids.filter((id, i) => ids.indexOf(id) !== i).join(', ')}`);
});

test('groups.json が存在し配列形式である', () => {
  const p = path.join(MASTER_DIR, 'groups.json');
  assert.ok(fs.existsSync(p), 'master/groups.json がありません');
  masterGroups = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.ok(Array.isArray(masterGroups), 'groups.json は配列であること');
  assert.ok(masterGroups.length > 0, 'グループが 0 件');
});

test('groups の各エントリに id と name (非空文字列) がある', () => {
  if (!masterGroups) skip('groups.json 未読み込み');
  for (const g of masterGroups) {
    assert.ok(typeof g.id   === 'string' && g.id,   `id が空: ${JSON.stringify(g)}`);
    assert.ok(typeof g.name === 'string' && g.name, `name が空: ${JSON.stringify(g)}`);
  }
});

test('group_cat_map.json が存在し、キーにグループIDが含まれる', () => {
  const p = path.join(MASTER_DIR, 'group_cat_map.json');
  assert.ok(fs.existsSync(p), 'master/group_cat_map.json がありません');
  groupCatMap = JSON.parse(fs.readFileSync(p, 'utf8'));
  const keys = Object.keys(groupCatMap).filter(k => !k.startsWith('_'));
  assert.ok(keys.length > 0, 'group_cat_map にエントリがありません');
});

test('group_cat_map の全グループ ID が groups.json に存在する (root 含む)', () => {
  if (!groupCatMap || !masterGroups) skip('依存データ未読み込み');
  const valid = new Set([...masterGroups.map(g => g.id), 'root']);
  const unknown = Object.keys(groupCatMap)
    .filter(k => !k.startsWith('_') && !valid.has(k));
  assert.strictEqual(unknown.length, 0,
    `未知のグループ ID: ${unknown.join(', ')}`);
});

test('group_cat_map の各値がカテゴリ ID の配列である', () => {
  if (!groupCatMap) skip('group_cat_map 未読み込み');
  for (const [id, cats] of Object.entries(groupCatMap)) {
    if (id.startsWith('_')) continue;
    assert.ok(Array.isArray(cats), `${id} の値が配列でない`);
    assert.ok(cats.length > 0,    `${id} のカテゴリリストが空`);
  }
});

test('topic_by_category.json に __generic_topics 配列がある', () => {
  const p = path.join(MASTER_DIR, 'topic_by_category.json');
  assert.ok(fs.existsSync(p), 'master/topic_by_category.json がありません');
  topicData = JSON.parse(fs.readFileSync(p, 'utf8'));
  assert.ok(Array.isArray(topicData['__generic_topics']),
    '__generic_topics が配列でない');
  assert.ok(topicData['__generic_topics'].length > 0,
    '__generic_topics が空');
});

test('groups.json の全グループIDが group_cat_map に登録されている (+root)', () => {
  if (!masterGroups || !groupCatMap) skip('依存データ未読み込み');
  const allGroupIds = [...masterGroups.map(g => g.id), 'root'];
  const mapKeys = new Set(Object.keys(groupCatMap).filter(k => !k.startsWith('_')));
  const missing = allGroupIds.filter(id => !mapKeys.has(id));
  assert.strictEqual(missing.length, 0,
    `group_cat_map に未登録のグループID: ${missing.join(', ')}` +
    ' — node build_master.js を実行してください');
});

test('categories.json の全カテゴリIDが topic_by_category に登録されている', () => {
  if (!masterCats || !topicData) skip('依存データ未読み込み');
  const topicKeys = new Set(Object.keys(topicData).filter(k => !k.startsWith('_')));
  const missing = masterCats.filter(c => !topicKeys.has(c.id)).map(c => c.id);
  assert.strictEqual(missing.length, 0,
    `topic_by_category に未登録のカテゴリID: ${missing.join(', ')}` +
    ' — node build_master.js を実行してください');
});

// ====================================================================
//  3. 生成記事 (generate_articles.js の出力)
// ====================================================================

suite('output/ — generate_articles.js の出力');

const OUTPUT_DIR     = path.join(ROOT, 'output');
const EXPECTED_COUNT = config.generation.total;
const DATE_RE        = /^\d{4}-\d{2}-\d{2}$/;
let articleFiles     = [];

test('output/ ディレクトリが存在する', () => {
  assert.ok(fs.existsSync(OUTPUT_DIR),
    'output/ が見つかりません。node generate_articles.js を実行してください。');
});

test(`ファイル数が config.generation.total (${EXPECTED_COUNT}) と一致する`, () => {
  if (!fs.existsSync(OUTPUT_DIR)) skip('output/ なし');
  function collectMd(dir) {
    const result = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) result.push(...collectMd(full));
      else if (entry.name.endsWith('.md')) result.push(full);
    }
    return result;
  }
  articleFiles = collectMd(OUTPUT_DIR).sort();
  assert.strictEqual(articleFiles.length, EXPECTED_COUNT,
    `${articleFiles.length} 件（期待値: ${EXPECTED_COUNT} 件）`);
});

test('ファイル名が article_NNNN.md 形式である', () => {
  if (articleFiles.length === 0) skip('ファイルなし');
  const invalid = articleFiles.filter(f => !/article_\d{4}\.md$/.test(f));
  assert.strictEqual(invalid.length, 0,
    `不正なファイル名: ${invalid.map(f => path.relative(OUTPUT_DIR, f)).join(', ')}`);
});

test('全記事のフロントマターが有効（title/published/updated/group/categories）', () => {
  if (articleFiles.length === 0) skip('ファイルなし');
  const catIds   = new Set((masterCats   || []).map(c => c.id));
  const _allG    = (masterGroups || []).filter(g => g.id !== 'root');
  const _pids    = new Set(
    _allG
      .map(g => ({ self: g.id, parent: g.id.slice(0, -4) + '0000' }))
      .filter(({ self, parent }) => self !== parent && _allG.some(g => g.id === parent))
      .map(({ parent }) => parent)
  );
  const groupIds = new Set(_allG.filter(g => !_pids.has(g.id)).map(g => g.id));
  const errors   = [];

  for (const filePath of articleFiles) {
    const file    = path.relative(OUTPUT_DIR, filePath);
    const content = fs.readFileSync(filePath, 'utf8');
    const a = parseFrontmatter(content);

    if (!a)                          { errors.push(`${file}: フロントマターなし`); continue; }
    if (!a.title)                    errors.push(`${file}: title が空`);
    if (!DATE_RE.test(a.published))  errors.push(`${file}: published 日付形式エラー (${a.published})`);
    if (!DATE_RE.test(a.updated))    errors.push(`${file}: updated 日付形式エラー (${a.updated})`);
    if (a.published > a.updated)     errors.push(`${file}: published (${a.published}) > updated (${a.updated})`);
    if (!a.group)                    errors.push(`${file}: group が空`);
    if (groupIds.size && !groupIds.has(a.group))
                                     errors.push(`${file}: 記事に root または未知のグループ ID (${a.group})`);
    if (a.categories.length === 0)   errors.push(`${file}: categories が空`);
    if (catIds.size) {
      for (const cat of a.categories) {
        if (!catIds.has(cat))        errors.push(`${file}: 未知のカテゴリ ID (${cat})`);
      }
    }
    if (errors.length >= 10) { errors.push('（以下省略）'); break; }
  }
  assert.strictEqual(errors.length, 0, '\n      ' + errors.join('\n      '));
});

test('本文冒頭に "# タイトル" 見出しが含まれない', () => {
  if (articleFiles.length === 0) skip('ファイルなし');
  const found = [];
  for (const filePath of articleFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    const body = content.replace(/^---\n[\s\S]*?\n---\n?/, '');
    if (/^# /.test(body)) found.push(path.relative(OUTPUT_DIR, filePath));
    if (found.length >= 5) { found.push('…'); break; }
  }
  assert.strictEqual(found.length, 0,
    `本文に "# " 見出しあり: ${found.join(', ')}`);
});

test('本文に "## お問い合わせ" セクションが含まれない', () => {
  if (articleFiles.length === 0) skip('ファイルなし');
  const found = [];
  for (const filePath of articleFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    if (/^## お問い合わせ/m.test(content)) found.push(path.relative(OUTPUT_DIR, filePath));
    if (found.length >= 5) { found.push('…'); break; }
  }
  assert.strictEqual(found.length, 0,
    `"## お問い合わせ" あり: ${found.join(', ')}`);
});

test('catCountDist に従い categories 数が [1, 5] の範囲にある', () => {
  if (articleFiles.length === 0) skip('ファイルなし');
  const dist = config.generation.catCountDist;
  const min = Math.min(...dist);
  const max = Math.max(...dist);
  const errors = [];
  for (const filePath of articleFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    const a = parseFrontmatter(content);
    if (!a) continue;
    if (a.categories.length < min || a.categories.length > max)
      errors.push(`${path.relative(OUTPUT_DIR, filePath)}: categories 数 ${a.categories.length} が [${min}, ${max}] 外`);
    if (errors.length >= 5) break;
  }
  assert.strictEqual(errors.length, 0, errors.join('\n      '));
});

test('published の年が dateRange 内にある', () => {
  if (articleFiles.length === 0) skip('ファイルなし');
  const startYear = parseInt(config.generation.dateRange.start.slice(0, 4), 10);
  const endYear   = parseInt(config.generation.dateRange.end.slice(0, 4), 10);
  const errors = [];
  for (const filePath of articleFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    const a = parseFrontmatter(content);
    if (!a || !a.published) continue;
    const y = parseInt(a.published.slice(0, 4), 10);
    if (y < startYear || y > endYear)
      errors.push(`${path.relative(OUTPUT_DIR, filePath)}: published ${a.published} が範囲 [${startYear}, ${endYear}] 外`);
    if (errors.length >= 5) break;
  }
  assert.strictEqual(errors.length, 0, errors.join('\n      '));
});

// ====================================================================
//  4. 統計データ (generate_stats.js の出力)
// ====================================================================

suite('stats/ — generate_stats.js の出力');

const STATS_DIR  = path.join(ROOT, 'stats');
const STAT_FILES = ['summary.md', 'by_group.md', 'by_category.md',
                    'by_date.md', 'distribution.md', 'diversity.md'];

test('stats/ ディレクトリが存在する', () => {
  assert.ok(fs.existsSync(STATS_DIR),
    'stats/ が見つかりません。node generate_stats.js を実行してください。');
});

test('6 つの統計ファイルがすべて存在する', () => {
  if (!fs.existsSync(STATS_DIR)) skip('stats/ なし');
  const missing = STAT_FILES.filter(f => !fs.existsSync(path.join(STATS_DIR, f)));
  assert.strictEqual(missing.length, 0, `不足ファイル: ${missing.join(', ')}`);
});

test('各統計ファイルが空でない', () => {
  if (!fs.existsSync(STATS_DIR)) skip('stats/ なし');
  for (const f of STAT_FILES) {
    const p = path.join(STATS_DIR, f);
    if (!fs.existsSync(p)) continue;
    const size = fs.statSync(p).size;
    assert.ok(size > 0, `${f} が空ファイル`);
  }
});

test('summary.md に多様性指標 V が記録されている', () => {
  const p = path.join(STATS_DIR, 'summary.md');
  if (!fs.existsSync(p)) skip('summary.md なし');
  const content = fs.readFileSync(p, 'utf8');
  assert.ok(/多様性指標.*V/.test(content), 'summary.md に "多様性指標 V" が見つからない');
});

test('diversity.md の V スコアが [0, 1] の範囲にある', () => {
  const p = path.join(STATS_DIR, 'diversity.md');
  if (!fs.existsSync(p)) skip('diversity.md なし');
  const content = fs.readFileSync(p, 'utf8');
  const m = content.match(/\bV\s*=\s*([\d.]+)/);
  assert.ok(m, 'diversity.md に "V = ..." の形式が見つからない');
  const v = parseFloat(m[1]);
  assert.ok(v >= 0 && v <= 1, `V = ${v} が [0, 1] の範囲外`);
});

test('summary.md の記事総数が output/ のファイル数と一致する', () => {
  const p = path.join(STATS_DIR, 'summary.md');
  if (!fs.existsSync(p) || articleFiles.length === 0) skip('依存データなし');
  const content = fs.readFileSync(p, 'utf8');
  const m = content.match(/総記事数[^\d]*(\d+)/);
  if (!m) skip('summary.md の形式が想定外（テストをスキップ）');
  assert.strictEqual(parseInt(m[1], 10), articleFiles.length,
    `summary 総数 ${m[1]} ≠ output ファイル数 ${articleFiles.length}`);
});

// ====================================================================
//  5. 配布パッケージ (dist_output.js の出力)
// ====================================================================

suite('dist/ — dist_output.js の出力');

const DIST_DIR = path.join(ROOT, 'dist');

test('dist/ ディレクトリが存在する', () => {
  assert.ok(fs.existsSync(DIST_DIR),
    'dist/ が見つかりません。node dist_output.js を実行してください。');
});

test('dist/ に .zip ファイルが 1 つ以上ある', () => {
  if (!fs.existsSync(DIST_DIR)) skip('dist/ なし');
  const zips = fs.readdirSync(DIST_DIR).filter(f => f.endsWith('.zip'));
  assert.ok(zips.length > 0, '.zip ファイルが見つかりません');
});

test('最新 ZIP の先頭が PK シグネチャ (0x04034b50) である', () => {
  if (!fs.existsSync(DIST_DIR)) skip('dist/ なし');
  const zips = fs.readdirSync(DIST_DIR).filter(f => f.endsWith('.zip')).sort().reverse();
  if (zips.length === 0) skip('.zip なし');
  const hdr = Buffer.alloc(4);
  const fd  = fs.openSync(path.join(DIST_DIR, zips[0]), 'r');
  fs.readSync(fd, hdr, 0, 4, 0);
  fs.closeSync(fd);
  assert.strictEqual(hdr.readUInt32LE(0), 0x04034b50,
    `ZIP シグネチャが不正: 0x${hdr.readUInt32LE(0).toString(16)}`);
});

test('最新 ZIP のエントリ数が output/ のファイル数と一致する', () => {
  if (!fs.existsSync(DIST_DIR)) skip('dist/ なし');
  const zips = fs.readdirSync(DIST_DIR).filter(f => f.endsWith('.zip')).sort().reverse();
  if (zips.length === 0 || articleFiles.length === 0) skip('依存データなし');
  const buf   = fs.readFileSync(path.join(DIST_DIR, zips[0]));
  const count = readZipEntryCount(buf);
  assert.strictEqual(count, articleFiles.length,
    `ZIP エントリ数 ${count} ≠ output ファイル数 ${articleFiles.length}`);
});

test('最新 ZIP のファイルサイズが 0 より大きい', () => {
  if (!fs.existsSync(DIST_DIR)) skip('dist/ なし');
  const zips = fs.readdirSync(DIST_DIR).filter(f => f.endsWith('.zip')).sort().reverse();
  if (zips.length === 0) skip('.zip なし');
  const size = fs.statSync(path.join(DIST_DIR, zips[0])).size;
  assert.ok(size > 0, 'ZIP サイズが 0');
});

// ====================================================================
//  結果サマリー
// ====================================================================

const total = passed + failed + skipped;
console.log(`\n${'─'.repeat(52)}`);
const skipMsg  = skipped > 0 ? `, \x1b[33m${skipped} スキップ\x1b[0m` : '';
if (failed === 0) {
  console.log(`\x1b[32m✓ 全 ${total} テスト中 ${passed} 合格${skipMsg}\x1b[0m`);
} else {
  console.log(`\x1b[31m✗ ${failed} / ${total} テスト失敗${skipMsg}\x1b[0m`);
  console.log('\n失敗一覧:');
  for (const f of failures) {
    console.log(`  [\x1b[90m${f.suite}\x1b[0m] ${f.name}`);
    console.log(`    \x1b[33m→ ${f.message}\x1b[0m`);
  }
  process.exit(1);
}
