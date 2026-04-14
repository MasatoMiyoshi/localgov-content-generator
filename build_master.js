// マスターデータ構築スクリプト
// categories_*.csv と groups_*.csv を読み込み、master/ 以下に JSON を出力します。
// 使い方: node build_master.js
//          node build_master.js --categories categories_20270101.csv --groups groups_20270101.csv

const fs   = require('fs');
const path = require('path');

// ---- 引数パース ----
const args = process.argv.slice(2);
function getArg(name) {
  const idx = args.indexOf('--' + name);
  return idx !== -1 ? args[idx + 1] : null;
}

// ---- 設定読み込み ----
const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
const masterCfg = config.masterData;

const ROOT_DIR   = __dirname;
const MASTER_DIR = path.join(ROOT_DIR, masterCfg.dir);
if (!fs.existsSync(MASTER_DIR)) fs.mkdirSync(MASTER_DIR, { recursive: true });

// CSV ファイルパスを解決する。
// 優先順: コマンドライン引数 > config.json > フォルダ内の最新ファイル
function resolveCsv(argName, configFile, pattern) {
  const fromArg = getArg(argName);
  if (fromArg) return path.resolve(ROOT_DIR, fromArg);

  if (configFile) {
    const p = path.resolve(ROOT_DIR, configFile);
    if (fs.existsSync(p)) return p;
  }

  // フォルダ内で pattern に一致する最新ファイル (日付降順)
  const files = fs.readdirSync(ROOT_DIR)
    .filter(f => pattern.test(f))
    .sort()
    .reverse();
  if (files.length === 0) throw new Error(`CSV が見つかりません (pattern: ${pattern})`);
  return path.join(ROOT_DIR, files[0]);
}

const CAT_CSV_PATH   = resolveCsv('categories', masterCfg.categoriesCsv, /^categories_\d+\.csv$/);
const GROUP_CSV_PATH = resolveCsv('groups',     masterCfg.groupsCsv,     /^groups_\d+\.csv$/);

console.log(`カテゴリ CSV : ${path.relative(ROOT_DIR, CAT_CSV_PATH)}`);
console.log(`グループ CSV : ${path.relative(ROOT_DIR, GROUP_CSV_PATH)}`);

// ---- CSV パース共通 ----
function parseCsvLines(filePath) {
  return fs.readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .map(line => line.split(','))
    .filter(cols => cols.some(c => c.trim()));
}

// ---- カテゴリ CSV → categories.json ----
// 列定義: 階層1, 階層2, 階層3, カテゴリID, ...(余剰列は無視)
function buildCategories(csvPath) {
  const lines = parseCsvLines(csvPath);
  const header = lines[0].map(c => c.trim());
  // ヘッダー行をスキップ
  const rows = lines.slice(1);

  const categories = [];
  const seenIds = new Map(); // id -> index in categories
  const dupWarnings = [];
  for (const cols of rows) {
    const h1   = (cols[0] || '').trim();
    const h2   = (cols[1] || '').trim();
    const h3   = (cols[2] || '').trim();
    const id   = (cols[3] || '').trim();

    if (!id) continue; // IDが空の行はスキップ

    // 最も具体的な階層の名称を使用
    const name = h3 || h2 || h1;
    if (!name) continue;

    if (seenIds.has(id)) {
      // 先発エントリを優先（first-wins）—重複は警告のみ
      dupWarnings.push(`警告: カテゴリ ID 「${id}」が重複しています。` +
        `前回 ("${categories[seenIds.get(id)].name}") を優先して "${name}" を無視します。`);
      continue;
    }
    seenIds.set(id, categories.length);
    categories.push({ id, name });
  }
  if (dupWarnings.length > 0) {
    console.warn(`\n重複 ID 検出 (${dupWarnings.length} 件):`);
    dupWarnings.forEach(w => console.warn(`  ${w}`));
  }
  return categories;
}

// ---- グループ CSV → groups.json + 内部用階層マップ ----
// 列定義: 階層1(市), 階層2(部), 階層3(課), 英語名, グループID
// 戻り値: { groups: [{id, name}], hierarchy: {id: {engName, parentId}} }
//   groups    → groups.json 出力用（形式は従来通り）
//   hierarchy → group_cat_map 自動補完で使用する内部データ（出力しない）
function buildGroupsWithHierarchy(csvPath) {
  const lines = parseCsvLines(csvPath);
  const rows  = lines.slice(1); // ヘッダー行をスキップ

  const groups    = [];
  const hierarchy = {}; // {groupId: {engName, parentId}}
  const seenIds   = new Set();
  let currentDeptId = null; // 直近の部レベルID（課の親を追跡するため）

  for (const cols of rows) {
    const h1  = (cols[0] || '').trim();
    const h2  = (cols[1] || '').trim();
    const h3  = (cols[2] || '').trim();
    const eng = (cols[3] || '').trim();
    const id  = (cols[4] || '').trim();

    if (!id) continue;
    if (seenIds.has(id)) continue; // 重複スキップ（first-wins）

    const name = h3 || h2 || h1;
    if (!name) continue;

    // 階層レベルに応じて親IDを決定（CSV は親→子の順で並んでいる前提）
    let parentId = null;
    if (h3) {
      parentId = currentDeptId; // 課レベル → 親は直近の部
    } else if (h2) {
      parentId = 'root';        // 部レベル → 親は市（root）
      currentDeptId = id;       // 次の課の親として記録
    }
    // h1 のみ（市レベル）は parentId = null のまま

    seenIds.add(id);
    groups.push({ id, name });
    hierarchy[id] = { engName: eng, parentId };
  }
  return { groups, hierarchy };
}

// ---- group_cat_map.json の自動補完 ----
// 既存エントリは保持し、未登録グループのみ追記する。
// カテゴリの推定: (1) グループ英語名にカテゴリIDが含まれる、(2) 親グループのエントリを継承。
// どちらでも候補が得られない場合は空配列を設定し警告を出す。
function updateGroupCatMap(groups, categories, hierarchy, mapPath) {
  const existing = fs.existsSync(mapPath)
    ? JSON.parse(fs.readFileSync(mapPath, 'utf8'))
    : { '_comment': 'グループID → 関連カテゴリIDリスト。' };

  const catIdSet = new Set(categories.map(c => c.id));
  const newEntries = [];

  for (const { id, name } of groups) {
    if (id in existing) continue; // 既存エントリは変更しない

    const { engName = '', parentId = null } = hierarchy[id] || {};

    // (1) グループ英語名のサブストリングと一致するカテゴリID（3文字以上）
    const bySubstr = categories
      .filter(c => c.id.length >= 3 && engName.includes(c.id))
      .map(c => c.id);

    // (2) 親グループのエントリを継承（処理順が階層順なので、新規追加分も参照できる）
    const fromParent = (parentId && Array.isArray(existing[parentId]))
      ? existing[parentId].filter(cid => catIdSet.has(cid))
      : [];

    // マージ・重複除去・上限5件
    const merged    = [...new Set([...bySubstr, ...fromParent])];
    const suggested = merged.slice(0, 5);

    existing[id] = suggested;
    newEntries.push({ id, name, suggested });
  }

  if (newEntries.length === 0) {
    console.log('\ngroup_cat_map.json: 新規グループなし（更新不要）');
    return;
  }

  fs.writeFileSync(mapPath, JSON.stringify(existing, null, 2), 'utf8');
  console.log(`\ngroup_cat_map.json: ${newEntries.length} 件追加 ※ 内容を確認し必要に応じて修正してください`);
  for (const { id, name, suggested } of newEntries) {
    if (suggested.length === 0) {
      console.warn(`  !要確認: "${id}" (${name}) — カテゴリを自動特定できませんでした。手動で設定してください。`);
    } else {
      console.log(`  追加: "${id}" (${name}) → [${suggested.join(', ')}]`);
    }
  }
}

// ---- group_topic_map.json の自動補完 ----
// 既存エントリは保持し、未登録グループのみグループ名を使った定型トピックで追記する。
// 自動生成トピックは汎用的な表現のため、内容を確認してグループの所管業務に合わせた具体的な表現に置き換えてください。
function updateGroupTopicMap(groups, groupCatMap, topicByCategory, genericTopics, mapPath) {
  const existing = fs.existsSync(mapPath)
    ? JSON.parse(fs.readFileSync(mapPath, 'utf8'))
    : { '_comment': 'グループID → そのグループ固有の記事トピック候補。' };

  let addedCount = 0;
  const newEntries = [];

  for (const { id, name } of groups) {
    if (id in existing) continue; // 既存エントリは変更しない

    // グループのマップカテゴリの中から最初にトピックが存在するカテゴリを使う
    const relatedCats = Array.isArray(groupCatMap[id]) ? groupCatMap[id] : [];
    let baseTopics = [];
    for (const cid of relatedCats) {
      const topics = topicByCategory[cid];
      if (topics && topics.length > 0) {
        baseTopics = topics.slice(0, 5); // 最大5件を初期値として使用
        break;
      }
    }
    // カテゴリ別トピックがない場合はグループ名から定型トピックを生成
    if (baseTopics.length === 0) {
      baseTopics = [
        `${name}からのお知らせ`,
        `${name}の業務案内`,
        `${name}に関する手続きのご案内`,
      ];
    }

    existing[id] = baseTopics;
    addedCount++;
    newEntries.push({ id, name, count: baseTopics.length });
  }

  if (addedCount === 0) {
    console.log('group_topic_map.json: 新規グループなし（更新不要）');
    return;
  }

  fs.writeFileSync(mapPath, JSON.stringify(existing, null, 2), 'utf8');
  console.log(`\ngroup_topic_map.json: ${addedCount} 件追加 ※ 内容を確認しグループの所管業務に合わせた具体的なトピックに修正してください`);
  for (const { id, name } of newEntries) {
    console.log(`  追加: "${id}" (${name})`);
  }
}

// ---- topic_by_category.json の自動補完 ----
// 既存エントリは保持し、未登録カテゴリのみカテゴリ名を使った定型トピックで追記する。
// 自動生成トピックは汎用的な表現のため、内容を確認して具体的な表現に置き換えてください。
function updateTopicByCategory(categories, topicPath) {
  const existing = fs.existsSync(topicPath)
    ? JSON.parse(fs.readFileSync(topicPath, 'utf8'))
    : { '_comment': 'カテゴリID → 記事トピック候補リスト。', '__generic_topics': [] };

  let addedCount = 0;

  for (const { id, name } of categories) {
    if (id in existing) continue; // 既存エントリは変更しない

    // カテゴリ名から定型トピックを生成（要レビュー）
    existing[id] = [
      `${name}のご案内`,
      `${name}に関するお知らせ`,
      `${name}の申請・手続き`,
    ];
    addedCount++;
  }

  if (addedCount === 0) {
    console.log('topic_by_category.json: 新規カテゴリなし（更新不要）');
    return;
  }

  fs.writeFileSync(topicPath, JSON.stringify(existing, null, 2), 'utf8');
  console.log(`topic_by_category.json: ${addedCount} 件追加 ※ 内容を確認し具体的なトピックに修正してください`);
}

// ---- 出力 ----
const categories              = buildCategories(CAT_CSV_PATH);
const { groups, hierarchy }   = buildGroupsWithHierarchy(GROUP_CSV_PATH);

const catOut   = path.join(MASTER_DIR, 'categories.json');
const groupOut = path.join(MASTER_DIR, 'groups.json');

fs.writeFileSync(catOut,   JSON.stringify(categories, null, 2), 'utf8');
fs.writeFileSync(groupOut, JSON.stringify(groups,     null, 2), 'utf8');

console.log(`\nカテゴリ : ${categories.length} 件 → ${path.relative(ROOT_DIR, catOut)}`);
console.log(`グループ : ${groups.length} 件 → ${path.relative(ROOT_DIR, groupOut)}`);

// ---- 手動管理ファイルの自動補完 ----
const mapPath          = path.join(MASTER_DIR, 'group_cat_map.json');
const topicPath        = path.join(MASTER_DIR, 'topic_by_category.json');
const groupTopicPath   = path.join(MASTER_DIR, 'group_topic_map.json');

updateGroupCatMap(groups, categories, hierarchy, mapPath);
updateTopicByCategory(categories, topicPath);

// group_topic_map.json の補完には topic_by_category.json の最新内容が必要なため、
// updateTopicByCategory の後に実行する
const latestGroupCatMap    = JSON.parse(fs.readFileSync(mapPath,  'utf8'));
const latestTopicByCategory = JSON.parse(fs.readFileSync(topicPath, 'utf8'));
const latestGenericTopics  = latestTopicByCategory['__generic_topics'] || [];
updateGroupTopicMap(groups, latestGroupCatMap, latestTopicByCategory, latestGenericTopics, groupTopicPath);

console.log('\n完了。generate_articles.js / generate_stats.js は master/ のJSONを読み込みます。');
console.log('group_cat_map.json / topic_by_category.json / group_topic_map.json に自動追加されたエントリは汎用的な内容のため、内容を確認し適宜修正してください。');
