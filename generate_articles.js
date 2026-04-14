// 自治体公式サイト向け記事データ生成スクリプト (Node.js版)
// 1,000件の記事をoutputフォルダにmdファイルとして出力する
//
// ばらつき度合いの尺度（多様性指標）:
//   V = α*title_len_var + β*body_len_var + γ*cat_count_var + δ*topic_entropy
// 各値が大きな分散・エントロピーを持つよう、スタイル配分と重みを設定する

const fs = require('fs');
const path = require('path');

const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));

const CITY     = config.localgov.name;
const CITY_URL = config.localgov.url;

const OUTPUT_DIR = path.join(__dirname, 'output');
// 再生成のたびに出力ディレクトリをクリアしてから作成
if (fs.existsSync(OUTPUT_DIR)) fs.rmSync(OUTPUT_DIR, { recursive: true });
fs.mkdirSync(OUTPUT_DIR, { recursive: true });

// ---- シード付き疑似乱数 (LCG) ----
let seed = config.generation.seed;
function rand() {
  seed = (seed * 1664525 + 1013904223) & 0x7fffffff;
  return seed / 0x7fffffff;
}
function randInt(min, max) {
  return min + Math.floor(rand() * (max - min + 1));
}
function choice(arr) {
  return arr[Math.floor(rand() * arr.length)];
}
function sample(arr, n) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, n);
}
function weightedChoice(items, weights) {
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rand() * total;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}

// ---- マスターデータ（master/ フォルダの JSON から読み込み） ----

const MASTER_DIR = path.join(__dirname, config.masterData.dir);
function loadMaster(file) {
  return JSON.parse(fs.readFileSync(path.join(MASTER_DIR, file), 'utf8'));
}

// categories.json: [{id, name}, ...]  → [["id","名称"], ...] 形式に変換
const CATEGORIES = loadMaster('categories.json').map(c => [c.id, c.name]);

// groups.json: [{id, name}, ...]  → リーフグループ（下層を持たないグループ）のみ抽出
// root・自分が他グループの親になっているものは除外する
const _allGroups = loadMaster('groups.json').filter(g => g.id !== 'root');
const _parentIds = new Set(
  _allGroups
    .map(g => ({ self: g.id, parent: g.id.slice(0, -4) + '0000' }))
    // 自分自身と同じIDは親候補から除外する（220000等の末尾0000単独グループの誤排除を防ぐ）
    .filter(({ self, parent }) => self !== parent && _allGroups.some(g => g.id === parent))
    .map(({ parent }) => parent)
);
const GROUPS = _allGroups.filter(g => !_parentIds.has(g.id)).map(g => [g.id, g.name]);

// group_cat_map.json: { "グループID": ["カテゴリID", ...], ... }
const GROUP_CAT_MAP = loadMaster('group_cat_map.json');

// topic_by_category.json: { "カテゴリID": ["トピック", ...], "__generic_topics": [...] }
const _topicData     = loadMaster('topic_by_category.json');
const GENERIC_TOPICS = _topicData['__generic_topics'] || [];
const TOPIC_BY_CATEGORY = Object.fromEntries(
  Object.entries(_topicData).filter(([k]) => !k.startsWith('_'))
);

// group_topic_map.json: { "グループID": ["トピック", ...], ... }
// グループ固有トピック。カテゴリ別トピックより優先して参照する。
const GROUP_TOPIC_MAP = loadMaster('group_topic_map.json');


// ---- トピック種別分類 ----
// 記事テンプレートがトピックに適切かどうかを判断するために使う。
// 戻り値:
//   'shinsei' — 申請・手続き・届出系（申請書・申請方法のテンプレートが適切）
//   'event'   — 開催・行事系（イベント告知テンプレートが適切）
//   'report'  — 計画・報告・公表系（情報提供テンプレートが適切）
//   'general' — その他（汎用テンプレートを使用）
function classifyTopic(topic) {
  if (/申請|手続|届出|申込|受付|認定|登録|許可|交付|証明|資格/.test(topic)) return 'shinsei';
  if (/開催|訓練|教室|セミナー|講座|大会|祭|イベント|説明会|相談会|フェア|体験/.test(topic)) return 'event';
  if (/計画|報告|公表|統計|調査|策定|改定|進捗|概要|一覧|実績|実態/.test(topic)) return 'report';
  return 'general';
}

// タイトルパターン候補をトピック種別でフィルタリングする。
// 申請・手続き・届出を固定文字列として含むパターンは shinsei 以外では使わない。
function filterTitlesByTopicType(patterns, topicType) {
  if (topicType === 'shinsei') return patterns;
  const DUMMY = '（トピック）';
  const shinseiRe = /申請|手続き|届出/;
  const filtered = patterns.filter(fn => !shinseiRe.test(fn(3, 4, DUMMY, 3, 4)));
  return filtered.length > 0 ? filtered : patterns; // 全件フィルタされた場合は元のリストを返す
}


// ---- タイトルパターン ----
const TITLE_SHORT = [
  (y, m, t) => `令和${y}年度${t}について`,
  (y, m, t) => `${t}のお知らせ`,
  (y, m, t) => `${t}に関するご案内`,
  (y, m, t) => `${t}の申請受付中`,
  (y, m, t) => `${t}説明会のご案内`,
  (y, m, t) => `令和${y}年度版 ${t}`,
  (y, m, t) => `${t}の変更について`,
];
const TITLE_MEDIUM = [
  (y, m, t) => `令和${y}年度${t}に関する重要なお知らせ`,
  (y, m, t) => `${m}月から変わる${t}申請手続きについて`,
  (y, m, t) => `${t}をご利用の市民の皆様へ`,
  (y, m, t) => `${CITY}${t}サービスのご案内`,
  (y, m, t) => `令和${y}年度 ${t} 募集要項・お知らせ`,
  (y, m, t) => `${t}の申請・届出方法が変わります`,
  (y, m, t) => `【重要】${t}に関するお知らせ`,
  (y, m, t) => `${t}窓口業務の変更について`,
  (y, m, t) => `令和${y}年${m}月の${t}相談会開催のご案内`,
  (y, m, t) => `${t}に係る制度改正のご案内`,
];
const TITLE_LONG = [
  (y, m, t) => `令和${y}年度${t}の申請受付開始について―対象となる方・必要書類と手続き方法のご案内―`,
  (y, m, t) => `${CITY}における${t}の現状と今後の取り組みについて（令和${y}年度版）`,
  (y, m, t, uy, um) => `${t}に関するよくあるご質問と回答集（令和${uy}年${um}月更新）`,
  (y, m, t) => `令和${y}年度${t}事業実施計画について（市民の皆様へのお知らせ）`,
  (y, m, t) => `${t}の手続きに必要な書類・申請期限・よくある質問まとめ`,
  (y, m, t) => `令和${y}年度${CITY}${t}推進計画の策定について—市民の皆様のご意見を反映した施策展開—`,
  (y, m, t, uy, um) => `【令和${uy}年${um}月更新】${t}に関する最新情報と申請窓口のご案内`,
];

// ---- 本文生成 ----

function makeBodyVeryShort(topic, groupName, reiwa) {
  const patterns = [
    () => `${topic}について${groupName}よりご案内します。\n\n詳細は窓口へお問い合わせください。\n\n受付時間：平日 8:30〜17:15`,
    () => `${topic}のお知らせです。\n\n詳しくは${groupName}窓口にてご確認ください。\n\n担当：${groupName}`,
    () => `令和${reiwa}年度の${topic}についてお知らせします。\n\nお気軽に${groupName}へお問い合わせください。\n\n受付時間：平日 8:30〜17:15`,
    () => `${groupName}では${topic}の相談を随時受け付けています。\n\nお気軽にお越しください。\n\n受付時間：平日 午前8時30分〜午後5時15分`,
    () => `${topic}に関する最新情報をお届けします。\n\nご不明な点は${groupName}までお問い合わせください。\n\n詳細は${CITY}公式ウェブサイトでもご確認いただけます。`,
    () => `${groupName}より、${topic}についてお知らせします。\n\n手続きの詳細や必要書類については、窓口または電話でお問い合わせください。\n\nお問い合わせ：${groupName}（平日 8:30〜17:15）`,
    () => `${topic}に関するお知らせです。\n\n${groupName}では随時ご相談を承っております。\n\nまずはお気軽にご連絡ください。`,
  ];
  return choice(patterns)();
}

function makeBodyShort(topic, groupName, reiwa, topicType) {
  const patterns = [
    () => `${groupName}からのお知らせです。\n\n${topic}の手続きについて、詳しくは窓口またはお電話にてお問い合わせください。\n\n受付時間：平日 午前8時30分〜午後5時15分`,
    () => `${topic}について、下記のとおりご案内します。\n\n詳細は${groupName}窓口にてご確認ください。お気軽にお問い合わせください。`,
    () => `令和${reiwa}年度の${topic}について、${groupName}よりお知らせします。ご不明な点は担当窓口へご連絡ください。`,
    () => `${topic}に関する手続きが変更となりました。${groupName}では随時ご相談を受け付けておりますので、お気軽にご来庁ください。`,
    () => `${groupName}が担当する${topic}について、最新情報をお知らせします。詳細は下記のお問い合わせ先までご連絡ください。\n\n**お問い合わせ先:** ${groupName}（平日8:30〜17:15）`,
    () => `このたび、${topic}の申請方法が一部変更となりました。\n\n${groupName}窓口または市公式ウェブサイトよりお手続きいただけます。旧様式での申請は令和${reiwa}年度末をもって終了しますので、ご注意ください。`,
  ];
  // patterns[3] (手続きが変更) と [5] (申請方法) は shinsei 以外には不適切なため除外
  const available = topicType === 'shinsei' ? patterns : patterns.filter((_, i) => ![3, 5].includes(i));
  return choice(available)();
}

function makeBodyMedium(topic, groupName, reiwa, month, topicType) {
  const intros = [
    `${groupName}では、${topic}に関するサービスを提供しています。以下の内容をご確認の上、ご利用ください。`,
    `このたび、${topic}について重要なお知らせがあります。${groupName}からご案内申し上げます。`,
    `令和${reiwa}年${month}月より、${topic}に関する手続きが一部変更となります。市民の皆様にはご不便をおかけしますが、ご理解とご協力をお願いします。`,
  ];
  // shinsei（申請・手続き系）以外のトピックには申請書前提のテンプレートを使わない
  if (topicType !== 'shinsei') {
    const mids = [
      `\n\n## 詳細情報\n\n${topic}に関する詳細な情報は、${groupName}窓口または${CITY}公式ウェブサイト（${CITY_URL}）にてご確認いただけます。`,
      `\n\n## ご利用・お問い合わせ方法\n\n${groupName}では、${topic}についてのご相談・お問い合わせを随時受け付けております。窓口または電話でもご対応いたします。\n\n受付時間：平日 8:30〜17:15`,
      `\n\n## よくあるご質問\n\n**Q: ${topic}についての詳細はどこで確認できますか？**\nA: ${groupName}窓口または${CITY}公式ウェブサイトよりご確認いただけます。\n\n**Q: 担当窓口に問い合わせする場合は？**\nA: 平日8:30〜17:15の間、${groupName}窓口または電話にてご相談ください。`,
      `\n\n## 関連情報\n\n${topic}に関する情報は${CITY}公式ウェブサイト（${CITY_URL}）にも掲載しています。あわせてご参照ください。`,
    ];
    // intros[2] の「手続きが一部変更となります」は shinsei 専用のため除外
    const filteredIntros = intros.filter((_, i) => i !== 2);
    return choice(filteredIntros) + choice(mids);
  }
  const mids = [
    `\n\n## 対象者\n\n${CITY}に住民登録をされている方が対象です。申請に必要な書類をご準備の上、担当窓口までお越しください。\n\n## 申請方法\n\n窓口での申請のほか、郵送やオンラインでの手続きも可能です。詳しくは${groupName}までお問い合わせください。`,
    `\n\n## 手続きの流れ\n\n1. 必要書類をご準備ください\n2. 申請書に必要事項をご記入ください\n3. ${groupName}窓口にて申請書類をご提出ください\n4. 審査終了後、結果をご連絡します\n\n申請からおよそ2〜3週間程度で結果をお知らせします。`,
    `\n\n## ご注意ください\n\n申請期限を過ぎると、令和${reiwa}年度中の受付ができなくなる場合がございます。お早めにお手続きください。また、代理人による手続きも承っておりますが、委任状が必要となります。`,
    `\n\n## よくあるご質問\n\n**Q: 申請書はどこで入手できますか？**\nA: ${groupName}窓口または${CITY}公式ウェブサイトよりダウンロードいただけます。\n\n**Q: 申請にはどのくらい時間がかかりますか？**\nA: 通常2〜3週間程度です。内容によっては期間が異なる場合があります。`,
  ];
  return choice(intros) + choice(mids);
}

function makeBodyStructured(topic, groupName, reiwa, month, topicType) {
  let body = `## ${topic}についてのご案内\n\n`;
  body += `### 主な内容\n\n`;
  const items = [
    `・${topic}の申請受付`,   // shinsei 専用
    `・${topic}に関する相談対応`,
    `・関連書類の発行`,
    `・情報提供・案内業務`,
    `・出張相談（要予約）`,
  ];
  // shinsei 以外は「申請受付」項目を候補から除外
  const availableItems = topicType === 'shinsei' ? items : items.slice(1);
  const n = randInt(2, 4);
  body += sample(availableItems, Math.min(n, availableItems.length)).join('\n') + '\n\n';
  body += `### 受付窓口\n\n`;
  body += `| 項目 | 内容 |\n|---|---|\n`;
  body += `| 開庁時間 | 平日 8:30〜17:15 |\n`;
  body += `| 電話番号 | 0120-xxx-xxx |\n`;
  body += `| 所在地 | ${CITY}役所 本庁舎 |\n\n`;
  if (rand() > 0.5) {
    body += `### 関連リンク\n\n`;
    // shinsei 以外は「申請書ダウンロード」リンクを含めない
    if (topicType === 'shinsei') {
      body += `- [${topic}申請書ダウンロード](#)\n`;
    }
    body += `- [${topic}よくあるご質問](#)\n`;
    body += `- [${CITY}トップページ](${CITY_URL})\n`;
  }
  return body;
}

function makeBodyNarrative(topic, groupName, reiwa, month, year, topicType) {
  const openings = [
    () => `${CITY}では、市民の皆様の暮らしを支えるため、${topic}に関するさまざまな取り組みを${groupName}が中心となって進めています。令和${reiwa}年度においても、引き続き充実したサービスの提供を目指してまいります。`,
    () => `${groupName}では、令和${reiwa}年度より${topic}に関する新たな取り組みを開始しました。市民の皆様からのご要望を踏まえ、より使いやすい制度設計を心がけています。`,
    () => `${topic}について、${groupName}より市民の皆様へご報告申し上げます。このたび実施した見直しにより、申請手続きが大幅に簡素化されました。`,
    () => `市民生活に身近な${topic}について、${CITY}では令和${reiwa}年度から施策を強化しています。${groupName}が中心となり、市民一人ひとりが安心して利用できる環境づくりを進めています。`,
    () => `令和${reiwa}年度の${topic}について、${CITY}の取り組み状況をお伝えします。${groupName}では市民ニーズの変化に対応すべく、制度の見直しを継続的に行っています。`,
    () => `${groupName}が担当する${topic}は、多くの市民の皆様の日常生活に関わる重要なサービスです。令和${reiwa}年度は特に利便性の向上に力を入れて取り組んでいます。`,
  ];

  const middles = [
    // [0] shinsei専用: 申請方法の簡素化、窓口での直接申請
    () => `本市の${topic}については、近年多くの市民の方からご要望や意見をいただいており、それらを踏まえて令和${reiwa}年度からは手続き方法の簡素化やオンライン対応の拡充を図りました。具体的には、従来は窓口での直接申請が必要だった手続きの一部について、郵送やインターネットを通じた申請が可能となりました。`,
    // [1] general: 相談窓口の設置
    () => `${groupName}では${year}年${month}月より専用の相談窓口を設け、専門のスタッフが皆様のご相談に対応しております。申請の方法がわからない方や、どの制度が対象になるかご不明な方も、お気軽にご相談ください。相談は無料で、事前の予約は不要です。`,
    // [2] general: 公民館での説明会
    () => `市内の公民館や地域センターにおいても、定期的に${topic}に関する説明会や相談会を開催しています。お住まいの地域の開催スケジュールについては、${CITY}または市公式ウェブサイト（${CITY_URL}）にてご確認ください。`,
    // [3] shinsei専用: 申請書類の削減
    () => `令和${reiwa - 1}年度に実施したアンケート調査では、${topic}に関するサービスについて多くの市民の方から改善要望が寄せられました。その結果を受け、${groupName}では申請書類の削減や受付時間の延長など、具体的な改善措置を講じています。`,
    // [4] shinsei専用: 申請件数
    () => `${topic}の申請件数は令和${reiwa - 1}年度比で増加傾向にあり、${groupName}では体制を強化して対応にあたっています。待ち時間の短縮のため、来庁前にお電話またはウェブサイトからの事前予約をお勧めしています。`,
    // [5] general: オンライン説明動画
    () => `今年度から新たに、${topic}に関するオンライン説明動画を市公式ウェブサイトに公開しました。いつでもどこでも制度の内容を確認できますので、窓口へお越しいただく前にぜひご覧ください。`,
    // [6] general: 関係機関との連携
    () => `${groupName}では、${topic}に関して関係機関と連携しながら取り組みを進めています。県や国の制度改正にも迅速に対応し、市民の皆様が不利益を被ることのないよう努めています。`,
    // [7] general: 訪問相談
    () => `子育て中の方や高齢者の方など、窓口への来庁が難しい場合は訪問相談も承っています。ご希望の方は${groupName}までお電話ください。できる限り柔軟に対応いたします。`,
    // [8] general: 最新情報は窓口で
    () => `${topic}に関連する制度は、国の法改正や県の指針変更により毎年度内容が更新される場合があります。最新の情報は${groupName}窓口または市公式ウェブサイトでご確認ください。`,
    // [9] general: 予算配分
    () => `令和${reiwa}年度予算においても、${topic}に関連する事業には重点的に財源を配分しており、サービスの拡充・維持に努めています。市民の皆様のニーズに応えられるよう、今後も継続的な改善を進めてまいります。`,
    // [10] general: 総合計画
    () => `${topic}については、${CITY}の第${reiwa - 3}次総合計画においても重点施策に位置付けられています。長期的な視点で取り組みを継続し、持続可能なサービス提供体制を構築してまいります。`,
    // [11] shinsei専用: マイナンバーカードで申請がスムーズ
    () => `令和${reiwa}年度より、${topic}の手続きにマイナンバーカードが活用できるようになりました。カードをお持ちの方は、本人確認書類の持参が不要になるなど、申請がよりスムーズになります。`,
  ];

  // shinsei 以外は申請・手続き前提の内容を除外（インデックス 0, 3, 4, 11）
  const SHINSEI_ONLY_MIDDLES = [0, 3, 4, 11];
  const availableMiddles = topicType === 'shinsei'
    ? middles
    : middles.filter((_, i) => !SHINSEI_ONLY_MIDDLES.includes(i));

  const closings = [
    () => `市民の皆様が安心して${topic}のサービスをご利用いただけるよう、${groupName}一同、今後も誠意をもって取り組んでまいります。ご不明な点や意見・ご要望がございましたら、いつでも担当窓口までお申し付けください。`,
    () => `${groupName}では、引き続き${topic}に関するサービスの充実を図ってまいります。市民の皆様のご理解とご協力をよろしくお願いいたします。`,
    () => `ご不明な点はお気軽に${groupName}までお問い合わせください。皆様のお越しをお待ちしております。受付時間は平日8時30分から17時15分です。`,
    () => `今後も${topic}について新たな情報が入り次第、市ウェブサイトや広報誌にてお知らせしてまいります。引き続きご注目ください。`,
    () => `${CITY}は、市民の皆様とともに${topic}の課題解決に向けて取り組んでまいります。お気づきの点やご提案がございましたら、${groupName}までお寄せください。`,
    () => `${topic}に関するご質問・ご相談は${groupName}が一括して受け付けています。どうぞ遠慮なくお声がけください。`,
  ];

  const opening = choice(openings)();
  const numMiddles = randInt(2, 4);
  const selectedMiddles = sample(availableMiddles, Math.min(numMiddles, availableMiddles.length)).map(fn => fn());
  const closing = choice(closings)();
  return [opening, ...selectedMiddles, closing].join('\n\n');
}

function makeBodyLong(topic, groupName, reiwa, month, topicType) {
  // ---- セクションプール（各グループから1つ選ぶ or ランダムに含める） ----

  const secIntro = [
    () => `## はじめに\n\n${groupName}では、市民の皆様の生活をより豊かにするため、${topic}に関するさまざまな取り組みを推進しています。本ページでは、令和${reiwa}年${month}月現在の最新情報をご案内します。`,
    () => `## 概要\n\n${CITY}では、${topic}の充実を図るため、令和${reiwa}年度より新たな施策を実施しています。${groupName}が中心となって各種手続きや相談対応を行っておりますので、ご活用ください。`,
    () => `## ご案内\n\nこのたび、${groupName}では${topic}に関する情報を取りまとめましたのでご案内します。令和${reiwa}年度の制度内容や手続き方法、よくあるご質問などを掲載しています。`,
    () => `## 令和${reiwa}年度 ${topic} 情報\n\n${groupName}より、${topic}に関する令和${reiwa}年度の最新情報をお届けします。手続きの変更点や新たなサービスについて詳しくご説明します。`,
    () => `## ${topic}について\n\n市民の皆様の生活に深く関わる${topic}について、${groupName}が詳しくご説明します。申請方法から注意事項まで、必要な情報をまとめました。`,
  ];

  const secBackground = [
    () => `## 目的と背景\n\n本事業は、市民の皆様が${topic}に関して適切なサービスを受けられるよう、令和${reiwa - 1}年度より継続的に実施しているものです。近年の社会状況の変化に対応するため、令和${reiwa}年度からは対象範囲を拡大し、より多くの市民の皆様がご利用いただける内容に改定しました。`,
    () => `## 制度の背景\n\n${topic}に関する市民ニーズの高まりを受け、${CITY}では令和${reiwa - 1}年度に策定した「${CITY}総合計画」に基づき、本サービスの拡充を図っています。今年度は特に、デジタル化推進の観点から、オンライン申請の対応範囲を広げました。`,
    () => `## なぜ今、${topic}なのか\n\n少子高齢化や生活様式の変化に伴い、${topic}に関する市民からの問い合わせは年々増加しています。${CITY}では、こうした現状を踏まえ、${groupName}を中心に制度の見直しと充実を図っています。`,
    () => `## 取り組みの経緯\n\n${CITY}では令和${reiwa - 2}年度から${topic}の改善に向けた検討を開始しました。市民アンケートや有識者会議を経て令和${reiwa - 1}年度には基本方針を策定し、今年度より本格実施に移行しています。`,
  ];

  const secEligibility = [
    () => `## 対象者・申請資格\n\n以下のいずれかに該当する方が対象となります。\n\n- ${CITY}に1年以上住民登録されている方\n- 市内で事業を営んでいる方\n- 市内の学校に通学・通勤している方\n\nただし、過去に同種の補助金等の交付を受けた方は対象外となる場合があります。詳しくは${groupName}にお問い合わせください。`,
    () => `## ご利用いただける方\n\n${topic}をご利用いただける方は以下のとおりです。\n\n- ${CITY}在住の方\n- ${CITY}に通勤・通学している方\n- ${CITY}内で活動する団体・事業者\n\n年齢・所得等の条件がある場合は窓口でご確認ください。`,
    () => `## 対象・条件\n\n${topic}の対象となる方の条件は次のとおりです。\n\n| 区分 | 条件 |\n|---|---|\n| 個人の方 | 市内在住・在勤・在学者 |\n| 団体・法人 | 市内に主たる事務所を有する団体 |\n| その他 | 市長が特に認める方 |\n\n条件の詳細は${groupName}窓口でご確認ください。`,
  ];

  const secService = [
    () => `## サービス内容\n\n${groupName}では、${topic}に関して以下のサービスを提供しています。\n\n1. **相談窓口の設置**—専任スタッフが丁寧に対応します\n2. **各種申請書類の受付**—複数の申請を一括して受け付けます\n3. **情報提供**—最新の制度情報を随時お知らせします\n4. **出張相談**—市内各区の公民館等で出張相談会を開催します。`,
    () => `## 提供サービス一覧\n\n${topic}に関して、${groupName}では次のサービスをご利用いただけます。\n\n- 窓口相談（予約不要・無料）\n- 申請書類の受付・審査\n- 関連証明書の発行\n- 訪問相談（要予約・対象要件あり）\n- 電話・メール相談`,
    () => `## 主な取り組み内容\n\n令和${reiwa}年度に${groupName}が実施する${topic}関連の主な取り組みは以下のとおりです。\n\n| 取り組み | 内容 | 時期 |\n|---|---|---|\n| 窓口相談 | 専門スタッフによる個別相談 | 通年 |\n| 説明会開催 | 制度の概要説明 | 年4回 |\n| オンライン申請 | 電子申請システム対応 | 令和${reiwa}年${month}月〜 |\n| 訪問サービス | 来庁困難な方向け | 要予約 |`,
  ];

  const secProcedure = [
    () => `## 申請方法と必要書類\n\n### 窓口申請\n\n${groupName}窓口にて、申請書と必要書類をご提出ください。\n\n### 郵送申請\n\n申請書類一式を下記住所までご郵送ください。（〒000-0000 ${CITY}役所 ${groupName} 宛）\n\n### オンライン申請\n\n市公式ウェブサイトの「電子申請システム」よりお手続きいただけます。\n\n#### 必要書類（共通）\n\n- 申請書（窓口またはウェブサイトよりダウンロード）\n- 本人確認書類（コピー）（マイナンバーカード、運転免許証等）\n- 住民票の写し（発行から3か月以内のもの）\n- その他、申請内容によって必要な書類`,
    () => `## 手続きの流れ\n\n${topic}の申請は以下の手順でお進めください。\n\n**Step 1: 事前確認**\n対象要件・必要書類を${groupName}またはウェブサイトで確認します。\n\n**Step 2: 書類準備**\n申請書（窓口またはダウンロード）と添付書類を準備します。\n\n**Step 3: 申請**\n窓口持参・郵送・オンラインのいずれかの方法で提出します。\n\n**Step 4: 審査・通知**\n審査終了後、結果を文書またはメールでお知らせします（目安：2〜3週間）。`,
    () => `## 申請方法\n\n${topic}の申請方法は次の3とおりです。\n\n### 1. 窓口での申請\n\n平日8:30〜17:15の間、${groupName}窓口で受け付けています。込み合う時間帯を避けるため、午前中または午後の早い時間帯のご来庁をお勧めします。\n\n### 2. 郵送での申請\n\n書類を${CITY}役所 ${groupName} 宛にお送りください。審査完了まで通常より数日多くかかります。\n\n### 3. オンラインでの申請\n\n${CITY}公式サイトの電子申請ページからお手続きいただけます。マイナンバーカードをお持ちの方は本人確認が簡易になります。`,
  ];

  const secSchedule = [
    () => `## スケジュール\n\n| 期間 | 内容 |\n|---|---|\n| 令和${reiwa}年${month}月〜${Math.min(month + 2, 12)}月 | 申請受付期間 |\n| 令和${reiwa}年${Math.min(month + 3, 12)}月 | 審査・結果通知 |\n| 令和${reiwa}年度末 | 事業完了・完了報告 |\n\n※ 定員になり次第、受付を終了する場合があります。お早めにお申し込みください。`,
    () => `## 開催日程\n\n令和${reiwa}年度の相談会・説明会の日程は以下のとおりです。\n\n- 第1回：令和${reiwa}年${month}月（詳細は別途お知らせします）\n- 第2回：令和${reiwa}年${Math.min(month + 3, 12)}月（市役所 大会議室）\n- 第3回：令和${reiwa}年${Math.min(month + 6, 12)}月（市民ホール）\n\nいずれも定員制となっておりますので、事前にお申し込みください。`,
    () => `## 令和${reiwa}年度スケジュール\n\n${topic}に関する主な日程をお知らせします。\n\n| 月 | 予定 |\n|---|---|\n| ${month}月 | 受付開始 |\n| ${Math.min(month + 1, 12)}月 | 第1回相談会 |\n| ${Math.min(month + 3, 12)}月 | 審査結果通知 |\n| ${Math.min(month + 5, 12)}月 | 第2回相談会 |\n| 3月 | 年度末締切 |\n\n※日程は変更となる場合があります。最新情報は${groupName}にご確認ください。`,
  ];

  const secQA = [
    () => `## よくあるご質問\n\n**Q1. 申請書はどこで入手できますか？**\n\nA. ${groupName}窓口または${CITY}公式ウェブサイトよりダウンロード可能です。\n\n**Q2. 申請後、いつごろ結果が届きますか？**\n\nA. 申請受付後、概ね2〜3週間以内に審査結果をご連絡します。書類に不備がある場合は、追加の書類提出をお願いする場合があります。\n\n**Q3. 代理人による申請はできますか？**\n\nA. 委任状をお持ちであれば、代理人による申請が可能です。委任状の様式は窓口またはウェブサイトでご確認ください。`,
    () => `## Q&A（よくあるご質問）\n\n**申請期間中に引っ越した場合はどうなりますか？**\n転出・転入の手続きと合わせて、${groupName}にご相談ください。\n\n**マイナンバーカードを持っていない場合は？**\n健康保険証や運転免許証など、他の本人確認書類でもお手続き可能です。\n\n**手数料はかかりますか？**\n本サービスは無料です。ただし、一部の証明書類の取得には別途手数料が必要な場合があります。`,
    () => `## よくあるお問い合わせ\n\n**Q: オンラインで申請したのに確認メールが届きません。**\nA: 迷惑メールフォルダをご確認ください。それでも届かない場合は${groupName}にご連絡ください。\n\n**Q: 提出書類に誤りがあった場合は？**\nA: 速やかに${groupName}にご連絡ください。訂正の方法をご案内します。\n\n**Q: 他市に引っ越す予定ですが、申請はできますか？**\nA: 申請時点で${CITY}に住民登録がある方はご申請いただけます。転出後は対象外となる場合がありますのでご注意ください。`,
    () => `## ご利用前にご確認ください\n\n${topic}をご利用の際は、以下の点にご注意ください。\n\n- 申請期限を過ぎた場合、当該年度内の受付が困難になります\n- 書類に不備がある場合は受付できない場合があります\n- 審査結果に不服がある場合は審査請求の制度をご利用いただけます\n- 虚偽の申請は不正受給として返還を求める場合があります\n\n不明な点は事前に${groupName}へご相談ください。`,
  ];

  const secNote = [
    () => `## 注意事項\n\n- 申請内容に虚偽がある場合は取り消しとなる場合があります\n- 書類の不備がある場合は受理できないことがあります\n- 個人情報は${topic}の事務処理のみに使用します\n- 申請期限直前は窓口が混雑しますので、余裕を持ってお手続きください`,
    () => `## お知らせ・注意事項\n\n令和${reiwa}年度より一部手続き方法が変更になっています。旧様式の申請書はご使用いただけませんので、最新の様式を窓口またはウェブサイトよりお受け取りください。\n\nまた、申請から結果通知まで通常2〜3週間程度かかります。お急ぎの場合は事前にご相談ください。`,
  ];

  // ---- 非 shinsei 用ニュートラルセクション ----
  // secQA/secNote はすべて申請書前提のため、非shinsei用に別途用意する
  const secGenQA = [
    () => `## よくあるご質問\n\n**Q1. ${topic}の詳細情報はどこで確認できますか？**\n\nA. ${groupName}窓口または${CITY}公式ウェブサイト（${CITY_URL}）にてご確認いただけます。\n\n**Q2. 問い合わせ窓口の受付時間は？**\n\nA. 平日8:30〜17:15の間、${groupName}にてお電話または窓口でご相談いただけます。\n\n**Q3. 最新情報はどこで確認できますか？**\n\nA. ${CITY}公式ウェブサイトや広報誌にて随時お知らせしています。`,
    () => `## Q&A（よくあるご質問）\n\n**${topic}についての問い合わせはどこへすればよいですか？**\n${groupName}が窓口となっています。お電話または窓口にてお気軽にご相談ください。\n\n**情報はどこで確認できますか？**\n${CITY}公式ウェブサイト（${CITY_URL}）にて最新情報を掲載しています。`,
  ];
  const secGenNote = [
    () => `## ご利用にあたって\n\n- 内容は変更になる場合があります。最新情報は${groupName}または${CITY}公式ウェブサイトでご確認ください\n- 個人情報は本業務の目的にのみ使用します\n- ご不明な点は遠慮なく${groupName}窓口へお問い合わせください`,
    () => `## お知らせ\n\n最新情報や今後の予定については、${CITY}公式ウェブサイトや市の広報誌にてお知らせします。内容は変更となる場合がありますので、最新の情報をご確認ください。`,
  ];

  // intro は必須。残りのセクション群からランダムに 3〜5 個選ぶ
  // 非 shinsei では申請書・申請手続き前提のセクションを除外またはニュートラル版に置き換える
  const introPool = topicType === 'shinsei' ? secIntro : secIntro.filter((_, i) => i !== 4);
  const intro = choice(introPool)();

  let midPool;
  if (topicType === 'shinsei') {
    midPool = [secBackground, secEligibility, secService, secProcedure, secSchedule, secQA, secNote];
  } else {
    // secEligibility[0] は「申請資格」見出しを含むため除外、secSchedule[0] は「申請受付期間」のため除外
    const secEligibilityFiltered = secEligibility.slice(1);
    const secScheduleFiltered    = secSchedule.slice(1);
    midPool = [secBackground, secEligibilityFiltered, secService, secScheduleFiltered, secGenQA, secGenNote];
  }
  const numSections = randInt(3, 5);
  const selectedSections = sample(midPool, numSections).map(pool => choice(pool)());
  return [intro, ...selectedSections].join('\n\n');
}

// ---- 日付生成 ----

function randomDate() {
  const start = new Date(config.generation.dateRange.start);
  const end   = new Date(config.generation.dateRange.end);
  const ms    = start.getTime() + rand() * (end.getTime() - start.getTime());
  return new Date(ms);
}

function randomUpdateDate(pubDate) {
  const end   = new Date(config.generation.dateRange.end);
  const maxMs = end.getTime() - pubDate.getTime();
  if (maxMs <= 0) return pubDate;
  const addMs = rand() * Math.min(maxMs, 365 * 2 * 24 * 3600 * 1000);
  return new Date(pubDate.getTime() + addMs);
}

function toDateStr(d) {
  const y   = d.getFullYear();
  const m   = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// ---- カテゴリ選択 ----

function pickCategories(groupId, n) {
  const related   = (GROUP_CAT_MAP[groupId] || []);
  const allCatIds = CATEGORIES.map(c => c[0]);
  const chosen    = new Set();

  // 関連カテゴリから n 個まで優先選択（関連だけで埋まる場合はランダムを使わない）
  const validRelated = related.filter(c => allCatIds.includes(c));
  sample(validRelated, Math.min(n, validRelated.length)).forEach(c => chosen.add(c));

  // 関連カテゴリが n に満たない場合のみランダムで補完
  if (chosen.size < n) {
    const remaining = allCatIds.filter(c => !chosen.has(c));
    const need      = n - chosen.size;
    sample(remaining, Math.min(need, remaining.length)).forEach(c => chosen.add(c));
  }

  return [...chosen].slice(0, n);
}

// ---- 本文スタイル選択 ----
const BODY_STYLES = [
  { name: 'very_short', weight: config.generation.bodyStyleWeights.very_short },
  { name: 'short',      weight: config.generation.bodyStyleWeights.short },
  { name: 'medium',     weight: config.generation.bodyStyleWeights.medium },
  { name: 'structured', weight: config.generation.bodyStyleWeights.structured },
  { name: 'narrative',  weight: config.generation.bodyStyleWeights.narrative },
  { name: 'long',       weight: config.generation.bodyStyleWeights.long },
];
const TITLE_STYLES = [
  { patterns: TITLE_SHORT,  weight: config.generation.titleStyleWeights.short },
  { patterns: TITLE_MEDIUM, weight: config.generation.titleStyleWeights.medium },
  { patterns: TITLE_LONG,   weight: config.generation.titleStyleWeights.long },
];
const CAT_COUNT_DIST = config.generation.catCountDist;

// ---- メイン ----

const total = config.generation.total;
console.log(`記事生成開始: ${total}件`);

for (let idx = 1; idx <= total; idx++) {
  // 組織
  const [groupId, groupName] = choice(GROUPS);

  // カテゴリ
  const nCats  = choice(CAT_COUNT_DIST);
  const catIds = pickCategories(groupId, nCats);

  // トピック
  // 1. グループ固有トピックを優先参照（group_topic_map.json）
  // 2. フォールバック: カテゴリ別トピック（topic_by_category.json）
  // 3. 最終フォールバック: 汎用トピック（__generic_topics）
  let topic = null;
  const groupTopics = GROUP_TOPIC_MAP[groupId];
  if (groupTopics && groupTopics.length > 0) {
    topic = choice(groupTopics);
  } else {
    for (const cid of catIds) {
      if (TOPIC_BY_CATEGORY[cid]) {
        topic = choice(TOPIC_BY_CATEGORY[cid]);
        break;
      }
    }
  }
  if (!topic) topic = choice(GENERIC_TOPICS);

  // トピック種別（申請系/イベント系/報告系/汎用）に応じてテンプレートを切り替える
  const topicType = classifyTopic(topic);

  // 日付
  const pubDate  = randomDate();
  const updDate  = randomUpdateDate(pubDate);
  const pubYear  = pubDate.getFullYear();
  const pubMonth = pubDate.getMonth() + 1;
  const reiwa    = pubYear - 2018;
  const updYear  = updDate.getFullYear();
  const updMonth = updDate.getMonth() + 1;
  const updReiwa = updYear - 2018;

  // タイトル（「更新」パターンは updReiwa/updMonth を使う）
  // shinsei専用パターン（申請・手続き・届出を固定文字列として含むもの）は非shinsei時に除外
  const titleStyleEntry = weightedChoice(TITLE_STYLES, TITLE_STYLES.map(s => s.weight));
  const titlePatterns   = filterTitlesByTopicType(titleStyleEntry.patterns, topicType);
  const titleFn         = choice(titlePatterns);
  const title           = titleFn(reiwa, pubMonth, topic, updReiwa, updMonth);

  // 本文スタイル
  const bodyStyleEntry = weightedChoice(BODY_STYLES, BODY_STYLES.map(s => s.weight));
  let body;
  switch (bodyStyleEntry.name) {
    case 'very_short': body = makeBodyVeryShort(topic, groupName, reiwa); break;
    case 'short':      body = makeBodyShort(topic, groupName, reiwa, topicType); break;
    case 'medium':     body = makeBodyMedium(topic, groupName, reiwa, pubMonth, topicType); break;
    case 'structured': body = makeBodyStructured(topic, groupName, reiwa, pubMonth, topicType); break;
    case 'narrative':  body = makeBodyNarrative(topic, groupName, reiwa, pubMonth, pubYear, topicType); break;
    case 'long':       body = makeBodyLong(topic, groupName, reiwa, pubMonth, topicType); break;
    default:           body = makeBodyShort(topic, groupName, reiwa, topicType);
  }

  // カテゴリ名（重複除去後）
  const catIdSet = new Set(catIds);
  const seen     = new Set();
  const catLabels = [];
  for (const [cid, cname] of CATEGORIES) {
    if (catIdSet.has(cid) && !seen.has(cname)) {
      seen.add(cname);
      catLabels.push(cname);
    }
  }

  // Markdown出力
  const catNameYaml = catLabels.map(n => `  - ${n}`).join('\n');
  const catIdYaml   = catIds.map(c => `  - ${c}`).join('\n');
  const content = [
    `---`,
    `タイトル: ${title}`,
    `公開日: ${toDateStr(pubDate)}`,
    `更新日: ${toDateStr(updDate)}`,
    `カテゴリ名:`,
    catNameYaml,
    `カテゴリID:`,
    catIdYaml,
    `組織名: ${groupName}`,
    `組織ID: ${groupId}`,
    `---`,
    ``,
    body,
    ``,
  ].join('\n');

  const filename = `article_${String(idx).padStart(4, '0')}.md`;
  const groupDir  = path.join(OUTPUT_DIR, groupId);
  if (!fs.existsSync(groupDir)) fs.mkdirSync(groupDir, { recursive: true });
  fs.writeFileSync(path.join(groupDir, filename), content, 'utf8');

  if (idx % 100 === 0) process.stdout.write(`  ${idx}/${total} 件完了\n`);
}

console.log(`生成完了: ${total}件 -> ${OUTPUT_DIR}`);
