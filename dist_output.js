// dist_output.js
// output/ フォルダの記事MDファイルを dist/ 以下に ZIP で配布パッケージとして出力します。
// 外部パッケージ不要 — Node.js 組み込みモジュール（fs / path / zlib）のみ使用。
//
// 使い方:
//   node dist_output.js
//   node dist_output.js --output-dir output --prefix articles

const fs   = require('fs');
const path = require('path');
const zlib = require('zlib');

// ---- 引数パース ----
const args = process.argv.slice(2);
function getArg(name, fallback) {
  const idx = args.indexOf('--' + name);
  return idx !== -1 ? args[idx + 1] : fallback;
}

// ---- 設定 ----
const config     = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
const OUTPUT_DIR = path.resolve(__dirname, getArg('output-dir', 'output'));
const DIST_DIR   = path.resolve(__dirname, 'dist');
const PREFIX     = getArg('prefix', 'articles');

if (!fs.existsSync(OUTPUT_DIR)) {
  console.error(`エラー: 出力フォルダが見つかりません → ${OUTPUT_DIR}`);
  console.error('先に node generate_articles.js を実行してください。');
  process.exit(1);
}
if (!fs.existsSync(DIST_DIR)) fs.mkdirSync(DIST_DIR, { recursive: true });

// ---- CRC-32 テーブル生成 ----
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

// ---- DOS 日時 ----
function dosDateTime(date) {
  const d = date instanceof Date ? date : new Date();
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

// ---- リトルエンディアン書き込みヘルパー ----
function u16(buf, v, o) { buf[o] = v & 0xFF; buf[o + 1] = (v >> 8) & 0xFF; }
function u32(buf, v, o) {
  buf[o]     =  v        & 0xFF;
  buf[o + 1] = (v >>  8) & 0xFF;
  buf[o + 2] = (v >> 16) & 0xFF;
  buf[o + 3] = (v >> 24) & 0xFF;
}

// ---- ZIP 構築 ----
function collectMdFiles(dir, base) {
  const result = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel  = path.join(base, entry.name);
    if (entry.isDirectory()) result.push(...collectMdFiles(full, rel));
    else if (entry.name.endsWith('.md')) result.push({ filePath: full, zipName: rel.replace(/\\/g, '/') });
  }
  return result.sort((a, b) => a.zipName.localeCompare(b.zipName));
}

const files = collectMdFiles(OUTPUT_DIR, '');

if (files.length === 0) {
  console.error('エラー: output/ に .md ファイルが見つかりません。');
  process.exit(1);
}

console.log(`ZIP 作成中: ${files.length} ファイル`);

const chunks    = [];   // 書き込むバッファのリスト
const centralDir = [];  // セントラルディレクトリエントリ
let byteOffset  = 0;

function push(buf) { chunks.push(buf); byteOffset += buf.length; }

let done = 0;
for (const { filePath, zipName } of files) {
  const raw        = fs.readFileSync(filePath);
  const compressed = zlib.deflateRawSync(raw, { level: 6 });
  const crc        = crc32(raw);
  const nameBuf    = Buffer.from(zipName, 'utf8');
  const dt         = dosDateTime(fs.statSync(filePath).mtime);
  const localOff   = byteOffset;

  // ローカルファイルヘッダー
  const lh = Buffer.alloc(30 + nameBuf.length);
  u32(lh, 0x04034b50, 0);       // signature
  u16(lh, 20,             4);   // version needed (2.0)
  u16(lh, 0x0800,         6);   // flags: UTF-8
  u16(lh, 8,              8);   // compression: DEFLATE
  u16(lh, dt.time,       10);
  u16(lh, dt.date,       12);
  u32(lh, crc,           14);
  u32(lh, compressed.length, 18);
  u32(lh, raw.length,    22);
  u16(lh, nameBuf.length, 26);
  u16(lh, 0,             28);   // extra field length
  nameBuf.copy(lh, 30);
  push(lh);
  push(compressed);

  // セントラルディレクトリエントリ
  const cd = Buffer.alloc(46 + nameBuf.length);
  u32(cd, 0x02014b50, 0);       // signature
  u16(cd, 20,          4);      // version made by
  u16(cd, 20,          6);      // version needed
  u16(cd, 0x0800,      8);      // flags: UTF-8
  u16(cd, 8,          10);      // compression: DEFLATE
  u16(cd, dt.time,    12);
  u16(cd, dt.date,    14);
  u32(cd, crc,        16);
  u32(cd, compressed.length, 20);
  u32(cd, raw.length, 24);
  u16(cd, nameBuf.length, 28);
  u16(cd, 0,          30);      // extra field length
  u16(cd, 0,          32);      // comment length
  u16(cd, 0,          34);      // disk number start
  u16(cd, 0,          36);      // internal attributes
  u32(cd, 0,          38);      // external attributes
  u32(cd, localOff,   42);      // offset of local header
  nameBuf.copy(cd, 46);
  centralDir.push(cd);

  done++;
  if (done % 100 === 0) process.stdout.write(`  ${done}/${files.length} 件...\r`);
}

// セントラルディレクトリ書き込み
const cdOffset = byteOffset;
for (const cd of centralDir) push(cd);
const cdSize = byteOffset - cdOffset;

// End of central directory record
const eocd = Buffer.alloc(22);
u32(eocd, 0x06054b50,       0);  // signature
u16(eocd, 0,                4);  // disk number
u16(eocd, 0,                6);  // disk with central dir
u16(eocd, centralDir.length, 8); // entries on disk
u16(eocd, centralDir.length,10); // total entries
u32(eocd, cdSize,           12); // size of central dir
u32(eocd, cdOffset,         16); // offset of central dir
u16(eocd, 0,                20); // comment length
push(eocd);

// ---- ファイル書き込み ----
const pad = n => String(n).padStart(2, '0');
const now = new Date();
const stamp = `${now.getFullYear()}${pad(now.getMonth()+1)}${pad(now.getDate())}`
            + `_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
const zipName = `${PREFIX}_${stamp}.zip`;
const zipPath = path.join(DIST_DIR, zipName);

fs.writeFileSync(zipPath, Buffer.concat(chunks));

const stat   = fs.statSync(zipPath);
const sizeMB = (stat.size / 1024 / 1024).toFixed(2);
console.log(`\n完了: dist/${zipName} (${sizeMB} MB, ${files.length} ファイル)`);
