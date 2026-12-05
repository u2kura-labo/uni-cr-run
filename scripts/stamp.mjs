// ビューアの CSS と JS の URL に、中身のハッシュ（?v=…）を付ける。
//
// GitHub Pages はファイルを 10 分キャッシュしてよいと返すので、更新してもしばらく古い JS を使われる。
// しかも JS はファイルごとにキャッシュされるので、新しい main.js と古い format.js が混ざって
// 動かなくなることもある。中身が変わったら URL も変わるようにして、必ずそろった組で読み込ませる。
//
//   node scripts/stamp.mjs          index.html を書き換える（CSS・JS を変えたら、コミットの前に実行する）
//   node scripts/stamp.mjs --check  書き換えが必要なら失敗する（CI で付け忘れを止める）
//
// JS の中の import（'./stats.js' など）は書き換えず、index.html の import map で ?v= 付きの URL に向ける。
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p));
// 改行コードの違い（Windows の CRLF）でハッシュが変わらないように、LF にそろえてから数える
const hash = (p) => createHash('sha256').update(read(p).toString('utf8').replace(/\r\n/g, '\n')).digest('hex').slice(0, 10);

const css = 'css/style.css';
const modules = readdirSync(join(root, 'js')).filter((f) => f.endsWith('.js')).sort().map((f) => `js/${f}`);
const v = (p) => `${p}?v=${hash(p)}`;

const imports = Object.fromEntries(modules.map((p) => [`./${p}`, `./${v(p)}`]));
const block = [
  '  <!-- version:start（scripts/stamp.mjs が書く。手で直さない） -->',
  `  <link rel="stylesheet" href="${v(css)}">`,
  '  <script type="importmap">',
  JSON.stringify({ imports }, null, 2).split('\n').map((l) => `  ${l}`).join('\n'),
  '  </script>',
  `  <script type="module" src="${v('js/main.js')}"></script>`,
  '  <!-- version:end -->',
].join('\n');

const htmlPath = join(root, 'index.html');
const original = readFileSync(htmlPath, 'utf8');
const html = original.replace(/\r\n/g, '\n');
const start = html.indexOf('  <!-- version:start');
const endMark = '<!-- version:end -->';
const end = html.indexOf(endMark);
if (start < 0 || end < 0) {
  console.error('index.html に version:start / version:end の印がありません');
  process.exit(2);
}
const next = html.slice(0, start) + block + html.slice(end + endMark.length);

if (process.argv.includes('--check')) {
  if (next !== html) {
    console.error('index.html の ?v= が古いままです。node scripts/stamp.mjs を実行してからコミットしてください。');
    process.exit(1);
  }
  console.log('index.html の ?v= は最新です');
} else if (next !== html) {
  writeFileSync(htmlPath, next);
  console.log('index.html の ?v= を更新しました');
} else {
  console.log('変更なし');
}
